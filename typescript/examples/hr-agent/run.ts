/**
 * Ejemplo en la terminal: agente de RR. HH. con datos ficticios.
 *   node examples/hr-agent/run.ts            # con Claude (necesita ANTHROPIC_API_KEY)
 *   node examples/hr-agent/run.ts --demo     # sin clave: modelo simulado
 * Cuando el agente prepara una propuesta, aquí TÚ decides si se ejecuta (s/n).
 */
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { createProvider, loadEnvFile } from "../../src/index.ts";
import { DemoProvider } from "./demo.ts";
import { REPO, buildBlueprint } from "./blueprint.ts";

loadEnvFile(join(REPO, ".env"));
const args = process.argv.slice(2);
const providerArg = args.includes("--provider") ? args[args.indexOf("--provider") + 1] : undefined;

let agent;
try {
  const provider = args.includes("--demo") ? new DemoProvider() : providerArg ? createProvider(providerArg) : undefined;
  agent = (await buildBlueprint({ provider })).newAgent();
} catch (err) {
  console.log(`No se pudo iniciar: ${(err as Error).message}`);
  process.exit(1);
}

console.log("Agente de RR. HH. de ejemplo (datos ficticios). Escribe «salir» para terminar.");
console.log("Ejemplos: «¿Cuántos días de vacaciones tiene EJ-002?» · «¿Cuál es la política de trabajo remoto?» · «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15»");

const rl = createInterface({ input: process.stdin, output: process.stdout });
rl.on("close", () => process.exit(0));
for (;;) {
  const question = (await rl.question("\nTú: ").catch(() => "salir")).trim();
  if (["salir", "exit", "quit"].includes(question.toLowerCase())) break;
  if (!question) continue;
  try {
    const result = await agent.run(question);
    console.log(`\nAgente: ${result.text}`);
    if (result.sources.length) console.log("  Fuentes: " + [...new Set(result.sources.map((s) => `${s.title} (${s.source})`))].join(" · "));
    for (const p of result.proposals) {
      console.log(`\n  PROPUESTA: ${p.title}`);
      p.details.forEach((l) => console.log(`    - ${l}`));
      p.effects.forEach((l) => console.log(`    * Al confirmar: ${l}`));
      p.warnings.forEach((l) => console.log(`    ! Revisa: ${l}`));
      const answer = (await rl.question("  ¿Confirmas esta acción? (s/n): ")).trim().toLowerCase();
      if (["s", "si", "sí"].includes(answer)) console.log(`  → ${(await agent.confirm(p.id, "terminal")).message}`);
      else {
        agent.cancel(p.id);
        console.log("  → Cancelada; no se hizo nada.");
      }
    }
  } catch (err) {
    console.log(`Error: ${(err as Error).message}`);
  }
}
rl.close();
