"""Prepare dated inputs, verify past forecasts, and run each enabled model."""

from __future__ import annotations

import hashlib
import os
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Any

from predict_v2.feature_layer.validation import parse_timestamp
from predict_v2.logs_layer.logger import RunLogger
from predict_v2.predict_layer.llm_client import ModelCallError, call_prediction_tool
from predict_v2.predict_layer.prompts import SYSTEM_PROMPT, build_prompt
from predict_v2.tool_layer.agent_tools import AgentTools
from predict_v2.tool_layer.feature_tool import FeatureTool
from predict_v2.tool_layer.market_data_tool import MarketDataTool
from predict_v2.tool_layer.news_tool import NewsTool
from predict_v2.tool_layer.result_store import (
    ResultStore,
    review_context,
    with_actual,
    write_json_atomic,
)
from predict_v2.tool_layer.result_tool import report_markdown
from predict_v2.tool_layer.forecast import ForecastBatch


class Orchestrator:
    def __init__(self, project_root: Path, config: dict[str, Any], profile: dict[str, str],
                 market_tool: MarketDataTool):
        self.config = config
        self.profile = profile
        self.asset_type = config["asset_type"]
        self.run_id = uuid.uuid4().hex
        logging = config.get("logging", {})
        log_dir = project_root / logging.get("directory", "predict_v2/logs_layer/logs")
        self.logger = RunLogger(log_dir, self.run_id, logging.get("level", "INFO"))
        self.market_tool = market_tool
        self.feature_tool = FeatureTool()
        self.news_tool = NewsTool(project_root, config["news"])
        self.store = ResultStore(project_root / config.get("output_dir", "data/predict"))
        self.news_lock = Lock()
        self.day_news = {}

    # 逐日共享同一份行情和特征，同日按模型并发；离线模式只预览输入。
    def run(self, mode: str, dates: list[str], models: list[dict]) -> dict[str, Any]:
        names = [model["name"] for model in models]
        self.logger.log("INFO", "run_started", mode=mode, dates=dates, models=names,
                        symbols=self.config["symbols"], asset_type=self.asset_type)
        summaries = []
        with ThreadPoolExecutor(max_workers=self.config.get("concurrency", 2)) as executor:
            for day in dates:
                self.day_news.clear()
                self.logger.log("INFO", "date_started", prediction_date=day)
                inputs = {symbol: self._prepare(symbol, day) for symbol in self.config["symbols"]}
                if mode != "predict":
                    summaries.extend(self._preview(day, mode, inputs))
                    continue
                pending = {executor.submit(self._run_model, model, day, inputs): model["name"] for model in models}
                for future in as_completed(pending):
                    try:
                        summaries.extend(future.result())
                    except (OSError, ValueError, RuntimeError) as exc:
                        model_name = pending[future]
                        self.logger.log("ERROR", "model_store_failed", model=model_name,
                                        prediction_date=day, error=str(exc))
                        summaries.append({"model": model_name, "prediction_date": day, "error": str(exc)})
        failures = sum("error" in item for item in summaries)
        successes = sum(item.get("status") == "saved" for item in summaries)
        skipped = sum(item.get("status") == "exists" for item in summaries)
        self.logger.log("INFO", "run_finished", mode=mode, saved=successes, skipped=skipped, failures=failures)
        return {"run_id": self.run_id, "failures": failures, "results": summaries}

    # 先通过行情质量校验再生成特征，失败标的以带错误的结果向下传递。
    def _prepare(self, symbol: str, day: str) -> dict:
        try:
            market = self.market_tool.run(self.asset_type, symbol, day, self.config.get("prediction_cutoff_datetime"),
                                          self.config["history_days"])
            quality = market["data_quality"]
            if quality["status"] == "error":
                return {"ts_code": symbol, "name": market["name"], "asset_type": self.asset_type,
                        "data_quality": quality, "error": "market_data_quality_failed"}
            features = self.feature_tool.run(market["rows"], self.config["compact_days"])
            return {"market": market, "features": features}
        except (OSError, TypeError, ValueError) as exc:
            return {"ts_code": symbol, "name": symbol, "asset_type": self.asset_type, "error": str(exc)}

    # 用离线上下文组装提示词并统计长度、覆盖和特征数，供检查输入。
    def _preview(self, day: str, mode: str, inputs: dict) -> list[dict]:
        previews = []
        for symbol, prepared in inputs.items():
            summary = {"prediction_date": day, "ts_code": symbol}
            if "error" in prepared:
                self.logger.log("ERROR", "data_validation_failed", prediction_date=day, symbol=symbol,
                                error=prepared["error"], quality_errors=prepared.get("data_quality", {}).get("errors"))
                previews.append({**summary, **prepared})
                continue
            market, features = prepared["market"], prepared["features"]
            status = "disabled" if self.config["news"]["mode"] == "disabled" else "skipped_offline"
            prompt = self._prompt(market, features, {"status": status}, None)
            previews.append({**summary, "status": mode, "as_of_date": market["rows"][-1]["trade_date"],
                             "history_rows": len(market["rows"]), "feature_count": len(features["features"]),
                             "signal_count": len(features["signals"]), "news_status": status,
                             "prompt_chars": len(prompt)})
        return previews

    # 在模型目录锁内逐标的更新当日批次，跳过已成功项，允许后续补跑失败项。
    def _run_model(self, model: dict, day: str, inputs: dict) -> list[dict]:
        name = model["name"]
        summaries = []
        with self.store.lock_model(name) as directory:
            output = directory / f"{day}.json"
            batch = ForecastBatch(output, self._new_batch(model, day), self.asset_type)
            for symbol, prepared in inputs.items():
                summary = {"model": name, "prediction_date": day, "ts_code": symbol}
                if batch.completed(symbol):
                    summaries.append({**summary, "status": "exists"})
                    continue
                item = self._forecast(model, symbol, day, prepared, directory)
                batch.save(symbol, item)
                if "error" in item:
                    self.logger.log("ERROR", "prediction_failed", model=name, prediction_date=day, symbol=symbol,
                                    error=item["error"], quality_errors=item.get("data_quality", {}).get("errors"))
                    summaries.append({**summary, "error": item["error"]})
                else:
                    self.logger.log("INFO", "prediction_saved", model=name, prediction_date=day, symbol=symbol,
                                    direction=item["prediction"]["direction"], requests=len(item["model_attempts"]),
                                    output=str(output))
                    summaries.append({**summary, "status": "saved", "output": str(output)})
        return summaries

    def _new_batch(self, model: dict, day: str) -> dict:
        return {"agent_name": model["name"], "prediction_date": day, "model_name": model["basemodel"],
                "lookback_days": self.config["history_days"], "generated_at": datetime.now(timezone.utc).isoformat(),
                "prompt_profile": self.config["prompt_profile"], "predictions": [], "schema_version": "predict-v2.1",
                "data_policy": "Point-in-time local JSON history, bounded agent tools and verified feedback.",
                "run_id": self.run_id}

    def _verify_previous(self, directory: Path, model: str, market: dict) -> dict | None:
        symbol = market["symbol"]
        cutoff = parse_timestamp(market["cutoff"])
        last_known_day = market["rows"][-1]["trade_date"]
        for path, batch, index in self.store.previous(directory, model, symbol, self.asset_type, last_known_day):
            item = batch["predictions"][index]
            actual = self.market_tool.actual(self.asset_type, symbol, path.stem, cutoff=cutoff)
            checked = with_actual(item, actual)
            if not checked["verification"]:
                continue
            if checked != item:
                batch["predictions"][index] = checked
                write_json_atomic(path, batch)
            self.logger.log("INFO", "previous_prediction_verified", model=model, symbol=symbol,
                            prediction_date=path.stem, **checked["verification"])
            return review_context(path.stem, checked)
        return None

    # 缓存本日同标的新闻，同日并发模型复用同一检索结果。
    def _news(self, market: dict) -> dict:
        symbol = market["symbol"]
        with self.news_lock:
            if symbol not in self.day_news:
                try:
                    self.day_news[symbol] = self.news_tool.run(symbol, market["name"], market["cutoff"])
                except (OSError, RuntimeError, TypeError, ValueError):
                    self.day_news[symbol] = {"status": "error"}
            return self.day_news[symbol]

    def _prompt(self, market: dict, features: dict, news: dict, previous: dict | None) -> str:
        last_row = market["rows"][-1]
        # The validation audit includes counts of excluded rows. Keep it out of model context.
        # 首轮直接提供目标、特征报告、新闻和已核验预测。原始日线由工具按需返回。
        return build_prompt({
            "target": {"symbol": market["symbol"], "name": market["name"], "asset_type": self.asset_type,
                       "prediction_date": market["prediction_date"], "prediction_cutoff": market["cutoff"],
                       "as_of_date": last_row["trade_date"], "reference_close": last_row["close"],
                       "history_days": len(market["rows"])},
            "latest_verified_prediction": previous, "feature_report": features,
            "news_context": {key: value for key, value in news.items() if key != "audit"},
        }, self.profile)

    def _forecast(self, model: dict, symbol: str, day: str, prepared: dict, directory: Path) -> dict:
        if "error" in prepared:
            return prepared
        market, features = prepared["market"], prepared["features"]
        rows = market["rows"]
        base = {"ts_code": symbol, "name": market["name"], "asset_type": self.asset_type,
                "as_of_date": rows[-1]["trade_date"], "data_quality": market["data_quality"],
                "feature_summary": {key: features[key] for key in
                                    ("schema_version", "coverage", "features", "signals", "input_sha256")},
                "run_id": self.run_id}
        try:
            previous = self._verify_previous(directory, model["name"], market)
            if not os.getenv(model["api_key_env"], "").strip():
                raise ModelCallError("missing_api_key", [])
            news = self._news(market)
            if news["status"] == "error":
                return {**base, "news_status": "error", "error": "news_search_failed"}
            prompt = self._prompt(market, features, news, previous)
            tools = AgentTools(symbol, rows)
            self.logger.log("INFO", "model_request_started", model=model["name"], prediction_date=day, symbol=symbol)
            prediction, report, attempts = call_prediction_tool(model, SYSTEM_PROMPT, prompt, tools, rows[-1]["close"],
                                                                 self.config.get("max_agent_steps", 6))
        except ModelCallError as exc:
            return {**base, "error": exc.category, "error_type": exc.category, "model_attempts": exc.attempts}
        # 模型提交后读取目标日实际行情，用于事后核验。
        actual = self.market_tool.actual(self.asset_type, symbol, day)
        return with_actual({
            **base, "prediction": prediction, "previous_verified_prediction": previous,
            "report": {**report, "markdown": report_markdown(symbol, day, report)},
            "model_attempts": attempts, "news_status": news["status"], "news_audit": news["audit"],
            "news_context": news["events"] or None, "prompt_sha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
        }, actual)
