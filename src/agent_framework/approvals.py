"""Confirmación humana (human in the loop).

El modelo y las herramientas SOLO pueden *proponer* una acción. Aquí se guarda la propuesta
(qué se va a hacer, con qué datos, qué dispara y qué hay que revisar) junto con la función que
la ejecutaría. Nada se ejecuta hasta que una persona la confirma con ``confirm``.

Garantías:
  - Una propuesta sirve UNA sola vez (se quita de la lista antes de ejecutarse: un doble clic no la repite).
  - Caduca (``ttl_seconds``) y hay un tope de propuestas pendientes.
  - Cada propuesta, confirmación, cancelación y error queda en la bitácora.
  - Un error al ejecutar no se oculta ni se reintenta solo.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .logs import AuditLog
from .tools.base import ProposalSpec

PENDING, CONFIRMED, CANCELLED, EXPIRED, FAILED = "pending", "confirmed", "cancelled", "expired", "failed"


@dataclass
class Proposal:
    id: str
    tool_name: str
    title: str
    details: list[str]
    warnings: list[str]
    effects: list[str]
    created_at: float
    expires_at: float
    status: str = PENDING
    _execute: Callable[[], str] = field(default=lambda: "", repr=False)

    def to_public(self) -> dict[str, Any]:
        """Lo que se le muestra a la persona (sin la función que ejecuta)."""
        return {
            "id": self.id,
            "tool": self.tool_name,
            "title": self.title,
            "details": self.details,
            "warnings": self.warnings,
            "effects": self.effects,
            "status": self.status,
            "expires_at": self.expires_at,
        }


@dataclass
class ConfirmResult:
    ok: bool
    message: str
    status: str


class ApprovalManager:
    def __init__(
        self,
        ttl_seconds: float = 900,
        max_pending: int = 50,
        audit: AuditLog | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.ttl_seconds = ttl_seconds
        self.max_pending = max_pending
        self.audit = audit or AuditLog()
        self._clock = clock
        self._pending: dict[str, Proposal] = {}

    # --- internos ---

    def _purge(self) -> None:
        now = self._clock()
        for pid in [p.id for p in self._pending.values() if p.expires_at <= now]:
            expired = self._pending.pop(pid)
            expired.status = EXPIRED
            self.audit.event("proposal_expired", id=pid, tool=expired.tool_name)

    # --- API ---

    def create(self, tool_name: str, spec: ProposalSpec) -> Proposal:
        self._purge()
        if len(self._pending) >= self.max_pending:
            oldest = min(self._pending.values(), key=lambda p: p.created_at)
            self._pending.pop(oldest.id)
            self.audit.event("proposal_dropped", id=oldest.id, reason="límite de propuestas pendientes")
        now = self._clock()
        proposal = Proposal(
            id=uuid.uuid4().hex[:12],
            tool_name=tool_name,
            title=spec.title,
            details=list(spec.details),
            warnings=list(spec.warnings),
            effects=list(spec.effects),
            created_at=now,
            expires_at=now + self.ttl_seconds,
            _execute=spec.execute,
        )
        self._pending[proposal.id] = proposal
        self.audit.event("proposal_created", id=proposal.id, tool=tool_name, title=spec.title, details=spec.details, effects=spec.effects)
        return proposal

    def pending(self) -> list[Proposal]:
        self._purge()
        return list(self._pending.values())

    def get(self, proposal_id: str) -> Proposal | None:
        self._purge()
        return self._pending.get(proposal_id)

    def confirm(self, proposal_id: str, approver: str = "persona") -> ConfirmResult:
        """Ejecuta la propuesta. Solo se llama desde una acción humana (botón, ``s`` en la terminal, etc.)."""
        self._purge()
        proposal = self._pending.pop(proposal_id, None)  # se quita ANTES de ejecutar: un solo uso
        if proposal is None:
            return ConfirmResult(False, "La propuesta ya no existe o caducó. Pídele al agente que la prepare de nuevo.", EXPIRED)
        try:
            message = proposal._execute()
        except Exception as exc:  # noqa: BLE001 - se informa sin exponer detalles internos
            proposal.status = FAILED
            self.audit.event("proposal_failed", id=proposal.id, tool=proposal.tool_name, approver=approver, error=type(exc).__name__)
            return ConfirmResult(False, "No se pudo ejecutar la acción. No se repitió ni se guardó nada a medias; puedes pedirla otra vez.", FAILED)
        proposal.status = CONFIRMED
        self.audit.event("proposal_confirmed", id=proposal.id, tool=proposal.tool_name, approver=approver, result=str(message)[:300])
        return ConfirmResult(True, str(message), CONFIRMED)

    def cancel(self, proposal_id: str) -> bool:
        self._purge()
        proposal = self._pending.pop(proposal_id, None)
        if proposal is None:
            return False
        proposal.status = CANCELLED
        self.audit.event("proposal_cancelled", id=proposal.id, tool=proposal.tool_name)
        return True
