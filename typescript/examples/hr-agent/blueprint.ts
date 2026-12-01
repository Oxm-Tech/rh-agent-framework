/** Arma el agente de ejemplo desde el YAML compartido (examples/hr-agent/config.yaml). */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentBlueprint, AuditLog, type LLMProvider, loadBlueprint } from "../../src/index.ts";
import { buildHrTools } from "./tools.ts";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..", "..", "..");
export const SHARED = join(REPO, "examples", "hr-agent");

export function buildBlueprint(opts: { provider?: LLMProvider; outputDir?: string; cacheDir?: string; audit?: AuditLog } = {}): Promise<AgentBlueprint> {
  return loadBlueprint(join(SHARED, "config.yaml"), {
    tools: buildHrTools(join(SHARED, "data"), opts.outputDir ?? join(HERE, "output")),
    provider: opts.provider,
    cacheDir: opts.cacheDir ?? join(REPO, ".cache"),
    audit: opts.audit ?? new AuditLog(join(REPO, "logs", "hr_agent_ts.jsonl")),
  });
}
