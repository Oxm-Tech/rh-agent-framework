"""Ensamblado rápido: del YAML de un agente a un agente listo para usar.

    blueprint = load_blueprint("mi_agente/config.yaml", tools=[mi_herramienta])
    agent = blueprint.new_agent()           # memoria y propuestas propias (una por conversación)

El YAML decide el proveedor de modelo, las herramientas activas y la base de conocimiento; el código solo aporta las
herramientas propias. La base de conocimiento y el proveedor se comparten entre conversaciones.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from .agent import Agent
from .config import AgentConfig, load_agent_config
from .knowledge import KnowledgeBase, create_embedder
from .llm import LLMProvider, create_provider
from .logs import AuditLog
from .tools.base import Tool, ToolRegistry


@dataclass
class AgentBlueprint:
    config: AgentConfig
    provider: LLMProvider
    registry: ToolRegistry
    knowledge: KnowledgeBase | None = None
    audit: AuditLog | None = None

    def new_agent(self) -> Agent:
        """Un agente nuevo (memoria y propuestas propias) que comparte proveedor, herramientas y conocimiento."""
        return Agent(provider=self.provider, registry=self.registry, config=self.config, audit=self.audit)

    def info(self) -> dict:
        return {
            "name": self.config.name,
            "provider": self.provider.name,
            "model": getattr(self.provider, "model", None) or self.config.model,
            "tools": list(self.config.tools),
            "examples": list(self.config.examples),
            "knowledge": self.knowledge.stats() if self.knowledge else None,
        }


def load_blueprint(
    config_path: str | Path,
    *,
    tools: Iterable[Tool] = (),
    provider: LLMProvider | None = None,
    cache_dir: str | Path | None = None,
    audit: AuditLog | None = None,
) -> AgentBlueprint:
    """Lee el YAML y arma todo. ``provider`` permite inyectar uno (pruebas, demo); si no, se crea el del YAML."""
    config_path = Path(config_path)
    config = load_agent_config(config_path)
    registry = ToolRegistry(tools)

    knowledge: KnowledgeBase | None = None
    if config.knowledge:
        k = config.knowledge
        cache = Path(cache_dir) / "embeddings.json" if cache_dir else None
        knowledge = KnowledgeBase.from_directory(
            config_path.parent / str(k["path"]),
            embedder=create_embedder(str(k.get("embeddings", "hashing"))),
            cache_path=cache,
        )
        registry.register(knowledge.as_tool(top_k=int(k.get("top_k", 4)), max_chars=int(k.get("max_chars", 3500))))

    return AgentBlueprint(
        config=config,
        provider=provider or create_provider(config.provider, config.model),
        registry=registry,
        knowledge=knowledge,
        audit=audit,
    )
