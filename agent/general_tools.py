import json
import os
import hashlib
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any
try:
    from dotenv import load_dotenv
except ImportError:  # Runtime config still works when dotenv is not installed.
    def load_dotenv():
        return False

load_dotenv()

if os.name == "nt":
    import msvcrt
else:
    import fcntl

def _resolve_runtime_env_path() -> str: 
#确定“运行期配置文件”存放路径
#Resolve runtime env path from RUNTIME_ENV_PATH in .env file.
#Simple strategy:
#1. Read RUNTIME_ENV_PATH from environment (.env file)
#2. If relative path, resolve from project root
#3. Return the path (will be created by write_config_value if needed)
    path = os.environ.get("RUNTIME_ENV_PATH")
    if not path: # Fallback to default if not set
        path = "./data/.runtime_env.json"
    if not os.path.isabs(path): # If relative path, resolve from project root
        base_dir = Path(__file__).resolve().parents[1]
        path = str(base_dir / path)
    Path(path).parent.mkdir(parents=True, exist_ok=True)  # Ensure directory exists
    return path

def _load_runtime_env() -> dict: 
# 加载运行期配置文件（JSON）
    path = _resolve_runtime_env_path()
    if path is None:
        return {}
    try:
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    return data
    except Exception:
        pass
    return {}


def _resolve_session_env_path(signature: str) -> Path:
    """Return the isolated runtime-config path for one agent account."""
    if not isinstance(signature, str) or not signature.strip():
        raise ValueError("signature is required")
    runtime_path = Path(_resolve_runtime_env_path())
    digest = hashlib.sha256(signature.strip().encode("utf-8")).hexdigest()[:16]
    session_dir = runtime_path.parent / "runtime_sessions"
    session_dir.mkdir(parents=True, exist_ok=True)
    return session_dir / f"session-{digest}.json"


@contextmanager
def _session_lock(signature: str):
    """Serialize read-modify-write updates across MCP worker processes."""
    session_path = _resolve_session_env_path(signature)
    lock_path = session_path.with_suffix(".lock")
    handle = open(lock_path, "a+b")
    try:
        if os.name == "nt":
            handle.seek(0)
            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield session_path
    finally:
        try:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()


def _load_session_env(signature: str) -> dict:
    path = _resolve_session_env_path(signature)
    try:
        if path.exists():
            value = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(value, dict) and value.get("SIGNATURE") == signature:
                return value
    except (OSError, ValueError, json.JSONDecodeError):
        pass
    return {}


def get_session_config_value(signature: str, key: str, default=None):
    """Read one agent's runtime value without consulting another agent's state."""
    return _load_session_env(signature).get(key, default)


def write_session_config_values(signature: str, values: dict[str, Any]) -> None:
    """Atomically update one agent's isolated runtime configuration."""
    if not isinstance(values, dict):
        raise TypeError("values must be a dictionary")
    with _session_lock(signature) as path:
        current = _load_session_env(signature)
        current.update(values)
        current["SIGNATURE"] = signature
        descriptor, temporary = tempfile.mkstemp(
            prefix=f".{path.stem}-", suffix=".tmp", dir=path.parent
        )
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(current, handle, ensure_ascii=False, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)


def write_session_config_value(signature: str, key: str, value: Any) -> None:
    write_session_config_values(signature, {key: value})

def get_config_value(key: str, default=None): 
# 统一配置文件读取入口
    _RUNTIME_ENV = _load_runtime_env()
    if key in _RUNTIME_ENV:
        return _RUNTIME_ENV[key]
    return os.getenv(key, default)

def write_config_value(key: str, value: Any): 
# 把程序运行过程中产生的状态，写入 runtime env JSON 文件，“覆盖式写入”
    path = _resolve_runtime_env_path()
    if path is None:
        print(f"⚠️  WARNING: RUNTIME_ENV_PATH not set, config value '{key}' not persisted")
        return
    _RUNTIME_ENV = _load_runtime_env()
    _RUNTIME_ENV[key] = value
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(_RUNTIME_ENV, f, ensure_ascii=False, indent=4)
    except Exception as e:
        print(f"❌ Error writing config to {path}: {e}")

def extract_conversation(conversation: dict, output_type: str):
    """
    Extract information from a conversation payload.
    Args:
        conversation: A mapping that includes 'messages' (list of dicts or objects with attributes).
        output_type: 'final' to return the model's final answer content; 'all' to return the full messages list.
    Returns:
        For 'final': the final assistant content string if found, otherwise None.
        For 'all': the original messages list (or empty list if missing).
    """
    def get_field(obj, key, default=None):
        if isinstance(obj, dict):
            return obj.get(key, default)
        return getattr(obj, key, default)
    def get_nested(obj, path, default=None):
        current = obj
        for key in path:
            current = get_field(current, key, None)
            if current is None:
                return default
        return current
    messages = get_field(conversation, "messages", []) or []

    if output_type == "all":
        return messages

    if output_type == "final": # Prefer the last message with finish_reason == 'stop' and non-empty content.
        for msg in reversed(messages):
            finish_reason = get_nested(msg, ["response_metadata", "finish_reason"])
            content = get_field(msg, "content")
            if finish_reason == "stop" and isinstance(content, str) and content.strip():
                return content

        for msg in reversed(messages): # Fallback: last AI-like message with non-empty content and not a tool call.
            content = get_field(msg, "content")
            additional_kwargs = get_field(msg, "additional_kwargs", {}) or {}
            tool_calls = None
            if isinstance(additional_kwargs, dict):
                tool_calls = additional_kwargs.get("tool_calls")
            else:
                tool_calls = getattr(additional_kwargs, "tool_calls", None)

            is_tool_invoke = isinstance(tool_calls, list) # Tool messages often have 'tool_call_id' or 'name' (tool name)
            has_tool_call_id = get_field(msg, "tool_call_id") is not None
            tool_name = get_field(msg, "name")
            is_tool_message = has_tool_call_id or isinstance(tool_name, str)

            if not is_tool_invoke and not is_tool_message and isinstance(content, str) and content.strip():
                return content

        return None

    raise ValueError("output_type must be 'final' or 'all'")

def extract_tool_messages(conversation: dict):
    """
    Return all ToolMessage-like entries from the conversation.
    A ToolMessage is identified heuristically by having either:
      - a non-empty 'tool_call_id', or
      - a string 'name' (tool name) and no 'finish_reason' like normal AI messages
    Supports both dict-based and object-based messages. 
    """

    def get_field(obj, key, default=None):
        if isinstance(obj, dict):
            return obj.get(key, default)
        return getattr(obj, key, default)

    def get_nested(obj, path, default=None):
        current = obj
        for key in path:
            current = get_field(current, key, None)
            if current is None:
                return default
        return current

    messages = get_field(conversation, "messages", []) or []
    tool_messages = []
    for msg in messages:
        tool_call_id = get_field(msg, "tool_call_id")
        name = get_field(msg, "name")
        finish_reason = get_nested(msg, ["response_metadata", "finish_reason"])  # present for AIMessage
        # Treat as ToolMessage if it carries a tool_call_id, or looks like a tool response
        if tool_call_id or (isinstance(name, str) and not finish_reason): # tool_call_id 存在（强判定）｜ name 存在，但没有 finish_reason（弱判定）
            tool_messages.append(msg)  
    return tool_messages

def extract_first_tool_message_content(conversation: dict):
    """
    Return the content of the first ToolMessage if available, else None.
    """
    msgs = extract_tool_messages(conversation)
    if not msgs:
        return None

    first = msgs[0]
    if isinstance(first, dict):
        return first.get("content")
    return getattr(first, "content", None)
