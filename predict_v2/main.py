"""CLI entry point for local multi-model forecasting."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

from configs import PREDICTION, PREDICTION_PROMPT, load_settings
from predict_v2.feature_layer.validation import date_key, finite_number, parse_timestamp
from predict_v2.predict_layer.orchestrator import Orchestrator
from predict_v2.tool_layer.market_data_tool import SYMBOL_PATTERN, MarketDataTool
from predict_v2.tool_layer.news_api_pool import read_env
from predict_v2.tool_layer.result_store import DEFAULT_DATA_PATHS, model_id

ROOT = Path(__file__).resolve().parent.parent
MODES = ("dry_run", "validate", "predict")


# 将旧版配置字段映射到当前结构，让历史配置仍能进入同一预测流程。
def normalize_config(config: dict) -> dict:
    if not isinstance(config, dict):
        raise ValueError("configuration_must_be_an_object")
    clean = dict(config)
    clean.setdefault("history_days", config.get("lookback_days") or 120)
    clean.setdefault("compact_days", 20)
    clean.setdefault("prompt_profile", "balanced")
    clean.setdefault("concurrency", 2)
    clean.setdefault("max_agent_steps", 6)
    if isinstance(config.get("symbols"), list):
        clean["symbols"] = [symbol.strip().upper() if isinstance(symbol, str) else symbol
                            for symbol in config["symbols"]]
    paths = config.get("data_paths", {})
    news = config.get("news", {})
    if not isinstance(paths, dict) or not isinstance(news, dict):
        raise ValueError("data_paths_and_news_must_be_objects")
    clean["data_paths"] = {**DEFAULT_DATA_PATHS, **paths}
    clean["news"] = {"mode": "tavily_live" if config.get("use_news_search") is True else "disabled", **news}
    for key, default in (("max_results", 8), ("max_content_chars", 600)):
        if clean["news"].get(key) is None:
            clean["news"][key] = default
    legacy = config.get("model")
    models = config.get("models", [legacy] if isinstance(legacy, dict) else [])
    if not isinstance(models, list) or any(not isinstance(model, dict) for model in models):
        raise ValueError("models_must_be_an_array_of_objects")
    clean["models"] = []
    for model in models:
        normalized = dict(model)
        normalized["basemodel"] = model.get("basemodel") or model.get("request_model")
        normalized["openai_base_url"] = model.get("openai_base_url") or model.get("base_url")
        normalized.setdefault("api_format", "gpt")
        normalized.pop("request_model", None)
        normalized.pop("base_url", None)
        for field in ("name", "api_key_env", "basemodel", "openai_base_url", "api_format"):
            if isinstance(normalized.get(field), str):
                normalized[field] = normalized[field].strip()
        if normalized.get("temperature") in (None, ""):
            normalized["temperature"] = 0.1
        if normalized.get("timeout_seconds") in (None, ""):
            normalized["timeout_seconds"] = config.get("request_timeout_seconds") or 90
        normalized.setdefault("max_retries", 2)
        clean["models"].append(normalized)
    clean.pop("model", None)
    return clean


def select_models(config: dict, names: list[str] | None = None) -> list[dict]:
    models = [model for model in config["models"] if model.get("enabled", True)]
    if names:
        available = {model.get("name") for model in models if isinstance(model.get("name"), str)}
        missing = sorted(set(names) - available)
        if missing:
            raise ValueError("requested_models_are_missing_or_disabled:" + ",".join(missing))
        models = [model for model in models if model.get("name") in names]
    return models


# 在读取行情和发出模型请求前检查模式、参数范围及分析风格。
def validate_config(config: dict, prompts: dict, mode: str, models: list[dict]) -> None:
    if mode not in MODES:
        raise ValueError("mode_must_be_dry_run_validate_or_predict")
    asset_type = config.get("asset_type")
    if asset_type not in DEFAULT_DATA_PATHS:
        raise ValueError("invalid_asset_type")
    if not isinstance(config["data_paths"].get(asset_type), str) or not config["data_paths"][asset_type]:
        raise ValueError("missing_market_data_path")
    symbols = config.get("symbols")
    if not isinstance(symbols, list) or not symbols or any(
            not isinstance(symbol, str) or not SYMBOL_PATTERN.fullmatch(symbol) for symbol in symbols):
        raise ValueError("invalid_symbols")
    if len(symbols) != len(set(symbols)):
        raise ValueError("duplicate_symbols")
    for field, minimum, maximum in (("history_days", 60, 250), ("compact_days", 10, 20),
                                    ("concurrency", 1, 32), ("max_agent_steps", 1, 20)):
        if type(config[field]) is not int or not minimum <= config[field] <= maximum:
            raise ValueError(f"{field}_must_be_between_{minimum}_and_{maximum}")
    if config["prompt_profile"] not in prompts:
        raise ValueError("unknown_prompt_profile")
    cutoff = config.get("prediction_cutoff_datetime")
    if config.get("prediction_date"):
        date_key(config["prediction_date"])
        if cutoff:
            parse_timestamp(cutoff)
    else:
        if date_key(config.get("prediction_start_date")) > date_key(config.get("prediction_end_date")):
            raise ValueError("prediction_start_date_must_not_exceed_prediction_end_date")
        if cutoff:
            raise ValueError("prediction_cutoff_datetime_requires_a_single_date")
    if config["news"]["mode"] not in ("disabled", "tavily_live"):
        raise ValueError("invalid_news_mode")
    for key, low, high in (("max_results", 1, 20), ("max_content_chars", 0, 10000)):
        if type(config["news"][key]) is not int or not low <= config["news"][key] <= high:
            raise ValueError(f"news_{key}_must_be_between_{low}_and_{high}")
    if mode == "predict" and not models:
        raise ValueError("no_enabled_models")
    ids = set()
    for model in models:
        if model.get("api_format", "gpt") not in ("gpt", "claude"):
            raise ValueError("invalid_model_api_format")
        for field in ("name", "basemodel", "openai_base_url", "api_key_env"):
            if not isinstance(model.get(field), str) or not model[field]:
                raise ValueError(f"model_{field}_is_required")
        key = model_id(model["name"]).casefold()
        if key in ids:
            raise ValueError("duplicate_model_output_directory:" + key)
        ids.add(key)
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", model["api_key_env"]):
            raise ValueError(f"invalid_api_key_env:{model['name']}")
        endpoint = urlsplit(model["openai_base_url"])
        if (endpoint.scheme != "https" or not endpoint.hostname or endpoint.username is not None
                or endpoint.password is not None or endpoint.query or endpoint.fragment):
            raise ValueError(f"model_endpoint_must_be_https_without_credentials:{model['name']}")
        if finite_number(model["timeout_seconds"], "timeout_seconds") <= 0:
            raise ValueError(f"invalid_model_timeout:{model['name']}")
        finite_number(model["temperature"], "temperature")
        if type(model["max_retries"]) is not int or not 0 <= model["max_retries"] <= 8:
            raise ValueError(f"invalid_model_max_retries:{model['name']}")


# 单日任务可预测本地尚无结果的日期；区间任务使用各目标标的共有的本地交易日。
def resolve_prediction_dates(config: dict, market: MarketDataTool | None = None) -> list[str]:
    if config.get("prediction_date"):
        return [date_key(config["prediction_date"])]
    market = market or MarketDataTool(ROOT, config["data_paths"])
    start = date_key(config["prediction_start_date"])
    end = date_key(config["prediction_end_date"])
    sessions = [market.trading_dates(config["asset_type"], symbol) for symbol in config["symbols"]]
    dates = sorted(day for day in set.intersection(*sessions) if start <= day <= end)
    if not dates:
        raise ValueError("date_range_contains_no_common_trading_sessions")
    return dates


# 解析命令行和配置，构造本地行情工具，再按模式交给预测编排器。
def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="按交易日复盘、使用工具并由多模型提交 OHLC 预测")
    parser.add_argument("--config", type=Path, default=PREDICTION)
    date_group = parser.add_mutually_exclusive_group()
    date_group.add_argument("--date", "--predict-date", help="预测单个交易日")
    date_group.add_argument("--start", help="起始日期，需同时提供 --end")
    parser.add_argument("--end", help="结束日期，需同时提供 --start")
    parser.add_argument("--models", nargs="+", help="只运行指定的已启用模型")
    parser.add_argument("--symbols", nargs="+", help="覆盖配置的标的代码")
    parser.add_argument("--mode", choices=MODES, help="覆盖配置的运行模式")
    args = parser.parse_args(argv)
    if bool(args.start) != bool(args.end):
        parser.error("--start 和 --end 必须同时提供")
    try:
        data = load_settings(args.config)
        config = normalize_config(data)
        prompts = json.loads(PREDICTION_PROMPT.read_text(encoding="utf-8-sig"))
        if args.date:
            config["prediction_date"] = args.date
        if args.start:
            config.update(prediction_date="", prediction_start_date=args.start, prediction_end_date=args.end,
                          prediction_cutoff_datetime=None)
        if args.symbols:
            config["symbols"] = [symbol.strip().upper() for symbol in args.symbols]
        mode = args.mode or config.get("mode", "dry_run")
        models = select_models(config, args.models)
        validate_config(config, prompts, mode, models)
        if mode == "predict":
            for key, value in read_env(ROOT / ".env").items():
                os.environ.setdefault(key, value)
        market = MarketDataTool(ROOT, config["data_paths"])
        dates = resolve_prediction_dates(config, market)
        result = Orchestrator(ROOT, config, prompts[config["prompt_profile"]], market).run(mode, dates, models)
        if mode != "predict":
            print(json.dumps(result["results"], ensure_ascii=False, indent=2), flush=True)
        return int(bool(result["failures"]))
    except (OSError, TypeError, ValueError) as exc:
        print(f"predict_v2 初始化失败 · {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
