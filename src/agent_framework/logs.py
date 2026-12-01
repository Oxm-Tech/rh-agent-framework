"""Registro de cada paso del agente, con redacción de datos sensibles.

Cada llamada a herramienta, propuesta y confirmación queda como una línea JSON. Antes de
escribir, ``redact`` enmascara claves, tokens, correos y números largos: el registro sirve
para auditar sin convertirse en una fuga de datos.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any

REDACTED = "[REDACTADO]"

#: Si el nombre de un campo contiene alguna de estas palabras, su valor se oculta completo.
SENSITIVE_KEY_PARTS = ("key", "token", "secret", "password", "passwd", "authorization", "credential", "bearer")

_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_BEARER_RE = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}")
_API_KEY_RE = re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b")
_LONG_SECRET_RE = re.compile(r"\b[A-Za-z0-9_-]{32,}\b")
_NUMBER_RE = re.compile(r"(?<![\w-])\+?\d[\d\s().-]{7,}\d(?![\w-])")


_ISO_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _mask_number(match: re.Match[str]) -> str:
    """Oculta teléfonos y números largos (9 dígitos o más); deja fechas ISO y cantidades cortas."""
    sin_fechas = _ISO_DATE_RE.sub("", match.group())
    return "[número]" if len(re.sub(r"\D", "", sin_fechas)) >= 9 else match.group()


def redact(value: Any) -> Any:
    """Devuelve una copia de ``value`` sin claves, tokens, correos ni números largos."""
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if any(part in str(k).lower() for part in SENSITIVE_KEY_PARTS):
                out[k] = REDACTED
            else:
                out[k] = redact(v)
        return out
    if isinstance(value, (list, tuple)):
        return [redact(v) for v in value]
    if isinstance(value, str):
        text = _BEARER_RE.sub(f"Bearer {REDACTED}", value)
        text = _API_KEY_RE.sub(REDACTED, text)
        text = _EMAIL_RE.sub("[correo]", text)
        text = _LONG_SECRET_RE.sub(REDACTED, text)
        return _NUMBER_RE.sub(_mask_number, text)
    return value


class AuditLog:
    """Bitácora de eventos. Siempre guarda en memoria (``events``); si se da ``path``, también en un archivo JSONL."""

    def __init__(self, path: str | Path | None = None, clock: Any = time.time) -> None:
        self.path = Path(path) if path else None
        self.events: list[dict[str, Any]] = []
        self._clock = clock

    def event(self, kind: str, **fields: Any) -> dict[str, Any]:
        entry = {"ts": round(self._clock(), 3), "event": kind, **redact(fields)}
        self.events.append(entry)
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry
