/** Proveedor simulado: responde con un guion. Sirve para pruebas y para el modo demo (no llama a ninguna API). */
import type { LLMResponse, Message, ToolDefinition } from "../types.ts";
import type { CompleteArgs, LLMProvider } from "./base.ts";

export type Step = LLMResponse | ((messages: Message[]) => LLMResponse);

export const textResponse = (text: string): LLMResponse => ({ text, toolCalls: [], stopReason: "end_turn" });

export function toolCallResponse(name: string, args: Record<string, unknown> = {}, id?: string, text = ""): LLMResponse {
  return { text, toolCalls: [{ id: id ?? `call_${name}`, name, arguments: args }], stopReason: "tool_use" };
}

export class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly calls: { system: string; messages: Message[]; tools: string[] }[] = [];
  private script: Step[];

  constructor(script: Step[]) {
    this.script = [...script];
  }

  async complete({ system, messages, tools }: CompleteArgs): Promise<LLMResponse> {
    this.calls.push({ system, messages: [...messages], tools: tools.map((t: ToolDefinition) => t.name) });
    const step = this.script.shift();
    if (!step) throw new Error("El proveedor simulado se quedó sin respuestas en el guion.");
    return typeof step === "function" ? step(messages) : step;
  }
}
