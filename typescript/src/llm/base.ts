import type { LLMResponse, Message, ToolDefinition } from "../types.ts";

export interface CompleteArgs {
  system: string;
  messages: Message[];
  tools: ToolDefinition[];
  maxTokens?: number;
}

/**
 * Cualquier modelo que quiera usarse con el framework implementa esta interfaz: recibe el prompt del sistema, la
 * conversación y las herramientas disponibles, y devuelve el texto y/o las herramientas que el modelo decidió usar.
 */
export interface LLMProvider {
  /** Nombre corto del proveedor (aparece en los registros). */
  readonly name: string;
  readonly model?: string;
  /** UNA llamada al modelo. El ciclo de herramientas lo maneja el agente. */
  complete(args: CompleteArgs): Promise<LLMResponse>;
}
