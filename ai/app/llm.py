from __future__ import annotations

import json
import os
import time
from typing import Any, Callable, Optional, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from .tracing import record

T = TypeVar("T", bound=BaseModel)

ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
OPENAI_URL = "https://api.openai.com/v1/chat/completions"


def provider() -> str:
    forced = os.getenv("LLM_PROVIDER", "").lower()
    if forced in ("anthropic", "openai", "offline"):
        return forced
    if os.getenv("ANTHROPIC_API_KEY"):
        return "anthropic"
    if os.getenv("OPENAI_API_KEY"):
        return "openai"
    return "offline"


def model_name() -> str:
    if provider() == "anthropic":
        return os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
    if provider() == "openai":
        return os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    return "offline-rules"


class LLMError(RuntimeError):
    pass


def structured(feature: str, system: str, user: str, schema: type[T]) -> T:
    started = time.perf_counter()
    usage: dict[str, int] = {}
    ok = False
    try:
        if provider() == "anthropic":
            raw, usage = _anthropic_tool_call(system, user, schema)
        elif provider() == "openai":
            raw, usage = _openai_json(system, user, schema)
        else:
            raise LLMError("No LLM provider configured")
        result = schema.model_validate(raw)
        ok = True
        return result
    except (httpx.HTTPError, ValidationError, KeyError, json.JSONDecodeError) as exc:
        raise LLMError(str(exc)) from exc
    finally:
        record(feature, provider(), model_name(), started, usage, ok)


def _anthropic_tool_call(system: str, user: str, schema: type[BaseModel]):
    body = {
        "model": model_name(),
        "max_tokens": 1024,
        "system": system,
        "messages": [{"role": "user", "content": user}],
        "tools": [{"name": "answer", "description": "Return the result.", "input_schema": schema.model_json_schema()}],
        "tool_choice": {"type": "tool", "name": "answer"},
    }
    data = _post(ANTHROPIC_URL, body, _anthropic_headers())
    block = next(b for b in data["content"] if b["type"] == "tool_use")
    usage = {"input": data["usage"]["input_tokens"], "output": data["usage"]["output_tokens"]}
    return block["input"], usage


def _openai_json(system: str, user: str, schema: type[BaseModel]):
    body = {
        "model": model_name(),
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": schema.__name__, "schema": schema.model_json_schema()},
        },
    }
    data = _post(OPENAI_URL, body, {"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"})
    usage = {"input": data["usage"]["prompt_tokens"], "output": data["usage"]["completion_tokens"]}
    return json.loads(data["choices"][0]["message"]["content"]), usage


def run_tool_loop(
    feature: str,
    system: str,
    user: str,
    tools: list[dict[str, Any]],
    execute: Callable[[str, dict[str, Any]], Any],
    max_steps: int = 8,
) -> str:
    """Let the model call our tools until it answers in plain text.

    `tools` use JSON Schema for their inputs. `execute(name, args)` runs a tool
    and returns something JSON-serializable. Only Anthropic and OpenAI style
    tool calling are supported; the copilot falls back to its offline planner
    otherwise.
    """
    if provider() == "anthropic":
        return _anthropic_loop(feature, system, user, tools, execute, max_steps)
    if provider() == "openai":
        return _openai_loop(feature, system, user, tools, execute, max_steps)
    raise LLMError("No LLM provider configured")


def _anthropic_loop(feature, system, user, tools, execute, max_steps):
    messages: list[dict[str, Any]] = [{"role": "user", "content": user}]
    anthropic_tools = [{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools]
    for _ in range(max_steps):
        started = time.perf_counter()
        data = _post(
            ANTHROPIC_URL,
            {"model": model_name(), "max_tokens": 1024, "system": system, "messages": messages, "tools": anthropic_tools},
            _anthropic_headers(),
        )
        record(feature, "anthropic", model_name(), started,
               {"input": data["usage"]["input_tokens"], "output": data["usage"]["output_tokens"]}, True)
        messages.append({"role": "assistant", "content": data["content"]})
        calls = [b for b in data["content"] if b["type"] == "tool_use"]
        if not calls:
            return "".join(b.get("text", "") for b in data["content"] if b["type"] == "text").strip()
        results = []
        for call in calls:
            output = execute(call["name"], call["input"])
            results.append({"type": "tool_result", "tool_use_id": call["id"], "content": json.dumps(output)})
        messages.append({"role": "user", "content": results})
    return "I stopped after the maximum number of steps. Here is what I proposed so far."


def _openai_loop(feature, system, user, tools, execute, max_steps):
    messages: list[dict[str, Any]] = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    openai_tools = [{"type": "function", "function": t} for t in tools]
    for _ in range(max_steps):
        started = time.perf_counter()
        data = _post(
            OPENAI_URL,
            {"model": model_name(), "messages": messages, "tools": openai_tools},
            {"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"},
        )
        record(feature, "openai", model_name(), started,
               {"input": data["usage"]["prompt_tokens"], "output": data["usage"]["completion_tokens"]}, True)
        message = data["choices"][0]["message"]
        messages.append(message)
        calls = message.get("tool_calls") or []
        if not calls:
            return (message.get("content") or "").strip()
        for call in calls:
            args = json.loads(call["function"]["arguments"] or "{}")
            output = execute(call["function"]["name"], args)
            messages.append({"role": "tool", "tool_call_id": call["id"], "content": json.dumps(output)})
    return "I stopped after the maximum number of steps. Here is what I proposed so far."


def _anthropic_headers() -> dict[str, str]:
    return {
        "x-api-key": os.environ["ANTHROPIC_API_KEY"],
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }


def _post(url: str, body: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
    response = httpx.post(url, json=body, headers=headers, timeout=60)
    response.raise_for_status()
    return response.json()


def try_structured(feature: str, system: str, user: str, schema: type[T]) -> Optional[T]:
    if provider() == "offline":
        return None
    try:
        return structured(feature, system, user, schema)
    except LLMError:
        return None
