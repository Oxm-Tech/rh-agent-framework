"""Conectores: un módulo independiente por cada sistema externo.

Un conector agrupa las herramientas (``Tool``) que hablan con UN sistema (una API, una hoja de
cálculo en línea, un calendario, un sistema de tickets…). Así el agente no sabe nada del sistema:
solo ve herramientas con nombre, descripción y esquema.

Para agregar uno: ver ``template.py`` y ``docs/arquitectura.md``.
"""

from __future__ import annotations

from abc import ABC, abstractmethod

from ..tools.base import Tool


class Connector(ABC):
    #: Nombre corto del sistema (se usa como prefijo de las herramientas).
    name: str = "conector"
    description: str = ""

    @abstractmethod
    def tools(self) -> list[Tool]:
        """Las herramientas que este conector aporta al agente."""
