import json

from agent_framework import AuditLog, redact


# Todos los «secretos» de este archivo son valores FALSOS de prueba.
def test_oculta_campos_sensibles_por_nombre():
    out = redact({"api_key": "abc", "Authorization": "Bearer xyz", "nombre": "Empleado Ejemplo 1", "anidado": {"password": "p"}})
    assert out["api_key"] == out["Authorization"] == out["anidado"]["password"] == "[REDACTADO]"
    assert out["nombre"] == "Empleado Ejemplo 1"


def test_oculta_patrones_en_texto():
    text = "Escribe a usuario@example.org, tel 11 2233 4455 y usa sk-abcdefghijklmnop con Bearer abcdefgh12345678"
    out = redact(text)
    assert "usuario@example.org" not in out and "[correo]" in out
    assert "4455" not in out and "[número]" in out
    assert "sk-abcdefghijklmnop" not in out
    assert "abcdefgh12345678" not in out


def test_no_toca_texto_normal_ni_numeros_cortos():
    assert redact("Solicito 5 días del 2027-01-11 al 2027-01-15") == "Solicito 5 días del 2027-01-11 al 2027-01-15"
    assert redact(["EJ-001", 12, None, True]) == ["EJ-001", 12, None, True]


def test_las_fechas_no_se_confunden_con_telefonos():
    text = "Periodo: 2027-01-11 al 2027-01-15 (5 días hábiles)"
    assert redact(text) == text
    llamada = redact("Llámame al (11) 2233 4455")
    assert "[número]" in llamada and "2233" not in llamada and "4455" not in llamada
    assert redact("Cuenta 0000000000000000") == "Cuenta [número]"


def test_la_bitacora_guarda_en_memoria_y_en_archivo_redactado(tmp_path):
    path = tmp_path / "logs" / "audit.jsonl"
    log = AuditLog(path)
    log.event("tool_call", tool="x", arguments={"token": "secreto", "correo": "otro@example.org"})
    assert log.events[0]["arguments"]["token"] == "[REDACTADO]"
    line = json.loads(path.read_text(encoding="utf-8").strip())
    assert line["event"] == "tool_call"
    assert "secreto" not in path.read_text(encoding="utf-8")
    assert "otro@example.org" not in path.read_text(encoding="utf-8")
