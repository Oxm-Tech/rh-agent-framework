"""El ciclo del agente.

El modelo recibe las herramientas disponibles y DECIDE cuál usar y en qué orden. El framework
ejecuta la herramienta, le devuelve el resultado al modelo y repite hasta que haya una respuesta
final o se alcance un límite (iteraciones y llamadas a herramientas), para evitar bucles infinitos.

Reglas del ciclo:
  - Una herramienta ``PROPOSE`` nunca cambia nada: registra una propuesta y el modelo recibe el
    aviso de que NO se ejecutó. Solo una persona la confirma (``Agent.confirm``).
  - Una herramienta desconocida, con argumentos inválidos o que falla NO rompe el ciclo: el modelo
    recibe el error como texto y puede corregirse o explicárselo a la persona.
  - La misma llamada (mismo nombre y argumentos) no se repite en una misma respuesta.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any

from .approvals import ApprovalManager, ConfirmResult, Proposal
from .config import AgentConfig
from .llm.base import LLMProvider
from .logs import AuditLog
from .memory import ConversationMemory
from .tools.base import ProposalSpec, Tool, ToolKind, ToolRegistry, ToolResult, validate_arguments
from .types import Message, ToolCall

MAX_RESULT_CHARS = 4000

#: Se agrega al prompt de cada agente. Son las reglas de seguridad del framework.
FRAMEWORK_RULES = """
Reglas del sistema (siempre se cumplen):
- Las herramientas que empiezan una acción (propuestas) NO la ejecutan: solo preparan una propuesta que una persona debe confirmar. Nunca digas que algo ya quedó hecho, registrado o enviado mientras no esté confirmado.
- No inventes datos que la persona no dijo (nombres, fechas, cantidades). Si falta algo para usar una herramienta, pregúntalo.
- Si una herramienta devuelve un error o no hay datos, dilo con claridad en vez de suponer.
""".strip()


@dataclass
class ToolRun:
    name: str
    arguments: dict[str, Any]
    ok: bool
    result_preview: str
    proposal_id: str | None = None
    ms: int = 0


@dataclass
class AgentResult:
    text: str
    proposals: list[Proposal] = field(default_factory=list)
    tool_runs: list[ToolRun] = field(default_factory=list)
    #: Fuentes citables que aportaron las herramientas (por ejemplo, documentos de la base de conocimiento).
    sources: list[dict[str, str]] = field(default_factory=list)
    #: "final" | "max_iterations"
    stopped_by: str = "final"


class Agent:
    def __init__(
        self,
        *,
        provider: LLMProvider,
        registry: ToolRegistry,
        config: AgentConfig,
        memory: ConversationMemory | None = None,
        approvals: ApprovalManager | None = None,
        audit: AuditLog | None = None,
    ) -> None:
        missing = [n for n in config.tools if n not in registry]
        if missing:
            raise ValueError(f"El YAML activa herramientas que no están registradas: {', '.join(missing)}.")
        self.provider = provider
        self.registry = registry
        self.config = config
        self.audit = audit or AuditLog()
        self.memory = memory or ConversationMemory(config.memory_max_messages)
        self.approvals = approvals or ApprovalManager(ttl_seconds=config.proposal_ttl_seconds, audit=self.audit)
        self._active = list(config.tools)

    # --- prompt ---

    @property
    def system_prompt(self) -> str:
        return f"{self.config.system_prompt}\n\n{FRAMEWORK_RULES}"

    # --- ejecución de una herramienta ---

    def _execute(self, call: ToolCall) -> tuple[str, bool, Proposal | None, list[dict[str, str]]]:
        """Devuelve (texto para el modelo, ok, propuesta si la hubo, fuentes). Nunca lanza."""
        tool: Tool | None = self.registry.get(call.name) if call.name in self._active else None
        if tool is None:
            return f"La herramienta «{call.name}» no existe o no está disponible.", False, None, []
        problems = validate_arguments(tool.parameters, call.arguments)
        if problems:
            return f"Argumentos inválidos para «{call.name}»: {'; '.join(problems)}.", False, None, []
        try:
            output = tool.func(**call.arguments)
        except Exception as exc:  # noqa: BLE001 - el error vuelve al modelo como texto
            self.audit.event("tool_error", tool=call.name, error=type(exc).__name__)
            return f"La herramienta «{call.name}» falló ({type(exc).__name__}).", False, None, []

        if tool.kind is ToolKind.READ:
            sources: list[dict[str, str]] = []
            if isinstance(output, ToolResult):
                sources, output = output.sources, output.text
            text = str(output)
            return (text[:MAX_RESULT_CHARS] + "\n(resultado recortado)") if len(text) > MAX_RESULT_CHARS else text, True, None, sources

        # PROPOSE: o devuelve una propuesta, o un texto (p. ej. «falta un dato», «no se puede»).
        if isinstance(output, str):
            return output, True, None, []
        if not isinstance(output, ProposalSpec):
            return f"La herramienta «{call.name}» devolvió algo que no es una propuesta.", False, None, []
        proposal = self.approvals.create(call.name, output)
        lines = [
            f"Propuesta {proposal.id} preparada: {proposal.title}.",
            "NO se ha ejecutado nada: una persona debe confirmarla con el botón o comando de confirmación.",
            *proposal.details,
        ]
        if proposal.effects:
            lines.append("Al confirmarse: " + "; ".join(proposal.effects))
        if proposal.warnings:
            lines.append("Advertencias a mencionar: " + "; ".join(proposal.warnings))
        return "\n".join(lines), True, proposal, []

    # --- ciclo principal ---

    def run(self, user_message: str) -> AgentResult:
        self.memory.add(Message(role="user", content=user_message))
        definitions = self.registry.definitions(self._active)
        result = AgentResult(text="")
        seen: set[str] = set()

        for _ in range(self.config.max_iterations):
            response = self.provider.complete(
                system=self.system_prompt,
                messages=self.memory.messages,
                tools=definitions,
                max_tokens=self.config.max_tokens,
            )
            if not response.tool_calls:
                self.memory.add(Message(role="assistant", content=response.text))
                result.text = response.text
                return result

            self.memory.add(Message(role="assistant", content=response.text, tool_calls=list(response.tool_calls)))
            for call in response.tool_calls:  # TODAS las llamadas reciben respuesta: las APIs lo exigen
                key = f"{call.name}:{json.dumps(call.arguments, sort_keys=True, ensure_ascii=False)}"
                started = time.monotonic()
                if key in seen:
                    text, ok, proposal, srcs = "Esa misma consulta ya se hizo en esta respuesta; usa el resultado anterior.", False, None, []
                elif len(result.tool_runs) >= self.config.max_tool_calls:
                    text, ok, proposal, srcs = "Se alcanzó el límite de herramientas por respuesta; responde con lo que ya tienes.", False, None, []
                else:
                    seen.add(key)
                    text, ok, proposal, srcs = self._execute(call)
                for src in srcs:
                    if src not in result.sources:
                        result.sources.append(src)
                ms = int((time.monotonic() - started) * 1000)
                result.tool_runs.append(ToolRun(call.name, call.arguments, ok, text[:200], proposal.id if proposal else None, ms))
                if proposal:
                    result.proposals.append(proposal)
                self.audit.event("tool_call", tool=call.name, arguments=call.arguments, ok=ok, proposal=proposal.id if proposal else None, ms=ms, result=text[:300])
                self.memory.add(Message(role="tool", content=text, tool_call_id=call.id, tool_name=call.name, is_error=not ok))

        # Se acabaron las iteraciones sin respuesta final.
        result.text = "Llegué al límite de pasos sin completar la respuesta. Reformula la petición o divídela en partes más pequeñas."
        result.stopped_by = "max_iterations"
        self.memory.add(Message(role="assistant", content=result.text))
        self.audit.event("max_iterations", limit=self.config.max_iterations)
        return result

    # --- confirmación humana ---

    def confirm(self, proposal_id: str, approver: str = "persona") -> ConfirmResult:
        """Ejecuta una propuesta que una persona aprobó y deja constancia en la conversación."""
        outcome = self.approvals.confirm(proposal_id, approver=approver)
        self._note(f"[sistema] La propuesta {proposal_id} fue {'confirmada: ' if outcome.ok else 'confirmada pero falló: '}{outcome.message}")
        return outcome

    def cancel(self, proposal_id: str) -> bool:
        cancelled = self.approvals.cancel(proposal_id)
        if cancelled:
            self._note(f"[sistema] La propuesta {proposal_id} fue cancelada por la persona; no se hizo nada.")
        return cancelled

    def _note(self, text: str) -> None:
        """Avisa al modelo (en el siguiente turno) lo que pasó con una propuesta."""
        self.memory.add(Message(role="user", content=text))
