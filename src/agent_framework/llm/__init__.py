"""Proveedores de modelo."""

from __future__ import annotations

from .anthropic_provider import DEFAULT_MODEL, ClaudeProvider
from .base import LLMProvider
from .mock import MockProvider, text_response, tool_call_response
from .openai_compatible import OpenAICompatibleProvider

PROVIDERS = ("anthropic", "openai_compatible")


def create_provider(provider: str = "anthropic", model: str | None = None) -> LLMProvider:
    """Crea el proveedor que pide el YAML del agente.

    - ``anthropic``: Claude (modelo por defecto, cambiable con ``ANTHROPIC_MODEL`` o ``model``).
    - ``openai_compatible``: tu propio modelo detrás de una API compatible (ver ``.env.example``).
    """
    if provider == "anthropic":
        return ClaudeProvider(model=model)
    if provider == "openai_compatible":
        return OpenAICompatibleProvider(model=model)
    raise ValueError(f"Proveedor desconocido: {provider!r}. Opciones: {', '.join(PROVIDERS)}.")


__all__ = [
    "DEFAULT_MODEL",
    "PROVIDERS",
    "ClaudeProvider",
    "LLMProvider",
    "MockProvider",
    "OpenAICompatibleProvider",
    "create_provider",
    "text_response",
    "tool_call_response",
]
