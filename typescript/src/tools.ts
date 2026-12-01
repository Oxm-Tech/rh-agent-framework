/**
 * Herramientas: tipos, helper `tool()` y registro.
 *
 * Hay SOLO dos tipos, a propósito:
 *  - "read": consulta algo y devuelve texto. Se ejecuta sola dentro del ciclo del agente.
 *  - "propose": prepara una acción que cambiaría algo y devuelve un ProposalSpec. No cambia nada: queda esperando a que una
 *    PERSONA la confirme (ver approvals.ts).
 * No existe un tipo "escribe directo": un framework de agentes no debería cambiar datos sin que alguien lo vea y lo autorice.
 */
import type { ToolDefinition } from "./types.ts";

export type ToolKind = "read" | "propose";

/** Una herramienta READ que además trae FUENTES (por ejemplo, documentos citados). */
export interface ToolResult {
  text: string;
  sources: { title: string; source: string }[];
}

/** Lo que una herramienta "propose" entrega: qué se va a hacer y cómo ejecutarlo si una persona confirma. */
export interface ProposalSpec {
  title: string;
  execute: () => string | Promise<string>;
  details?: string[];
  /** Cosas a revisar antes de confirmar (empalmes, datos que faltan…). */
  warnings?: string[];
  /** Qué dispara al ejecutarse (avisos, correos, cambios en otros sistemas). */
  effects?: string[];
}

export interface Tool {
  name: string;
  description: string;
  /** Esquema JSON de los parámetros. */
  parameters: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  func: (args: any) => unknown;
  kind: ToolKind;
}

export function objectSchema(properties: Record<string, Record<string, unknown>>, required: string[] = []) {
  return { type: "object", properties, required };
}

/** Crea una herramienta validando lo básico. `kind` es "read" por defecto. */
export function tool(spec: { name: string; description: string; parameters?: Record<string, any>; func: Tool["func"]; kind?: ToolKind | string }): Tool {
  const kind = spec.kind ?? "read";
  if (kind !== "read" && kind !== "propose") {
    throw new Error(
      `Tipo de herramienta no permitido: '${String(kind)}'. Usa "read" para consultar o "propose" para cambiar algo con confirmación humana; no existe un modo de escritura directa.`,
    );
  }
  if (!spec.name || !spec.description) throw new Error("Toda herramienta necesita nombre y descripción: el modelo decide con ellas.");
  return { name: spec.name, description: spec.description, parameters: spec.parameters ?? objectSchema({}), func: spec.func, kind };
}

export const toolDefinition = (t: Tool): ToolDefinition => ({ name: t.name, description: t.description, parameters: t.parameters });

const JSON_TYPES: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  integer: (v) => typeof v === "number" && Number.isInteger(v),
  number: (v) => typeof v === "number",
  boolean: (v) => typeof v === "boolean",
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
};

/** Validación mínima contra el esquema (requeridos, tipos y enum). Devuelve la lista de problemas; vacía si todo está bien. */
export function validateArguments(schema: Record<string, any>, args: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const properties: Record<string, any> = schema.properties ?? {};
  for (const name of schema.required ?? []) {
    if (!(name in args) || args[name] === null || args[name] === "") problems.push(`falta el parámetro «${name}»`);
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = properties[name];
    if (!spec) {
      problems.push(`parámetro desconocido «${name}»`);
      continue;
    }
    const check = JSON_TYPES[spec.type];
    if (check && !check(value)) {
      problems.push(`«${name}» debe ser de tipo ${spec.type}`);
      continue;
    }
    if (spec.enum && !spec.enum.includes(value)) problems.push(`«${name}» debe ser uno de: ${spec.enum.join(", ")}`);
  }
  return problems;
}

/** Catálogo de herramientas disponibles. El agente solo usa las que su YAML activa. */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: Iterable<Tool> = []) {
    for (const t of tools) this.register(t);
  }

  register(t: Tool): Tool {
    if (this.tools.has(t.name)) throw new Error(`Ya hay una herramienta llamada «${t.name}».`);
    this.tools.set(t.name, t);
    return t;
  }

  registerAll(tools: Iterable<Tool>): void {
    for (const t of tools) this.register(t);
  }

  /** Registra todas las herramientas de un conector (ver connectors/). */
  registerConnector(connector: { tools(): Tool[] }): void {
    this.registerAll(connector.tools());
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  definitions(active?: Iterable<string>): ToolDefinition[] {
    const names = active ? [...active] : this.names();
    return names.filter((n) => this.tools.has(n)).map((n) => toolDefinition(this.tools.get(n)!));
  }

  get size(): number {
    return this.tools.size;
  }
}
