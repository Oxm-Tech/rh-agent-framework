"""El agente de RR. HH. de ejemplo (datos ficticios), de punta a punta con un modelo simulado."""

import json
from datetime import date, timedelta

from agent_framework import AuditLog, MockProvider
from agent_framework.llm import text_response, tool_call_response
from examples.hr_agent.demo import DemoProvider
from examples.hr_agent.run import build_blueprint
from examples.hr_agent.tools import build_hr_tools, business_days

SHARED = __import__("pathlib").Path(__file__).resolve().parents[2] / "examples" / "hr-agent"
DATA = SHARED / "data"


def tools(tmp_path):
    return {t.name: t for t in build_hr_tools(DATA, tmp_path)}


def test_saldo_de_vacaciones(tmp_path):
    t = tools(tmp_path)["consultar_saldo_vacaciones"]
    assert "8 disponibles" in t.func("EJ-001")
    assert "4 disponibles" in t.func("ej-002")  # tolera minúsculas
    assert "No encontré" in t.func("EJ-999")


def test_dias_habiles():
    assert business_days(date(2027, 1, 11), date(2027, 1, 15)) == 5  # lunes a viernes
    assert business_days(date(2027, 1, 9), date(2027, 1, 10)) == 0  # fin de semana


def test_la_solicitud_valida_antes_de_proponer(tmp_path):
    t = tools(tmp_path)["registrar_solicitud_vacaciones"]
    assert "No encontré" in t.func("EJ-999", "2027-01-11", "2027-01-15")
    assert "AAAA-MM-DD" in t.func("EJ-001", "11/01/2027", "15/01/2027")
    assert "anterior" in t.func("EJ-001", "2027-01-15", "2027-01-11")
    assert "fin de semana" in t.func("EJ-001", "2027-01-09", "2027-01-10")
    assert "solo tiene 4 días" in t.func("EJ-002", "2027-01-11", "2027-01-22")  # pide 10, tiene 4


def test_la_solicitud_avisa_si_no_hay_anticipacion_y_no_escribe_hasta_confirmar(tmp_path):
    soon = date.today() + timedelta(days=1)
    while soon.weekday() >= 5:
        soon += timedelta(days=1)
    spec = tools(tmp_path)["registrar_solicitud_vacaciones"].func("EJ-001", soon.isoformat(), soon.isoformat())
    assert any("anticipación" in w for w in spec.warnings)
    assert not (tmp_path / "solicitudes.jsonl").exists()
    assert "Solicitud registrada" in spec.execute()
    assert json.loads((tmp_path / "solicitudes.jsonl").read_text(encoding="utf-8"))["empleado_id"] == "EJ-001"


def test_agente_completo_con_confirmacion_humana(tmp_path):
    provider = MockProvider(
        [
            tool_call_response("consultar_saldo_vacaciones", {"empleado_id": "EJ-003"}),
            text_response("Empleado Ejemplo 3 tiene 16 días disponibles."),
            tool_call_response("registrar_solicitud_vacaciones", {"empleado_id": "EJ-003", "fecha_inicio": "2027-02-01", "fecha_fin": "2027-02-05"}),
            text_response("Preparé la solicitud; confírmala."),
        ]
    )
    agent = build_blueprint(provider, output_dir=tmp_path, cache_dir=tmp_path, audit=AuditLog()).new_agent()
    assert "16 días" in agent.run("¿Cuántos días tiene EJ-003?").text
    result = agent.run("Regístrale vacaciones del 1 al 5 de febrero de 2027")
    assert len(result.proposals) == 1
    assert not (tmp_path / "solicitudes.jsonl").exists(), "nada se registra sin confirmar"
    outcome = agent.confirm(result.proposals[0].id, approver="prueba")
    assert outcome.ok and "5 días hábiles" in outcome.message
    assert (tmp_path / "solicitudes.jsonl").exists()


def test_cancelar_no_registra_nada(tmp_path):
    provider = MockProvider([tool_call_response("registrar_solicitud_vacaciones", {"empleado_id": "EJ-001", "fecha_inicio": "2027-03-01", "fecha_fin": "2027-03-02"}), text_response("lista")])
    agent = build_blueprint(provider, output_dir=tmp_path, cache_dir=tmp_path, audit=AuditLog()).new_agent()
    proposal = agent.run("registra").proposals[0]
    assert agent.cancel(proposal.id)
    assert not (tmp_path / "solicitudes.jsonl").exists()


def test_el_modo_demo_corre_sin_clave_y_cubre_las_tres_capacidades(tmp_path):
    agent = build_blueprint(DemoProvider(), output_dir=tmp_path, cache_dir=tmp_path, audit=AuditLog()).new_agent()
    assert "8 disponibles" in agent.run("¿Cuántos días de vacaciones tiene EJ-001?").text
    knowledge = agent.run("¿Cuál es la política de trabajo remoto?")
    assert "dos días por semana" in knowledge.text and knowledge.sources and knowledge.sources[0]["source"] == "politica-trabajo-remoto.md"
    assert "No tengo esa información" in agent.run("¿Cómo se prepara una paella valenciana?").text
    assert len(agent.run("Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15").proposals) == 1


def test_los_datos_del_ejemplo_son_ficticios():
    employees = json.loads((DATA / "employees.json").read_text(encoding="utf-8"))
    assert all(e["nombre"].startswith("Empleado Ejemplo") and e["id"].startswith("EJ-") for e in employees)
    texts = [(DATA / "employees.json").read_text(encoding="utf-8")] + [p.read_text(encoding="utf-8") for p in (SHARED / "knowledge").glob("*.md")]
    assert all("@" not in t for t in texts)
    assert all("ficticia" in p.read_text(encoding="utf-8").lower() for p in (SHARED / "knowledge").glob("*.md"))
