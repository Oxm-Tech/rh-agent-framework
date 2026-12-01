"""rh-agent-framework: núcleo mínimo para agentes de IA con herramientas y confirmación humana."""

from __future__ import annotations

from .agent import Agent, AgentResult, ToolRun
from .approvals import ApprovalManager, ConfirmResult, Proposal
from .config import AgentConfig, load_agent_config, load_env_file
from .llm import ClaudeProvider, LLMProvider, MockProvider, OpenAICompatibleProvider, create_provider
from .logs import AuditLog, redact
from .memory import ConversationMemory
from .tools import ProposalSpec, Tool, ToolKind, ToolRegistry, object_schema, tool

__version__ = "0.1.0"

__all__ = [
    "Agent",
    "AgentConfig",
    "AgentResult",
    "ApprovalManager",
    "AuditLog",
    "ClaudeProvider",
    "ConfirmResult",
    "ConversationMemory",
    "LLMProvider",
    "MockProvider",
    "OpenAICompatibleProvider",
    "Proposal",
    "ProposalSpec",
    "Tool",
    "ToolKind",
    "ToolRegistry",
    "ToolRun",
    "create_provider",
    "load_agent_config",
    "load_env_file",
    "object_schema",
    "redact",
    "tool",
]
