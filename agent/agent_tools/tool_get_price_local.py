import json
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional

from dotenv import load_dotenv
from fastmcp import FastMCP
from fastmcp.server.dependencies import get_http_headers

load_dotenv()
mcp = FastMCP("LocalPrices")

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from agent.general_tools import get_config_value
from agent.market_data import get_record, find_symbol_file
from agent.account import TradingAccount
from agent.replay_clock import OPENING_TOOL_META, OpeningSession

#model_data_path = get_config_value("MODEL_DATA_PATH", "./data/agent_data_astock/sse_50_day") 
#merged_file_path = get_config_value("Ashare_DATA_PATH", "./data/agent_data_astock/sse_50_day/merged.jsonl")

def _validate_date_daily(date_str: str) -> None:
    try:
        datetime.strptime(date_str, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError("date must be in YYYY-MM-DD format") from exc

@mcp.tool(meta=OPENING_TOOL_META)
def get_trading_journal(date: str) -> Dict[str, Any]:
    """Read this account's completed trading journal from an earlier session."""
    try:
        session = OpeningSession.from_headers(get_http_headers())
        session.check_date(date)
        directory = TradingAccount(session.account).directory / "daily_journals"
        path = directory / f"journal_{date.replace('-', '')}.md"
        return {"date": date, "journal_content": path.read_text(encoding="utf-8")}
    except (OSError, ValueError) as exc:
        return {"error": str(exc), "date": date}


@mcp.tool(meta=OPENING_TOOL_META)
def get_price_local(symbol: str, date: str) -> Dict[str, Any]:
    """Read completed daily bars strictly before the replay date."""
    try:
        session = OpeningSession.from_headers(get_http_headers())
        session.check_date(date)
    except ValueError as exc:
        return {"error": str(exc), "symbol": symbol, "date": date}
    return get_price_local_daily(symbol, date)


def get_price_local_daily(symbol: str, date: str, *, open_only: bool = False) -> Dict[str, Any]:
    """Read a canonical or legacy daily record and project only the permitted fields."""
    result = {"symbol": symbol, "date": date}
    try:
        _validate_date_daily(date)
    except (TypeError, ValueError) as exc:
        return {**result, "error": str(exc)}

    row = get_record(symbol, date)
    if row is None and find_symbol_file(symbol) is None:
        legacy = Path(get_config_value("Ashare_DATA_PATH", "./data/Astocks"))
        if legacy.is_file():
            with legacy.open(encoding="utf-8") as stream:
                for line in stream:
                    if not line.strip():
                        continue
                    doc = json.loads(line)
                    if doc.get("Meta Data", {}).get("2. Symbol") == symbol:
                        bar = doc.get("Time Series (Daily)", {}).get(date)
                        if bar is not None:
                            row = {"open": bar.get("1. buy price"), "high": bar.get("2. high"),
                                   "low": bar.get("3. low"), "close": bar.get("4. sell price"),
                                   "vol": bar.get("5. volume")}
                        break
    if row is None:
        return {**result, "error": "No bar available for the requested date"}
    if open_only:
        if row.get("open") is None:
            return {**result, "error": "No opening price available"}
        return {**result, "ohlcv": {"open": row["open"]}}
    return {**result, "ohlcv": {"open": row.get("open"), "high": row.get("high"),
                                "low": row.get("low"), "close": row.get("close"),
                                "volume": row.get("vol", row.get("volume"))}}


def get_price_local_function(symbol: str, date: str, filename: str = "merged.jsonl") -> Dict[str, Any]:
    """
    Read OHLCV data for specified stock and date from local JSONL data.

    Args:
        symbol: Stock symbol, e.g. 'IBM' or '600243.SHH'.
        date: Date in 'YYYY-MM-DD' format.
        filename: Data filename, defaults to 'merged.jsonl' (located in data/ under project root).

    Returns:
        Dictionary containing symbol, date and ohlcv data.
    """
    try:
        _validate_date_daily(date)
    except ValueError as e:
        return {"error": str(e), "symbol": symbol, "date": date}

    data_path = get_config_value("Ashare_DATA_PATH", "./data/agent_data_astock/sse_50_day/merged.jsonl")
    data_path = Path(data_path)
    if not data_path.exists():
        return {"error": f"Data file not found: {data_path}", "symbol": symbol, "date": date}

    with data_path.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            doc = json.loads(line)
            meta = doc.get("Meta Data", {})
            if meta.get("2. Symbol") != symbol:
                continue
            series = doc.get("Time Series (Daily)", {})
            day = series.get(date)
            if day is None:
                sample_dates = sorted(series.keys(), reverse=True)[:5]
                return {
                    "error": f"Data not found for date {date}. Please verify the date exists in data. Sample available dates: {sample_dates}",
                    "symbol": symbol,
                    "date": date,
                }
            return {
                "symbol": symbol,
                "date": date,
                "ohlcv": {
                    "buy price": day.get("1. buy price"),
                    "high": day.get("2. high"),
                    "low": day.get("3. low"),
                    "sell price": day.get("4. sell price"),
                    "volume": day.get("5. volume"),
                },
            }

    return {"error": f"No records found for stock {symbol} in local data", "symbol": symbol, "date": date}

if __name__ == "__main__":
    port = int(os.getenv("GETPRICE_HTTP_PORT", "8002"))
    mcp.run(transport="streamable-http", port=port)
