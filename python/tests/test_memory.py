from agent_framework import ConversationMemory
from agent_framework.types import Message, ToolCall


def user(t):
    return Message(role="user", content=t)


def test_respeta_el_limite_de_mensajes():
    m = ConversationMemory(max_messages=4)
    for i in range(10):
        m.add(user(f"u{i}"))
    assert len(m) == 4
    assert [x.content for x in m.messages] == ["u6", "u7", "u8", "u9"]


def test_recortar_nunca_deja_un_resultado_de_herramienta_huerfano():
    m = ConversationMemory(max_messages=3)
    m.add(user("pregunta 1"))
    m.add(Message(role="assistant", tool_calls=[ToolCall("c1", "t", {})]))
    m.add(Message(role="tool", content="resultado", tool_call_id="c1"))
    m.add(Message(role="assistant", content="respuesta 1"))
    # hay 4 mensajes y el límite es 3: se descarta el primero y, como lo que queda empieza
    # en un assistant/tool, se sigue descartando hasta llegar a un mensaje de la persona
    assert all(x.role != "tool" for x in m.messages) or m.messages[0].role == "user"
    assert m.messages == [] or m.messages[0].role == "user"
    m.add(user("pregunta 2"))
    assert m.messages[0].role == "user"


def test_el_limite_debe_ser_positivo():
    import pytest

    with pytest.raises(ValueError):
        ConversationMemory(max_messages=0)


def test_clear_y_copia_defensiva():
    m = ConversationMemory(5)
    m.add(user("a"))
    snapshot = m.messages
    snapshot.append(user("intruso"))
    assert len(m) == 1
    m.clear()
    assert len(m) == 0
