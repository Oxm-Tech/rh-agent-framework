"""Proveedor "trae tu propio modelo": cualquier servidor compatible con la API de
chat completions de OpenAI (modelos locales, gateways, otros proveedores).

Configuración solo por variables de entorno (o argumentos):
  - ``CUSTOM_LLM_BASE_URL``  URL base, por ejemplo la de tu servidor (termina antes de ``/chat/completions``).
  - ``CUSTOM_LLM_MODEL``     nombre del modelo en ese servidor.
  - ``CUSTOM_LLM_API_KEY``   clave, si tu servidor la pide (opcional).

No usa dependencias externas: solo la biblioteca estándar.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

from ..types import LLMResponse, Message, ToolCall, ToolDefinition
from .base import LLMProvider

Transport = Callable[[str, dict[str, str], dict[str, Any]], dict[str, Any]]


def to_openai_tools(tools: list[ToolDefinition]) -> list[dict[str, Any]]:
    return [{"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}} for t in tools]


def to_openai_messages(system: str, messages: list[Message]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for m in messages:
        if m.role == "user":
            out.append({"role": "user", "content": m.content})
        elif m.role == "assistant":
            msg: dict[str, Any] = {"role": "assistant", "content": m.content or None}
            if m.tool_calls:
                msg["tool_calls"] = [
                    {"id": c.id, "type": "function", "function": {"name": c.name, "arguments": json.dumps(c.arguments, ensure_ascii=False)}}
                    for c in m.tool_calls
                ]
            out.append(msg)
        elif m.role == "tool":
            out.append({"role": "tool", "tool_call_id": m.tool_call_id, "content": m.content})
        else:
            raise ValueError(f"Rol de mensaje desconocido: {m.role!r}")
    return out


def parse_openai_response(data: dict[str, Any]) -> LLMResponse:
    choice = (data.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    calls: list[ToolCall] = []
    for i, raw in enumerate(message.get("tool_calls") or []):
        fn = raw.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except json.JSONDecodeError:
            args = {}
        calls.append(ToolCall(id=raw.get("id") or f"call_{i}", name=fn.get("name", ""), arguments=args if isinstance(args, dict) else {}))
    return LLMResponse(text=message.get("content") or "", tool_calls=calls, stop_reason=choice.get("finish_reason") or "")


def _urllib_transport(url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310 - la URL la define quien configura el agente
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"El servidor del modelo respondió {exc.code}.") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError("No se pudo contactar al servidor del modelo.") from exc


class OpenAICompatibleProvider(LLMProvider):
    name = "openai_compatible"

    def __init__(
        self,
        base_url: str | None = None,
        model: str | None = None,
        api_key: str | None = None,
        transport: Transport | None = None,
    ) -> None:
        self.base_url = (base_url or os.environ.get("CUSTOM_LLM_BASE_URL") or "").rstrip("/")
        self.model = model or os.environ.get("CUSTOM_LLM_MODEL") or ""
        self._api_key = api_key if api_key is not None else os.environ.get("CUSTOM_LLM_API_KEY")
        self._transport = transport or _urllib_transport

    def complete(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        max_tokens: int = 1024,
    ) -> LLMResponse:
        if not self.base_url or not self.model:
            raise RuntimeError("Faltan CUSTOM_LLM_BASE_URL y CUSTOM_LLM_MODEL para usar tu propio modelo (ver .env.example).")
        body: dict[str, Any] = {
            "model": self.model,
            "max_tokens": max_tokens,
            "temperature": 0,
            "messages": to_openai_messages(system, messages),
        }
        if tools:
            body["tools"] = to_openai_tools(tools)
            body["tool_choice"] = "auto"
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        return parse_openai_response(self._transport(f"{self.base_url}/chat/completions", headers, body))
