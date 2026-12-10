"""
A股专用Agent提示词模块 Chinese A-shares specific agent prompt module
"""
import os

from dotenv import load_dotenv

load_dotenv()
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Dict, List, Optional

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))
#from utils.ashare_symbol import sse_50_symbols
from configs import JOURNAL_PROMPT as JOURNAL_PROMPT_FILE, STRATEGY_PROMPT as STRATEGY_PROMPT_FILE
from agent.general_tools import get_config_value, get_session_config_value
from agent.price_tools import (format_price_dict_with_names,
                               get_latest_position,
                               get_yesterday_open_and_close_price,
                               get_yesterday_profit)

STOP_SIGNAL = "<FINISH_SIGNAL>"
TRADE_CONTEXT_RULE = "本轮账户和交易日由运行器绑定。"


agent_system_prompt_astock = """
你在中国股票、ETF 和期货市场做日线模拟交易，目标是提高组合长期收益。
本轮是 {date} 开盘前。行情、日终基本面和复盘日志只可查询此前交易日的数据。
根据最近的持仓、已收盘的日线和可用现金判断是否调仓。参考价格为历史收盘价，当天开盘价尚未知。

通过 submit_opening_orders 一次提交按执行顺序排列的完整订单列表和理由。保持仓位时提交空列表。
每笔填写交易池中的完整代码、方向和正整数数量。股票使用 buy 或 sell，数量单位为股，按 100 股的整数倍申报。
沿用本策略对 688 开头股票的最小下单量要求，每笔至少 200 股。每日买入次数控制在 5 次以内。
期货以手为单位，futures_buy 开多，futures_sell 开空，futures_close 平仓。反手先平清原方向。
股票与期货共用现金。考虑冻结保证金、手续费和隔夜跳空，为开盘成交留出资金余量。
列表提交后锁定。撮合引擎按列表顺序检查当日开盘价、资金、股票 T+1 和期货保证金。
缺少开盘价或资金不足的订单会被拒绝，其余订单继续撮合。全部回执在决策结束后供复盘使用。

盘前持仓（CASH 为账面现金，$margin 为冻结保证金）：
{positions}

各标的最近一次已收盘的价格：
{yesterday_close_price}

按持仓估算上一根日线的开收价差收益：
{current_profit}
"""


# ── 自定义提示词加载工具函数 ──────────────────────────────────────────────

def _load_selected_custom_prompt(filepath: Path, config_key: str, signature: str | None = None) -> str:
    """
    从单个 JSON 文件中读取「已启用」的自定义提示词并拼接返回。

    文件格式：
        { "prompts": [{ "id": 1, "title": "...", "content": "...", "active": true }, ...] }
    - active 字段为 false 或缺省的条目不会被加载
    - 多个已启用条目之间以空行分隔
    - 若文件不存在或无启用项，返回空字符串
    """
    if not filepath.exists():
        return ""
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
        configured = (
            get_session_config_value(signature, config_key, [])
            if signature else get_config_value(config_key, [])
        )
        selected_ids = {str(value) for value in (configured or [])}
        selected_parts = []
        for item in data.get("prompts", []):
            if str(item.get("id")) in selected_ids:
                text = item.get("content", "").strip()
                if text:
                    title = item.get("title", "")
                    selected_parts.append(f"### {title}\n{text}" if title else text)
        return "\n\n".join(selected_parts)
    except Exception as e:
        print(f"⚠️  加载自定义提示词失败 ({filepath.name}): {e}")
        return ""


def get_active_strategy_prompt(signature: str | None = None) -> str:
    """返回当前启用的交易策略自定义提示词"""
    return _load_selected_custom_prompt(STRATEGY_PROMPT_FILE, "TRADING_STRATEGY_PROMPT_IDS", signature)


def get_active_journal_prompt(signature: str | None = None) -> str:
    """返回当前启用的日志格式自定义提示词"""
    return _load_selected_custom_prompt(JOURNAL_PROMPT_FILE, "TRADING_JOURNAL_PROMPT_IDS", signature)


# ── 主提示词生成函数 ──────────────────────────────────────────────────────

def get_agent_system_prompt_astock(today_date: str, signature: str, stock_symbols: Optional[List[str]] = None) -> str:
    """
    生成A股专用系统提示词，并在末尾追加用户自定义的「交易策略」提示词（若有启用）。

    Args:
        today_date: 今日日期
        signature: Agent签名
        stock_symbols: 股票代码列表，默认为上证50成分股

    Returns:
        格式化的系统提示词字符串
    """

    stock_symbols = stock_symbols or []
    print(f"signature: {signature}")
    print(f"today_date: {today_date}")
    print(f"market: cn (A-shares)")

    # 获取前一时间点的买入和卖出价格，硬编码market="cn"
    yesterday_buy_prices, yesterday_sell_prices = get_yesterday_open_and_close_price(
        today_date, stock_symbols, market="cn"
    )
    # 获取当前持仓
    today_init_position, _ = get_latest_position((datetime.fromisoformat(today_date) - timedelta(days=1)).date().isoformat(), signature)

    # 计算收益
    current_profit = get_yesterday_profit(
        today_date, yesterday_buy_prices, yesterday_sell_prices, today_init_position, stock_symbols
    )

    # A股市场显示中文股票名称
    yesterday_sell_prices_display = format_price_dict_with_names(yesterday_sell_prices, market="cn")

    # 基础系统提示词
    base_prompt = agent_system_prompt_astock.format(
        date=today_date,
        positions=today_init_position,
        yesterday_close_price=yesterday_sell_prices_display,
        current_profit=current_profit,
    )
    base_prompt = (
        f"并发交易上下文：account_id={signature}，trade_date={today_date}。\n"
        f"{TRADE_CONTEXT_RULE}\n\n"
        + base_prompt
    )

    # 追加用户自定义交易策略提示词（仅策略部分；日志格式在 _write_daily_journal 中使用）
    strategy_addon = get_active_strategy_prompt(signature)
    if strategy_addon:
        base_prompt += (
            "\n\n---\n"
            "## 📋 用户自定义交易策略\n\n"
            + strategy_addon
        )

    return base_prompt


if __name__ == "__main__":
    today_date = get_config_value("TODAY_DATE")
    signature = get_config_value("SIGNATURE")
    if signature is None:
        raise ValueError("SIGNATURE environment variable is not set")
    print(get_agent_system_prompt_astock(today_date, signature))
