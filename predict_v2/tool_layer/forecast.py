"""Historical inputs and observable outcomes for forecasting one instrument."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from predict_v2.feature_layer.validation import (
    date_key,
    default_cutoff,
    finite_number,
    parse_timestamp,
    session_close,
    validate_history,
)
from predict_v2.tool_layer.result_tool import candle_class, validate_ohlc

from predict_v2.tool_layer.result_store import item_asset_type, read_result, write_json_atomic
from agent.market_data import InstrumentHistory


@dataclass(frozen=True)
class ForecastTarget:
    asset_type: str
    history: InstrumentHistory

    # 截止时间取配置值与当前时刻的较早值，历史校验另行排除目标日及以后行情。
    def history_before(self, prediction_date: str, cutoff_text: str | None, history_days: int) -> dict[str, Any]:
        symbol = self.history.symbol
        cutoff = parse_timestamp(cutoff_text) if cutoff_text else default_cutoff(prediction_date)
        cutoff = min(cutoff, datetime.now(timezone.utc))
        rows, quality = validate_history(self.history.records, prediction_date, cutoff, history_days, symbol)
        last_row = self.history.bar(quality["coverage_end"]) or {}
        name = str(last_row.get("name") or self.history.name)
        return {"symbol": symbol, "name": name, "asset_type": self.asset_type, "prediction_date": date_key(prediction_date),
                "cutoff": cutoff.isoformat(), "rows": rows, "data_quality": quality}

    # 目标日收盘后才读取有效 OHLC，按昨收计算实际涨跌；历史复盘使用当轮截止时间判断可见性。
    def actual(self, prediction_date: str,
               cutoff: datetime | None = None) -> dict[str, Any] | None:
        day = date_key(prediction_date)
        available_at = cutoff if cutoff is not None else datetime.now(timezone.utc)
        if session_close(day) > available_at:
            return None
        row = self.history.bar(day)
        if row is None:
            return None
        try:
            prices = validate_ohlc(row)
            reference = row.get("pre_close")
            if reference is None:
                previous = self.history.previous_bar(day)
                reference = (previous or {}).get("close")
            if reference is None:
                change = finite_number(row.get("pct_chg"), "pct_chg")
            else:
                reference = finite_number(reference, "pre_close")
                if reference <= 0:
                    return None
                change = finite_number(100 * ((prices["close"] - reference) / reference), "pct_chg")
        except ValueError:
            return None
        direction = "up" if change > 0 else "down" if change < 0 else "flat"
        return {"trade_date": day, **prices, "pct_chg": change, "direction": direction,
                "candle_class": candle_class(change)}


class ForecastBatch:
    """One model/day JSON file. Its caller holds the model directory lock."""

    def __init__(self, path: Path, header: dict, asset_type: str):
        self.path = path
        self.data = read_result(path) if path.exists() else header
        for field in ("agent_name", "prediction_date"):
            if self.data.get(field, header[field]) != header[field]:
                raise ValueError("prediction_file_identity_mismatch")
        self.rows = self.data["predictions"]
        self.indices = {row["ts_code"]: index for index, row in enumerate(self.rows)
                        if row.get("ts_code") and item_asset_type(row, self.data) == asset_type}

    # 已有有效预测即视为完成，实际行情缺失仍可在后续复盘阶段补写。
    def completed(self, symbol: str) -> bool:
        index = self.indices.get(symbol)
        return index is not None and bool(self.rows[index].get("prediction")) and not self.rows[index].get("error")

    # 在同模型同日的批次中按资产类型和标的定位，追加或覆盖后统一落盘。
    def save(self, symbol: str, item: dict) -> None:
        index = self.indices.get(symbol)
        if index is None:
            self.indices[symbol] = len(self.rows)
            self.rows.append(item)
        else:
            self.rows[index] = item
        self.data["updated_at"] = datetime.now(timezone.utc).isoformat()
        write_json_atomic(self.path, self.data)
