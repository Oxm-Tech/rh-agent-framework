import pytest

from agent_framework import ProposalSpec, Tool, ToolKind, ToolRegistry, object_schema, tool
from agent_framework.tools import validate_arguments


@tool(description="Suma dos números", parameters=object_schema({"a": {"type": "number"}, "b": {"type": "number"}}, ["a", "b"]))
def sumar(a, b):
    return str(a + b)


def test_decorador_crea_herramienta_de_lectura():
    assert isinstance(sumar, Tool)
    assert sumar.name == "sumar"
    assert sumar.kind is ToolKind.READ
    assert sumar.func(a=1, b=2) == "3"
    assert sumar.definition().parameters["required"] == ["a", "b"]


def test_no_existe_el_modo_escritura_directa():
    with pytest.raises(ValueError, match="no existe un modo de escritura directa"):
        Tool(name="borrar", description="x", parameters=object_schema({}), func=lambda: "", kind="write")


def test_toda_herramienta_exige_nombre_y_descripcion():
    with pytest.raises(ValueError):
        Tool(name="x", description="", parameters=object_schema({}), func=lambda: "")


def test_registro_agrega_busca_y_rechaza_duplicados():
    reg = ToolRegistry([sumar])
    assert "sumar" in reg and len(reg) == 1
    assert reg.get("sumar") is sumar
    assert reg.get("nada") is None
    with pytest.raises(ValueError, match="Ya hay una herramienta"):
        reg.register(sumar)


def test_definiciones_solo_de_las_activas():
    otra = Tool(name="otra", description="d", parameters=object_schema({}), func=lambda: "ok")
    reg = ToolRegistry([sumar, otra])
    assert [d.name for d in reg.definitions(["otra"])] == ["otra"]
    assert [d.name for d in reg.definitions()] == ["sumar", "otra"]
    assert reg.definitions(["no_existe"]) == []


def test_validacion_de_argumentos():
    schema = object_schema({"n": {"type": "integer"}, "modo": {"type": "string", "enum": ["a", "b"]}}, ["n"])
    assert validate_arguments(schema, {"n": 3, "modo": "a"}) == []
    assert any("falta" in p for p in validate_arguments(schema, {}))
    assert any("tipo integer" in p for p in validate_arguments(schema, {"n": "3"}))
    assert any("tipo integer" in p for p in validate_arguments(schema, {"n": True}))  # un booleano no es entero
    assert any("uno de" in p for p in validate_arguments(schema, {"n": 1, "modo": "z"}))
    assert any("desconocido" in p for p in validate_arguments(schema, {"n": 1, "otro": 1}))


def test_propuesta_es_un_tipo_aparte():
    spec = ProposalSpec(title="t", execute=lambda: "hecho")
    assert spec.details == [] and spec.warnings == [] and spec.effects == []
