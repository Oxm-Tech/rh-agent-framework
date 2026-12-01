"""Interfaz abstracta de proveedor de modelo."""

from __future__ import annotations

from abc import ABC, abstractmethod

from ..types import LLMResponse, Message, ToolDefinition


class LLMProvider(ABC):
    """Cualquier modelo que quiera usarse con el framework implementa esta interfaz.

    Un proveedor recibe el prompt del sistema, la conversación y las herramientas
    disponibles, y devuelve el texto y/o las herramientas que el modelo decidió usar.
    """

    #: Nombre corto del proveedor (aparece en los registros).
    name: str = "provider"

    @abstractmethod
    def complete(
        self,
        *,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        max_tokens: int = 1024,
    ) -> LLMResponse:
        """Hace UNA llamada al modelo. El ciclo de herramientas lo maneja el agente."""
