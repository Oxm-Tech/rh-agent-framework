/**
 * Ejemplo con interfaz web: agente de RR. HH. (datos ficticios) en http://127.0.0.1:8000
 *   node examples/hr-agent/serve.ts --demo   # sin clave: modelo simulado
 *   node examples/hr-agent/serve.ts          # con Claude (ANTHROPIC_API_KEY) o tu modelo (provider en el YAML)
 * Para exponerlo fuera de tu máquina (--host 0.0.0.0) es obligatorio definir CONFIRM_KEY.
 */
import { join } from "node:path";
import { loadEnvFile, serve } from "../../src/index.ts";
import { DemoProvider } from "./demo.ts";
import { REPO, buildBlueprint } from "./blueprint.ts";

loadEnvFile(join(REPO, ".env"));
const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

try {
  const blueprint = await buildBlueprint({ provider: args.includes("--demo") ? new DemoProvider() : undefined });
  await serve(blueprint, { webDir: join(REPO, "web"), host: opt("--host", "127.0.0.1"), port: Number(opt("--port", "8000")), confirmKey: process.env.CONFIRM_KEY || null });
} catch (err) {
  console.log(`No se pudo iniciar: ${(err as Error).message}`);
  process.exit(1);
}
