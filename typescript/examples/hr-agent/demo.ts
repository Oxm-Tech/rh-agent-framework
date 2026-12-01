/**
 * Modelo SIMULADO por reglas para probar el ejemplo sin clave de ningún proveedor. No es un modelo de lenguaje: reconoce unas
 * pocas intenciones por palabras (saldo de vacaciones, registrar una solicitud, buscar en la base de conocimiento) y arma la
 * respuesta con lo que devuelven las herramientas. Sirve para ver el ciclo completo antes de conectar un modelo real.
 */
import { type LLMProvider, type LLMResponse, type Message, textResponse, toolCallResponse } from "../../src/index.ts";
import { normalize } from "../../src/knowledge.ts";

export class DemoProvider implements LLMProvider {
  readonly name = "demo";
  readonly model = "demo (simulado, sin modelo real)";

  async complete({ messages, tools }: { messages: Message[]; tools: { name: string }[] }): Promise<LLMResponse> {
    const last = messages[messages.length - 1];
    const names = new Set(tools.map((t) => t.name));

    if (last.role === "tool") {
      const results: string[] = [];
      for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--) results.unshift(messages[i].content);
      return textResponse(DemoProvider.summarize(results.join("\n\n")));
    }
    if (last.content.startsWith("[sistema]")) return textResponse("Entendido.");

    const text = normalize(last.content);
    const employee = /\bej-\d{3}\b/.exec(text);
    const dates = last.content.match(/\d{4}-\d{2}-\d{2}/g) ?? [];

    if (names.has("registrar_solicitud_vacaciones") && text.includes("vacacion") && (text.includes("registr") || text.includes("solicit"))) {
      if (employee && dates.length >= 2) return toolCallResponse("registrar_solicitud_vacaciones", { empleado_id: employee[0].toUpperCase(), fecha_inicio: dates[0], fecha_fin: dates[1] });
      return textResponse("Para registrar vacaciones necesito el id del empleado (por ejemplo EJ-001) y las fechas de inicio y fin (AAAA-MM-DD).");
    }
    if (names.has("consultar_saldo_vacaciones") && employee && (text.includes("saldo") || text.includes("dias") || text.includes("vacacion"))) {
      return toolCallResponse("consultar_saldo_vacaciones", { empleado_id: employee[0].toUpperCase() });
    }
    if (names.has("buscar_en_conocimiento") && text.split(/\s+/).length >= 2) return toolCallResponse("buscar_en_conocimiento", { consulta: last.content });
    return textResponse("Soy el modo demo. Prueba: «¿Cuántos días de vacaciones tiene EJ-001?», «¿Cuál es la política de trabajo remoto?» o «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15».");
  }

  static summarize(toolText: string): string {
    if (toolText.startsWith("Propuesta")) return "Preparé la propuesta. Revisa la tarjeta y confirma si está bien: todavía no se registró nada.";
    if (toolText.startsWith("Sin resultados")) return "No tengo esa información en mi base de conocimiento.";
    if (toolText.includes("[1] ")) return `Esto encontré en la base de conocimiento:\n\n${toolText.split("\n\nResponde solo con estos fragmentos")[0]}`;
    return toolText;
  }
}
