"""Bounded tool-calling loop for OpenAI-compatible and Claude forecasts."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

from predict_v2.tool_layer.agent_tools import AgentTools
from predict_v2.tool_layer.result_tool import TOOL_NAME, prediction_tool_schema, validate_submission


class ModelCallError(RuntimeError):
    def __init__(self, category: str, attempts: list[dict[str, Any]]):
        super().__init__(category)
        self.category = category
        self.attempts = attempts


def _reject_constant(_value: str) -> None:
    raise ValueError("nonfinite_json")


def _parse_message(message: dict) -> dict:
    calls = message.get("tool_calls")
    if calls is None:
        calls = []
    if not isinstance(calls, list) or len(calls) > 8:
        raise ValueError("invalid_tool_calls")
    ids = set()
    for call in calls:
        call_id, function = call["id"], call["function"]
        if (not isinstance(call_id, str) or not call_id or call_id in ids
                or not isinstance(function["name"], str)
                or not isinstance(function["arguments"], str)):
            raise ValueError("invalid_tool_call")
        ids.add(call_id)
    content = message.get("content")
    if content is not None and not isinstance(content, str):
        raise ValueError("invalid_model_content")
    result = {"role": "assistant", "content": content}
    if calls:
        result["tool_calls"] = [{"id": call["id"], "type": "function",
                                 "function": call["function"]} for call in calls]
    # Some reasoning providers require this field on later turns. It stays in memory.
    if isinstance(message.get("reasoning_content"), str):
        result["reasoning_content"] = message["reasoning_content"]
    return result


def _claude_message(payload: dict) -> dict:
    blocks = payload["content"]
    if not isinstance(blocks, list):
        raise ValueError("invalid_model_content")
    calls = [{"id": block["id"], "function": {
        "name": block["name"], "arguments": json.dumps(block["input"], ensure_ascii=False, allow_nan=False),
    }} for block in blocks if block["type"] == "tool_use"]
    content = "\n".join(block["text"] for block in blocks if block["type"] == "text")
    message = _parse_message({"content": content or None, "tool_calls": calls})
    # Replay native content verbatim, including any signed thinking blocks.
    message["claude_blocks"] = blocks
    return message


# 将内部消息与工具描述转换为 Claude Messages 格式，保留工具调用与结果的关联。
def _claude_body(body: dict) -> dict:
    system, *turns = body["messages"]
    messages = []
    for turn in turns:
        role = turn["role"]
        if role == "assistant":
            blocks = turn["claude_blocks"]
        elif role == "tool":
            role = "user"
            blocks = [{"type": "tool_result", "tool_use_id": turn["tool_call_id"], "content": turn["content"]}]
        else:
            blocks = [{"type": "text", "text": turn["content"]}]
        if messages and messages[-1]["role"] == role:
            messages[-1]["content"].extend(blocks)
        else:
            messages.append({"role": role, "content": list(blocks)})
    tools = [{"name": tool["name"], "description": tool["description"], "input_schema": tool["parameters"]}
             for tool in (schema["function"] for schema in body["tools"])]
    choice = body["tool_choice"]
    return {"model": body["model"], "max_tokens": 4096, "system": system["content"], "messages": messages,
            "tools": tools, "tool_choice": {"type": "auto"} if choice == "auto" else {
                "type": "tool", "name": choice["function"]["name"]}}


# 处理单轮请求、供应商响应和失败分类，并记录每次尝试以供排查。
def _request_turn(model: dict, api_key: str, body: dict, step: int, attempts: list[dict]) -> dict:
    endpoint = model["openai_base_url"].rstrip("/")
    claude = model.get("api_format") == "claude"
    headers = {"Content-Type": "application/json"}
    if claude:
        if not endpoint.endswith("/messages"):
            endpoint += "/messages" if endpoint.endswith("/v1") else "/v1/messages"
        headers.update({"x-api-key": api_key, "anthropic-version": "2023-06-01"})
        body = _claude_body(body)
    else:
        if not endpoint.endswith("/chat/completions"):
            endpoint += "/chat/completions"
        headers["Authorization"] = f"Bearer {api_key}"
    request = urllib.request.Request(endpoint, data=json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8"),
                                     headers=headers, method="POST")
    retries = model.get("max_retries", 2)
    for attempt in range(retries + 1):
        started = time.monotonic()
        audit = {"step": step, "attempt": attempt + 1, "started_at": datetime.now(timezone.utc).isoformat(),
                 "request_id": None, "http_status": None, "error_type": None}
        attempts.append(audit)
        retry = True
        try:
            with urllib.request.urlopen(request, timeout=model.get("timeout_seconds", 90)) as response:
                audit["http_status"] = response.status
                audit["request_id"] = response.headers.get("x-request-id") or response.headers.get("request-id")
                raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise ValueError("response_too_large")
            payload = json.loads(raw, parse_constant=_reject_constant)
            message = _claude_message(payload) if claude else _parse_message(payload["choices"][0]["message"])
            audit["tool_call_received"] = bool(message.get("tool_calls"))
            usage = payload.get("usage")
            if isinstance(usage, dict):
                audit["token_usage"] = {key: usage[key] for key in ("prompt_tokens", "completion_tokens", "total_tokens")
                                        if type(usage.get(key)) is int}
                if claude and type(usage.get("input_tokens")) is int and type(usage.get("output_tokens")) is int:
                    audit["token_usage"] = {"prompt_tokens": usage["input_tokens"],
                                            "completion_tokens": usage["output_tokens"],
                                            "total_tokens": usage["input_tokens"] + usage["output_tokens"]}
            return message
        except urllib.error.HTTPError as exc:
            audit.update(http_status=exc.code, error_type="api_error")
            retry = exc.code in (429, 500, 502, 503, 504)
            exc.close()
        except OSError:
            audit["error_type"] = "network_error"
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError):
            audit["error_type"] = "invalid_model_response"
        finally:
            audit["latency_ms"] = round((time.monotonic() - started) * 1000)
        if not retry or attempt == retries:
            raise ModelCallError(audit["error_type"], attempts)
        time.sleep(min(2 ** attempt, 8))
    raise ModelCallError("api_error", attempts)


def _arguments(call: dict) -> dict:
    try:
        arguments = json.loads(call["function"]["arguments"], parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        raise ValueError("invalid_tool_arguments") from None
    if not isinstance(arguments, dict):
        raise ValueError("invalid_tool_arguments")
    return arguments


# 解析模型提交的 JSON 参数并交给绑定工具，参数错误通过工具结果回传。
def _tool_reply(tools: AgentTools, call: dict, name: str) -> str:
    handler = tools.handlers.get(name)
    if handler is None:
        return json.dumps({"error": "unknown_tool"})
    try:
        return json.dumps(handler(**_arguments(call)), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError, ArithmeticError) as exc:
        # Only the declared arguments and numeric result may enter the tool transcript.
        error = str(exc) if type(exc) is ValueError else "invalid_tool_arguments"
        return json.dumps({"error": error}, ensure_ascii=False)


def call_prediction_tool(model: dict[str, Any], system_prompt: str, user_prompt: str,
                         tools: AgentTools, reference_close: float, max_steps: int) -> tuple[dict, dict, list[dict]]:
    api_key = os.environ.get(model["api_key_env"], "").strip()
    if not api_key:
        raise ModelCallError("missing_api_key", [])
    # 系统指令与用户消息进入对话，工具参数定义随请求发送。
    messages = [{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}]
    submission_tool = prediction_tool_schema()
    body = {"model": model["basemodel"], "messages": messages, "temperature": model.get("temperature", 0.1),
            "tools": [*tools.schemas, submission_tool]}
    attempts = []
    category = "submission_required"
    for step in range(1, max_steps + 1):
        body["tool_choice"] = "auto"
        # 最后一轮指定提交工具，要求模型基于已有证据完成预测。
        if step == max_steps:
            body["tool_choice"] = {"type": "function", "function": {"name": TOOL_NAME}}
            body["messages"] = [*messages, {"role": "user", "content":
                "请使用已取得的证据，立即调用 submit_prediction 提交预测和报告。"}]
            if model.get("api_format") != "claude":
                # Some compatible providers ignore a named choice while other tools are available.
                body["tools"] = [submission_tool]
        message = _request_turn(model, api_key, body, step, attempts)
        messages.append(message)
        calls = message.get("tool_calls", [])
        names = [call["function"]["name"] for call in calls]
        attempts[-1]["tools"] = [
            name if name in tools.handlers or name == TOOL_NAME else "unknown"
            for name in names
        ]
        if not calls:
            messages.append({"role": "user", "content": "Use the available tools and finish with submit_prediction."})
        for call, name in zip(calls, names):
            if name == TOOL_NAME:
                category = "invalid_submission"
                try:
                    if len(calls) != 1:
                        raise ValueError("submit_prediction_must_be_the_only_call_in_its_turn")
                    prediction, report = validate_submission(_arguments(call), reference_close)
                except ValueError as exc:
                    attempts[-1]["submission_error"] = str(exc)
                    content = json.dumps({"error": str(exc)})
                else:
                    return prediction, report, attempts
            else:
                content = _tool_reply(tools, call, name)
            messages.append({"role": "tool", "tool_call_id": call["id"], "content": content})
    raise ModelCallError(category, attempts)
