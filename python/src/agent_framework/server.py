"""Servidor HTTP mínimo (solo biblioteca estándar) que expone el agente y sirve la interfaz de ``web/``.

API (la misma que implementa la versión de TypeScript, así un solo front sirve para las dos):

  GET  /api/info                          -> {name, provider, model, tools, knowledge, requires_confirm_key}
  POST /api/chat        {message, session_id}
                                          -> {text, proposals[], sources[], tool_runs[]}
  POST /api/proposals/<id>/confirm  {session_id}   (cabecera X-Confirm-Key si el servidor la exige)
                                          -> {ok, message}
  POST /api/proposals/<id>/cancel   {session_id}   -> {ok}

Seguridad:
  - Escucha en 127.0.0.1 por defecto. Si se expone en otra dirección, EXIGE ``CONFIRM_KEY`` (falla cerrado).
  - Confirmar una propuesta es la única acción que cambia datos y siempre pasa por una persona: el modelo no puede llamarla.
  - Límite de tamaño de petición, de mensaje y de conversaciones simultáneas; los errores internos no se exponen.
"""

from __future__ import annotations

import hmac
import json
import mimetypes
import re
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .agent import Agent
from .builder import AgentBlueprint

MAX_BODY_BYTES = 64 * 1024
MAX_MESSAGE_CHARS = 4000
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class SessionStore:
    """Una conversación (agente con memoria y propuestas propias) por ``session_id``, con caducidad y tope."""

    def __init__(self, factory: Callable[[], Agent], ttl_seconds: float = 3600, max_sessions: int = 200, clock: Callable[[], float] = time.time) -> None:
        self._factory, self._ttl, self._max, self._clock = factory, ttl_seconds, max_sessions, clock
        self._items: dict[str, tuple[Agent, threading.Lock, float]] = {}
        self._guard = threading.Lock()

    def get(self, session_id: str) -> tuple[Agent, threading.Lock]:
        now = self._clock()
        with self._guard:
            for sid in [s for s, (_, _, seen) in self._items.items() if now - seen > self._ttl]:
                del self._items[sid]
            if session_id not in self._items:
                if len(self._items) >= self._max:
                    oldest = min(self._items, key=lambda s: self._items[s][2])
                    del self._items[oldest]
                self._items[session_id] = (self._factory(), threading.Lock(), now)
            agent, lock, _ = self._items[session_id]
            self._items[session_id] = (agent, lock, now)
            return agent, lock

    def __len__(self) -> int:
        return len(self._items)


class AgentServer:
    def __init__(
        self,
        blueprint: AgentBlueprint,
        *,
        web_dir: str | Path | None = None,
        host: str = "127.0.0.1",
        port: int = 8000,
        confirm_key: str | None = None,
    ) -> None:
        if host not in LOOPBACK and not confirm_key:
            raise ValueError(
                "Para exponer el servidor fuera de esta máquina define CONFIRM_KEY: sin ella cualquiera en la red podría confirmar acciones."
            )
        self.blueprint = blueprint
        self.web_dir = Path(web_dir).resolve() if web_dir else None
        self.confirm_key = confirm_key or None
        self.sessions = SessionStore(blueprint.new_agent)
        self._serving = False
        self._httpd = ThreadingHTTPServer((host, port), self._handler_class())
        self.host, self.port = self._httpd.server_address[0], self._httpd.server_address[1]

    # --- ciclo de vida ---

    def serve_forever(self) -> None:
        self._serving = True
        self._httpd.serve_forever()

    def start_in_thread(self) -> threading.Thread:
        self._serving = True
        thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        thread.start()
        return thread

    def shutdown(self) -> None:
        if self._serving:  # BaseServer.shutdown() se queda esperando para siempre si nunca arrancó
            self._httpd.shutdown()
        self._httpd.server_close()

    # --- manejo de peticiones ---

    def _handler_class(self) -> type[BaseHTTPRequestHandler]:
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args: Any) -> None:  # silencioso: no se registran cuerpos ni cabeceras
                return

            def _send(self, status: int, payload: Any, content_type: str = "application/json; charset=utf-8") -> None:
                body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                self.wfile.write(body)

            def _read_json(self) -> dict[str, Any] | None:
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY_BYTES:
                    self._send(413, {"error": "La petición es demasiado grande."})
                    return None
                try:
                    data = json.loads(self.rfile.read(length) or b"{}")
                except (ValueError, UnicodeDecodeError):
                    self._send(400, {"error": "El cuerpo debe ser JSON válido."})
                    return None
                if not isinstance(data, dict):
                    self._send(400, {"error": "El cuerpo debe ser un objeto JSON."})
                    return None
                return data

            def do_GET(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                if path == "/api/info":
                    self._send(200, {**server.blueprint.info(), "requires_confirm_key": bool(server.confirm_key)})
                    return
                if path.startswith("/api/"):
                    self._send(404, {"error": "No existe."})
                    return
                self._static(path)

            def _static(self, path: str) -> None:
                if server.web_dir is None:
                    self._send(404, {"error": "No hay interfaz web configurada."})
                    return
                rel = "index.html" if path in ("", "/") else path.lstrip("/")
                target = (server.web_dir / rel).resolve()
                if server.web_dir not in target.parents or not target.is_file():
                    self._send(404, {"error": "No existe."})
                    return
                ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                self._send(200, target.read_bytes(), f"{ctype}; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ctype)

            def do_POST(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                data = self._read_json()
                if data is None:
                    return
                if path == "/api/chat":
                    self._chat(data)
                    return
                m = re.fullmatch(r"/api/proposals/([A-Za-z0-9]+)/(confirm|cancel)", path)
                if m:
                    self._proposal(m.group(1), m.group(2), data)
                    return
                self._send(404, {"error": "No existe."})

            def _session(self, data: dict[str, Any]) -> tuple[Agent, threading.Lock] | None:
                sid = data.get("session_id")
                if not isinstance(sid, str) or not SESSION_ID_RE.match(sid):
                    self._send(400, {"error": "Falta un session_id válido (8 a 64 letras, números, guion o guion bajo)."})
                    return None
                return server.sessions.get(sid)

            def _chat(self, data: dict[str, Any]) -> None:
                message = data.get("message")
                if not isinstance(message, str) or not message.strip():
                    self._send(400, {"error": "Falta «message»."})
                    return
                session = self._session(data)
                if session is None:
                    return
                agent, lock = session
                try:
                    with lock:
                        result = agent.run(message.strip()[:MAX_MESSAGE_CHARS])
                except RuntimeError as exc:  # configuración o conexión del modelo: el mensaje es seguro de mostrar
                    self._send(502, {"error": str(exc)})
                    return
                except Exception:  # noqa: BLE001 - nunca se exponen detalles internos
                    self._send(500, {"error": "Ocurrió un error procesando la petición."})
                    return
                self._send(
                    200,
                    {
                        "text": result.text,
                        "proposals": [p.to_public() for p in result.proposals],
                        "sources": result.sources,
                        "tool_runs": [{"name": r.name, "ok": r.ok, "arguments": r.arguments} for r in result.tool_runs],
                    },
                )

            def _proposal(self, proposal_id: str, action: str, data: dict[str, Any]) -> None:
                session = self._session(data)
                if session is None:
                    return
                agent, lock = session
                if action == "confirm":
                    if server.confirm_key and not hmac.compare_digest(self.headers.get("X-Confirm-Key", ""), server.confirm_key):
                        self._send(401, {"error": "Clave de confirmación incorrecta."})
                        return
                    with lock:
                        outcome = agent.confirm(proposal_id, approver="web")
                    self._send(200 if outcome.ok else 410, {"ok": outcome.ok, "message": outcome.message})
                else:
                    with lock:
                        cancelled = agent.cancel(proposal_id)
                    self._send(200, {"ok": cancelled})

        return Handler


def serve(blueprint: AgentBlueprint, *, web_dir: str | Path | None, host: str = "127.0.0.1", port: int = 8000, confirm_key: str | None = None) -> None:
    server = AgentServer(blueprint, web_dir=web_dir, host=host, port=port, confirm_key=confirm_key)
    print(f"Agente «{blueprint.config.name}» en http://{server.host}:{server.port}  (Ctrl+C para salir)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.shutdown()
