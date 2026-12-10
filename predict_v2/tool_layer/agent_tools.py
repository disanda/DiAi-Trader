"""Read-only tools for one prediction's pre-validated history window."""

from __future__ import annotations

import ast
import math
import operator
from typing import Any

from predict_v2.feature_layer.indicators import INDICATORS, calculate_indicators
from predict_v2.feature_layer.validation import finite_number


def tool_schema(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "additionalProperties": False,
                       "properties": properties, "required": required},
    }}


def _integer(value: Any, field: str, maximum: int) -> int:
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError(f"{field}_must_be_between_1_and_{maximum}")
    return value


class AgentTools:
    def __init__(self, symbol: str, rows: list[dict[str, Any]]):
        self.symbol = symbol
        # 工具绑定当前标的和已校验的历史窗口，模型只选择返回条数或指标。
        self.rows = rows
        limit = {"type": "integer", "minimum": 1, "maximum": len(rows)}
        self.schemas = [
            tool_schema("get_daily_bars", "Read recent daily OHLCV for the bound symbol and cutoff.",
                        {"limit": limit}, []),
            tool_schema("calculate_ta_indicators",
                        "Calculate SMA/EMA(20), RSI/ATR(14), MACD(12,26,9), BOLL(20,2), or KDJ(9,3,3).",
                        {"indicators": {"type": "array", "minItems": 1, "maxItems": len(INDICATORS),
                                        "items": {"type": "string", "enum": list(INDICATORS)}},
                         "limit": limit, "output_size": {**limit, "maximum": min(40, len(rows))}},
                        ["indicators"]),
            tool_schema("math_calculate",
                        "Evaluate numeric arithmetic and sqrt, log, log10, exp, min, max, abs, round.",
                        {"expression": {"type": "string", "maxLength": 200}}, ["expression"]),
        ]
        self.handlers = {"get_daily_bars": self.get_daily_bars,
                         "calculate_ta_indicators": self.calculate_ta,
                         "math_calculate": math_calculate}

    # 模型只指定返回条数；缺省取最近 20 根，最大范围由当前绑定窗口决定。
    def get_daily_bars(self, limit: int | None = None) -> dict:
        size = min(20, len(self.rows)) if limit is None else _integer(limit, "limit", len(self.rows))
        return {"symbol": self.symbol, "rows": self.rows[-size:]}

    # 先在选定输入长度上计算指标，再截取输出尾部；缺省使用完整输入并最多返回 5 行。
    def calculate_ta(self, indicators: list[str], limit: int | None = None,
                     output_size: int | None = None) -> dict:
        if not isinstance(indicators, list) or not 1 <= len(indicators) <= len(INDICATORS):
            raise ValueError("invalid_indicators")
        names = [item.lower() if isinstance(item, str) else "" for item in indicators]
        if any(name not in INDICATORS for name in names) or len(names) != len(set(names)):
            raise ValueError("invalid_indicators")
        size = len(self.rows) if limit is None else _integer(limit, "limit", len(self.rows))
        maximum = min(40, size)
        output = min(5, maximum) if output_size is None else _integer(output_size, "output_size", maximum)
        return {"symbol": self.symbol, "input_size": size,
                "rows": calculate_indicators(self.rows[-size:], names)[-output:]}


_BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
           ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
           ast.Pow: operator.pow}
_UNARY = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _round(value: float, digits: float = 0.0) -> float:
    if not -20 <= digits <= 20 or not digits.is_integer():
        raise ValueError("round_digits_out_of_range")
    return round(value, int(digits))


_FUNCTIONS = {"abs": abs, "round": _round, "min": min, "max": max, "sqrt": math.sqrt,
              "log": math.log, "log10": math.log10, "exp": math.exp}


# 通过语法树解析数字表达式，只计算受支持的运算符和函数。
def math_calculate(expression: str) -> dict[str, float]:
    if not isinstance(expression, str) or not 1 <= len(expression) <= 200:
        raise ValueError("invalid_expression_length")
    try:
        tree = ast.parse(expression.strip(), mode="eval")
        return {"result": _evaluate(tree.body)}
    except (SyntaxError, ArithmeticError, TypeError) as exc:
        raise ValueError("invalid_arithmetic") from exc


def _evaluate(node: ast.AST) -> float:
    if isinstance(node, ast.Constant):
        return finite_number(node.value, "operand")
    if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY:
        return _UNARY[type(node.op)](_evaluate(node.operand))
    if isinstance(node, ast.BinOp) and type(node.op) in _BINARY:
        left, right = _evaluate(node.left), _evaluate(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 20:
            raise ValueError("exponent_out_of_range")
        return finite_number(_BINARY[type(node.op)](left, right), "result")
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
            and node.func.id in _FUNCTIONS and not node.keywords):
        result = _FUNCTIONS[node.func.id](*(_evaluate(arg) for arg in node.args))
        return finite_number(result, "result")
    raise ValueError("unsupported_expression")
