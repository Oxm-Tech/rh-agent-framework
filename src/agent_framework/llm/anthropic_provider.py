"""Proveedor para la API de Claude (SDK oficial de Anthropic).

La clave se lee de la variable de entorno ``ANTHROPIC_API_KEY`` y el modelo de
``ANTHROPIC_MODEL`` (o del YAML del agente). Nunca se escriben en archivos.
"""

from __future__ import annotations

import os
from typing import Any

from ..types import LLMResponse, Message, ToolCall, ToolDefinition
from .base import LLMProvider

#: Modelo por defecto. Se puede cambiar con ``ANTHROPIC_MODEL`` o en el YAML del agente.
DEFAULT_MODEL = "claude-sonnet-5-5"


def to_anthropic_tools(tools: list[ToolDefinition]) -> list[dict[str, Any]]:
    return [{"name": t.name, "description": t.description, "input_schema": t.parameters} for t in tools]


def to_anthropic_messages(messages: list[Message]) -> list[dict[str, Any]]:
    """Convierte los mensajes del framework al formato de Anthropic.

    Los resultados de herramientas consecutivos se agrupan en un solo mensaje de
    usuario con bloques ``tool_result``, como exige la API.
    """
    out: list[dict[str, Any]] = []
    for m in messages:
        if m.role == "user":
            out.append({"role": "user", "content": m.content})
        elif m.role == "assistant":
            blocks: list[dict[str, Any]] = []
            if m.content:
                blocks.append({"type": "text", "text": m.content})
            for call in m.tool_calls:
                blocks.append({"type": "tool_use", "id": call.id, "name": call.name, "input": call.arguments})
            out.append({"role": "assistant", "content": blocks or [{"type": "text", "text": ""}]})
        elif m.role == "tool":
            block = {"type": "tool_result", "tool_use_id": m.tool_call_id, "content": m.content}
            if m.is_error:
                block["is_error"] = True
            if out and out[-1]["role"] == "user" and isinstance(out[-1]["content"], list):
                out[-1]["content"].append(block)
            else:
                out.append({"role": "user", "content": [block]})
        else:
            raise ValueError(f"Rol de mensaje desconocido: {m.role!r}")
    return out


def parse_anthropic_response(response: Any) -> LLMResponse:
    """Convierte la respuesta del SDK (o un objeto equivalente) a ``LLMResponse``."""
    text_parts: list[str] = []
    calls: list[ToolCall] = []
    for block in getattr(response, "content", []) or []:
        kind = getattr(block, "type", None)
        if kind == "text":
            text_parts.append(getattr(block, "text", ""))
        elif kind == "tool_use":
            calls.append(ToolCall(id=block.id, name=block.name, arguments=dict(block.input or {})))
    return LLMResponse(text="".join(text_parts), tool_calls=calls, stop_reason=getattr(response, "stop_reason", "") or "")


class ClaudeProvider(LLMProvider):
    """Claude vía el SDK oficial. El cliente se crea al primer uso (o se inyecta en pruebas)."""

    name = "claude"

    def __init__(self, model: str | None = None, api_key: str | None = None, client: Any | None = None) -> None:
        self.model = model or os.environ.get("ANTHROPIC_MODEL") or DEFAULT_MODEL
        self._api_key = api_key
        self._client = client

    def _get_client(self) -> Any:
        if self._client is None:
            api_key = self._api_key or os.environ.get("ANTHROPIC_API_KEY")
            if not api_key:
                raise RuntimeError(
                    "Falta la clave de la API de Claude: define la variable de entorno ANTHROPIC_API_KEY "
                    "(copia .env.example a .env y complétala)."
                )
            try:
                import anthropic  # importación diferida: solo hace falta si se usa este proveedor
            except ImportError as exc:  # pragma: no cover - depende del entorno
                raise RuntimeError("Instala el SDK oficial: pip install anthropic") from exc
            self._client = anthropic.Anthropic(api_key=api_key)
        return self._client

    def complete(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        max_tokens: int = 1024,
    ) -> LLMResponse:
        kwargs: dict[str, Any] = {
            "model": self.model,
            "max_tokens": max_tokens,
            "system": system,
            "messages": to_anthropic_messages(messages),
        }
        if tools:
            kwargs["tools"] = to_anthropic_tools(tools)
        return parse_anthropic_response(self._get_client().messages.create(**kwargs))
