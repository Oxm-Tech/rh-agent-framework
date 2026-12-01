/**
 * Conectores: un módulo independiente por cada sistema externo. Un conector agrupa las herramientas que hablan con UN sistema
 * (una API, una hoja de cálculo en línea, un calendario, un sistema de tickets…). Así el agente no sabe nada del sistema:
 * solo ve herramientas con nombre, descripción y esquema. Para agregar uno: ver template.ts y docs/arquitectura.md.
 */
import type { Tool } from "../tools.ts";

export interface Connector {
  /** Nombre corto del sistema (se usa como prefijo de las herramientas). */
  readonly name: string;
  readonly description: string;
  /** Las herramientas que este conector aporta al agente. */
  tools(): Tool[];
}
