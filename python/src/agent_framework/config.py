"""Configuración: un archivo YAML por agente y un cargador simple de ``.env``."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml


@dataclass
class AgentConfig:
    name: str
    system_prompt: str
    #: ``anthropic`` (Claude, por defecto) u ``openai_compatible`` (tu propio modelo).
    provider: str = "anthropic"
    #: Modelo; si es ``None`` se usa el predeterminado del proveedor / la variable de entorno.
    model: str | None = None
    #: Herramientas activas (nombres registrados en el ``ToolRegistry``).
    tools: list[str] = field(default_factory=list)
    max_iterations: int = 6
    max_tool_calls: int = 8
    memory_max_messages: int = 20
    max_tokens: int = 1024
    proposal_ttl_seconds: int = 900
    #: Base de conocimiento (el «baúl»): ``{path, top_k, max_chars, embeddings}`` o ``None`` si el agente no la usa.
    knowledge: dict[str, Any] | None = None
    #: Preguntas de ejemplo que la interfaz muestra como atajos al empezar (opcional).
    examples: list[str] = field(default_factory=list)


def _require(data: dict[str, Any], key: str, kind: type) -> Any:
    if key not in data:
        raise ValueError(f"Falta «{key}» en la configuración del agente.")
    if not isinstance(data[key], kind):
        raise ValueError(f"«{key}» debe ser de tipo {kind.__name__}.")
    return data[key]


def load_agent_config(path: str | Path) -> AgentConfig:
    """Lee el YAML de un agente y valida lo básico."""
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict):
        raise ValueError("La configuración del agente debe ser un diccionario YAML.")
    tools = data.get("tools", [])
    if not isinstance(tools, list) or not all(isinstance(t, str) for t in tools):
        raise ValueError("«tools» debe ser una lista de nombres de herramientas.")
    cfg = AgentConfig(
        name=_require(data, "name", str),
        system_prompt=_require(data, "system_prompt", str).strip(),
        provider=str(data.get("provider", "anthropic")),
        model=data.get("model") or None,
        tools=tools,
        max_iterations=int(data.get("max_iterations", 6)),
        max_tool_calls=int(data.get("max_tool_calls", 8)),
        memory_max_messages=int(data.get("memory_max_messages", 20)),
        max_tokens=int(data.get("max_tokens", 1024)),
        proposal_ttl_seconds=int(data.get("proposal_ttl_seconds", 900)),
        knowledge=data.get("knowledge") or None,
        examples=[str(e) for e in data.get("examples", [])][:6],
    )
    if cfg.knowledge is not None and (not isinstance(cfg.knowledge, dict) or "path" not in cfg.knowledge):
        raise ValueError("«knowledge» debe ser un diccionario con al menos «path».")
    if cfg.max_iterations < 1 or cfg.max_tool_calls < 1:
        raise ValueError("max_iterations y max_tool_calls deben ser al menos 1.")
    return cfg


def load_env_file(path: str | Path = ".env") -> int:
    """Carga ``KEY=VALOR`` de un archivo ``.env`` en ``os.environ`` sin pisar lo que ya esté definido.

    Devuelve cuántas variables cargó. Si el archivo no existe, no hace nada.
    """
    p = Path(path)
    if not p.is_file():
        return 0
    loaded = 0
    for raw in p.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip("'\"")
        if key and value and key not in os.environ:
            os.environ[key] = value
            loaded += 1
    return loaded
