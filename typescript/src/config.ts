/** Configuración: un archivo YAML por agente (el MISMO formato que la versión de Python) y un cargador simple de .env. */
import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";

export interface KnowledgeConfig {
  path: string;
  top_k?: number;
  max_chars?: number;
  embeddings?: string;
}

export interface AgentConfig {
  name: string;
  systemPrompt: string;
  /** "anthropic" (Claude, por defecto) u "openai_compatible" (tu propio modelo). */
  provider: string;
  /** Modelo; si es null se usa el predeterminado del proveedor / la variable de entorno. */
  model: string | null;
  /** Herramientas activas (nombres registrados en el ToolRegistry). */
  tools: string[];
  maxIterations: number;
  maxToolCalls: number;
  memoryMaxMessages: number;
  maxTokens: number;
  proposalTtlSeconds: number;
  /** Base de conocimiento (el «baúl») o null si el agente no la usa. */
  knowledge: KnowledgeConfig | null;
  /** Preguntas de ejemplo que la interfaz muestra como atajos al empezar. */
  examples: string[];
}

function required(data: Record<string, unknown>, key: string, type: "string"): string {
  if (!(key in data)) throw new Error(`Falta «${key}» en la configuración del agente.`);
  if (typeof data[key] !== type) throw new Error(`«${key}» debe ser de tipo ${type}.`);
  return data[key] as string;
}

export function parseAgentConfig(text: string): AgentConfig {
  const data = parse(text) ?? {};
  if (typeof data !== "object" || Array.isArray(data)) throw new Error("La configuración del agente debe ser un diccionario YAML.");
  const tools = data.tools ?? [];
  if (!Array.isArray(tools) || !tools.every((t: unknown) => typeof t === "string")) throw new Error("«tools» debe ser una lista de nombres de herramientas.");
  const knowledge = data.knowledge ?? null;
  if (knowledge !== null && (typeof knowledge !== "object" || !("path" in knowledge))) throw new Error("«knowledge» debe ser un diccionario con al menos «path».");
  const cfg: AgentConfig = {
    name: required(data, "name", "string"),
    systemPrompt: required(data, "system_prompt", "string").trim(),
    provider: String(data.provider ?? "anthropic"),
    model: data.model || null,
    tools,
    maxIterations: Number(data.max_iterations ?? 6),
    maxToolCalls: Number(data.max_tool_calls ?? 8),
    memoryMaxMessages: Number(data.memory_max_messages ?? 20),
    maxTokens: Number(data.max_tokens ?? 1024),
    proposalTtlSeconds: Number(data.proposal_ttl_seconds ?? 900),
    knowledge,
    examples: (data.examples ?? []).map(String).slice(0, 6),
  };
  if (cfg.maxIterations < 1 || cfg.maxToolCalls < 1) throw new Error("max_iterations y max_tool_calls deben ser al menos 1.");
  return cfg;
}

export const loadAgentConfig = (path: string): AgentConfig => parseAgentConfig(readFileSync(path, "utf-8"));

/** Carga KEY=VALOR de un archivo .env en process.env sin pisar lo ya definido. Devuelve cuántas cargó. */
export function loadEnvFile(path = ".env"): number {
  if (!existsSync(path)) return 0;
  let loaded = 0;
  for (const raw of readFileSync(path, "utf-8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && value && !(key in process.env)) {
      process.env[key] = value;
      loaded++;
    }
  }
  return loaded;
}
