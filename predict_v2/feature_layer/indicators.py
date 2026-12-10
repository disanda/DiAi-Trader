"""Technical indicators computed from a chronological window of daily bars."""

from __future__ import annotations

from statistics import fmean, pstdev
from typing import Any

INDICATORS = ("sma", "ema", "rsi", "macd", "boll", "atr", "kdj")


def _ema(values: list[float], alpha: float) -> list[float]:
    result = [values[0]]
    for value in values[1:]:
        result.append(alpha * value + (1 - alpha) * result[-1])
    return result


# 用首个完整窗口的均值初始化，再按 Wilder 公式递推，暖机区间保留缺失值。
def _wilder(values: list[float], period: int) -> list[float | None]:
    if len(values) < period:
        return [None] * len(values)
    result: list[float | None] = [None] * (period - 1)
    average = fmean(values[:period])
    result.append(average)
    for value in values[period:]:
        average = ((period - 1) * average + value) / period
        result.append(average)
    return result


def _sma(closes: list[float]) -> list[float | None]:
    return [None if i < 19 else fmean(closes[i - 19:i + 1]) for i in range(len(closes))]


def _boll(closes: list[float]) -> list[dict | None]:
    values = [None] * min(19, len(closes))
    for i in range(19, len(closes)):
        window = closes[i - 19:i + 1]
        middle, spread = fmean(window), 2 * pstdev(window)
        values.append({"middle": middle, "upper": middle + spread, "lower": middle - spread})
    return values


def _rsi(closes: list[float]) -> list[float | None]:
    changes = [current - previous for previous, current in zip(closes, closes[1:])]
    gains = _wilder([max(0, change) for change in changes], 14)
    losses = _wilder([max(0, -change) for change in changes], 14)
    result = [None]
    for gain, loss in zip(gains, losses):
        if gain is None or loss is None:
            result.append(None)
        elif gain == loss == 0:
            result.append(50.0)
        else:
            result.append(100 * gain / (gain + loss))
    return result


# 快慢 EMA 的差为 DIF，DIF 的 EMA 为信号线。
def _macd(closes: list[float]) -> list[dict]:
    dif = [fast - slow for fast, slow in zip(_ema(closes, 2 / 13), _ema(closes, 2 / 27))]
    return [{"dif": value, "dea": signal, "histogram": 2 * (value - signal)}
            for value, signal in zip(dif, _ema(dif, 2 / 10))]


# 真实波幅同时考虑日内高低差和相对前收的跳空，再用 Wilder 方法平滑。
def _atr(rows: list[dict[str, Any]]) -> list[float | None]:
    previous_close = rows[0]["close"]
    ranges = []
    for row in rows[1:]:
        high, low = row["high"], row["low"]
        ranges.append(max(high - low, abs(high - previous_close), abs(low - previous_close)))
        previous_close = row["close"]
    return [None, *_wilder(ranges, 14)]


def _kdj(rows: list[dict[str, Any]]) -> list[dict | None]:
    values = [None] * min(8, len(rows))
    k = d = 50.0
    for i in range(8, len(rows)):
        window = rows[i - 8:i + 1]
        high = max(row["high"] for row in window)
        low = min(row["low"] for row in window)
        rsv = 100 * (rows[i]["close"] - low) / (high - low) if high > low else 50.0
        k = (2 * k + rsv) / 3
        d = (2 * d + k) / 3
        values.append({"k": k, "d": d, "j": 3 * k - 2 * d})
    return values


# 在工具选定的历史输入窗口上计算所选指标，并按原交易日期对齐输出。
def calculate_indicators(rows: list[dict[str, Any]], indicators: list[str]) -> list[dict[str, Any]]:
    closes = [row["close"] for row in rows]
    calculators = {
        "sma": lambda: _sma(closes),
        "ema": lambda: _ema(closes, 2 / 21),
        "rsi": lambda: _rsi(closes),
        "macd": lambda: _macd(closes),
        "boll": lambda: _boll(closes),
        "atr": lambda: _atr(rows),
        "kdj": lambda: _kdj(rows),
    }
    columns = {name: calculators[name]() for name in indicators}
    return [{"trade_date": row["trade_date"], **{name: values[i] for name, values in columns.items()}}
            for i, row in enumerate(rows)]
