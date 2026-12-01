/**
 * Conector SIMULADO de ejemplo: un «sistema externo» que vive en memoria. Sirve para ver cómo se ve un conector sin depender de
 * ningún servicio real. Tiene una herramienta de lectura y una de escritura con confirmación humana ("propose").
 */
import { type ProposalSpec, type Tool, objectSchema } from "../tools.ts";
import type { Connector } from "./base.ts";
import { normalize } from "../knowledge.ts";

export interface MockRecord {
  id: number;
  titulo: string;
  detalle?: string;
}

export class MockRecordsConnector implements Connector {
  readonly name = "mock";
  readonly description = "Sistema externo simulado (registros en memoria) para mostrar cómo se integra un conector.";
  readonly records: MockRecord[];

  constructor(records: MockRecord[] = []) {
    this.records = [...records];
  }

  private search = ({ texto }: { texto: string }): string => {
    const words = normalize(texto).split(/\s+/).filter((w) => w.length >= 2);
    const found = this.records.filter((r) => words.every((w) => normalize(`${r.titulo} ${r.detalle ?? ""}`).includes(w)));
    return found.length ? found.slice(0, 10).map((r) => `- #${r.id} ${r.titulo}: ${r.detalle ?? ""}`).join("\n") : "No encontré registros que coincidan.";
  };

  private proposeCreate = ({ titulo, detalle = "" }: { titulo: string; detalle?: string }): ProposalSpec => {
    const nextId = this.records.length + 1;
    return {
      title: `Crear registro en el sistema simulado: ${titulo}`,
      details: [`Título: ${titulo}`, `Detalle: ${detalle || "(sin detalle)"}`],
      effects: ["Se agrega un registro en memoria (no sale de este proceso)."],
      execute: () => {
        this.records.push({ id: nextId, titulo, detalle });
        return `Registro #${nextId} creado en el sistema simulado.`;
      },
    };
  };

  tools(): Tool[] {
    return [
      {
        name: `${this.name}_buscar_registros`,
        description: "Busca registros en el sistema simulado por palabras del título o del detalle.",
        parameters: objectSchema({ texto: { type: "string", description: "Palabras a buscar." } }, ["texto"]),
        func: this.search,
        kind: "read",
      },
      {
        name: `${this.name}_crear_registro`,
        description: "Prepara la PROPUESTA de crear un registro en el sistema simulado. No lo crea: una persona debe confirmar.",
        parameters: objectSchema({ titulo: { type: "string" }, detalle: { type: "string" } }, ["titulo"]),
        func: this.proposeCreate,
        kind: "propose",
      },
    ];
  }
}
