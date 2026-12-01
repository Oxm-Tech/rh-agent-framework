"""Ejemplo ejecutable: agente de RR. HH. con datos ficticios, en la terminal.

    python examples/hr_agent/run.py                       # con Claude (necesita ANTHROPIC_API_KEY)
    python examples/hr_agent/run.py --provider openai_compatible   # con tu propio modelo
    python examples/hr_agent/run.py --demo                # sin clave: respuestas guionadas

Cuando el agente prepara una propuesta, aquí en la terminal TÚ decides si se ejecuta (s/n).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT))  # permite correr el archivo directo, sin instalar el paquete de ejemplos

from agent_framework import (  # noqa: E402
    Agent,
    AuditLog,
    LLMProvider,
    MockProvider,
    ToolRegistry,
    create_provider,
    load_agent_config,
    load_env_file,
)
from agent_framework.llm import text_response, tool_call_response  # noqa: E402
from examples.hr_agent.tools import build_hr_tools  # noqa: E402


def demo_provider() -> MockProvider:
    """Un guion mínimo para ver el ciclo completo sin llamar a ninguna API."""
    return MockProvider(
        [
            tool_call_response("consultar_saldo_vacaciones", {"empleado_id": "EJ-001"}),
            text_response("Empleado Ejemplo 1 tiene 12 días de vacaciones al año, ha tomado 4 y le quedan 8."),
            tool_call_response(
                "registrar_solicitud_vacaciones",
                {"empleado_id": "EJ-001", "fecha_inicio": "2027-01-11", "fecha_fin": "2027-01-15"},
            ),
            text_response("Preparé la solicitud de vacaciones. Revisa la tarjeta y confirma si está bien: todavía no se registró nada."),
        ]
    )


def build_agent(provider: LLMProvider | None = None, *, output_dir: str | Path | None = None, audit: AuditLog | None = None) -> Agent:
    """Arma el agente de ejemplo. Los tests lo usan con un proveedor simulado."""
    config = load_agent_config(HERE / "config.yaml")
    registry = ToolRegistry(build_hr_tools(HERE / "data", output_dir or HERE / "output"))
    return Agent(
        provider=provider or create_provider(config.provider, config.model),
        registry=registry,
        config=config,
        audit=audit or AuditLog(ROOT / "logs" / "hr_agent.jsonl"),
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
    parser.add_argument("--demo", action="store_true", help="Usa un guion simulado (no necesita clave).")
    args = parser.parse_args()

    load_env_file(ROOT / ".env")
    try:
        if args.demo:
            provider: LLMProvider = demo_provider()
        elif args.provider:
            provider = create_provider(args.provider)
        else:
            provider = None  # type: ignore[assignment]
        agent = build_agent(provider)
    except (RuntimeError, ValueError) as exc:
        print(f"No se pudo iniciar: {exc}")
        return 1

    print("Agente de RR. HH. de ejemplo (datos ficticios). Escribe «salir» para terminar.")
    if args.demo:
        print("Modo demo. Prueba: «¿Cuántos días de vacaciones tiene EJ-001?» y luego «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15».")
    else:
        print("Ejemplos: «¿Cuántos días de vacaciones tiene EJ-002?» · «¿Cuál es la política de trabajo remoto?»")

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
