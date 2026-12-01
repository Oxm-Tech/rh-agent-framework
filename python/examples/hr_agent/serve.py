"""Ejemplo con interfaz web: agente de RR. HH. (datos ficticios) en http://127.0.0.1:8000

    python examples/hr_agent/serve.py --demo        # sin clave: modelo simulado
    python examples/hr_agent/serve.py               # con Claude (ANTHROPIC_API_KEY) o tu modelo (provider en el YAML)

Para exponerlo fuera de tu máquina (--host 0.0.0.0) es obligatorio definir CONFIRM_KEY.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PYTHON_ROOT = HERE.parent.parent
REPO = PYTHON_ROOT.parent
sys.path.insert(0, str(PYTHON_ROOT))

from agent_framework import load_env_file, serve  # noqa: E402
from examples.hr_agent.demo import DemoProvider  # noqa: E402
from examples.hr_agent.run import build_blueprint  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Agente de RR. HH. de ejemplo con interfaz web.")
    parser.add_argument("--demo", action="store_true", help="Usa un modelo simulado (no necesita clave).")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    load_env_file(REPO / ".env")
    try:
        blueprint = build_blueprint(DemoProvider() if args.demo else None)
        serve(blueprint, web_dir=REPO / "web", host=args.host, port=args.port, confirm_key=os.environ.get("CONFIRM_KEY") or None)
    except (RuntimeError, ValueError, FileNotFoundError) as exc:
        print(f"No se pudo iniciar: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
