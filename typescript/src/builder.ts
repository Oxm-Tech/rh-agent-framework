/**
 * Ensamblado rápido: del YAML de un agente a un agente listo para usar.
 *
 *   const blueprint = await loadBlueprint("mi_agente/config.yaml", { tools: [miHerramienta] });
 *   const agent = blueprint.newAgent();   // memoria y propuestas propias (una por conversación)
 *
 * El YAML decide el proveedor de modelo, las herramientas activas y la base de conocimiento; el código solo aporta las
 * herramientas propias. La base de conocimiento y el proveedor se comparten entre conversaciones.
 */
import { dirname, join } from "node:path";
import { Agent } from "./agent.ts";
import { type AgentConfig, loadAgentConfig } from "./config.ts";
import { KnowledgeBase, createEmbedder } from "./knowledge.ts";
import { type LLMProvider, createProvider } from "./llm/index.ts";
import type { AuditLog } from "./logs.ts";
import { type Tool, ToolRegistry } from "./tools.ts";

export class AgentBlueprint {
  readonly config: AgentConfig;
  readonly provider: LLMProvider;
  readonly registry: ToolRegistry;
  readonly knowledge: KnowledgeBase | null;
  readonly audit: AuditLog | undefined;

  constructor(config: AgentConfig, provider: LLMProvider, registry: ToolRegistry, knowledge: KnowledgeBase | null = null, audit?: AuditLog) {
    this.config = config;
    this.provider = provider;
    this.registry = registry;
    this.knowledge = knowledge;
    this.audit = audit;
  }

  /** Un agente nuevo (memoria y propuestas propias) que comparte proveedor, herramientas y conocimiento. */
  newAgent(): Agent {
    return new Agent({ provider: this.provider, registry: this.registry, config: this.config, audit: this.audit });
  }

  info() {
    return {
      name: this.config.name,
      provider: this.provider.name,
      model: this.provider.model || this.config.model,
      tools: [...this.config.tools],
      examples: [...this.config.examples],
      knowledge: this.knowledge ? this.knowledge.stats() : null,
    };
  }
}

/** Lee el YAML y arma todo. `provider` permite inyectar uno (pruebas, demo); si no, se crea el del YAML. */
export async function loadBlueprint(
  configPath: string,
  opts: { tools?: Iterable<Tool>; provider?: LLMProvider; cacheDir?: string; audit?: AuditLog } = {},
): Promise<AgentBlueprint> {
  const config = loadAgentConfig(configPath);
  const registry = new ToolRegistry(opts.tools ?? []);
  let knowledge: KnowledgeBase | null = null;
  if (config.knowledge) {
    const k = config.knowledge;
    knowledge = await KnowledgeBase.fromDirectory(join(dirname(configPath), String(k.path)), {
      embedder: createEmbedder(String(k.embeddings ?? "hashing")),
      cachePath: opts.cacheDir ? join(opts.cacheDir, "embeddings.json") : undefined,
    });
    registry.register(knowledge.asTool({ topK: Number(k.top_k ?? 4), maxChars: Number(k.max_chars ?? 3500) }));
  }
  return new AgentBlueprint(config, opts.provider ?? createProvider(config.provider, config.model), registry, knowledge, opts.audit);
}
