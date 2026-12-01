"""PLANTILLA para un conector nuevo (no se usa en el MVP).

Copia este archivo, cámbiale el nombre y completa los TODO. Un conector real conecta con UN
sistema externo (una API REST, una hoja de cálculo en línea, un calendario, un sistema de
tickets…). Reglas:

1. Las credenciales se leen de variables de entorno (agrégalas, SIN valores, a ``.env.example``).
2. Toda herramienta que CAMBIE algo en el sistema es ``PROPOSE``: devuelve un ``ProposalSpec`` con
   lo que va a pasar y qué avisos dispara, y solo ejecuta dentro de ``execute`` tras la confirmación.
3. Las consultas son ``READ`` y solo devuelven los campos que el agente necesita (nada sensible de más).
4. Los errores de red se capturan y se devuelven como texto claro; nunca se imprimen claves.
5. Cada herramienta lleva una descripción útil: el modelo decide con ella cuándo usarla.
6. Pruébalo con un transporte simulado (ver ``tests/``): los tests no llaman a servicios reales.
"""

from __future__ import annotations

import os

from ..tools.base import ProposalSpec, Tool, ToolKind, object_schema
from .base import Connector


class PlantillaConector(Connector):
    name = "mi_sistema"  # TODO: nombre corto, en minúsculas; prefijo de las herramientas
    description = "TODO: qué sistema es y para qué sirve."

    def __init__(self) -> None:
        # TODO: lee aquí la configuración desde variables de entorno (nunca en el código).
        self._base_url = os.environ.get("MI_SISTEMA_BASE_URL", "")
        self._token = os.environ.get("MI_SISTEMA_TOKEN", "")

    # --- lectura ---

    def _consultar(self, consulta: str) -> str:
        raise NotImplementedError("TODO: llama a tu sistema y devuelve un resumen en texto.")

    # --- escritura (siempre como propuesta) ---

    def _proponer_cambio(self, identificador: str, nuevo_valor: str) -> ProposalSpec:
        def execute() -> str:
            raise NotImplementedError("TODO: aquí SÍ se llama al sistema, solo después de la confirmación.")

        return ProposalSpec(
            title=f"TODO: describe el cambio en {identificador}",
            details=[f"Nuevo valor: {nuevo_valor}"],
            effects=["TODO: qué avisos o procesos dispara este cambio en el sistema."],
            warnings=["TODO: qué debería revisar la persona antes de confirmar."],
            execute=execute,
        )

    def tools(self) -> list[Tool]:
        return [
            Tool(
                name=f"{self.name}_consultar",
                description="TODO: cuándo debe el modelo usar esta consulta.",
                parameters=object_schema({"consulta": {"type": "string"}}, ["consulta"]),
                func=self._consultar,
            ),
            Tool(
                name=f"{self.name}_proponer_cambio",
                description="TODO: prepara la PROPUESTA de un cambio; no lo ejecuta.",
                parameters=object_schema({"identificador": {"type": "string"}, "nuevo_valor": {"type": "string"}}, ["identificador", "nuevo_valor"]),
                func=self._proponer_cambio,
                kind=ToolKind.PROPOSE,
            ),
        ]
