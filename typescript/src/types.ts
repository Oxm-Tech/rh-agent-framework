/** Tipos básicos compartidos por todo el framework (independientes de cualquier proveedor de modelo). */

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** role: "user" (la persona), "assistant" (el modelo; puede traer toolCalls) o "tool" (resultado de una herramienta). */
export interface Message {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}

/** Lo que el modelo ve de una herramienta: nombre, descripción y esquema JSON. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMResponse {
  text: string;
  toolCalls: ToolCall[];
  stopReason: string;
}
