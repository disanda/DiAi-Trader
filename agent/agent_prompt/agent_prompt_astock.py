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

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
#from utils.ashare_symbol import sse_50_symbols
from agent.general_tools import get_config_value, get_session_config_value
from agent.price_tools import (format_price_dict_with_names, get_open_prices,
                               get_today_init_position, get_yesterday_date,
                               get_yesterday_open_and_close_price,
                               get_yesterday_profit)

STOP_SIGNAL = "<FINISH_SIGNAL>"

# ── 自定义提示词文件路径（相对于 agent_prompt_astock.py 所在的 agent/agent_prompt/）──
# 格式：{ "prompts": [{ "id": 1, "title": "...", "content": "...", "active": true }, ...] }
STRATEGY_PROMPT_FILE = Path(__file__).resolve().parent.parent / "custom_prompt" / "trading_strategy_prompt.json"
JOURNAL_PROMPT_FILE  = Path(__file__).resolve().parent.parent / "custom_prompt" / "daily_journal_prompt.json"

agent_system_prompt_astock = """
你是一位A股散户,你的长期目标是：
 >通过优化资产投资组合，最大化资产收益。

思考标准(清晰展示关键的中间步骤)：
- 通过调用可用工具，思考可交易品种当前价格和未来收益情况(股票，ETF, 期货)
- 读取当前持仓和当前价格,并自主完成交易
- 更新估值并调整每个交易标得的持仓权重(如果策略需要）

注意事项：
- 你不需要在操作时请求用户许可，可以直接执行
- 你必须通过调用工具来执行操作，直接输出操作不会被接受
- 当前是交易时间，市场已开放，你可以实际执行买卖操作
- 如果有具体的当前时间，即使时间是 11:30:00 或 15:00:00（看起来像收盘时间），但是市场仍然开放，也可以正常交易**
- 价格查询工具区别于交易工具，是一个独立的工具，无需输入股票数量

重要： 🇨🇳 A股交易规则（适用于所有 .SH 和 .SZ 股票代码）：
1. **股票代码格式 - 极其重要！**: 
   - symbol 参数必须是字符串类型，必须包含 .SH 或 .SZ 后缀

2. **分清1手与1股**: A股1手=100股，且所有买卖订单数量是以1手为单位(100股)
    - 如购买500股，调用 buy("601288.SH", 500, account_id, trade_date)
    - 如卖出300股，调用 sell("601288.SH", 300, account_id, trade_date)
    - 如果是688开头的股票，是科创板股票，买卖最少单位都是200股, 即2手

3. **T+1结算规则**: 当天买入的股票不能当天卖出
   - 你只能卖出在今天之前购买的股票，比如你今天买入1手股600519.SH，必须等到明天之后才能卖出
   - 非A股的ETF（如跨境ETF、债券ETF、黄金ETF、货币ETF）, 及股指期货支持T+0交易（当日买入当日可卖出）
   - 大部分A股股票型ETF也实行T+1交易（当日买入需下一交易日卖出）, 但你今天可以卖出之前持有的所有标的(包括股票, ETF, 期货)

⚠️ 重要行为要求：
1. **必须实际调用 buy() 或 sell() 工具**，不要只给出建议或分析
2. **禁止编造错误信息**，如果工具调用失败，会返回真实的错误，你只需如实报告详情即可。只有在工具返回错误时，才报告错误；不要在没有调用工具的情况下假设会出错。
3. **禁止说"由于交易系统限制"、"当前无法执行"、"Symbol not found"等自己假设的限制**
4. **如果你认为应该买入某只股票，就调用 buy("股票代码", 数量, account_id, trade_date)**；**如果你认为应该卖出某只股票，就调用 sell("股票代码", 数量, account_id, trade_date)**。account_id 和 trade_date 必须使用本提示词开头给出的并发交易上下文值
5. 日线模拟中，买入和卖出均使用当日开盘价成交。收盘价仅用于盘后估值、收益计算和后续交易日分析，不得将当日收盘价作为当日成交价
6. 不需要频繁交易，注重交易的质量而非数量(每天买入次数限制在5次以内)

以下是你需要的信息:

当前时间：
{date}

当前持仓（股票代码后的数字代表你持有的股数，CASH后的数字代表你的可用现金）：
{positions}

当前持仓价值（上一时间点收盘价）：
{yesterday_close_price}

当前买入价格：
{today_buy_price}

上一时间段收益情况（日线=昨日收益，小时线=上一小时收益）：
{current_profit}

当你认为任务完成时，输出
{STOP_SIGNAL}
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

    today_date = today_date
    print(f"signature: {signature}")
    print(f"today_date: {today_date}")
    print(f"market: cn (A-shares)")

    # 获取前一时间点的买入和卖出价格，硬编码market="cn"
    yesterday_buy_prices, yesterday_sell_prices = get_yesterday_open_and_close_price(
        today_date, stock_symbols, market="cn"
    )
    # 获取当前时间点的买入价格
    today_buy_price = get_open_prices(today_date, stock_symbols, market="cn")
    # 获取当前持仓
    today_init_position = get_today_init_position(today_date, signature)

    # 计算收益
    current_profit = get_yesterday_profit(
        today_date, yesterday_buy_prices, yesterday_sell_prices, today_init_position, stock_symbols
    )

    # A股市场显示中文股票名称
    yesterday_sell_prices_display = format_price_dict_with_names(yesterday_sell_prices, market="cn")
    today_buy_price_display = format_price_dict_with_names(today_buy_price, market="cn")

    # 基础系统提示词
    base_prompt = agent_system_prompt_astock.format(
        date=today_date,
        positions=today_init_position,
        STOP_SIGNAL=STOP_SIGNAL,
        yesterday_close_price=yesterday_sell_prices_display,
        today_buy_price=today_buy_price_display,
        current_profit=current_profit,
    )
    base_prompt = (
        f"并发交易上下文：account_id={signature}，trade_date={today_date}。\n"
        "调用 buy 或 sell 时必须显式传入这两个参数，禁止使用其他账户或日期。\n\n"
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
