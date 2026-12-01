/**
 * PLANTILLA para un conector nuevo (no se usa en el MVP). Cópiala, cámbiale el nombre y completa los TODO. Un conector real
 * conecta con UN sistema externo. Reglas:
 *  1. Las credenciales se leen de variables de entorno (agrega sus nombres, SIN valores, a .env.example).
 *  2. Toda herramienta que CAMBIE algo en el sistema es "propose": devuelve un ProposalSpec con lo que va a pasar y qué avisos
 *     dispara, y solo ejecuta dentro de `execute` tras la confirmación.
 *  3. Las consultas son "read" y solo devuelven los campos que el agente necesita (nada sensible de más).
 *  4. Los errores de red se capturan y se devuelven como texto claro; nunca se imprimen claves.
 *  5. Cada herramienta lleva una descripción útil: el modelo decide con ella cuándo usarla.
 *  6. Pruébalo con un transporte simulado (ver test/): los tests no llaman a servicios reales.
 */
import { type ProposalSpec, type Tool, objectSchema } from "../tools.ts";
import type { Connector } from "./base.ts";

export class PlantillaConector implements Connector {
  readonly name = "mi_sistema"; // TODO: nombre corto, en minúsculas; prefijo de las herramientas
  readonly description = "TODO: qué sistema es y para qué sirve.";
  // TODO: lee aquí la configuración desde variables de entorno (nunca en el código).
  protected readonly baseUrl = process.env.MI_SISTEMA_BASE_URL ?? "";
  protected readonly token = process.env.MI_SISTEMA_TOKEN ?? "";

  private consultar = ({ consulta }: { consulta: string }): string => {
    throw new Error(`TODO: llama a tu sistema con «${consulta}» y devuelve un resumen en texto.`);
  };

  private proponerCambio = ({ identificador, nuevo_valor }: { identificador: string; nuevo_valor: string }): ProposalSpec => ({
    title: `TODO: describe el cambio en ${identificador}`,
    details: [`Nuevo valor: ${nuevo_valor}`],
    effects: ["TODO: qué avisos o procesos dispara este cambio en el sistema."],
    warnings: ["TODO: qué debería revisar la persona antes de confirmar."],
    execute: () => {
      throw new Error("TODO: aquí SÍ se llama al sistema, solo después de la confirmación.");
    },
  });

  tools(): Tool[] {
    return [
      { name: `${this.name}_consultar`, description: "TODO: cuándo debe el modelo usar esta consulta.", parameters: objectSchema({ consulta: { type: "string" } }, ["consulta"]), func: this.consultar, kind: "read" },
      {
        name: `${this.name}_proponer_cambio`,
        description: "TODO: prepara la PROPUESTA de un cambio; no lo ejecuta.",
        parameters: objectSchema({ identificador: { type: "string" }, nuevo_valor: { type: "string" } }, ["identificador", "nuevo_valor"]),
        func: this.proponerCambio,
        kind: "propose",
      },
    ];
  }
}
