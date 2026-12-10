"""Prediction tool adapter over the same instrument history used by trading."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from predict_v2.tool_layer.forecast import ForecastTarget
from agent.market_data import InstrumentHistory, SYMBOL_PATTERN


class MarketDataTool:
    name = "load_market_history"

    def __init__(self, project_root: Path, data_paths: dict[str, str]):
        self.project_root = project_root
        self.data_paths = data_paths
        self._targets = {}

    # 按资产类型确定本地行情目录，将单标的日线封装为 ForecastTarget。
    def target(self, asset_type: str, symbol: str) -> ForecastTarget:
        if asset_type not in self.data_paths:
            raise ValueError("unsupported_asset_type")
        key = asset_type, symbol
        if key not in self._targets:
            directory = self.project_root / self.data_paths[asset_type]
            self._targets[key] = ForecastTarget(asset_type, InstrumentHistory.read(directory, symbol))
        return self._targets[key]

    def trading_dates(self, asset_type: str, symbol: str) -> set[str]:
        return self.target(asset_type, symbol).history.trading_dates()

    # 预测输入通过目标对象按日期和截止时间截取历史数据。
    def run(self, asset_type: str, symbol: str, prediction_date: str,
            cutoff_text: str | None, history_days: int) -> dict:
        return self.target(asset_type, symbol).history_before(prediction_date, cutoff_text, history_days)

    # 按目标日读取可核验的真实行情，历史复盘可额外限制其可见时点。
    def actual(self, asset_type: str, symbol: str, prediction_date: str,
               cutoff: datetime | None = None) -> dict | None:
        return self.target(asset_type, symbol).actual(prediction_date, cutoff)
