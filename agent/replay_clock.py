"""Bound the trading agent's MCP calls to its account and opening session."""
import json
from contextvars import ContextVar
from dataclasses import dataclass
from urllib.parse import quote, unquote

from agent.account import parse_trade_date


@dataclass(frozen=True)
class OpeningSession:
    account: str
    day: str

    @classmethod
    def from_headers(cls, headers):
        account = unquote(headers.get("x-replay-account", ""))
        if not account:
            raise ValueError("Missing replay account")
        return cls(account, parse_trade_date(headers.get("x-replay-date")).isoformat())

    def check_date(self, date):
        requested = parse_trade_date(date).isoformat()
        if requested >= self.day:
            raise ValueError(f"Data unavailable at the {self.day} opening")
        return requested


opening_session = ContextVar("opening_session", default=None)
OPENING_DATA_TOOLS = {"get_price_local", "get_bak_basic", "get_trading_journal"}
OPENING_TOOL_META = {"opening_session": 1}


async def scope_trading_call(request, handler):
    from mcp.types import CallToolResult, TextContent

    session = opening_session.get()
    if session is None:
        error = "Missing opening session"
    elif request.name in OPENING_DATA_TOOLS:
        try:
            date = request.args.get("date")
            if request.name == "get_bak_basic":
                from agent.market_data import date_key
                day = date_key(request.args.get("trade_date"))
                date = f"{day[:4]}-{day[4:6]}-{day[6:]}"
            session.check_date(date)
        except ValueError as exc:
            error = str(exc)
        else:
            return await handler(request.override(headers={"x-replay-date": session.day,
                                                           "x-replay-account": quote(session.account, safe="")}))
    elif request.name in {"add", "multiply"}:
        return await handler(request)
    else:
        error = "Tool unavailable during opening replay"
    # A normal tool reply lets the agent correct its arguments within the same session.
    return CallToolResult(content=[TextContent(type="text", text=json.dumps({"error": error}))])
