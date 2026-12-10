"""Validate a submitted prediction and render its structured review."""

from __future__ import annotations

from typing import Any

from predict_v2.feature_layer.validation import finite_number
from predict_v2.tool_layer.agent_tools import tool_schema

TOOL_NAME = "submit_prediction"
OHLC = ("open", "high", "low", "close")
REPORT_FIELDS = {
    "reflection": "Review the previous forecast against its actual outcome, when available.",
    "situation": "Describe the market situation supported by the available evidence.",
    "thinking": "Summarize the evidence, uncertainty and counter-signals behind the forecast.",
    "direction_note": "Summarize the next-session direction in one sentence.",
}


def prediction_tool_schema() -> dict[str, Any]:
    price = {"type": "number", "exclusiveMinimum": 0}
    properties = {
        "prediction": {"type": "string", "enum": ["UP", "DOWN"]},
        "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        **{field: price for field in OHLC},
        **{field: {"type": "string", "description": description}
           for field, description in REPORT_FIELDS.items()},
        "viewpoints": {"type": "array", "items": {"type": "string"}, "minItems": 5, "maxItems": 5},
    }
    return tool_schema(TOOL_NAME, "Submit the final OHLC forecast and report.", properties, list(properties))


def validate_ohlc(value: dict[str, Any]) -> dict[str, float]:
    prices = {field: finite_number(value.get(field), field) for field in OHLC}
    opening, high, low, closing = (prices[field] for field in OHLC)
    if not 0 < low <= min(opening, closing) <= max(opening, closing) <= high:
        raise ValueError("invalid_ohlc_relationship")
    return prices


def candle_class(change: float) -> str:
    if change <= -1:
        return "strong_down"
    if change < 0:
        return "down"
    if change == 0:
        return "flat"
    return "up" if change < 1 else "strong_up"


def _text(value: Any, field: str, maximum: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"invalid_{field}")
    return value.strip()


# 核对提交参数集合、价格关系、方向、置信度和报告字段，再转换成落盘结构。
def validate_submission(value: Any, reference_close: float) -> tuple[dict, dict]:
    required = prediction_tool_schema()["function"]["parameters"]["required"]
    if not isinstance(value, dict) or set(value) != set(required):
        raise ValueError("prediction_fields_mismatch")
    direction = value["prediction"]
    if direction not in ("UP", "DOWN"):
        raise ValueError("prediction_must_be_UP_or_DOWN")
    confidence = finite_number(value["confidence"], "confidence")
    if not 0 <= confidence <= 1:
        raise ValueError("confidence_must_be_between_0_and_1")
    prices = validate_ohlc(value)
    reference_close = finite_number(reference_close, "reference_close")
    if reference_close <= 0:
        raise ValueError("invalid_reference_close")
    closing = prices["close"]
    # 预测方向以预测收盘与参考收盘的比较为准，协议只接受上涨或下跌。
    if closing == reference_close or (closing > reference_close) != (direction == "UP"):
        raise ValueError("prediction_must_match_close_vs_reference_close")
    change = finite_number(100 * ((closing - reference_close) / reference_close), "expected_pct_change")
    report = {field: _text(value[field], field, 8000) for field in REPORT_FIELDS}
    viewpoints = value["viewpoints"]
    if not isinstance(viewpoints, list) or len(viewpoints) != 5:
        raise ValueError("viewpoints_must_contain_five_strings")
    report["viewpoints"] = [_text(item, "viewpoint", 1000) for item in viewpoints]
    prediction = {
        **prices, "direction": direction.lower(), "candle_class": candle_class(change),
        "confidence": confidence * 100, "confidence_probability": confidence,
        "expected_pct_change": change, "reference_close": reference_close,
        "rationale": report["thinking"], "market_analysis": report["situation"],
    }
    return prediction, report


def report_markdown(symbol: str, day: str, report: dict[str, Any]) -> str:
    sections = {
        "上一轮复盘": report["reflection"],
        "市场形势": report["situation"],
        "预测依据": report["thinking"],
        "五条观点": "\n".join(f"- {point}" for point in report["viewpoints"]),
        "方向判断": report["direction_note"],
    }
    return f"# {symbol} · {day}\n\n" + "\n\n".join(f"## {title}\n\n{body}" for title, body in sections.items()) + "\n"
