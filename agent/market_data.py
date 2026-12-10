"""Read the canonical per-symbol market data used by trading and prediction."""
from __future__ import annotations

import json
import math
import re
from bisect import bisect_left
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Iterator

PROJECT_ROOT = Path(__file__).resolve().parents[1]
MARKET_ROOTS = {
    "cn": (PROJECT_ROOT / "data" / "Astocks", PROJECT_ROOT / "data" / "ETFs"),
    "us": (PROJECT_ROOT / "data" / "USstocks",),
    "future": (PROJECT_ROOT / "data" / "Afuture",),
}


def roots_for_market(market: str = "cn") -> tuple[Path, ...]:
    key = str(market or "cn").lower()
    if key in {"us", "usstocks"}:
        return MARKET_ROOTS["us"]
    return MARKET_ROOTS.get(key, MARKET_ROOTS["cn"])


def find_symbol_file(symbol: str, market: str = "cn") -> Path | None:
    code = str(symbol).strip().upper()
    if not SYMBOL_PATTERN.fullmatch(code):
        return None
    for root in roots_for_market(market):
        for source in ("stocks", "indices"):
            candidate = root / source / f"{code}.json"
            if candidate.is_file():
                return candidate
    # Agents may trade a mixed universe even when their market config is stale.
    for roots in MARKET_ROOTS.values():
        for root in roots:
            for source in ("stocks", "indices"):
                candidate = root / source / f"{code}.json"
                if candidate.is_file():
                    return candidate
    return None


def load_symbol(symbol: str, market: str = "cn") -> dict | None:
    path = find_symbol_file(symbol, market)
    if not path:
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else None
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def normalize_date(value: object) -> str:
    return str(value or "").strip().replace("-", "")[:8]


@lru_cache(maxsize=128)
def _read_history(path: Path, modified_ns: int, size: int) -> InstrumentHistory:
    return InstrumentHistory.read(path.parent, path.stem)


def instrument_history(symbol: str, market: str = "cn") -> InstrumentHistory | None:
    path = find_symbol_file(symbol, market)
    if path:
        try:
            stat = path.stat()
            return _read_history(path, stat.st_mtime_ns, stat.st_size)
        except (OSError, ValueError):
            pass
    return None


def get_record(symbol: str, date: str, market: str = "cn") -> dict | None:
    history = instrument_history(symbol, market)
    return history.bar(normalize_date(date)) if history else None


def available_dates(market: str = "cn") -> list[str]:
    dates: set[str] = set()
    for root in roots_for_market(market):
        index = root / "dates.json"
        try:
            payload = json.loads(index.read_text(encoding="utf-8"))
            dates.update(normalize_date(value) for value in payload.get("dates", []) if normalize_date(value))
            continue
        except (OSError, ValueError, json.JSONDecodeError):
            pass
        for _, payload in iter_symbols(market, roots=(root,)):
            dates.update(normalize_date(row.get("trade_date") or row.get("date")) for row in payload.get("records") or [])
    return [f"{value[:4]}-{value[4:6]}-{value[6:8]}" for value in sorted(dates) if len(value) == 8]


def iter_symbols(market: str = "cn", roots: tuple[Path, ...] | None = None) -> Iterator[tuple[str, dict]]:
    seen: set[str] = set()
    for root in roots or roots_for_market(market):
        for source in ("stocks", "indices"):
            for path in sorted((root / source).glob("*.json")):
                if path.stem in seen:
                    continue
                try:
                    payload = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError, json.JSONDecodeError):
                    continue
                if isinstance(payload, dict):
                    seen.add(path.stem)
                    yield path.stem, payload


def name_mapping(market: str = "cn") -> dict[str, str]:
    result: dict[str, str] = {}
    for symbol, payload in iter_symbols(market):
        records = payload.get("records") or []
        name = payload.get("name") or (records[-1].get("name") if records else None)
        if name:
            result[symbol] = str(name)
    return result


def future_contract_specs() -> dict[str, dict]:
    """Load futures contract metadata from Afuture/meta.json."""
    meta = PROJECT_ROOT / "data" / "Afuture" / "meta.json"
    try:
        payload = json.loads(meta.read_text(encoding="utf-8-sig"))
        return {str(code).upper(): spec for code, spec in (payload.get("contract_specs") or {}).items() if isinstance(spec, dict)}
    except (OSError, ValueError, json.JSONDecodeError):
        return {}


def future_contract(symbol: str) -> dict | None:
    """Return the per-contract metadata for one futures code, if known."""
    code = str(symbol or "").strip().upper()
    payload = load_symbol(code, market="future")
    if not payload:
        return future_contract_specs().get(code)
    spec = payload.get("contract") or {}
    return spec if isinstance(spec, dict) and spec else future_contract_specs().get(code)


def is_future_symbol(symbol: str) -> bool:
    """True for Tushare futures contract codes such as IC2611.CFX."""
    return bool(future_contract(symbol))


SYMBOL_PATTERN = re.compile(r"[A-Z0-9][A-Z0-9._-]{0,31}", re.ASCII)


def date_key(value: object) -> str:
    text = str(value)
    fmt = "%Y-%m-%d" if "-" in text else "%Y%m%d"
    parsed = datetime.strptime(text, fmt)
    if parsed.strftime(fmt) != text:
        raise ValueError("invalid_date_format")
    return parsed.strftime("%Y%m%d")


class InstrumentHistory:
    """Keep raw records for audits and a unique session index for price lookup."""

    def __init__(self, symbol: str, payload: dict):
        if not isinstance(payload, dict) or not isinstance(payload.get("records"), list):
            raise ValueError("invalid_market_data_file")
        self.symbol = symbol
        self.name = payload.get("name") or symbol
        self.records = payload["records"]
        self.contract = payload.get("contract") or {}
        self._sessions = {}
        for row in self.records:
            try:
                day = date_key(row.get("trade_date") or row.get("date"))
            except (AttributeError, TypeError, ValueError):
                continue
            self._sessions[day] = None if day in self._sessions else row
        self.dates = sorted(self._sessions)

    @classmethod
    def read(cls, directory: Path, symbol: str) -> InstrumentHistory:
        if not SYMBOL_PATTERN.fullmatch(symbol):
            raise ValueError("invalid_symbol")
        path = (directory / f"{symbol}.json").resolve()
        if path.parent != directory.resolve() or not path.is_file():
            raise FileNotFoundError(f"market_data_not_found:{symbol}")
        return cls(symbol, json.loads(path.read_text(encoding="utf-8-sig")))

    def bar(self, day: str) -> dict | None:
        row = self._sessions.get(day)
        if row is not None and row.get("ts_code", self.symbol) == self.symbol:
            return row
        return None

    def previous_bar(self, day: str) -> dict | None:
        index = bisect_left(self.dates, day)
        return self.bar(self.dates[index - 1]) if index else None

    def trading_dates(self) -> set[str]:
        return {day for day in self.dates if self.bar(day) is not None}


def contract_multiplier(spec: dict) -> float:
    multiplier = spec.get("multiplier")
    if multiplier is None and spec.get("trade_unit") and (spec.get("quote_unit") or "").endswith("/" + spec["trade_unit"]):
        multiplier = spec.get("per_unit")
    if multiplier is None or not math.isfinite(float(multiplier)) or float(multiplier) <= 0:
        raise ValueError("Missing or invalid contract multiplier")
    return float(multiplier)
