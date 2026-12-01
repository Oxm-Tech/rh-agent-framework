"""Proveedor simulado: responde con un guion. Sirve para pruebas y para el modo demo
(no llama a ninguna API)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from ..types import LLMResponse, Message, ToolCall, ToolDefinition
from .base import LLMProvider

Step = LLMResponse | Callable[[list[Message]], LLMResponse]


def text_response(text: str) -> LLMResponse:
    return LLMResponse(text=text, stop_reason="end_turn")


def tool_call_response(name: str, arguments: dict[str, Any] | None = None, call_id: str | None = None, text: str = "") -> LLMResponse:
    return LLMResponse(
        text=text,
        tool_calls=[ToolCall(id=call_id or f"call_{name}", name=name, arguments=arguments or {})],
        stop_reason="tool_use",
    )


class MockProvider(LLMProvider):
    """Devuelve las respuestas del guion, en orden. Guarda cada llamada en ``calls``."""

    name = "mock"

    def __init__(self, script: list[Step]) -> None:
        self._script = list(script)
        self.calls: list[dict[str, Any]] = []

    def complete(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        max_tokens: int = 1024,
    ) -> LLMResponse:
        self.calls.append({"system": system, "messages": list(messages), "tools": [t.name for t in tools]})
        if not self._script:
            raise AssertionError("El proveedor simulado se quedó sin respuestas en el guion.")
        step = self._script.pop(0)
        return step(messages) if callable(step) else step
