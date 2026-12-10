"""Terminal model tool for an ordered, pre-market basket."""
from typing import Literal

from langchain_core.tools import tool
from pydantic import BaseModel, Field, StrictInt

from agent.matching_engine import FuturesOrder, StockOrder


class OpeningOrder(BaseModel):
    symbol: str
    side: Literal["buy", "sell", "futures_buy", "futures_sell", "futures_close"]
    quantity: StrictInt = Field(gt=0)


def opening_order_tool(symbols):
    universe = set(symbols)

    @tool(return_direct=True, response_format="content_and_artifact")
    def submit_opening_orders(orders: list[OpeningOrder], rationale: str):
        """Submit the complete ordered pre-market basket and a brief rationale. Use [] to hold.
        Stock quantities are shares and futures quantities are contracts. Submit exactly once."""
        plan = []
        for item in orders:
            symbol = item.symbol.strip().upper()
            if symbol not in universe:
                return f"标的不在本轮交易池中：{symbol}", None
            if item.side in ("buy", "sell"):
                plan.append(StockOrder(symbol, item.quantity, item.side))
            else:
                side = {"futures_buy": "long", "futures_sell": "short", "futures_close": "close"}[item.side]
                plan.append(FuturesOrder(symbol, item.quantity, side))
        return rationale, tuple(plan)

    return submit_opening_orders
