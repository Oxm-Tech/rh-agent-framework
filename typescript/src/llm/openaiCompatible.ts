/**
 * Proveedor "trae tu propio modelo": cualquier servidor compatible con la API de chat completions de OpenAI
 * (modelos locales, gateways, otros proveedores). Configuración por variables de entorno (o argumentos):
 *   CUSTOM_LLM_BASE_URL  URL base, sin «/chat/completions» al final.
 *   CUSTOM_LLM_MODEL     nombre del modelo en ese servidor.
 *   CUSTOM_LLM_API_KEY   clave, si tu servidor la pide (opcional).
 * Sin dependencias: usa `fetch`.
 */
import type { LLMResponse, Message, ToolCall, ToolDefinition } from "../types.ts";
import type { CompleteArgs, LLMProvider } from "./base.ts";

export type Transport = (url: string, headers: Record<string, string>, body: Record<string, unknown>) => Promise<Record<string, any>>;

export function toOpenAITools(tools: ToolDefinition[]) {
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

export function toOpenAIMessages(system: string, messages: Message[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      const msg: Record<string, unknown> = { role: "assistant", content: m.content || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } }));
      }
      out.push(msg);
    } else if (m.role === "tool") out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
    else throw new Error(`Rol de mensaje desconocido: ${String((m as Message).role)}`);
  }
  return out;
}

export function parseOpenAIResponse(data: Record<string, any>): LLMResponse {
  const choice = data.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((raw: any, i: number) => {
    let args: unknown = {};
    try {
      args = JSON.parse(raw.function?.arguments || "{}");
    } catch {
      args = {};
    }
    return { id: raw.id || `call_${i}`, name: raw.function?.name ?? "", arguments: args && typeof args === "object" && !Array.isArray(args) ? args : {} };
  });
  return { text: message.content ?? "", toolCalls, stopReason: choice.finish_reason ?? "" };
}

const fetchTransport: Transport = async (url, headers, body) => {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error("No se pudo contactar al servidor del modelo.");
  }
  if (!res.ok) throw new Error(`El servidor del modelo respondió ${res.status}.`);
  return (await res.json()) as Record<string, any>;
};

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = "openai_compatible";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly transport: Transport;

  constructor(opts: { baseUrl?: string; model?: string; apiKey?: string; transport?: Transport } = {}) {
    this.baseUrl = (opts.baseUrl || process.env.CUSTOM_LLM_BASE_URL || "").replace(/\/+$/, "");
    this.model = opts.model || process.env.CUSTOM_LLM_MODEL || "";
    this.apiKey = opts.apiKey ?? process.env.CUSTOM_LLM_API_KEY;
    this.transport = opts.transport ?? fetchTransport;
  }

  async complete({ system, messages, tools, maxTokens = 1024 }: CompleteArgs): Promise<LLMResponse> {
    if (!this.baseUrl || !this.model) {
      throw new Error("Faltan CUSTOM_LLM_BASE_URL y CUSTOM_LLM_MODEL para usar tu propio modelo (ver .env.example).");
    }
    const body: Record<string, unknown> = { model: this.model, max_tokens: maxTokens, temperature: 0, messages: toOpenAIMessages(system, messages) };
    if (tools.length) {
      body.tools = toOpenAITools(tools);
      body.tool_choice = "auto";
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return parseOpenAIResponse(await this.transport(`${this.baseUrl}/chat/completions`, headers, body));
  }
}
