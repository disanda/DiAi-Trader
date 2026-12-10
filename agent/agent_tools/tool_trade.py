import os
import sys
from typing import Any, Dict
from fastmcp import FastMCP
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from agent.matching_engine import buy as _buy, sell as _sell

mcp = FastMCP("TradeTools")


@mcp.tool()
def buy(symbol: str, amount: int, account_id: str, trade_date: str) -> Dict[str, Any]:
    """买入股票。amount 为股数，.SH/.SZ 须为 100 的倍数。使用当前账户及交易时间，工具按本地开盘价撮合并检查扣除期货保证金后的可用资金。成功返回持仓快照。"""
    return _buy(symbol, amount, account_id, trade_date)


@mcp.tool()
def sell(symbol: str, amount: int, account_id: str, trade_date: str) -> Dict[str, Any]:
    """卖出股票。amount 为股数，.SH/.SZ 须为 100 的倍数。使用当前账户及交易时间，工具检查持仓和 T+1 可卖股数，按本地开盘价成交并返回持仓快照。"""
    return _sell(symbol, amount, account_id, trade_date)


if __name__ == "__main__":
    port = int(os.getenv("TRADE_HTTP_PORT", "8001")) # lsof -i :8001，kill PID
    mcp.run(transport="streamable-http", port=port)
