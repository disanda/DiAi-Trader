"""The shared stock/futures account and its append-only position ledger."""
from __future__ import annotations

import json
import os
import shutil
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date as calendar_date
from pathlib import Path

from agent.general_tools import get_session_config_value, write_session_config_value

if os.name == "nt":
    import msvcrt
else:
    import fcntl

MARGIN_KEY = "$margin"
REALIZED_KEY = "$realized"


def parse_trade_date(value: str) -> calendar_date:
    try:
        day = calendar_date.fromisoformat(value)
        if day.isoformat() == value:
            return day
    except (TypeError, ValueError):
        pass
    raise ValueError("trade_date must be a daily date in YYYY-MM-DD format")


@dataclass
class AccountSnapshot:
    positions: dict
    action_id: int
    bought_today: dict[str, int]
    last_action_day: str | None = None

    @property
    def cash(self) -> float:
        return float(self.positions.get("CASH", 0))

    @property
    def margin(self) -> float:
        return float(self.positions.get(MARGIN_KEY, 0))

    @property
    def available(self) -> float:
        return self.cash - self.margin


class TradingAccount:
    def __init__(self, account_id: str, directory: Path | None = None):
        if not account_id or not account_id.strip():
            raise ValueError("account_id is required")
        self.account_id = account_id.strip()
        account_path = Path(self.account_id)
        if account_path.anchor or ".." in account_path.parts or self.account_id == ".":
            raise ValueError("invalid account_id")
        root = get_session_config_value(self.account_id, "MODEL_DATA_PATH", "./data/agent_data_astock/sse_50_day")
        self.directory = directory if directory is not None else Path(root) / self.account_id
        self.ledger = self.directory / "position" / "position.jsonl"

    @contextmanager
    def locked(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        with (self.directory / ".position.lock").open("a+b") as handle:
            if os.name == "nt":
                # Windows permits locking a byte beyond EOF. Reading it before
                # acquisition races with another process already holding the lock.
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                if os.name == "nt":
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def snapshot(self, date: str, *, for_order: bool = False) -> AccountSnapshot:
        requested = parse_trade_date(date)
        latest = None
        snapshot = AccountSnapshot({}, -1, {})
        if not self.ledger.exists():
            return snapshot
        with self.ledger.open(encoding="utf-8") as handle:
            for line in handle:
                try:
                    record = json.loads(line)
                    moment = parse_trade_date(record["date"][:10])
                    action_id, positions = record["id"], record["positions"]
                    if not isinstance(action_id, int) or not isinstance(positions, dict) or not positions:
                        continue
                except (ValueError, KeyError, TypeError):
                    continue
                if for_order and record["date"] != moment.isoformat():
                    raise ValueError("Daily orders require an account with daily ledger records")
                if moment > requested:
                    if for_order:
                        raise ValueError("trade_date precedes a later account record")
                    continue
                action = record.get("this_action") or {}
                if moment == requested and action.get("action") == "buy":
                    code = action["symbol"]
                    snapshot.bought_today[code] = snapshot.bought_today.get(code, 0) + action["amount"]
                if latest is None or (moment, action_id) > latest:
                    latest = moment, action_id
                    snapshot.positions, snapshot.action_id = positions, action_id
                    if action:
                        snapshot.last_action_day = moment.isoformat()
        return snapshot

    def append(self, date: str, snapshot: AccountSnapshot, action: dict) -> None:
        parse_trade_date(date)
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        record = {"date": date, "id": snapshot.action_id + 1, "this_action": action, "positions": snapshot.positions}
        with self.ledger.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        if action["action"] != "no_trade":
            write_session_config_value(self.account_id, "IF_TRADE", True)

    def commit_opening_records(self, records: list[dict]) -> None:
        """Publish a complete batch in one replace while the caller holds the account lock."""
        with tempfile.NamedTemporaryFile(dir=self.ledger.parent, delete=False) as temp:
            path = Path(temp.name)
        try:
            with path.open("wb") as out, self.ledger.open("rb") as old:
                shutil.copyfileobj(old, out)
                for record in records:
                    out.write((json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8"))
                out.flush()
                os.fsync(out.fileno())
            os.replace(path, self.ledger)
        finally:
            path.unlink(missing_ok=True)

    def initialize(self, date: str, positions: dict) -> None:
        parse_trade_date(date)
        with self.locked():
            if self.ledger.exists():
                return
            self.ledger.parent.mkdir(parents=True, exist_ok=True)
            with self.ledger.open("x", encoding="utf-8") as handle:
                handle.write(json.dumps({"date": date, "id": 0, "positions": positions}, ensure_ascii=False) + "\n")

    def write_ledger_journal(self, date: str) -> Path:
        """Write a factual journal when only the account ledger is available."""
        day = parse_trade_date(date).isoformat()
        path = self.directory / "daily_journals" / f"journal_{day.replace('-', '')}.md"
        with self.locked():
            if path.is_file() and path.read_text(encoding="utf-8").strip():
                return path
            trades = []
            labels = {"buy": "买入", "sell": "卖出", "futures_open": "开仓", "futures_close": "平仓"}
            with self.ledger.open(encoding="utf-8") as stream:
                for line in stream:
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    trade = row.get("this_action") or {}
                    if row["date"][:10] != day or not trade.get("symbol"):
                        continue
                    action = trade["action"]
                    unit = "手" if action.startswith("futures_") else "股"
                    side = {"short": "空头", "long": "多头"}.get(trade.get("side"), "")
                    entry = f"- {side}{labels.get(action, action)} {trade['symbol']}，{trade['amount']} {unit}"
                    if trade.get("fill_price") is not None:
                        entry += f"，成交价 {trade['fill_price']:,.2f}"
                    if "fee" in trade:
                        entry += f"，手续费 {trade['fee']:,.3f} 元"
                    trades.append(entry)
            lines = [f"# {day} 交易日志", "", "根据模拟账户成交流水生成。", ""]
            lines.extend(trades or ["当日无成交。"])
            balance = self.snapshot(day)
            lines.extend(["", f"日终账面现金 {balance.cash:,.2f} 元，冻结保证金 {balance.margin:,.2f} 元，"
                          f"可用现金 {balance.available:,.2f} 元。", ""])
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("\n".join(lines), encoding="utf-8")
        return path

    def hold(self, date: str) -> None:
        with self.locked():
            self.append(date, self.snapshot(date, for_order=True), {"action": "no_trade", "symbol": "", "amount": 0})
