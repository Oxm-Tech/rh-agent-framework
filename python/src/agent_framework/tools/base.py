"""Herramientas: clase base, decorador y registro.

Hay SOLO dos tipos de herramienta, a propósito:

- ``READ``: consulta algo y devuelve texto. Se ejecuta sola dentro del ciclo del agente.
- ``PROPOSE``: prepara una acción que cambiaría algo y devuelve un ``ProposalSpec``.
  No cambia nada: queda esperando a que una PERSONA la confirme (ver ``approvals.py``).

No existe un tipo "escribe directo": un framework de agentes no debería poder cambiar
datos sin que alguien lo vea y lo autorice.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from ..types import ToolDefinition


class ToolKind(str, Enum):
    READ = "read"
    PROPOSE = "propose"


@dataclass
class ToolResult:
    """Resultado de una herramienta READ que además trae FUENTES (por ejemplo, documentos citados).

    El texto va al modelo; las fuentes se devuelven en ``AgentResult.sources`` para que la interfaz las muestre.
    """

    text: str
    sources: list[dict[str, str]] = field(default_factory=list)


@dataclass
class ProposalSpec:
    """Lo que una herramienta PROPOSE entrega: qué se va a hacer y cómo ejecutarlo si una persona confirma."""

    title: str
    execute: Callable[[], str]
    details: list[str] = field(default_factory=list)
    #: Cosas a revisar antes de confirmar (empalmes, datos que faltan, etc.).
    warnings: list[str] = field(default_factory=list)
    #: Qué dispara al ejecutarse (avisos, correos, cambios en otros sistemas).
    effects: list[str] = field(default_factory=list)


@dataclass
class Tool:
    name: str
    description: str
    #: Esquema JSON de los parámetros (``{"type": "object", "properties": {...}, "required": [...]}``).
    parameters: dict[str, Any]
    func: Callable[..., Any]
    kind: ToolKind = ToolKind.READ

    def __post_init__(self) -> None:
        try:
            self.kind = ToolKind(self.kind)
        except ValueError as exc:
            raise ValueError(
                f"Tipo de herramienta no permitido: {self.kind!r}. Usa READ para consultar o PROPOSE "
                "para cambiar algo con confirmación humana; no existe un modo de escritura directa."
            ) from exc
        if not self.name or not self.description:
            raise ValueError("Toda herramienta necesita nombre y descripción: el modelo decide con ellas.")

    def definition(self) -> ToolDefinition:
        return ToolDefinition(name=self.name, description=self.description, parameters=self.parameters)


def object_schema(properties: dict[str, dict[str, Any]], required: list[str] | None = None) -> dict[str, Any]:
    """Atajo para armar el esquema JSON de los parámetros."""
    return {"type": "object", "properties": properties, "required": required or []}


def tool(
    *,
    description: str,
    parameters: dict[str, Any] | None = None,
    name: str | None = None,
    kind: ToolKind | str = ToolKind.READ,
) -> Callable[[Callable[..., Any]], Tool]:
    """Decorador para declarar una herramienta a partir de una función.

        @tool(description="Suma dos números",
              parameters=object_schema({"a": {"type": "number"}, "b": {"type": "number"}}, ["a", "b"]))
        def sumar(a, b):
            return str(a + b)
    """

    def decorate(fn: Callable[..., Any]) -> Tool:
        return Tool(
            name=name or fn.__name__,
            description=description,
            parameters=parameters or object_schema({}),
            func=fn,
            kind=kind,  # type: ignore[arg-type]
        )

    return decorate


_JSON_TYPES: dict[str, tuple[type, ...]] = {
    "string": (str,),
    "integer": (int,),
    "number": (int, float),
    "boolean": (bool,),
    "array": (list,),
    "object": (dict,),
}


def validate_arguments(schema: dict[str, Any], arguments: dict[str, Any]) -> list[str]:
    """Validación mínima contra el esquema (campos requeridos, tipos y ``enum``).

    Devuelve la lista de problemas; vacía si todo está bien. No cubre todo JSON Schema:
    sirve para que el modelo reciba un error claro en vez de que la herramienta truene.
    """
    problems: list[str] = []
    properties = schema.get("properties", {})
    for name in schema.get("required", []):
        if name not in arguments or arguments[name] in (None, ""):
            problems.append(f"falta el parámetro «{name}»")
    for name, value in arguments.items():
        spec = properties.get(name)
        if spec is None:
            problems.append(f"parámetro desconocido «{name}»")
            continue
        expected = spec.get("type")
        if expected in _JSON_TYPES:
            ok = isinstance(value, _JSON_TYPES[expected]) and not (expected in ("integer", "number") and isinstance(value, bool))
            if not ok:
                problems.append(f"«{name}» debe ser de tipo {expected}")
                continue
        if "enum" in spec and value not in spec["enum"]:
            problems.append(f"«{name}» debe ser uno de: {', '.join(map(str, spec['enum']))}")
    return problems


class ToolRegistry:
    """Catálogo de herramientas disponibles. El agente solo usa las que su YAML activa."""

    def __init__(self, tools: Iterable[Tool] = ()) -> None:
        self._tools: dict[str, Tool] = {}
        for t in tools:
            self.register(t)

    def register(self, t: Tool) -> Tool:
        if t.name in self._tools:
            raise ValueError(f"Ya hay una herramienta llamada «{t.name}».")
        self._tools[t.name] = t
        return t

    def register_all(self, tools: Iterable[Tool]) -> None:
        for t in tools:
            self.register(t)

    def register_connector(self, connector: Any) -> None:
        """Registra todas las herramientas de un conector (ver ``agent_framework.connectors``)."""
        self.register_all(connector.tools())

    def get(self, name: str) -> Tool | None:
        return self._tools.get(name)

    def names(self) -> list[str]:
        return list(self._tools)

    def definitions(self, active: Iterable[str] | None = None) -> list[ToolDefinition]:
        names = list(active) if active is not None else self.names()
        return [self._tools[n].definition() for n in names if n in self._tools]

    def __contains__(self, name: object) -> bool:
        return name in self._tools

    def __len__(self) -> int:
        return len(self._tools)
