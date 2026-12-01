"""Conversión de mensajes y selección de proveedor. Sin red ni claves reales."""

import json

import pytest

from agent_framework import ClaudeProvider, OpenAICompatibleProvider, create_provider
from agent_framework.llm.anthropic_provider import DEFAULT_MODEL, parse_anthropic_response, to_anthropic_messages, to_anthropic_tools
from agent_framework.llm.openai_compatible import parse_openai_response, to_openai_messages, to_openai_tools
from agent_framework.types import Message, ToolCall, ToolDefinition

HISTORY = [
    Message(role="user", content="consulta"),
    Message(role="assistant", content="voy a revisar", tool_calls=[ToolCall("a1", "buscar", {"q": "x"}), ToolCall("a2", "otra", {})]),
    Message(role="tool", content="resultado 1", tool_call_id="a1", tool_name="buscar"),
    Message(role="tool", content="falló", tool_call_id="a2", tool_name="otra", is_error=True),
    Message(role="assistant", content="listo"),
]
TOOLS = [ToolDefinition(name="buscar", description="Busca", parameters={"type": "object", "properties": {}})]


def test_anthropic_agrupa_los_resultados_de_herramientas_en_un_mensaje_de_usuario():
    msgs = to_anthropic_messages(HISTORY)
    assert [m["role"] for m in msgs] == ["user", "assistant", "user", "assistant"]
    assert [b["type"] for b in msgs[1]["content"]] == ["text", "tool_use", "tool_use"]
    results = msgs[2]["content"]
    assert [b["tool_use_id"] for b in results] == ["a1", "a2"]
    assert results[1].get("is_error") is True and "is_error" not in results[0]
    assert to_anthropic_tools(TOOLS)[0] == {"name": "buscar", "description": "Busca", "input_schema": TOOLS[0].parameters}


def test_anthropic_parsea_texto_y_herramientas():
    class B:  # imita los bloques del SDK
        def __init__(self, **kw):
            self.__dict__.update(kw)

    response = B(content=[B(type="text", text="hola"), B(type="tool_use", id="t1", name="buscar", input={"q": 1})], stop_reason="tool_use")
    parsed = parse_anthropic_response(response)
    assert parsed.text == "hola" and parsed.tool_calls == [ToolCall("t1", "buscar", {"q": 1})] and parsed.stop_reason == "tool_use"


def test_claude_provider_usa_el_cliente_inyectado_y_el_modelo_por_defecto(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_MODEL", raising=False)
    seen = {}

    class Messages:
        def create(self, **kw):
            seen.update(kw)

            class R:
                content = []
                stop_reason = "end_turn"

            return R()

    class Client:
        messages = Messages()

    p = ClaudeProvider(client=Client())
    p.complete(system="s", messages=HISTORY[:1], tools=TOOLS, max_tokens=50)
    assert seen["model"] == DEFAULT_MODEL and seen["system"] == "s" and seen["max_tokens"] == 50 and "tools" in seen
    seen.clear()
    p.complete(system="s", messages=HISTORY[:1], tools=[], max_tokens=50)
    assert "tools" not in seen


def test_claude_provider_pide_la_clave_sin_inventarla(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with pytest.raises(RuntimeError, match="ANTHROPIC_API_KEY"):
        ClaudeProvider().complete(system="s", messages=HISTORY[:1], tools=[])


def test_el_modelo_de_claude_se_puede_cambiar_por_variable_de_entorno(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_MODEL", "otro-modelo")
    assert ClaudeProvider().model == "otro-modelo"
    assert ClaudeProvider(model="explicito").model == "explicito"


def test_openai_convierte_mensajes_y_herramientas():
    msgs = to_openai_messages("sistema", HISTORY)
    assert msgs[0] == {"role": "system", "content": "sistema"}
    assistant = msgs[2]
    assert [c["function"]["name"] for c in assistant["tool_calls"]] == ["buscar", "otra"]
    assert json.loads(assistant["tool_calls"][0]["function"]["arguments"]) == {"q": "x"}
    assert [m["role"] for m in msgs[3:5]] == ["tool", "tool"] and msgs[3]["tool_call_id"] == "a1"
    assert to_openai_tools(TOOLS)[0]["function"]["name"] == "buscar"


def test_openai_parsea_la_respuesta_y_tolera_argumentos_rotos():
    data = {"choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
        {"id": "x", "function": {"name": "buscar", "arguments": '{"q": "a"}'}},
        {"id": "y", "function": {"name": "otra", "arguments": "{no json"}},
    ]}}]}
    parsed = parse_openai_response(data)
    assert parsed.text == "" and parsed.tool_calls[0].arguments == {"q": "a"} and parsed.tool_calls[1].arguments == {}


def test_tu_propio_modelo_usa_la_url_y_el_modelo_configurados():
    captured = {}

    def transport(url, headers, body):
        captured.update(url=url, headers=headers, body=body)
        return {"choices": [{"message": {"content": "hola"}, "finish_reason": "stop"}]}

    p = OpenAICompatibleProvider(base_url="https://llm.example.com/v1/", model="mi-modelo", api_key="clave-de-prueba", transport=transport)
    result = p.complete(system="s", messages=HISTORY[:1], tools=TOOLS)
    assert result.text == "hola"
    assert captured["url"] == "https://llm.example.com/v1/chat/completions"
    assert captured["body"]["model"] == "mi-modelo" and captured["headers"]["Authorization"] == "Bearer clave-de-prueba"


def test_tu_propio_modelo_sin_clave_no_manda_authorization(monkeypatch):
    monkeypatch.delenv("CUSTOM_LLM_API_KEY", raising=False)
    captured = {}
    p = OpenAICompatibleProvider(base_url="https://llm.example.com/v1", model="m", transport=lambda u, h, b: captured.update(h=h) or {"choices": [{"message": {"content": ""}}]})
    p.complete(system="s", messages=HISTORY[:1], tools=[])
    assert "Authorization" not in captured["h"]


def test_tu_propio_modelo_exige_url_y_modelo(monkeypatch):
    monkeypatch.delenv("CUSTOM_LLM_BASE_URL", raising=False)
    monkeypatch.delenv("CUSTOM_LLM_MODEL", raising=False)
    with pytest.raises(RuntimeError, match="CUSTOM_LLM_BASE_URL"):
        OpenAICompatibleProvider().complete(system="s", messages=HISTORY[:1], tools=[])


def test_create_provider_elige_por_nombre():
    assert isinstance(create_provider("anthropic"), ClaudeProvider)
    assert isinstance(create_provider("openai_compatible"), OpenAICompatibleProvider)
    with pytest.raises(ValueError, match="Proveedor desconocido"):
        create_provider("otro")
