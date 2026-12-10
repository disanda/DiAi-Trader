#!/usr/bin/env python3
"""Download Chinese futures contracts and daily bars from Tushare.

The output mirrors the existing stock and ETF layout:

    data/Afuture/stocks/<ts_code>.json
    data/Afuture/symbols/future.json
    data/Afuture/dates.json
    data/Afuture/latest.json
    data/Afuture/meta.json

Each contract file stores contract metadata plus ascending daily OHLC,
settlement, volume and open-interest records. Existing files are updated
incrementally unless ``--force`` is supplied.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

import pandas as pd
import tushare as ts
from dotenv import load_dotenv

load_dotenv()

ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("AFUTURE_DATA_DIR", ROOT / "Afuture"))
STOCKS_DIR = DATA_DIR / "stocks"
SYMBOLS_DIR = DATA_DIR / "symbols"
META_FILE = DATA_DIR / "meta.json"
DATES_FILE = DATA_DIR / "dates.json"
LATEST_FILE = DATA_DIR / "latest.json"

DEFAULT_START = "20250101"
DEFAULT_EXCHANGES = ("CFFEX", "SHFE", "DCE", "CZCE", "INE", "GFEX")
BASIC_FIELDS = (
    "ts_code,symbol,exchange,name,fut_code,multiplier,trade_unit,per_unit,"
    "quote_unit,quote_unit_desc,d_mode_desc,list_date,delist_date,d_month,"
    "last_ddate,trade_time_desc"
)
DAILY_FIELDS = (
    "ts_code,trade_date,pre_close,pre_settle,open,high,low,close,settle,"
    "change1,change2,vol,amount,oi,oi_chg,delv_settle"
)


def norm_date(value: Any) -> str:
    return str(value or "").strip().replace("-", "")[:8]


def clean_json(value: Any) -> Any:
    """Convert pandas/numpy scalars and non-finite values to JSON-safe data."""
    if isinstance(value, dict):
        return {str(key): clean_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean_json(item) for item in value]
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if hasattr(value, "item"):
        try:
            return clean_json(value.item())
        except (TypeError, ValueError):
            pass
    return value


def atomic_write_json(path: Path, payload: Any, *, indent: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(clean_json(payload), handle, ensure_ascii=False, indent=indent,
                      separators=None if indent else (",", ":"), allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def read_payload(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
        return payload if isinstance(payload, dict) else {}
    except (OSError, ValueError, json.JSONDecodeError):
        return {}


def retry_call(call: Callable[[], Any], *, label: str, retries: int) -> Any:
    last_error: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            return call()
        except Exception as exc:
            last_error = exc
            if attempt < retries:
                delay = min(2 ** (attempt - 1), 4)
                print(f"[WARN] {label} failed ({attempt}/{retries}): {exc}; retry in {delay}s", flush=True)
                time.sleep(delay)
    raise RuntimeError(f"{label} failed after {retries} attempts: {last_error}") from last_error


def overlaps(contract: dict[str, Any], start: str, end: str) -> bool:
    listed = norm_date(contract.get("list_date"))
    delisted = norm_date(contract.get("delist_date"))
    return (not listed or listed <= end) and (not delisted or delisted >= start)


def enrich_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Add the compact technical columns already used by local stock files."""
    if not records:
        return []
    frame = pd.DataFrame(records).sort_values("trade_date").drop_duplicates("trade_date", keep="last")
    close = pd.to_numeric(frame["close"], errors="coerce")
    returns = close.pct_change(fill_method=None)
    frame["mom_5"] = close.pct_change(5, fill_method=None)
    frame["mom_10"] = close.pct_change(10, fill_method=None)
    frame["mom_20"] = close.pct_change(20, fill_method=None)
    frame["volatility_10"] = returns.rolling(10).std()
    frame["volatility_20"] = returns.rolling(20).std()
    frame["ma5"] = close.rolling(5).mean()
    frame["ma10"] = close.rolling(10).mean()
    frame["ma20"] = close.rolling(20).mean()
    frame["ma20_dev"] = (close - frame["ma20"]) / frame["ma20"]
    volume = pd.to_numeric(frame.get("vol"), errors="coerce")
    frame["vol_ratio"] = volume.rolling(5).mean() / volume.rolling(20).mean()
    frame["amount_ma5"] = pd.to_numeric(frame.get("amount"), errors="coerce").rolling(5).mean()
    return clean_json(frame.where(pd.notna(frame), None).to_dict("records"))


def contract_spec(contract: dict[str, Any]) -> dict[str, Any]:
    """Keep exchange metadata needed later by the futures trading engine."""
    fields = (
        "ts_code", "symbol", "exchange", "name", "fut_code", "multiplier",
        "trade_unit", "per_unit", "quote_unit", "quote_unit_desc", "d_mode_desc",
        "list_date", "delist_date", "d_month", "last_ddate", "trade_time_desc",
    )
    return clean_json({field: contract.get(field) for field in fields})


def fetch_contracts(pro: Any, exchanges: list[str], retries: int) -> list[dict[str, Any]]:
    contracts: dict[str, dict[str, Any]] = {}
    for exchange in exchanges:
        frame = retry_call(
            lambda exchange=exchange: pro.fut_basic(
                exchange=exchange, fut_type="1", fields=BASIC_FIELDS
            ),
            label=f"fut_basic {exchange}", retries=retries,
        )
        if frame is None or frame.empty:
            continue
        for row in frame.to_dict("records"):
            code = str(row.get("ts_code") or "").strip().upper()
            if code:
                row["ts_code"] = code
                contracts[code] = clean_json(row)
    return [contracts[code] for code in sorted(contracts)]


def rebuild_indexes() -> dict[str, Any]:
    """Rebuild dates/latest/meta/symbol files from contract history files."""
    rows_by_date: dict[str, list[dict[str, Any]]] = {}
    symbols: list[str] = []
    names: dict[str, str] = {}
    specs: dict[str, dict[str, Any]] = {}
    exchanges: set[str] = set()

    for path in sorted(STOCKS_DIR.glob("*.json")):
        payload = read_payload(path)
        records = payload.get("records") or []
        if not records:
            continue
        code = str(payload.get("ts_code") or path.stem)
        name = str(payload.get("name") or code)
        spec = payload.get("contract") or {}
        symbols.append(code)
        names[code] = name
        specs[code] = spec
        if spec.get("exchange"):
            exchanges.add(str(spec["exchange"]))
        for record in records:
            day = norm_date(record.get("trade_date"))
            if day:
                rows_by_date.setdefault(day, []).append({**record, "ts_code": code, "name": name})

    symbols.sort()
    dates = sorted(rows_by_date)
    latest_rows = rows_by_date.get(dates[-1], []) if dates else []
    updated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    atomic_write_json(DATES_FILE, {"dates": dates, "updated_at": updated_at})
    atomic_write_json(LATEST_FILE, {
        "date": dates[-1] if dates else None,
        "asset_count": len(latest_rows),
        "data": latest_rows,
    })
    atomic_write_json(META_FILE, {
        "asset_type": "future",
        "contract_count": len(symbols),
        "symbols": symbols,
        "exchanges": sorted(exchanges),
        "start_date": dates[0] if dates else None,
        "end_date": dates[-1] if dates else None,
        "updated_at": updated_at,
        "name_map": names,
        "contract_specs": specs,
    }, indent=2)
    atomic_write_json(SYMBOLS_DIR / "future.json", [{
        "symbolname": "中国期货合约",
        "symbols": symbols,
    }], indent=2)
    return {"contracts": len(symbols), "dates": len(dates), "latest": dates[-1] if dates else None}


def main() -> None:
    parser = argparse.ArgumentParser(description="Download Chinese futures daily data from Tushare")
    parser.add_argument("--start", default=DEFAULT_START, help="Start date: YYYYMMDD or YYYY-MM-DD")
    parser.add_argument("--end", default=datetime.now().strftime("%Y%m%d"), help="End date")
    parser.add_argument("--token", default=os.getenv("TUSHARE_TOKEN"))
    parser.add_argument("--exchanges", nargs="+", default=list(DEFAULT_EXCHANGES))
    parser.add_argument("--symbols", nargs="*", help="Only update specified Tushare futures codes")
    parser.add_argument("--limit", type=int, default=0, help="Limit contracts for debugging")
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--force", action="store_true", help="Refetch the requested range")
    parser.add_argument("--rebuild-only", action="store_true", help="Only rebuild metadata from local files")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    STOCKS_DIR.mkdir(parents=True, exist_ok=True)
    SYMBOLS_DIR.mkdir(parents=True, exist_ok=True)
    if args.rebuild_only:
        print(rebuild_indexes())
        return
    if not args.token:
        raise SystemExit("TUSHARE_TOKEN is required")

    start, end = norm_date(args.start), norm_date(args.end)
    if len(start) != 8 or len(end) != 8 or start > end:
        raise SystemExit("Invalid date range; use YYYYMMDD or YYYY-MM-DD")
    exchanges = [str(item).strip().upper() for item in args.exchanges if str(item).strip()]
    selected = {str(item).strip().upper() for item in (args.symbols or []) if str(item).strip()}
    pro = ts.pro_api(args.token)
    contracts = fetch_contracts(pro, exchanges, max(1, args.retries))
    contracts = [item for item in contracts if overlaps(item, start, end)]
    if selected:
        found = {item["ts_code"] for item in contracts}
        contracts = [item for item in contracts if item["ts_code"] in selected]
        missing = selected - found
        if missing:
            print(f"[WARN] Contracts not found in fut_basic: {', '.join(sorted(missing))}")
    if args.limit > 0:
        contracts = contracts[:args.limit]
    if not contracts:
        raise RuntimeError("No futures contracts matched the requested filters")

    failures: list[tuple[str, str]] = []
    for index, contract in enumerate(contracts, start=1):
        code = contract["ts_code"]
        path = STOCKS_DIR / f"{code}.json"
        existing = {} if args.force else read_payload(path)
        old_records = existing.get("records") or []
        fetch_start = start
        if old_records and not args.force:
            last = max(norm_date(row.get("trade_date")) for row in old_records)
            fetch_start = (datetime.strptime(last, "%Y%m%d") + timedelta(days=1)).strftime("%Y%m%d")
        incoming: list[dict[str, Any]] = []
        if fetch_start <= end:
            try:
                frame = retry_call(
                    lambda code=code, fetch_start=fetch_start: pro.fut_daily(
                        ts_code=code, start_date=fetch_start, end_date=end, fields=DAILY_FIELDS
                    ),
                    label=f"fut_daily {code}", retries=max(1, args.retries),
                )
                if frame is not None and not frame.empty:
                    incoming = frame.to_dict("records")
            except Exception as exc:
                failures.append((code, str(exc)))
                print(f"[ERROR] {code}: {exc}; keeping existing data", flush=True)

        merged = {norm_date(row.get("trade_date")): row for row in old_records if norm_date(row.get("trade_date"))}
        merged.update({norm_date(row.get("trade_date")): clean_json(row) for row in incoming if norm_date(row.get("trade_date"))})
        records = enrich_records([merged[day] for day in sorted(merged)])
        if records:
            atomic_write_json(path, {
                "ts_code": code,
                "name": str(contract.get("name") or code),
                "asset_type": "future",
                "exchange": contract.get("exchange"),
                "start_date": records[0]["trade_date"],
                "end_date": records[-1]["trade_date"],
                "contract": contract_spec(contract),
                "records": records,
            })
        print(f"Futures progress: {index}/{len(contracts)} {code} (+{len(incoming)} rows)", flush=True)

    summary = rebuild_indexes()
    print(f"Futures update complete: {summary}")
    if failures:
        preview = ", ".join(code for code, _ in failures[:20])
        raise SystemExit(f"{len(failures)} contract updates failed: {preview}")


if __name__ == "__main__":
    main()
