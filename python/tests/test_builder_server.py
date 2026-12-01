"""Ensamblado desde el YAML y servidor HTTP (con un proveedor simulado y sin red externa)."""

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from agent_framework import AgentServer, MockProvider, load_blueprint
from agent_framework.llm import text_response, tool_call_response
from agent_framework.server import SessionStore
from examples.hr_agent.demo import DemoProvider
from examples.hr_agent.run import build_blueprint

WEB = Path(__file__).resolve().parents[2] / "web"
SID = "sesion-de-prueba-1"


def call(server, method, path, body=None, headers=None):
    req = urllib.request.Request(
        f"http://127.0.0.1:{server.port}{path}",
        data=json.dumps(body).encode() if body is not None else (b"{}" if method == "POST" else None),
        headers={"Content-Type": "application/json", **(headers or {})},
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if r.headers["Content-Type"].startswith("application/json") else raw.decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


@pytest.fixture
def make_server(tmp_path):
    started = []

    def make(provider=None, confirm_key=None, web_dir=WEB):
        bp = build_blueprint(provider or DemoProvider(), output_dir=tmp_path / "out", cache_dir=tmp_path / "cache")
        server = AgentServer(bp, web_dir=web_dir, port=0, confirm_key=confirm_key)
        server.start_in_thread()
        started.append(server)
        return server

    yield make
    for s in started:
        s.shutdown()


def test_el_blueprint_arma_proveedor_herramientas_y_conocimiento(tmp_path):
    bp = build_blueprint(DemoProvider(), output_dir=tmp_path, cache_dir=tmp_path)
    assert "buscar_en_conocimiento" in bp.registry and bp.knowledge.stats()["documents"] == 4
    a, b = bp.new_agent(), bp.new_agent()
    assert a is not b and a.memory is not b.memory and a.approvals is not b.approvals  # una conversación no ve la de otra
    info = bp.info()
    assert info["name"].startswith("Asistente de RR. HH.") and info["knowledge"]["chunks"] > 4


def test_el_yaml_no_puede_activar_herramientas_inexistentes(tmp_path):
    cfg = tmp_path / "c.yaml"
    cfg.write_text("name: A\nsystem_prompt: x\ntools: [fantasma]\n", encoding="utf-8")
    with pytest.raises(ValueError, match="no están registradas"):
        load_blueprint(cfg, provider=MockProvider([])).new_agent()


def test_info_y_la_interfaz_web(make_server):
    s = make_server()
    status, info = call(s, "GET", "/api/info")
    assert status == 200 and info["requires_confirm_key"] is False and info["tools"] and info["knowledge"]["documents"] == 4
    status, html = call(s, "GET", "/")
    assert status == 200 and "<title>" in html
    assert call(s, "GET", "/app.js")[0] == 200
    assert call(s, "GET", "/../python/pyproject.toml")[0] == 404
    assert call(s, "GET", "/%2e%2e/python/pyproject.toml")[0] == 404
    assert call(s, "GET", "/api/otra")[0] == 404


def test_chat_con_fuentes_y_validaciones(make_server):
    s = make_server()
    status, r = call(s, "POST", "/api/chat", {"message": "¿Cuál es la política de trabajo remoto?", "session_id": SID})
    assert status == 200 and "dos días por semana" in r["text"] and r["sources"][0]["source"] == "politica-trabajo-remoto.md"
    assert r["tool_runs"][0]["name"] == "buscar_en_conocimiento"
    assert call(s, "POST", "/api/chat", {"message": "hola", "session_id": "x"})[0] == 400  # session_id inválido
    assert call(s, "POST", "/api/chat", {"session_id": SID})[0] == 400  # falta el mensaje
    assert call(s, "POST", "/api/chat", {"message": "   ", "session_id": SID})[0] == 400
    assert call(s, "POST", "/api/chat", {"message": "x" * 10, "session_id": "../etc/passwd"})[0] == 400


def test_confirmar_ejecuta_una_vez_y_cada_sesion_tiene_las_suyas(make_server, tmp_path):
    s = make_server()
    msg = {"message": "Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15", "session_id": SID}
    status, r = call(s, "POST", "/api/chat", msg)
    pid = r["proposals"][0]["id"]
    assert status == 200 and not (tmp_path / "out" / "solicitudes.jsonl").exists(), "proponer no registra nada"
    # otra sesión no puede confirmar la propuesta de ésta
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": "otra-sesion-xyz"})[0] == 410
    status, done = call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID})
    assert status == 200 and done["ok"] and "Solicitud registrada" in done["message"]
    assert (tmp_path / "out" / "solicitudes.jsonl").exists()
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID})[0] == 410  # un solo uso


def test_cancelar_no_registra_nada(make_server, tmp_path):
    s = make_server()
    _, r = call(s, "POST", "/api/chat", {"message": "Registra vacaciones para EJ-002 del 2027-01-11 al 2027-01-12", "session_id": SID})
    pid = r["proposals"][0]["id"]
    assert call(s, "POST", f"/api/proposals/{pid}/cancel", {"session_id": SID})[1] == {"ok": True}
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID})[0] == 410
    assert not (tmp_path / "out" / "solicitudes.jsonl").exists()


def test_la_clave_de_confirmacion_se_exige_cuando_esta_configurada(make_server, tmp_path):
    s = make_server(confirm_key="clave-de-prueba")
    assert call(s, "GET", "/api/info")[1]["requires_confirm_key"] is True
    _, r = call(s, "POST", "/api/chat", {"message": "Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15", "session_id": SID})
    pid = r["proposals"][0]["id"]
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID})[0] == 401
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID}, {"X-Confirm-Key": "mala"})[0] == 401
    assert not (tmp_path / "out" / "solicitudes.jsonl").exists()
    assert call(s, "POST", f"/api/proposals/{pid}/confirm", {"session_id": SID}, {"X-Confirm-Key": "clave-de-prueba"})[0] == 200


def test_exponer_el_servidor_sin_clave_falla_cerrado(tmp_path):
    bp = build_blueprint(DemoProvider(), output_dir=tmp_path, cache_dir=tmp_path)
    with pytest.raises(ValueError, match="CONFIRM_KEY"):
        AgentServer(bp, host="0.0.0.0", port=0)
    AgentServer(bp, host="0.0.0.0", port=0, confirm_key="k").shutdown()


def test_errores_del_modelo_no_exponen_detalles(make_server):
    class Falla(MockProvider):
        def complete(self, **kw):
            raise ValueError("detalle interno secreto")

    s = make_server(Falla([]))
    status, r = call(s, "POST", "/api/chat", {"message": "hola", "session_id": SID})
    assert status == 500 and "secreto" not in json.dumps(r)

    class SinClave(MockProvider):
        def complete(self, **kw):
            raise RuntimeError("Falta la clave de la API de Claude: define ANTHROPIC_API_KEY.")

    s2 = make_server(SinClave([]))
    status, r = call(s2, "POST", "/api/chat", {"message": "hola", "session_id": SID})
    assert status == 502 and "ANTHROPIC_API_KEY" in r["error"]


def test_cuerpo_invalido_o_demasiado_grande(make_server):
    s = make_server()
    req = urllib.request.Request(f"http://127.0.0.1:{s.port}/api/chat", data=b"no es json", method="POST", headers={"Content-Type": "application/json"})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=10)
    assert e.value.code == 400
    big = json.dumps({"message": "x" * 70000, "session_id": SID}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{s.port}/api/chat", data=big, method="POST", headers={"Content-Type": "application/json"})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=10)
    assert e.value.code == 413


def test_sesiones_caducan_y_tienen_tope():
    now = [0.0]
    made = []
    store = SessionStore(lambda: made.append(object()) or made[-1], ttl_seconds=10, max_sessions=2, clock=lambda: now[0])
    a1, _ = store.get("aaaaaaaa")
    assert store.get("aaaaaaaa")[0] is a1
    now[0] = 1
    store.get("bbbbbbbb")
    now[0] = 2
    store.get("cccccccc")  # tope de 2: sale la más antigua
    assert len(store) == 2 and store.get("aaaaaaaa")[0] is not a1
    now[0] = 100
    store.get("dddddddd")
    assert len(store) == 1  # el resto caducó
