"""Tipos básicos compartidos por todo el framework.

Son independientes de cualquier proveedor de modelo: cada proveedor convierte
estos mensajes al formato de su API.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class ToolCall:
    """Una herramienta que el modelo decidió usar."""

    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class Message:
    """Un mensaje de la conversación.

    role:
      - "user": lo que escribe la persona.
      - "assistant": lo que responde el modelo (puede traer ``tool_calls``).
      - "tool": el resultado de una herramienta (lleva ``tool_call_id``).
    """

    role: str
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    tool_call_id: str | None = None
    tool_name: str | None = None
    is_error: bool = False


@dataclass
class ToolDefinition:
    """Lo que el modelo ve de una herramienta: nombre, descripción y esquema JSON."""

    name: str
    description: str
    parameters: dict[str, Any]


@dataclass
class LLMResponse:
    """Respuesta de un proveedor: texto y/o herramientas pedidas."""

    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    stop_reason: str = "end_turn"
