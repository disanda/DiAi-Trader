"""Market orders matched against local opening prices under one account lock."""
from __future__ import annotations

import math
from copy import deepcopy
from dataclasses import dataclass

from agent.market_data import contract_multiplier
from agent.general_tools import get_config_value
from agent.market_data import future_contract, is_future_symbol
from agent.price_tools import get_trade_price
from agent.account import AccountSnapshot, MARGIN_KEY, REALIZED_KEY, TradingAccount


class OrderRejected(ValueError):
    def __init__(self, message: str, **details):
        super().__init__(message)
        self.details = details


def margin_rate(symbol: str) -> float:
    rate = float(get_config_value("FUTURES_MARGIN_RATE", 0.12))
    if not 0 < rate <= 1:
        raise ValueError("invalid futures margin rate")
    return rate


def fee_rate(symbol: str) -> float:
    rate = float(get_config_value("FUTURES_FEE_RATE", 0.0001))
    if not math.isfinite(rate) or rate < 0:
        raise ValueError("invalid futures fee rate")
    return rate


def futures_position(positions: dict, symbol: str) -> dict | None:
    value = positions.get(symbol)
    return value if isinstance(value, dict) and "qty" in value else None


@dataclass(frozen=True)
class StockOrder:
    symbol: str
    quantity: int
    action: str

    @property
    def market(self) -> str:
        return "cn" if self.symbol.endswith((".SH", ".SZ")) else "us"

    def validate(self):
        if self.action not in ("buy", "sell"):
            raise OrderRejected("Invalid stock order")
        if is_future_symbol(self.symbol):
            raise OrderRejected("Use the futures tools for this symbol")
        if self.market == "cn" and self.quantity % 100:
            raise OrderRejected("Chinese A-shares must be traded in multiples of 100 shares", amount=self.quantity)

    def match(self, book: AccountSnapshot, price: float) -> tuple[dict, dict]:
        quantity = self.quantity
        shares = book.positions.get(self.symbol, 0)
        amount = quantity * price
        if self.action == "buy":
            if amount > book.available:
                raise OrderRejected("Insufficient cash!", required_cash=amount, cash_available=book.available,
                                    futures_margin=book.margin)
            book.positions[self.symbol] = shares + quantity
            book.positions["CASH"] = book.cash - amount
        else:
            if type(shares) is not int or self.symbol not in book.positions:
                raise OrderRejected(f"No position for {self.symbol}")
            if quantity > shares:
                raise OrderRejected("Insufficient shares!", have=shares, want_to_sell=quantity)
            bought = book.bought_today.get(self.symbol, 0) if self.market == "cn" else 0
            if quantity > shares - bought:
                raise OrderRejected("T+1 restriction violated", total_position=shares, bought_today=bought,
                                    sellable_today=max(0, shares - bought), want_to_sell=quantity)
            book.positions[self.symbol] = shares - quantity
            book.positions["CASH"] = book.cash + amount
        action = {"action": self.action, "symbol": self.symbol, "amount": quantity, "fill_price": price}
        return action, book.positions


@dataclass(frozen=True)
class FuturesOrder:
    symbol: str
    quantity: int
    side: str
    market = "future"

    def validate(self):
        if self.side not in {"long", "short", "close"}:
            raise OrderRejected("Invalid futures side")

    def reserved_margin(self, book: AccountSnapshot, position: dict) -> float:
        if not position:
            return 0.0
        if "margin" in position:
            return position["margin"]
        # Legacy ledgers used one portfolio-wide rate and stored only the total.
        # Apportion the unassigned balance by entry notional of the legacy lots.
        unassigned = book.margin
        notionals = {}
        for symbol, holding in book.positions.items():
            if isinstance(holding, dict) and holding.get("qty"):
                if "margin" in holding:
                    unassigned -= holding["margin"]
                else:
                    multiplier = contract_multiplier(future_contract(symbol) or {})
                    notionals[symbol] = abs(holding["qty"]) * holding["avg"] * multiplier
        return max(0.0, unassigned) * (notionals[self.symbol] / sum(notionals.values()))

    def match(self, book: AccountSnapshot, price: float) -> tuple[dict, dict]:
        spec = future_contract(self.symbol)
        if not spec:
            raise OrderRejected("Unknown futures contract")
        multiplier = contract_multiplier(spec)
        notional = price * multiplier * self.quantity
        fee = notional * fee_rate(self.symbol)
        position = futures_position(book.positions, self.symbol) or {}
        old_qty = position.get("qty", 0)
        avg = position.get("avg", 0)
        reserved = self.reserved_margin(book, position)
        action = {"symbol": self.symbol, "amount": self.quantity, "fill_price": price,
                  "multiplier": multiplier, "notional": notional, "fee": fee}
        receipt = {"success": True, "symbol": self.symbol, "quantity": self.quantity, "fill_price": price,
                   "notional": round(notional, 2), "fee": round(fee, 4)}
        if self.side == "close":
            if not old_qty:
                raise OrderRejected(f"No futures position for {self.symbol}")
            if self.quantity > abs(old_qty):
                raise OrderRejected("Close quantity exceeds current position", have=abs(old_qty), want=self.quantity)
            released = reserved * (self.quantity / abs(old_qty))
            pnl = (price - avg) * multiplier * self.quantity * (1 if old_qty > 0 else -1)
            net = pnl - fee
            remaining = old_qty + (-self.quantity if old_qty > 0 else self.quantity)
            book.positions["CASH"] = book.cash + net
            book.positions[MARGIN_KEY] = max(0.0, book.margin - released)
            book.positions[REALIZED_KEY] = book.positions.get(REALIZED_KEY, 0.0) + net
            if remaining:
                book.positions[self.symbol] = {"qty": remaining, "avg": avg, "margin": reserved - released}
            else:
                book.positions.pop(self.symbol)
            action.update(action="futures_close", side="long" if old_qty > 0 else "short",
                          released_margin=released, realized_pnl=net)
            receipt.update(released_margin=round(released, 2), realized_pnl=round(net, 4))
        else:
            sign = 1 if self.side == "long" else -1
            if sign * old_qty < 0:
                raise OrderRejected("Close the opposite position before reversing")
            rate = margin_rate(self.symbol)
            required = notional * rate
            if required + fee > book.available:
                raise OrderRejected("Insufficient available cash for futures margin",
                                    available_cash=round(book.available, 2), required_margin=round(required, 2))
            total = abs(old_qty) + self.quantity
            average = (abs(old_qty) * avg + self.quantity * price) / total
            book.positions["CASH"] = book.cash - fee
            book.positions[MARGIN_KEY] = book.margin + required
            book.positions.setdefault(REALIZED_KEY, 0.0)
            book.positions[self.symbol] = {"qty": sign * total, "avg": average, "margin": reserved + required}
            action.update(action="futures_open", side=self.side, margin=required)
            receipt.update(side=self.side, margin=round(required, 2), leverage=round(1 / rate, 2))
        receipt.update(position=book.positions.get(self.symbol), positions=book.positions,
                       available_cash=round(book.available, 2))
        return action, receipt


class MatchingEngine:
    """Serialize quote, balance checks, matching, and append for one account."""

    def match(self, order, book, trade_date):
        context = {"symbol": order.symbol, "date": trade_date}
        try:
            if not order.symbol or type(order.quantity) is not int or order.quantity < 1:
                raise OrderRejected("A symbol and a positive integer quantity are required")
            order.validate()
            price = get_trade_price(trade_date, order.symbol, order.market)
            if price is None or not math.isfinite(price) or price <= 0:
                return None, {"terminal_error": "No valid opening price at the requested time", **context, "market": order.market}
            return order.match(book, price)
        except OrderRejected as exc:
            return None, {"error": str(exc), **context, **exc.details}
        except (TypeError, ValueError, KeyError) as exc:
            return None, {"error": str(exc), **context}

    def execute(self, order: StockOrder | FuturesOrder, account_id: str, trade_date: str) -> dict:
        try:
            account = TradingAccount(account_id)
            with account.locked():
                book = account.snapshot(trade_date, for_order=True)
                action, receipt = self.match(order, book, trade_date)
                if action:
                    account.append(trade_date, book, action)
                return receipt
        except (TypeError, ValueError, KeyError) as exc:
            return {"error": str(exc), "symbol": order.symbol, "date": trade_date}

    def execute_opening_batch(self, account, trade_date, orders):
        """Settle the locked plan in submission order and publish all ledger rows together."""
        with account.locked():
            book = account.snapshot(trade_date, for_order=True)
            if book.last_action_day == trade_date:
                raise ValueError(f"Account already processed {trade_date}")
            records, results = [], []
            for order in orders:
                action, receipt = self.match(order, book, trade_date)
                if action:
                    if action["action"] == "buy":
                        book.bought_today[order.symbol] = book.bought_today.get(order.symbol, 0) + order.quantity
                    records.append({"date": trade_date, "id": book.action_id + len(records) + 1,
                                    "positions": deepcopy(book.positions), "this_action": action})
                results.append({"symbol": order.symbol, "quantity": order.quantity,
                                "side": order.action if isinstance(order, StockOrder) else order.side,
                                "result": action or receipt})
            if not records:
                records.append({"date": trade_date, "id": book.action_id + 1, "positions": book.positions,
                                "this_action": {"action": "no_trade", "symbol": "", "amount": 0}})
            records[-1]["opening_batch"] = results
            account.commit_opening_records(records)
            return results


_engine = MatchingEngine()


def buy(symbol: str, amount: int, account_id: str, trade_date: str) -> dict:
    return _engine.execute(StockOrder(str(symbol or "").strip().upper(), amount, "buy"), account_id, trade_date)


def sell(symbol: str, amount: int, account_id: str, trade_date: str) -> dict:
    return _engine.execute(StockOrder(str(symbol or "").strip().upper(), amount, "sell"), account_id, trade_date)


def futures_open(symbol: str, quantity: int, side: str, account_id: str, trade_date: str) -> dict:
    if side not in ("long", "short"):
        return {"error": "side must be long or short", "symbol": symbol, "date": trade_date}
    return _engine.execute(FuturesOrder(str(symbol or "").strip().upper(), quantity, side), account_id, trade_date)


def futures_buy(symbol: str, quantity: int, account_id: str, trade_date: str) -> dict:
    return futures_open(symbol, quantity, "long", account_id, trade_date)


def futures_sell(symbol: str, quantity: int, account_id: str, trade_date: str) -> dict:
    return futures_open(symbol, quantity, "short", account_id, trade_date)


def futures_close(symbol: str, quantity: int, account_id: str, trade_date: str) -> dict:
    return _engine.execute(FuturesOrder(str(symbol or "").strip().upper(), quantity, "close"), account_id, trade_date)
