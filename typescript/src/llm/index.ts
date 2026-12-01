import type { LLMProvider } from "./base.ts";
import { ClaudeProvider } from "./anthropic.ts";
import { OpenAICompatibleProvider } from "./openaiCompatible.ts";

export const PROVIDERS = ["anthropic", "openai_compatible"] as const;

/**
 * Crea el proveedor que pide el YAML del agente.
 *  - anthropic: Claude (modelo por defecto, cambiable con ANTHROPIC_MODEL o `model`).
 *  - openai_compatible: tu propio modelo detrás de una API compatible (ver .env.example).
 */
export function createProvider(provider = "anthropic", model?: string | null): LLMProvider {
  if (provider === "anthropic") return new ClaudeProvider({ model: model ?? undefined });
  if (provider === "openai_compatible") return new OpenAICompatibleProvider({ model: model ?? undefined });
  throw new Error(`Proveedor desconocido: '${provider}'. Opciones: ${PROVIDERS.join(", ")}.`);
}

export { ClaudeProvider, DEFAULT_MODEL } from "./anthropic.ts";
export { OpenAICompatibleProvider } from "./openaiCompatible.ts";
export { MockProvider, textResponse, toolCallResponse } from "./mock.ts";
export type { LLMProvider, CompleteArgs } from "./base.ts";
