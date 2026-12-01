"""Herramientas de ejemplo del agente de RR. HH. Todos los datos son FICTICIOS.

Muestran los dos tipos de herramienta del framework:
  - ``consultar_saldo_vacaciones`` y ``consultar_politica`` son de LECTURA.
  - ``registrar_solicitud_vacaciones`` es PROPOSE: prepara la solicitud y solo se registra si una
    persona la confirma.
"""

from __future__ import annotations

import json
import unicodedata
from datetime import date, timedelta
from pathlib import Path

from agent_framework import ProposalSpec, Tool, ToolKind, object_schema


def _norm(text: str) -> str:
    return unicodedata.normalize("NFD", text.lower()).encode("ascii", "ignore").decode()


def business_days(start: date, end: date) -> int:
    """Días hábiles (lunes a viernes) entre dos fechas, ambas incluidas."""
    days, current = 0, start
    while current <= end:
        if current.weekday() < 5:
            days += 1
        current += timedelta(days=1)
    return days


def build_hr_tools(data_dir: str | Path, output_dir: str | Path) -> list[Tool]:
    data_dir, output_dir = Path(data_dir), Path(output_dir)
    employees = {e["id"]: e for e in json.loads((data_dir / "employees.json").read_text(encoding="utf-8"))}
    policies = json.loads((data_dir / "policies.json").read_text(encoding="utf-8"))

    def saldo(empleado_id: str) -> str:
        emp = employees.get(empleado_id.strip().upper())
        if emp is None:
            return f"No encontré al empleado «{empleado_id}». Los ids de ejemplo son {', '.join(employees)}."
        restante = emp["dias_vacaciones_anuales"] - emp["dias_tomados"]
        return (
            f"{emp['nombre']} ({emp['id']}, {emp['puesto']}): {emp['dias_vacaciones_anuales']} días anuales, "
            f"{emp['dias_tomados']} tomados, {restante} disponibles."
        )

    def politica(tema: str) -> str:
        words = [w for w in _norm(tema).split() if len(w) >= 3]
        found = [p for p in policies if any(w in _norm(f"{p['tema']} {p['titulo']} {p['texto']}") for w in words)]
        if not found:
            return f"No tengo una política sobre «{tema}». Temas disponibles: {', '.join(p['tema'] for p in policies)}."
        return "\n\n".join(f"{p['titulo']}\n{p['texto']}" for p in found[:2])

    def solicitud(empleado_id: str, fecha_inicio: str, fecha_fin: str) -> ProposalSpec | str:
        emp = employees.get(empleado_id.strip().upper())
        if emp is None:
            return f"No encontré al empleado «{empleado_id}». Pregunta cuál es el id correcto."
        try:
            start, end = date.fromisoformat(fecha_inicio), date.fromisoformat(fecha_fin)
        except ValueError:
            return "Las fechas deben tener el formato AAAA-MM-DD. Pídeselas de nuevo a la persona."
        if end < start:
            return "La fecha de fin es anterior a la de inicio. Pregunta las fechas correctas."
        days = business_days(start, end)
        if days == 0:
            return "Ese periodo no incluye días hábiles (solo fin de semana)."
        disponibles = emp["dias_vacaciones_anuales"] - emp["dias_tomados"]
        if days > disponibles:
            return f"{emp['nombre']} solo tiene {disponibles} días disponibles y la solicitud es de {days}: no se puede preparar."

        warnings = []
        if (start - date.today()).days < 5:
            warnings.append("La política pide al menos cinco días hábiles de anticipación; esta solicitud no los cumple.")

        def execute() -> str:
            output_dir.mkdir(parents=True, exist_ok=True)
            record = {"empleado_id": emp["id"], "inicio": fecha_inicio, "fin": fecha_fin, "dias_habiles": days}
            with (output_dir / "solicitudes.jsonl").open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            return f"Solicitud registrada para {emp['nombre']}: {days} días hábiles del {fecha_inicio} al {fecha_fin}."

        return ProposalSpec(
            title=f"Registrar solicitud de vacaciones de {emp['nombre']}",
            details=[
                f"Empleado: {emp['nombre']} ({emp['id']})",
                f"Periodo: {fecha_inicio} al {fecha_fin} ({days} días hábiles)",
                f"Saldo: {disponibles} → {disponibles - days} días",
            ],
            warnings=warnings,
            effects=["Se agrega la solicitud al archivo de ejemplo output/solicitudes.jsonl (no se avisa a nadie)."],
            execute=execute,
        )

    return [
        Tool(
            name="consultar_saldo_vacaciones",
            description="Consulta cuántos días de vacaciones tiene, ha tomado y le quedan a un empleado, por su id (por ejemplo EJ-001).",
            parameters=object_schema({"empleado_id": {"type": "string", "description": "Id del empleado, como EJ-001."}}, ["empleado_id"]),
            func=saldo,
        ),
        Tool(
            name="consultar_politica",
            description="Busca una política interna por tema (vacaciones, trabajo remoto, gastos) y devuelve su texto.",
            parameters=object_schema({"tema": {"type": "string", "description": "Tema o palabras clave."}}, ["tema"]),
            func=politica,
        ),
        Tool(
            name="registrar_solicitud_vacaciones",
            description=(
                "Prepara la PROPUESTA de registrar una solicitud de vacaciones. NO la registra: una persona debe confirmarla. "
                "Exige el id del empleado y las fechas de inicio y fin que la persona dijo; si falta alguna, pregúntala."
            ),
            parameters=object_schema(
                {
                    "empleado_id": {"type": "string"},
                    "fecha_inicio": {"type": "string", "description": "AAAA-MM-DD"},
                    "fecha_fin": {"type": "string", "description": "AAAA-MM-DD"},
                },
                ["empleado_id", "fecha_inicio", "fecha_fin"],
            ),
            func=solicitud,
            kind=ToolKind.PROPOSE,
        ),
    ]
