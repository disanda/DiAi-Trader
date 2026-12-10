#A股专用交易Agent基类 including MCP tool management, AI agent creation, and trading execution
# main() -> run_date_range (子类无) -> run_with_retry (子类无) -> run_session
import os
import sys
import asyncio
import json
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional
from dotenv import load_dotenv
import langchain
from langchain.agents import create_agent
from langchain_openai import ChatOpenAI
from langchain_mcp_adapters.client import MultiServerMCPClient
from agent.agent_prompt.agent_prompt_astock import (get_agent_system_prompt_astock,
                                                    get_active_journal_prompt)
from agent.general_tools import (
    extract_conversation,
    extract_tool_messages,
    write_session_config_value,
)
from agent.price_tools import is_trading_day
from agent.market_data import instrument_history, is_future_symbol
from agent.account import TradingAccount
from agent.replay_clock import OPENING_DATA_TOOLS, OpeningSession, opening_session, scope_trading_call
from agent.opening_orders import opening_order_tool
from agent.matching_engine import MatchingEngine
import utils.ashare_symbol as ashare_symbol
load_dotenv()# Load environment variables

class BaseAgentAStock:
    """
    A股专用交易Agent基类 Chinese A-shares specific trading agent base class
    Main functionalities:
    1. MCP tool management and connection
    2. AI agent creation and configuration
    3. Trading execution and decision loops (with A-shares specific rules)
    4. Logging and management
    5. Position and configuration management
    """

    #DEFAULT_SSE50_SYMBOLS = ashare_symbol.sse_50_symbols #Default SSE 50 stock symbols (A-shares only)

    def __init__(
        self,
        signature: str,
        basemodel: str,
        stock_symbols: Optional[List[str]] = None,
        mcp_config: Optional[Dict[str, Dict[str, Any]]] = None,
        log_path: Optional[str] = None,
        max_steps: int = 10,
        max_retries: int = 3,
        base_delay: float = 0.5,
        openai_base_url: Optional[str] = None,
        openai_api_key: Optional[str] = None,
        initial_cash: float = 1000000.0,  # 默认100万人民币
        init_date: str = "2026-09-01",
        market: str = "cn",  # 接受但忽略此参数，始终使用"cn"
        request_timeout: float = 30,
    ):
        """
        Initialize BaseAgentAStock

        Args:
            signature: Agent signature/name
            basemodel: Base model name
            stock_symbols: List of stock symbols, defaults to SSE 50
            mcp_config: MCP tool configuration, including port and URL information
            log_path: Log path, defaults to ./data/agent_data_astock
            max_steps: Maximum reasoning steps
            max_retries: Maximum retry attempts
            base_delay: Base delay time for retries
            openai_base_url: OpenAI API base URL
            openai_api_key: OpenAI API key
            initial_cash: Initial cash amount (default: 100000.0 RMB)
            init_date: Initialization date
            market: Market type (accepted for compatibility, but always uses "cn")
        """
        self.signature = signature
        self.basemodel = basemodel
        self.market = "cn"  # 硬编码为A股市场

        # 默认使用上证50成分股
        # if stock_symbols is None:
        #     self.stock_symbols = self.DEFAULT_SSE50_SYMBOLS
        # else:
        #     self.stock_symbols = stock_symbols

        self.stock_symbols = stock_symbols
        self.max_steps = max_steps
        self.max_retries = max_retries
        self.base_delay = base_delay
        self.initial_cash = initial_cash
        self.init_date = init_date

        # Set log path - A股专用路径
        self.base_log_path = log_path

        # Set OpenAI configuration
        if openai_base_url == None:
            self.openai_base_url = os.getenv("OPENAI_API_BASE")
        else:
            self.openai_base_url = openai_base_url
        if openai_api_key == None:
            self.openai_api_key = os.getenv("OPENAI_API_KEY")
        else:
            self.openai_api_key = openai_api_key

        # Initialize components
        self.model: Optional[ChatOpenAI] = None
        self.agent: Optional[Any] = None
        self.client: Optional[MultiServerMCPClient] = None
        self.tools: Optional[List] = None
        self.mcp_config = mcp_config
        self.request_timeout = request_timeout

        # Data paths
        self.model_data_path = Path(os.path.join(self.base_log_path, self.signature))
        self.account = TradingAccount(self.signature, directory=self.model_data_path)
        self.position_file = self.account.ledger

    async def initialize(self) -> None:
        """Initialize MCP client and AI model"""
        print(f"🚀 Initializing A-shares agent: {self.signature}")

        if not self.openai_api_key: #Validate OpenAI configuration
            raise ValueError("❌ OpenAI API key not set. Please configure OPENAI_API_KEY in environment or config file.")

        if not self.openai_base_url:
            print("⚠️  OpenAI base URL not set, using default")

        try:
            # Create MCP client
            self.client = MultiServerMCPClient(self.mcp_config, tool_interceptors=[scope_trading_call])
            #print("okkkkkkk")

            # Get tools
            self.tools = await self.client.get_tools()
            for tool in self.tools:
                if tool.name in OPENING_DATA_TOOLS and (tool.metadata or {}).get("_meta", {}).get("opening_session") != 1:
                    raise RuntimeError(f"{tool.name} 服务版本过旧，请重启行情 MCP 服务后再回放")
            #print("okkkkkkk2")
            if not self.tools:
                print("⚠️  Warning: No MCP tools loaded. MCP services may not be running.")
                print(f"   MCP configuration: {self.mcp_config}")
            else:
                print(f"✅ Loaded {len(self.tools)} MCP tools")
                #print(self.tools)
            self.model = ChatOpenAI(
                model=self.basemodel, base_url=self.openai_base_url,
                api_key=self.openai_api_key, max_retries=3, timeout=self.request_timeout,
            )
        except Exception as e:
            import traceback
            traceback.print_exc()
            raise RuntimeError(f"❌ Failed to initialize AI model: {e}")

        # Note: agent will be created in run_trading_session() based on specific date
        # because system_prompt needs the current date and price information

        print(f"✅ A-shares agent {self.signature} initialization completed")

    def _setup_logging(self, today_date: str) -> str: 
        #Set up log file path
        log_path = os.path.join(self.base_log_path ,self.signature, "log", today_date.replace(":", "-"))
        if not os.path.exists(log_path):
            os.makedirs(log_path)
        return os.path.join(log_path, "log.jsonl")

    def _log_message(self, log_file: str, new_messages: List[Dict[str, str]]) -> None:
        """Log messages to log file"""
        log_entry = {"timestamp": datetime.now().isoformat(), "signature": self.signature, "new_messages": new_messages}
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(json.dumps(log_entry, ensure_ascii=False) + "\n")

    def _log_step(self, log_file: str, step_entry: Dict[str, Any]) -> None:
        """
        Log one full agent step (atomic, replayable)
        """
        step_entry["timestamp"] = datetime.now().isoformat()
        step_entry["signature"] = self.signature

        with open(log_file, "a", encoding="utf-8") as f:
            f.write(json.dumps(step_entry, ensure_ascii=False) + "\n")

    async def _ainvoke_with_retry(self, message: List[Dict[str, str]], trade_date: str) -> Any: #Agent invocation with retry
        before = self.account.snapshot(trade_date).action_id
        for attempt in range(1, self.max_retries + 1):
            try:
                token = opening_session.set(OpeningSession(self.signature, trade_date))
                try:
                    return await self.agent.ainvoke({"messages": message}, {"recursion_limit": 100})
                finally:
                    opening_session.reset(token)
            except Exception as e:
                if attempt == self.max_retries or self.account.snapshot(trade_date).action_id != before:
                    raise
                print(f"⚠️ Attempt {attempt} failed, retrying after {self.base_delay * attempt} seconds...")
                print(f"Error details: {e}")
                await asyncio.sleep(self.base_delay * attempt)

    def _load_latest_journal(self, journal_dir: Path, today_date: str) -> str:
            """寻找日期在 today_date 之前且最接近的一份日志"""
            journals = sorted([f for f in journal_dir.glob("journal_*.md")], reverse=True)
            today_str = today_date.replace("-", "")
            
            for j in journals:
                # 提取文件名中的日期进行比较
                j_date = j.stem.split("_")[1]
                if j_date < today_str:
                    print(f"📖 已找到历史日志文件: {j.name}")
                    return j.read_text(encoding="utf-8")
            return ""

    async def _write_daily_journal(self, today_date: str, conversation_history: List[Dict], journal_dir: Path) -> None:
            """引导 Agent 撰写今日复盘日志并保存"""
            print(f"📝 正在撰写今日交易日志...")
            
            # 基础日志撰写要求（系统级，不可更改）
            base_journal_instruction = (
                "今日交易已结束。请跟你的交易思路，撰写一份《交易复盘日志》。要求：\n"
                "1. 今日交易操作记录，及整体交易策略。\n"
                "2. 概述目前持仓(含各股仓位、价值和当前现金量), 概述短-中-长线策略。\n"
                "3. 当前持仓资产的止盈止损点，对持有资产可能存在的风险进行预警"
                "4. 如果过去交易策略存在不足，需指出并给出改进方法。\n"
                "5. 下一阶段调仓意向 \n"
                "6. 你觉得有必要记录的其他信息。\n"
                "若 今日《交易复盘日志》的部分内容与昨日内容接近，则简略撰写，总体字数控制在500字左右。"
                "若 今日《交易复盘日志》相对昨日内容改变较大，则需在日志标题后注明“有重要更新”，且字数限制不限制。"
                "这份日志将作为你长期交易的核心记录，日志撰写格式采用Markdown \n"
            )

            # 追加用户自定义日志格式提示词（若有启用）
            journal_addon = get_active_journal_prompt(self.signature)
            if journal_addon:
                base_journal_instruction += (
                    "\n\n---\n"
                    "## 📋 用户自定义日志格式要求\n\n"
                    + journal_addon
                    + "\n"
                )

            journal_request = {
                "role": "user",
                "content": base_journal_instruction,
            }
            temp_messages = conversation_history + [journal_request]
            
            try:
                response = await self.model.ainvoke(temp_messages)
                journal_content = response.content
                if not isinstance(journal_content, str) or not journal_content.strip():
                    raise ValueError("模型未返回文本日志")
                
                # 以日期为文件名保存
                file_name = f"journal_{today_date.replace('-', '')}.md"
                journal_path = journal_dir / file_name
                journal_path.write_text(journal_content, encoding="utf-8")
                print(f"✅ 今日日志已保存: {file_name}")
            except Exception as e:
                fallback = self.account.write_ledger_journal(today_date)
                print(f"模型复盘未完成，已保留账本日志 {fallback.name} ({type(e).__name__})")

    async def run_trading_session(self, today_date: str) -> None:
        log_file = self._setup_logging(today_date)
        journal_dir = self.model_data_path / "daily_journals"
        journal_dir.mkdir(parents=True, exist_ok=True)
        previous = self._load_latest_journal(journal_dir, today_date)
        query = f"请为 {today_date} 的开盘提交完整订单列表。"
        if previous:
            query += f"\n上一份交易复盘：\n{previous}"
        message = [{"role": "user", "content": query}]
        self._log_message(log_file, message[0])
        submit = opening_order_tool(self.stock_symbols)
        research_tools = [t for t in self.tools if t.name in OPENING_DATA_TOOLS or t.name in {"add", "multiply"}]
        self.agent = create_agent(self.model, tools=[*research_tools, submit],
                                  system_prompt=get_agent_system_prompt_astock(today_date, self.signature, self.stock_symbols))
        for step in range(1, self.max_steps + 1):
            response = await self._ainvoke_with_retry(message, today_date)
            outputs = extract_tool_messages(response)
            submissions = [m for m in outputs if m.name == submit.name and isinstance(m.artifact, tuple)]
            self._log_step(log_file, {"step": step, "input_messages": message.copy(),
                                      "agent_final": extract_conversation(response, "final"),
                                      "tools": [{"tool_name": m.name, "tool_output": m.content} for m in outputs],
                                      "stop": len(submissions) == 1})
            if len(submissions) == 1:
                final = submissions[0]
                results = MatchingEngine().execute_opening_batch(self.account, today_date, final.artifact)
                message.append({"role": "assistant", "content": final.content})
                report = {"role": "user", "content": "开盘撮合已结束。实际回执：" + json.dumps(results, ensure_ascii=False)}
                message.append(report)
                self._log_message(log_file, report)
                await self._write_daily_journal(today_date, message, journal_dir)
                return
            message.append({"role": "user", "content": "请只调用一次 submit_opening_orders，提交完整列表；空仓观望请提交空列表。"})
        raise ValueError("未收到唯一有效的盘前订单列表，本轮未撮合")

    async def run_with_retry(self, today_date: str) -> None:
        """Retry only if the failed attempt has not already committed an order."""
        before = self.account.snapshot(today_date).action_id
        for attempt in range(1, self.max_retries + 1):
            try:
                print(f"🔄 Attempting to run {self.signature} - {today_date} (Attempt {attempt})")
                await self.run_trading_session(today_date) # 重新建立连接
                print(f"✅ {self.signature} - {today_date} run successful")
                return
            except Exception as e:
                print(f"❌ Attempt {attempt} failed: {str(e)}")
                if self.account.snapshot(today_date).action_id != before:
                    if " " not in today_date:
                        self.account.write_ledger_journal(today_date)
                    print("已有成交记录，停止重试以避免重复下单。")
                    raise
                if attempt == self.max_retries:
                    print(f"💥 {self.signature} - {today_date} all retries failed")
                    raise
                else:
                    wait_time = self.base_delay * attempt
                    print(f"⏳ Waiting {wait_time} seconds before retry...")
                    await asyncio.sleep(wait_time)

    def register_agent(self) -> None:
        """Register new agent, create initial positions"""

        positions = {symbol: 0 for symbol in self.stock_symbols if not is_future_symbol(symbol)}
        positions["CASH"] = self.initial_cash
        self.account.initialize(self.init_date, positions)

    def get_trading_dates(self, init_date: str, end_date: str, force_from_init: bool =True) -> List[str]:
        #Get trading date list, filtered by actual trading days in A-shares market
        #Args - init_date: Start date, end_date: End date; Returns: List of trading dates (excluding weekends and holidays)

        if force_from_init:
            max_date = init_date

        dates = []
        max_date = None
        if not os.path.exists(self.position_file):
            self.register_agent()
            max_date = init_date
        else: # Read existing position file, find latest date
            with open(self.position_file, "r") as f:
                for line in f:
                    doc = json.loads(line)
                    current_date = doc["date"]
                    if max_date is None:
                        max_date = current_date
                    else:
                        current_date_obj = datetime.strptime(current_date, "%Y-%m-%d")
                        max_date_obj = datetime.strptime(max_date, "%Y-%m-%d")
                        if current_date_obj > max_date_obj:
                            max_date = current_date

        max_date_obj = datetime.strptime(max_date, "%Y-%m-%d") # Check if new dates need to be processed
        end_date_obj = datetime.strptime(end_date, "%Y-%m-%d")

        if end_date_obj <= max_date_obj:
            return []

        trading_dates = [] # Generate trading date list, filtered by actual trading days (A-shares market)
        current_date = max_date_obj + timedelta(days=1)

        mixed_dates = None
        if any(is_future_symbol(symbol) for symbol in self.stock_symbols):
            mixed_dates = set()
            for symbol in self.stock_symbols:
                history = instrument_history(symbol)
                if history:
                    mixed_dates.update(history.trading_dates())

        while current_date <= end_date_obj:
            date_str = current_date.strftime("%Y-%m-%d") # Check if this is an actual trading day in A-shares market
            tradable = (date_str.replace("-", "") in mixed_dates if mixed_dates is not None
                        else is_trading_day(date_str, market="cn"))
            if tradable:
                trading_dates.append(date_str)
            current_date += timedelta(days=1)
        return trading_dates

    async def run_date_range(self, init_date: str, end_date: str) -> None:
        # Run all trading days in date range, Args: init_date: Start date end_date: End date.
        print(f"📅 Running A-shares date range: {init_date} to {end_date}")
        trading_dates = self.get_trading_dates(init_date, end_date) #Get trading date list
        if not trading_dates:
            print(f"ℹ️ No trading days to process")
            return
        
        print(f"📊 Trading days to process: {trading_dates}")
        for date in trading_dates:
            print(f"🔄 Processing {self.signature} - Date: {date}") # Process each trading day
            write_session_config_value(self.signature, "TODAY_DATE", date)

            try:
                await self.run_with_retry(date)
            except Exception as e:
                print(f"❌ Error processing {self.signature} - Date: {date}")
                print(e)
                raise

        print(f"✅ {self.signature} processing completed")

    def get_position_summary(self) -> Dict[str, Any]:
        """Get position summary"""
        
        if not os.path.exists(self.position_file):
            return {"error": "Position file does not exist"}
        
        print(self.position_file)
        positions = []
        with open(self.position_file, "r") as f:
            for line in f:
                positions.append(json.loads(line))

        if not positions:
            return {"error": "No position records"}

        latest_position = positions[-1]
        return {
            "signature": self.signature,
            "latest_date": latest_position.get("date"),
            "positions": latest_position.get("positions", {}),
            "total_records": len(positions),
        }

    def __str__(self) -> str:
        return (
            f"BaseAgentAStock(signature='{self.signature}', basemodel='{self.basemodel}', "
            f"market='cn', stocks={len(self.stock_symbols)})"
        )

    def __repr__(self) -> str:
        return self.__str__()

if __name__ == "__main__":
    # new_result = buy("AAPL", 1)
    # print(new_result)
    # new_result = sell("AAPL", 1)
    # print(new_result)
    port = int(os.getenv("TRADE_HTTP_PORT", "8002"))
    mcp.run(transport="streamable-http", port=port)
