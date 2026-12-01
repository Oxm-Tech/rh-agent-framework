/**
 * Herramientas de ejemplo del agente de RR. HH. Todos los datos son FICTICIOS.
 *   - consultarSaldoVacaciones es de LECTURA.
 *   - registrarSolicitudVacaciones es "propose": prepara la solicitud y solo se registra si una persona la confirma.
 * Las políticas viven en la base de conocimiento (examples/hr-agent/knowledge), que el framework agrega solo como
 * `buscar_en_conocimiento`.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ProposalSpec, type Tool, objectSchema } from "../../src/index.ts";

interface Employee {
  id: string;
  nombre: string;
  puesto: string;
  dias_vacaciones_anuales: number;
  dias_tomados: number;
}

/** Días hábiles (lunes a viernes) entre dos fechas, ambas incluidas. */
export function businessDays(start: Date, end: Date): number {
  let days = 0;
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) days++;
  }
  return days;
}

const parseDate = (s: string): Date | null => (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? new Date(`${s}T00:00:00Z`) : null);

export function buildHrTools(dataDir: string, outputDir: string): Tool[] {
  const employees = new Map<string, Employee>((JSON.parse(readFileSync(join(dataDir, "employees.json"), "utf-8")) as Employee[]).map((e) => [e.id, e]));
  const find = (id: string) => employees.get(id.trim().toUpperCase());

  const saldo = ({ empleado_id }: { empleado_id: string }): string => {
    const emp = find(empleado_id);
    if (!emp) return `No encontré al empleado «${empleado_id}». Los ids de ejemplo son ${[...employees.keys()].join(", ")}.`;
    const restante = emp.dias_vacaciones_anuales - emp.dias_tomados;
    return `${emp.nombre} (${emp.id}, ${emp.puesto}): ${emp.dias_vacaciones_anuales} días anuales, ${emp.dias_tomados} tomados, ${restante} disponibles.`;
  };

  const solicitud = ({ empleado_id, fecha_inicio, fecha_fin }: { empleado_id: string; fecha_inicio: string; fecha_fin: string }): ProposalSpec | string => {
    const emp = find(empleado_id);
    if (!emp) return `No encontré al empleado «${empleado_id}». Pregunta cuál es el id correcto.`;
    const start = parseDate(fecha_inicio);
    const end = parseDate(fecha_fin);
    if (!start || !end) return "Las fechas deben tener el formato AAAA-MM-DD. Pídeselas de nuevo a la persona.";
    if (end < start) return "La fecha de fin es anterior a la de inicio. Pregunta las fechas correctas.";
    const days = businessDays(start, end);
    if (days === 0) return "Ese periodo no incluye días hábiles (solo fin de semana).";
    const disponibles = emp.dias_vacaciones_anuales - emp.dias_tomados;
    if (days > disponibles) return `${emp.nombre} solo tiene ${disponibles} días disponibles y la solicitud es de ${days}: no se puede preparar.`;

    const warnings: string[] = [];
    if ((start.getTime() - Date.now()) / 86_400_000 < 5) warnings.push("La política pide al menos cinco días hábiles de anticipación; esta solicitud no los cumple.");
    return {
      title: `Registrar solicitud de vacaciones de ${emp.nombre}`,
      details: [`Empleado: ${emp.nombre} (${emp.id})`, `Periodo: ${fecha_inicio} al ${fecha_fin} (${days} días hábiles)`, `Saldo: ${disponibles} → ${disponibles - days} días`],
      warnings,
      effects: ["Se agrega la solicitud al archivo de ejemplo output/solicitudes.jsonl (no se avisa a nadie)."],
      execute: () => {
        mkdirSync(outputDir, { recursive: true });
        appendFileSync(join(outputDir, "solicitudes.jsonl"), JSON.stringify({ empleado_id: emp.id, inicio: fecha_inicio, fin: fecha_fin, dias_habiles: days }) + "\n", "utf-8");
        return `Solicitud registrada para ${emp.nombre}: ${days} días hábiles del ${fecha_inicio} al ${fecha_fin}.`;
      },
    };
  };

  return [
    {
      name: "consultar_saldo_vacaciones",
      description: "Consulta cuántos días de vacaciones tiene, ha tomado y le quedan a un empleado, por su id (por ejemplo EJ-001).",
      parameters: objectSchema({ empleado_id: { type: "string", description: "Id del empleado, como EJ-001." } }, ["empleado_id"]),
      func: saldo,
      kind: "read",
    },
    {
      name: "registrar_solicitud_vacaciones",
      description:
        "Prepara la PROPUESTA de registrar una solicitud de vacaciones. NO la registra: una persona debe confirmarla. " +
        "Exige el id del empleado y las fechas de inicio y fin que la persona dijo; si falta alguna, pregúntala.",
      parameters: objectSchema({ empleado_id: { type: "string" }, fecha_inicio: { type: "string", description: "AAAA-MM-DD" }, fecha_fin: { type: "string", description: "AAAA-MM-DD" } }, ["empleado_id", "fecha_inicio", "fecha_fin"]),
      func: solicitud,
      kind: "propose",
    },
  ];
}
