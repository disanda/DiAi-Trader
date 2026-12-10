import asyncio
import json
import os
from pathlib import Path
from dotenv import load_dotenv
load_dotenv()

# Local MCP requests must bypass any proxy configured for remote model APIs.
proxy_exclusions = os.getenv("NO_PROXY") or os.getenv("no_proxy") or ""
os.environ["NO_PROXY"] = ",".join(filter(None, (proxy_exclusions, "127.0.0.1", "localhost")))
os.environ["no_proxy"] = os.environ["NO_PROXY"]

from agent.account import parse_trade_date
from configs import TRADING, WATCHLISTS, load_settings
from agent.general_tools import write_session_config_values
import importlib
import sys

def load_symbols(group_name):
    """Load the agent universe from the same market symbol groups as the UI."""
    requested = str(group_name or "").strip()
    normalized = requested.lower().replace("_", "").replace("-", "")
    roots = [Path("data/Astocks/symbols"), Path("data/ETFs/symbols"), Path("data/USstocks/symbols"), Path("data/Afuture/symbols"), WATCHLISTS]
    for root in roots:
        if not root.exists():
            continue
        for path in root.glob("*.json"):
            if path.stem.lower().replace("_", "").replace("-", "") != normalized:
                continue
            payload = json.loads(path.read_text(encoding="utf-8"))
            blocks = payload if isinstance(payload, list) else [payload]
            values = []
            for block in blocks:
                if isinstance(block, str):
                    values.append(block)
                elif isinstance(block, dict):
                    values.extend(block.get("symbols") or block.get("ts_codes") or [])
            symbols = list(dict.fromkeys(str(value).strip().upper() for value in values if str(value).strip()))
            if symbols:
                return symbols

    # Compatibility for configurations that still name a built-in Python list.
    module = importlib.import_module("utils.ashare_symbol")
    if requested and hasattr(module, requested):
        return getattr(module, requested)
    raise ValueError(f"未找到标的组: {requested}")


# Agent class mapping table - for dynamic import and instantiation
AGENT_REGISTRY = {
    "BaseAgentAStock": {
        "module": "agent.base_agent_astock",
        "class": "BaseAgentAStock"
    },
}

mcp_service_configs = {            
            "math": {
                "transport": "streamable_http",
                "url": f"http://127.0.0.1:{os.getenv('MATH_HTTP_PORT', '8000')}/mcp",
            },
            "trade": {
                "transport": "streamable_http",
                "url": f"http://127.0.0.1:{os.getenv('TRADE_HTTP_PORT', '8001')}/mcp",
            },
            "price": {
                "transport": "streamable_http",
                "url": f"http://127.0.0.1:{os.getenv('GETPRICE_HTTP_PORT', '8002')}/mcp",
            },
            "price_online": {
                "transport": "streamable_http",
                "url": f"http://127.0.0.1:{os.getenv('GETPRICE_ONLINE_HTTP_PORT', '8003')}/mcp",
            },
            "futures": {
                "transport": "streamable_http",
                "url": f"http://127.0.0.1:{os.getenv('FUTURES_HTTP_PORT', '8004')}/mcp",
            }
}

def get_agent_class(agent_type: str):
    if agent_type not in AGENT_REGISTRY:
        raise ValueError(f"Unsupported agent type {agent_type}")
    entry = AGENT_REGISTRY[agent_type]
    return getattr(importlib.import_module(entry["module"]), entry["class"])


def load_config(config_path=None):
    return load_settings(config_path or TRADING)


class TradingExperiment:
    """Configured date range and universe shared by its independent model accounts."""

    def __init__(self, config: dict):
        self.agent_class = get_agent_class(config.get("agent_type", "BaseAgentAStock"))
        self.options = config.get("agent_config", {})
        self.paths = config.get("log_config", {})
        self.prompts = config.get("prompt_selection", {})
        self.group_name = self.paths.get("Ashare_symbols")
        self.symbols = load_symbols(self.group_name)
        self.start = os.getenv("INIT_DATE") or config["date_range"]["init_date"]
        self.end = os.getenv("END_DATE") or config["date_range"]["end_date"]
        if self.paths.get("BAR_MODE", "daily") != "daily":
            raise ValueError("模拟交易仅支持日线，请检查交易配置。")
        if parse_trade_date(self.start) > parse_trade_date(self.end):
            raise ValueError("init_date exceeds end_date")
        self.models = [model for model in config["models"] if model.get("enabled", True)]
        signatures = [model.get("signature") for model in self.models]
        if any(not sig for sig in signatures) or len(set(signatures)) != len(signatures):
            raise ValueError("Enabled models must have unique account signatures")

    async def run_account(self, model: dict) -> dict:
        signature = model["signature"]
        if not model.get("basemodel"):
            raise ValueError(f"Missing basemodel for {signature}")
        directory = self.paths.get("model_data_path", "./data/agent_data_astock/sse_50_day")
        write_session_config_values(signature, {
            "IF_TRADE": False, "MARKET": "cn", "MODEL_DATA_PATH": directory,
            "Ashare_DATA_PATH": self.paths.get("Ashare_data_path", "./data/Astocks"),
            "Ashare_symbols": self.group_name,
            "TRADING_STRATEGY_PROMPT_IDS": self.prompts.get("strategy", []),
            "TRADING_JOURNAL_PROMPT_IDS": self.prompts.get("journal", []),
        })
        api_key_env = model.get("api_key_env")
        agent = self.agent_class(
            signature=signature, basemodel=model["basemodel"], stock_symbols=self.symbols,
            mcp_config=mcp_service_configs, log_path=directory, init_date=self.start,
            max_steps=self.options.get("max_steps", 10), max_retries=self.options.get("max_retries", 3),
            base_delay=self.options.get("base_delay", 0.5), initial_cash=self.options.get("initial_cash", 10000.0),
            openai_base_url=model.get("openai_base_url"),
            request_timeout=model.get("timeout_seconds") or 30,
            openai_api_key=os.getenv(api_key_env) if api_key_env else model.get("openai_api_key"),
        )
        await agent.initialize()
        await agent.run_date_range(self.start, self.end)
        return agent.get_position_summary()

    async def run(self) -> None:
        if self.options.get("concurrent_models", True):
            results = await asyncio.gather(*(self.run_account(model) for model in self.models),
                                           return_exceptions=True)
        else:
            results = [await self.run_account(model) for model in self.models]
        errors = []
        for model, result in zip(self.models, results):
            if isinstance(result, BaseException):
                errors.append(f"{model['signature']}: {result}")
            else:
                print(f"{model['signature']} · {result.get('latest_date')} · "
                      f"账面现金 {result.get('positions', {}).get('CASH', 0):,.2f}")
        if errors:
            raise RuntimeError("\n".join(errors))


async def main(config_path=None):
    await TradingExperiment(load_config(config_path)).run()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else None))
