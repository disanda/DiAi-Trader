import os
import sys
from pathlib import Path
from typing import Any, Dict

from fastmcp import FastMCP

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from agent.matching_engine import futures_buy as _futures_buy, futures_sell as _futures_sell, futures_close as _futures_close

mcp = FastMCP("FuturesTools")


@mcp.tool()
def futures_buy(symbol: str, quantity: int, account_id: str, trade_date: str) -> Dict[str, Any]:
    """买入开多（或对已有多仓加仓）。quantity 为正整数手数。工具按本地开盘价撮合，冻结保证金并扣手续费。"""
    return _futures_buy(symbol, quantity, account_id, trade_date)


@mcp.tool()
def futures_sell(symbol: str, quantity: int, account_id: str, trade_date: str) -> Dict[str, Any]:
    """卖出开空（或对已有空仓加仓）。quantity 为正整数手数。工具按本地开盘价撮合，冻结保证金并扣手续费。"""
    return _futures_sell(symbol, quantity, account_id, trade_date)


@mcp.tool()
def futures_close(symbol: str, quantity: int, account_id: str, trade_date: str) -> Dict[str, Any]:
    """平仓。根据当前持仓方向自动平多或平空，quantity 为正整数且不得超过持仓手数。工具计算盈亏、手续费和释放的保证金。"""
    return _futures_close(symbol, quantity, account_id, trade_date)


if __name__ == "__main__":
    port = int(os.getenv("FUTURES_HTTP_PORT", "8004"))
    mcp.run(transport="streamable-http", port=port)
