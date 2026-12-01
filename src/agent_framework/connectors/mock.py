"""Conector SIMULADO de ejemplo: un "sistema externo" que vive en memoria.

Sirve para ver cómo se ve un conector sin depender de ningún servicio real. Tiene una
herramienta de lectura y una de escritura con confirmación humana (PROPOSE).
"""

from __future__ import annotations

import unicodedata
from typing import Any

from ..tools.base import ProposalSpec, Tool, ToolKind, object_schema
from .base import Connector


def _norm(text: str) -> str:
    return unicodedata.normalize("NFD", text.lower()).encode("ascii", "ignore").decode()


class MockRecordsConnector(Connector):
    name = "mock"
    description = "Sistema externo simulado (registros en memoria) para mostrar cómo se integra un conector."

    def __init__(self, records: list[dict[str, Any]] | None = None) -> None:
        self.records: list[dict[str, Any]] = list(records or [])

    # --- funciones de las herramientas ---

    def _search(self, texto: str) -> str:
        words = [w for w in _norm(texto).split() if len(w) >= 2]
        found = [r for r in self.records if all(w in _norm(f"{r.get('titulo', '')} {r.get('detalle', '')}") for w in words)]
        if not found:
            return "No encontré registros que coincidan."
        return "\n".join(f"- #{r['id']} {r['titulo']}: {r.get('detalle', '')}" for r in found[:10])

    def _propose_create(self, titulo: str, detalle: str = "") -> ProposalSpec:
        next_id = len(self.records) + 1

        def execute() -> str:
            self.records.append({"id": next_id, "titulo": titulo, "detalle": detalle})
            return f"Registro #{next_id} creado en el sistema simulado."

        return ProposalSpec(
            title=f"Crear registro en el sistema simulado: {titulo}",
            details=[f"Título: {titulo}", f"Detalle: {detalle or '(sin detalle)'}"],
            effects=["Se agrega un registro en memoria (no sale de este proceso)."],
            execute=execute,
        )

    # --- herramientas ---

    def tools(self) -> list[Tool]:
        return [
            Tool(
                name=f"{self.name}_buscar_registros",
                description="Busca registros en el sistema simulado por palabras del título o del detalle.",
                parameters=object_schema({"texto": {"type": "string", "description": "Palabras a buscar."}}, ["texto"]),
                func=self._search,
            ),
            Tool(
                name=f"{self.name}_crear_registro",
                description="Prepara la PROPUESTA de crear un registro en el sistema simulado. No lo crea: una persona debe confirmar.",
                parameters=object_schema(
                    {"titulo": {"type": "string"}, "detalle": {"type": "string"}},
                    ["titulo"],
                ),
                func=self._propose_create,
                kind=ToolKind.PROPOSE,
            ),
        ]
