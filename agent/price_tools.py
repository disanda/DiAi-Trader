import os

from dotenv import load_dotenv
load_dotenv()
import json
import sys
from datetime import timedelta
from pathlib import Path
from typing import Dict, List, Optional, Tuple, Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from agent.general_tools import get_config_value, get_session_config_value
from agent.market_data import available_dates, future_contract, get_record, instrument_history, name_mapping, normalize_date
from agent.account import TradingAccount, parse_trade_date
from agent.market_data import contract_multiplier

def get_market_type() -> str:
    return "cn"

def is_trading_day(date: str, market: str = "cn") -> bool:
    """
    Check if a given date is a trading day by looking up merged.jsonl.

    Args:
        date: Date string in "YYYY-MM-DD" format
        market: Market type ("us", "cn", or "crypto")

    Returns:
        True if the date exists in merged.jsonl (is a trading day), False otherwise
    """

    canonical_dates = available_dates(market)
    if canonical_dates:
        return date in canonical_dates

    merged_file_path = get_config_value("Ashare_DATA_PATH", "./data/Astocks")
    merged_file_path = Path(merged_file_path)
    if not merged_file_path.exists():
        print(f"⚠️  Warning: {merged_file_path} not found, cannot validate trading day")
        return False

    try:
        with open(merged_file_path, "r", encoding="utf-8") as f:
            # Read first line to check if date exists
            for line in f:
                try:
                    data = json.loads(line.strip())
                    # Check for daily time series first
                    time_series = data.get("Time Series (Daily)", {})
                    if date in time_series:
                        return True
                except json.JSONDecodeError:
                    continue
            # If we get here, checked all stocks and date was not found in any
            return False
    except Exception as e:
        print(f"⚠️  Error checking trading day: {e}")
        return False

def get_all_trading_days(market: str = "cn") -> List[str]:
    """
    Get all available trading days from merged.jsonl.

    Args:
        market: Market type ("us" or "cn")

    Returns:
        Sorted list of trading dates in "YYYY-MM-DD" format
    """

    canonical_dates = available_dates(market)
    if canonical_dates:
        return canonical_dates

    merged_file_path = get_config_value("Ashare_DATA_PATH", "./data/Astocks")
    merged_file_path = Path(merged_file_path)
    if not merged_file_path.exists():
        print(f"⚠️  Warning: {merged_file_path} not found")
        return []

    trading_days = set()
    try:
        with open(merged_file_path, "r", encoding="utf-8") as f:
            for line in f:
                try:
                    data = json.loads(line.strip())
                    time_series = data.get("Time Series (Daily)", {})
                    # Add all dates from this stock's time series
                    trading_days.update(time_series.keys())
                except json.JSONDecodeError:
                    continue
        return sorted(list(trading_days))
    except Exception as e:
        print(f"⚠️  Error reading trading days: {e}")
        return []


def get_stock_name_mapping(market: str = "cn") -> Dict[str, str]:
    """
    Get mapping from stock symbols to names.

    Args:
        market: Market type ("us" or "cn")

    Returns:
        Dictionary mapping symbols to names, e.g. {"600519.SH": "贵州茅台"}
    """

    canonical_names = name_mapping(market)
    if canonical_names:
        return canonical_names

    merged_file_path = get_config_value("Ashare_DATA_PATH", "./data/Astocks")
    merged_file_path = Path(merged_file_path)
    if not merged_file_path.exists():
        return {}

    name_map = {}
    try:
        with open(merged_file_path, "r", encoding="utf-8") as f:
            for line in f:
                try:
                    data = json.loads(line.strip())
                    meta = data.get("Meta Data", {})
                    symbol = meta.get("2. Symbol")
                    name = meta.get("2.1. Name", "")
                    if symbol and name:
                        name_map[symbol] = name
                except json.JSONDecodeError:
                    continue
        return name_map
    except Exception as e:
        print(f"⚠️  Error reading stock names: {e}")
        return {}


def format_price_dict_with_names(price_dict: Dict[str, Optional[float]], market: str = "cn") -> Dict[str, Optional[float]]:
    """
    Format price dictionary to include stock names for display.

    Args:
        price_dict: Original price dictionary with keys like "600519.SH_price"
        market: Market type ("us" or "cn")

    Returns:
        New dictionary with keys like "600519.SH (贵州茅台)_price" for CN market,
        unchanged for US market
    """
    if market != "cn":
        return price_dict


    formatted_dict = {}
    for key, value in price_dict.items():
        if key.endswith("_price"):
            symbol = key[:-6]  # Remove "_price" suffix
            history = instrument_history(symbol, market)
            stock_name = history.name if history and history.name != symbol else ""
            if stock_name:
                new_key = f"{symbol} ({stock_name})_price"
            else:
                new_key = key
            formatted_dict[new_key] = value
        else:
            formatted_dict[key] = value

    return formatted_dict


def get_yesterday_date(today_date: str, merged_path: Optional[str] = None, market: str = "cn") -> str:
    """Return the last available trading day strictly before today_date."""
    today = parse_trade_date(today_date)
    earlier = [day for day in available_dates(market) if day < today_date]
    if earlier:
        return max(earlier)
    path = Path(merged_path or get_config_value("Ashare_DATA_PATH", "./data/Astocks"))
    if path.is_file():
        with path.open(encoding="utf-8") as stream:
            for line in stream:
                try:
                    days = json.loads(line).get("Time Series (Daily)", {})
                    earlier.extend(day for day in days if day < today_date)
                except (ValueError, AttributeError):
                    continue
        if earlier:
            return max(earlier)
    previous = today - timedelta(days=1)
    while previous.weekday() >= 5:
        previous -= timedelta(days=1)
    return previous.isoformat()


def get_open_prices(
    today_date: str,
    symbols: List[str],
    market: str = "cn",
) -> Dict[str, Optional[float]]:
    """Return the opening price on the requested trading day for each symbol."""
    parse_trade_date(today_date)
    results = {}
    for symbol in symbols:
        row = get_record(symbol, today_date, market) or {}
        try:
            price = float(row["open"])
        except (KeyError, TypeError, ValueError):
            price = None
        results[f"{symbol}_price"] = price
    return results


def get_trade_price(today_date, symbol, market):
    return get_open_prices(today_date, [symbol], market=market)[f"{symbol}_price"]



def get_yesterday_open_and_close_price(
    today_date: str, symbols: List[str], market: str = "cn"
) -> Tuple[Dict[str, Optional[float]], Dict[str, Optional[float]]]:
    """Return each symbol's opening and closing prices on its previous trading day."""
    parse_trade_date(today_date)
    buy_results, sell_results = {}, {}
    for symbol in symbols:
        history = instrument_history(symbol, market)
        row = history.previous_bar(normalize_date(today_date)) if history else None
        key = f"{symbol}_price"
        buy_results[key] = sell_results[key] = None
        if row:
            try:
                buy_results[key] = float(row["open"]) if row.get("open") is not None else None
                sell_results[key] = float(row["close"]) if row.get("close") is not None else None
            except (ValueError, TypeError):
                pass
    return buy_results, sell_results


def get_yesterday_profit(
    today_date: str,
    yesterday_buy_prices: Dict[str, Optional[float]],
    yesterday_sell_prices: Dict[str, Optional[float]],
    yesterday_init_position: Dict[str, float],
    stock_symbols: Optional[List[str]] = None,
) -> Dict[str, float]:
    """
    按上一交易日的开盘价和收盘价计算持仓收益。
    
    收益计算方式为：(昨日收盘价 - 昨日开盘价) × 持仓数量

    Args:
        today_date: 交易日期，格式 YYYY-MM-DD
        yesterday_buy_prices: 前一时间点开盘价格字典，格式为 {symbol_price: price}
        yesterday_sell_prices: 前一时间点收盘价格字典，格式为 {symbol_price: price}
        yesterday_init_position: 前一时间点初始持仓字典，格式为 {symbol: quantity}
        stock_symbols: 股票代码列表，默认为 all_nasdaq_100_symbols

    Returns:
        {symbol: profit} 的字典；若未找到对应日期或标的，则值为 0.0。
    """
    profit_dict = {}

    # 使用传入的股票列表或默认的纳斯达克100列表
    if stock_symbols is None:
        stock_symbols = list(yesterday_init_position)

    # 遍历所有股票代码
    for symbol in stock_symbols:
        symbol_price_key = f"{symbol}_price"

        # 获取昨日开盘价和收盘价
        buy_price = yesterday_buy_prices.get(symbol_price_key)
        sell_price = yesterday_sell_prices.get(symbol_price_key)

        # 获取昨日持仓权重
        position_weight = yesterday_init_position.get(symbol, 0.0)

        # 计算收益：(收盘价 - 开盘价) * 持仓权重
        if isinstance(position_weight, dict):
            try:
                position_weight = position_weight.get("qty", 0) * contract_multiplier(future_contract(symbol) or {})
            except ValueError:
                profit_dict[symbol] = None
                continue
        if buy_price is not None and sell_price is not None and position_weight != 0:
            profit = (sell_price - buy_price) * position_weight
            profit_dict[symbol] = round(profit, 4)  # 保留4位小数
        else:
            profit_dict[symbol] = 0.0

    return profit_dict

def get_today_init_position(today_date: str, signature: str) -> Dict[str, float]:
    """
    获取今日开盘时的初始持仓（即文件中上一个交易日代表的持仓）。从../data/agent_data/{signature}/position/position.jsonl中读取。
    如果同一日期有多条记录，选择id最大的记录作为初始持仓。

    Args:
        today_date: 日期字符串，格式 YYYY-MM-DD，代表今天日期。
        signature: 模型名称，用于构建文件路径。

    Returns:
        {symbol: weight} 的字典；若未找到对应日期，则返回空字典。
    """
    MODEL_DATA_PATH = get_session_config_value(
        signature, "MODEL_DATA_PATH", "./data/agent_data_astock/sse_50_day"
    )
    position_file = Path(MODEL_DATA_PATH) / signature / "position" / "position.jsonl"

    position_file = Path(position_file)
    if not position_file.exists():
        print(f"Position file {position_file} does not exist")
        return {}
    
    # 获取市场类型，智能判断
    market = get_market_type()
    yesterday_date = get_yesterday_date(today_date, market=market)
    
    max_id = -1
    latest_positions = {}
    all_records = []
  
    with position_file.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            try:
                doc = json.loads(line)
                record_date = doc.get("date")
                if record_date and record_date < today_date:
                    all_records.append(doc)
            except Exception:
                continue

    if not all_records:
        return {}

    # Sort by date (descending) then by id (descending) to get the most recent record
    all_records.sort(key=lambda x: (x.get("date", ""), x.get("id", 0)), reverse=True)

    return all_records[0].get("positions", {})


def get_latest_position(today_date: str, signature: str) -> Tuple[Dict[str, Any], int]:
    snapshot = TradingAccount(signature).snapshot(today_date)
    return snapshot.positions, snapshot.action_id


def add_no_trade_record(today_date: str, signature: str):
    TradingAccount(signature).hold(today_date)


if __name__ == "__main__":
    today_date = get_config_value("TODAY_DATE")
    signature = get_config_value("SIGNATURE")
    if signature is None:
        raise ValueError("SIGNATURE environment variable is not set")
    print(today_date, signature)
    yesterday_date = get_yesterday_date(today_date)
    print(yesterday_date)
    a = get_open_prices(today_date="2025-11-17", symbols=["600028.SH", "600030.SH"])# 必须用中括号包裹
    print(a)
    # today_buy_price = get_open_prices(today_date, all_nasdaq_100_symbols)
    # print(today_buy_price)
    # yesterday_buy_prices, yesterday_sell_prices = get_yesterday_open_and_close_price(today_date, all_nasdaq_100_symbols)
    # print(yesterday_sell_prices)
    # today_init_position = get_today_init_position(today_date, signature='qwen3-max')
    # print(today_init_position)
    # latest_position, latest_action_id = get_latest_position('2025-10-24', 'qwen3-max')
    # print(latest_position, latest_action_id)
    latest_position, latest_action_id = get_latest_position('2025-09-01', 'glm-4.5-air')
    print(latest_position, latest_action_id)
    
    # yesterday_profit = get_yesterday_profit(today_date, yesterday_buy_prices, yesterday_sell_prices, today_init_position)
    # # print(yesterday_profit)
    # add_no_trade_record(today_date, signature)
