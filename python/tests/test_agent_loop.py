"""Ciclo del agente con un proveedor SIMULADO (no se llama a ninguna API)."""

import pytest

from agent_framework import (
    Agent,
    AgentConfig,
    AuditLog,
    MockProvider,
    ProposalSpec,
    Tool,
    ToolKind,
    ToolRegistry,
    object_schema,
)
from agent_framework.llm import text_response, tool_call_response


def build(script, *, tools=None, config=None, audit=None):
    registry = ToolRegistry(tools or [])
    cfg = config or AgentConfig(name="t", system_prompt="Eres un agente de prueba.", tools=[t.name for t in registry._tools.values()])
    provider = MockProvider(script)
    return Agent(provider=provider, registry=registry, config=cfg, audit=audit or AuditLog()), provider


def eco():
    calls = []

    def run(texto):
        calls.append(texto)
        return f"eco:{texto}"

    return Tool(name="eco", description="Repite", parameters=object_schema({"texto": {"type": "string"}}, ["texto"]), func=run), calls


def test_el_modelo_decide_la_herramienta_y_responde_con_su_resultado():
    t, calls = eco()
    agent, provider = build([tool_call_response("eco", {"texto": "hola"}), text_response("Dijo: eco:hola")], tools=[t])
    result = agent.run("repite hola")
    assert result.text == "Dijo: eco:hola" and result.stopped_by == "final"
    assert calls == ["hola"]
    assert [r.name for r in result.tool_runs] == ["eco"] and result.tool_runs[0].ok
    # el segundo turno del modelo ya vio el resultado de la herramienta
    roles = [m.role for m in provider.calls[1]["messages"]]
    assert roles == ["user", "assistant", "tool"]
    assert provider.calls[1]["messages"][-1].content == "eco:hola"
    # el modelo recibe las reglas de seguridad del framework junto al prompt del agente
    assert "NO la ejecutan" in provider.calls[0]["system"] and "Eres un agente de prueba." in provider.calls[0]["system"]


def test_respuesta_directa_sin_herramientas():
    agent, provider = build([text_response("Hola")], tools=[eco()[0]])
    assert agent.run("hola").text == "Hola"
    assert len(provider.calls) == 1


def test_limite_de_iteraciones_evita_bucles_infinitos():
    t, _ = eco()
    # el modelo pide una herramienta distinta cada vez, para siempre
    script = [tool_call_response("eco", {"texto": str(i)}, call_id=f"c{i}") for i in range(20)]
    cfg = AgentConfig(name="t", system_prompt="p", tools=["eco"], max_iterations=3, max_tool_calls=99)
    agent, provider = build(script, tools=[t], config=cfg)
    result = agent.run("hazlo")
    assert result.stopped_by == "max_iterations"
    assert len(provider.calls) == 3
    assert "límite" in result.text
    assert agent.memory.messages[-1].role == "assistant"  # el historial queda válido para el siguiente turno


def test_limite_de_llamadas_a_herramientas_pero_todas_reciben_respuesta():
    t, calls = eco()
    many = [tool_call_response("eco", {"texto": "a"}, "c1"), ]
    from agent_framework.types import LLMResponse, ToolCall

    burst = LLMResponse(tool_calls=[ToolCall(f"c{i}", "eco", {"texto": str(i)}) for i in range(5)], stop_reason="tool_use")
    cfg = AgentConfig(name="t", system_prompt="p", tools=["eco"], max_tool_calls=2)
    agent, provider = build([burst, text_response("listo")], tools=[t], config=cfg)
    result = agent.run("x")
    assert len(calls) == 2
    tool_msgs = [m for m in provider.calls[1]["messages"] if m.role == "tool"]
    assert len(tool_msgs) == 5  # las APIs exigen un resultado por cada llamada
    assert sum(m.is_error for m in tool_msgs) == 3
    assert result.text == "listo"


def test_la_misma_llamada_no_se_repite():
    t, calls = eco()
    agent, _ = build([tool_call_response("eco", {"texto": "x"}, "c1"), tool_call_response("eco", {"texto": "x"}, "c2"), text_response("ok")], tools=[t])
    agent.run("x")
    assert calls == ["x"]


def test_herramienta_desconocida_o_argumentos_invalidos_vuelven_al_modelo_como_error():
    t, calls = eco()
    agent, provider = build(
        [
            tool_call_response("no_existe", {}, "c1"),
            tool_call_response("eco", {}, "c2"),  # falta «texto»
            tool_call_response("eco", {"texto": 5}, "c3"),  # tipo equivocado
            text_response("me corrijo"),
        ],
        tools=[t],
    )
    result = agent.run("x")
    assert calls == [] and result.text == "me corrijo"
    errors = [m.content for m in provider.calls[-1]["messages"] if m.role == "tool"]
    assert "no existe" in errors[0] and "falta el parámetro" in errors[1] and "tipo string" in errors[2]


def test_una_herramienta_que_truena_no_rompe_el_ciclo_ni_filtra_detalles():
    def boom(**_):
        raise RuntimeError("clave interna FALSA sk-abcdefghijklmn")

    t = Tool(name="boom", description="falla", parameters=object_schema({}), func=boom)
    audit = AuditLog()
    agent, provider = build([tool_call_response("boom"), text_response("hubo un error")], tools=[t], audit=audit)
    result = agent.run("x")
    assert result.text == "hubo un error"
    msg = [m.content for m in provider.calls[1]["messages"] if m.role == "tool"][0]
    assert "RuntimeError" in msg and "sk-" not in msg


def test_el_yaml_no_puede_activar_herramientas_que_no_existen():
    with pytest.raises(ValueError, match="no están registradas"):
        Agent(provider=MockProvider([]), registry=ToolRegistry([]), config=AgentConfig(name="t", system_prompt="p", tools=["fantasma"]))


def test_solo_se_ofrecen_las_herramientas_activas_del_yaml():
    a, _ = eco()
    b = Tool(name="otra", description="d", parameters=object_schema({}), func=lambda: "x")
    cfg = AgentConfig(name="t", system_prompt="p", tools=["eco"])
    agent, provider = build([text_response("ok")], tools=[a, b], config=cfg)
    agent.run("x")
    assert provider.calls[0]["tools"] == ["eco"]
    agent2, _ = build([tool_call_response("otra"), text_response("ok")], tools=[a, b], config=cfg)
    result = agent2.run("x")
    assert result.tool_runs[0].ok is False  # «otra» está registrada pero no activa


# ---- confirmación humana dentro del ciclo ----


def proposal_tool():
    done = []

    def propose(cosa):
        def execute():
            done.append(cosa)
            return f"{cosa} hecha"

        return ProposalSpec(title=f"Hacer {cosa}", details=[f"Cosa: {cosa}"], effects=["cambia algo"], warnings=["revisa"], execute=execute)

    t = Tool(name="proponer_cosa", description="Propone", parameters=object_schema({"cosa": {"type": "string"}}, ["cosa"]), func=propose, kind=ToolKind.PROPOSE)
    return t, done


def test_una_herramienta_propose_nunca_ejecuta_sola():
    t, done = proposal_tool()
    agent, provider = build([tool_call_response("proponer_cosa", {"cosa": "X"}), text_response("Preparé la propuesta; confírmala.")], tools=[t])
    result = agent.run("haz X")
    assert done == [], "proponer no ejecuta"
    assert len(result.proposals) == 1 and result.tool_runs[0].proposal_id == result.proposals[0].id
    told_to_model = [m.content for m in provider.calls[1]["messages"] if m.role == "tool"][0]
    assert "NO se ha ejecutado nada" in told_to_model and "revisa" in told_to_model and "cambia algo" in told_to_model


def test_confirmar_ejecuta_una_vez_y_el_modelo_se_entera():
    t, done = proposal_tool()
    agent, provider = build(
        [tool_call_response("proponer_cosa", {"cosa": "X"}), text_response("Propuesta lista."), text_response("Perfecto, ya quedó.")],
        tools=[t],
    )
    proposal = agent.run("haz X").proposals[0]
    outcome = agent.confirm(proposal.id, approver="ana")
    assert outcome.ok and done == ["X"]
    assert not agent.confirm(proposal.id).ok and done == ["X"]
    agent.run("gracias")
    last_user = [m.content for m in provider.calls[-1]["messages"] if m.role == "user"]
    assert any("fue confirmada" in c for c in last_user)


def test_cancelar_no_ejecuta_y_queda_en_la_conversacion():
    t, done = proposal_tool()
    agent, provider = build([tool_call_response("proponer_cosa", {"cosa": "X"}), text_response("lista"), text_response("entendido")], tools=[t])
    proposal = agent.run("haz X").proposals[0]
    assert agent.cancel(proposal.id) is True
    assert done == []
    agent.run("ok")
    assert any("cancelada" in m.content for m in provider.calls[-1]["messages"] if m.role == "user")


def test_propose_puede_devolver_texto_si_falta_un_dato():
    t = Tool(name="p", description="d", parameters=object_schema({}), func=lambda: "Falta la fecha: pregúntala.", kind=ToolKind.PROPOSE)
    agent, provider = build([tool_call_response("p"), text_response("¿Qué fecha?")], tools=[t])
    result = agent.run("x")
    assert result.proposals == [] and result.tool_runs[0].ok
    assert [m.content for m in provider.calls[1]["messages"] if m.role == "tool"][0] == "Falta la fecha: pregúntala."


def test_cada_llamada_queda_en_la_bitacora_sin_secretos():
    t, _ = eco()
    audit = AuditLog()
    agent, _ = build([tool_call_response("eco", {"texto": "mi correo es usuario@example.org"}), text_response("ok")], tools=[t], audit=audit)
    agent.run("x")
    event = [e for e in audit.events if e["event"] == "tool_call"][0]
    assert event["tool"] == "eco" and event["ok"] is True
    assert "usuario@example.org" not in str(event)
