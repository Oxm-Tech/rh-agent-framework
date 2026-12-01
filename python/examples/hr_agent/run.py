"""Ejemplo en la terminal: agente de RR. HH. con datos ficticios.

    python examples/hr_agent/run.py                      # con Claude (necesita ANTHROPIC_API_KEY)
    python examples/hr_agent/run.py --provider openai_compatible   # con tu propio modelo
    python examples/hr_agent/run.py --demo               # sin clave: modelo simulado

Cuando el agente prepara una propuesta, aquí TÚ decides si se ejecuta (s/n).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PYTHON_ROOT = HERE.parent.parent
REPO = PYTHON_ROOT.parent
SHARED = REPO / "examples" / "hr-agent"
sys.path.insert(0, str(PYTHON_ROOT))  # permite correr el archivo directo, sin instalar el paquete de ejemplos

from agent_framework import AgentBlueprint, AuditLog, LLMProvider, create_provider, load_blueprint, load_env_file  # noqa: E402
from examples.hr_agent.demo import DemoProvider  # noqa: E402
from examples.hr_agent.tools import build_hr_tools  # noqa: E402


def build_blueprint(provider: LLMProvider | None = None, *, output_dir: str | Path | None = None, cache_dir: str | Path | None = None, audit: AuditLog | None = None) -> AgentBlueprint:
    """Arma el agente de ejemplo desde el YAML compartido. Los tests lo usan con un proveedor simulado."""
    return load_blueprint(
        SHARED / "config.yaml",
        tools=build_hr_tools(SHARED / "data", output_dir or HERE / "output"),
        provider=provider,
        cache_dir=cache_dir if cache_dir is not None else REPO / ".cache",
        audit=audit or AuditLog(REPO / "logs" / "hr_agent.jsonl"),
    )


def print_proposal(proposal) -> None:  # noqa: ANN001
    print(f"\n  PROPUESTA: {proposal.title}")
    for line in proposal.details:
        print(f"    - {line}")
    for line in proposal.effects:
        print(f"    * Al confirmar: {line}")
    for line in proposal.warnings:
        print(f"    ! Revisa: {line}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Agente de RR. HH. de ejemplo (datos ficticios).")
    parser.add_argument("--provider", choices=["anthropic", "openai_compatible"], help="Sobrescribe el proveedor del YAML.")
    parser.add_argument("--demo", action="store_true", help="Usa un modelo simulado (no necesita clave).")
    args = parser.parse_args()

    load_env_file(REPO / ".env")
    try:
        provider = DemoProvider() if args.demo else (create_provider(args.provider) if args.provider else None)
        agent = build_blueprint(provider).new_agent()
    except (RuntimeError, ValueError, FileNotFoundError) as exc:
        print(f"No se pudo iniciar: {exc}")
        return 1

    print("Agente de RR. HH. de ejemplo (datos ficticios). Escribe «salir» para terminar.")
    print("Ejemplos: «¿Cuántos días de vacaciones tiene EJ-002?» · «¿Cuál es la política de trabajo remoto?» · «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15»")

    while True:
        try:
            question = input("\nTú: ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return 0
        if question.lower() in {"salir", "exit", "quit"}:
            return 0
        if not question:
            continue
        try:
            result = agent.run(question)
        except RuntimeError as exc:
            print(f"Error: {exc}")
            continue
        print(f"\nAgente: {result.text}")
        if result.sources:
            print("  Fuentes: " + " · ".join(dict.fromkeys(f"{s['title']} ({s['source']})" for s in result.sources)))
        for proposal in result.proposals:
            print_proposal(proposal)
            answer = input("  ¿Confirmas esta acción? (s/n): ").strip().lower()
            if answer in {"s", "si", "sí"}:
                print(f"  → {agent.confirm(proposal.id, approver='terminal').message}")
            else:
                agent.cancel(proposal.id)
                print("  → Cancelada; no se hizo nada.")


if __name__ == "__main__":
    raise SystemExit(main())
