from agent_framework import Agent, AgentConfig, MockProvider, ToolKind, ToolRegistry
from agent_framework.connectors import MockRecordsConnector
from agent_framework.connectors.template import PlantillaConector
from agent_framework.llm import text_response, tool_call_response


def test_el_conector_aporta_herramientas_de_lectura_y_propuesta():
    conn = MockRecordsConnector([{"id": 1, "titulo": "Ejemplo", "detalle": "uno"}])
    tools = {t.name: t for t in conn.tools()}
    assert tools["mock_buscar_registros"].kind is ToolKind.READ
    assert tools["mock_crear_registro"].kind is ToolKind.PROPOSE
    assert "Ejemplo" in tools["mock_buscar_registros"].func("ejemplo")
    assert "No encontré" in tools["mock_buscar_registros"].func("zzz")


def test_crear_un_registro_solo_ocurre_tras_confirmar():
    conn = MockRecordsConnector()
    registry = ToolRegistry()
    registry.register_connector(conn)
    cfg = AgentConfig(name="t", system_prompt="p", tools=registry.names())
    agent = Agent(
        provider=MockProvider([tool_call_response("mock_crear_registro", {"titulo": "Nuevo", "detalle": "d"}), text_response("Propuesta lista.")]),
        registry=registry,
        config=cfg,
    )
    proposal = agent.run("crea un registro").proposals[0]
    assert conn.records == []
    assert agent.confirm(proposal.id).ok
    assert conn.records[0]["titulo"] == "Nuevo"


def test_la_plantilla_es_importable_pero_no_hace_nada_real():
    import pytest

    t = {x.name: x for x in PlantillaConector().tools()}
    assert set(t) == {"mi_sistema_consultar", "mi_sistema_proponer_cambio"}
    with pytest.raises(NotImplementedError):
        t["mi_sistema_consultar"].func("x")
