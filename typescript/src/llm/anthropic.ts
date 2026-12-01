/**
 * Proveedor para la API de Claude (SDK oficial de Anthropic). La clave se lee de ANTHROPIC_API_KEY y el modelo de
 * ANTHROPIC_MODEL (o del YAML del agente). Nunca se escriben en archivos.
 */
import type { LLMResponse, Message, ToolCall, ToolDefinition } from "../types.ts";
import type { CompleteArgs, LLMProvider } from "./base.ts";

/** Modelo por defecto. Se puede cambiar con ANTHROPIC_MODEL o en el YAML del agente. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

type Block = Record<string, unknown>;
type AnthropicMessage = { role: "user" | "assistant"; content: string | Block[] };

export function toAnthropicTools(tools: ToolDefinition[]) {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
}

/** Los resultados de herramientas consecutivos se agrupan en un solo mensaje de usuario, como exige la API. */
export function toAnthropicMessages(messages: Message[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.arguments });
      out.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "" }] });
    } else if (m.role === "tool") {
      const block: Block = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content };
      if (m.isError) block.is_error = true;
      const last = out[out.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    } else {
      throw new Error(`Rol de mensaje desconocido: ${String((m as Message).role)}`);
    }
  }
  return out;
}

export function parseAnthropicResponse(response: { content?: Block[]; stop_reason?: string | null }): LLMResponse {
  const text: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of response.content ?? []) {
    if (block.type === "text") text.push(String(block.text ?? ""));
    else if (block.type === "tool_use") {
      toolCalls.push({ id: String(block.id), name: String(block.name), arguments: (block.input as Record<string, unknown>) ?? {} });
    }
  }
  return { text: text.join(""), toolCalls, stopReason: response.stop_reason ?? "" };
}

interface MessagesClient {
  messages: { create(params: Record<string, unknown>): Promise<{ content?: Block[]; stop_reason?: string | null }> };
}

export class ClaudeProvider implements LLMProvider {
  readonly name = "claude";
  readonly model: string;
  private client: MessagesClient | undefined;
  private readonly apiKey: string | undefined;

  constructor(opts: { model?: string; apiKey?: string; client?: MessagesClient } = {}) {
    this.model = opts.model || process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
    this.apiKey = opts.apiKey;
    this.client = opts.client;
  }

  private async getClient(): Promise<MessagesClient> {
    if (!this.client) {
      const apiKey = this.apiKey || process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error(
          "Falta la clave de la API de Claude: define la variable de entorno ANTHROPIC_API_KEY (copia .env.example a .env y complétala).",
        );
      }
      const { default: Anthropic } = await import("@anthropic-ai/sdk"); // importación diferida: solo si se usa este proveedor
      this.client = new Anthropic({ apiKey }) as unknown as MessagesClient;
    }
    return this.client;
  }

  async complete({ system, messages, tools, maxTokens = 1024 }: CompleteArgs): Promise<LLMResponse> {
    const params: Record<string, unknown> = { model: this.model, max_tokens: maxTokens, system, messages: toAnthropicMessages(messages) };
    if (tools.length) params.tools = toAnthropicTools(tools);
    return parseAnthropicResponse(await (await this.getClient()).messages.create(params));
  }
}
