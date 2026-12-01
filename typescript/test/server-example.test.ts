/** Ensamblado desde el YAML, servidor HTTP y agente de ejemplo (con modelo simulado y sin red externa). */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AgentServer, AuditLog, MockProvider, SessionStore, loadBlueprint, MockRecordsConnector, ToolRegistry, Agent, textResponse, toolCallResponse } from "../src/index.ts";
import { DemoProvider } from "../examples/hr-agent/demo.ts";
import { buildBlueprint, REPO } from "../examples/hr-agent/blueprint.ts";
import { buildHrTools, businessDays } from "../examples/hr-agent/tools.ts";

const WEB = join(REPO, "web");
const SID = "sesion-de-prueba-1";
const SHARED = join(REPO, "examples", "hr-agent");
const servers: AgentServer[] = [];
after(async () => { for (const s of servers) await s.close(); });

async function start(opts: { provider?: any; confirmKey?: string; webDir?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "srv-"));
  const bp = await buildBlueprint({ provider: opts.provider ?? new DemoProvider(), outputDir: join(dir, "out"), cacheDir: join(dir, "cache"), audit: new AuditLog() });
  const server = new AgentServer(bp, { webDir: opts.webDir ?? WEB, port: 0, confirmKey: opts.confirmKey });
  const port = await server.listen();
  servers.push(server);
  return { server, port, out: join(dir, "out", "solicitudes.jsonl"), base: `http://127.0.0.1:${port}` };
}

async function call(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, data: type.startsWith("application/json") ? await res.json() : await res.text() } as { status: number; data: any };
}

test("el blueprint arma proveedor, herramientas y conocimiento; cada agente tiene su conversación", async () => {
  const bp = await buildBlueprint({ provider: new DemoProvider(), cacheDir: mkdtempSync(join(tmpdir(), "c-")), audit: new AuditLog() });
  assert.ok(bp.registry.has("buscar_en_conocimiento"));
  assert.equal(bp.knowledge!.stats().documents, 4);
  const [a, b] = [bp.newAgent(), bp.newAgent()];
  assert.ok(a !== b && a.memory !== b.memory && a.approvals !== b.approvals);
  assert.ok(bp.info().name.startsWith("Asistente de RR. HH.") && bp.info().knowledge!.chunks > 4);
});

test("el YAML no puede activar herramientas inexistentes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "y-"));
  const path = join(dir, "c.yaml");
  (await import("node:fs")).writeFileSync(path, "name: A\nsystem_prompt: x\ntools: [fantasma]\n");
  const bp = await loadBlueprint(path, { provider: new MockProvider([]) });
  assert.throws(() => bp.newAgent(), /no están registradas/);
});

test("info y la interfaz web, con protección contra rutas fuera de web/", async () => {
  const { base } = await start();
  const info = await call(base, "GET", "/api/info");
  assert.ok(info.status === 200 && info.data.requires_confirm_key === false && info.data.tools.length && info.data.knowledge.documents === 4 && info.data.examples.length === 3);
  const html = await call(base, "GET", "/");
  assert.ok(html.status === 200 && html.data.includes("<title>"));
  assert.equal((await call(base, "GET", "/app.js")).status, 200);
  assert.equal((await call(base, "GET", "/%2e%2e/typescript/package.json")).status, 404);
  assert.equal((await call(base, "GET", "/api/otra")).status, 404);
});

test("chat con fuentes y validaciones", async () => {
  const { base } = await start();
  const r = await call(base, "POST", "/api/chat", { message: "¿Cuál es la política de trabajo remoto?", session_id: SID });
  assert.ok(r.status === 200 && r.data.text.includes("dos días por semana") && r.data.sources[0].source === "politica-trabajo-remoto.md");
  assert.equal(r.data.tool_runs[0].name, "buscar_en_conocimiento");
  assert.equal((await call(base, "POST", "/api/chat", { message: "hola", session_id: "x" })).status, 400);
  assert.equal((await call(base, "POST", "/api/chat", { session_id: SID })).status, 400);
  assert.equal((await call(base, "POST", "/api/chat", { message: "   ", session_id: SID })).status, 400);
  assert.equal((await call(base, "POST", "/api/chat", { message: "x", session_id: "../etc/passwd" })).status, 400);
});

test("confirmar ejecuta una vez y cada sesión tiene las suyas; cancelar no registra nada", async () => {
  const { base, out } = await start();
  const msg = { message: "Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15", session_id: SID };
  const r = await call(base, "POST", "/api/chat", msg);
  const pid = r.data.proposals[0].id;
  assert.equal(existsSync(out), false, "proponer no registra nada");
  assert.equal((await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: "otra-sesion-xyz" })).status, 410);
  const done = await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: SID });
  assert.ok(done.status === 200 && done.data.ok && done.data.message.includes("Solicitud registrada"));
  assert.ok(existsSync(out));
  assert.equal((await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: SID })).status, 410);

  const s2 = await start();
  const r2 = await call(s2.base, "POST", "/api/chat", { message: "Registra vacaciones para EJ-002 del 2027-01-11 al 2027-01-12", session_id: SID });
  const pid2 = r2.data.proposals[0].id;
  assert.deepEqual((await call(s2.base, "POST", `/api/proposals/${pid2}/cancel`, { session_id: SID })).data, { ok: true });
  assert.equal((await call(s2.base, "POST", `/api/proposals/${pid2}/confirm`, { session_id: SID })).status, 410);
  assert.equal(existsSync(s2.out), false);
});

test("la clave de confirmación se exige cuando está configurada", async () => {
  const { base, out } = await start({ confirmKey: "clave-de-prueba" });
  assert.equal((await call(base, "GET", "/api/info")).data.requires_confirm_key, true);
  const r = await call(base, "POST", "/api/chat", { message: "Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15", session_id: SID });
  const pid = r.data.proposals[0].id;
  assert.equal((await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: SID })).status, 401);
  assert.equal((await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: SID }, { "X-Confirm-Key": "mala" })).status, 401);
  assert.equal(existsSync(out), false);
  assert.equal((await call(base, "POST", `/api/proposals/${pid}/confirm`, { session_id: SID }, { "X-Confirm-Key": "clave-de-prueba" })).status, 200);
});

test("exponer el servidor sin clave falla cerrado", async () => {
  const bp = await buildBlueprint({ provider: new DemoProvider(), cacheDir: mkdtempSync(join(tmpdir(), "c-")), audit: new AuditLog() });
  assert.throws(() => new AgentServer(bp, { host: "0.0.0.0", port: 0 }), /CONFIRM_KEY/);
  assert.ok(new AgentServer(bp, { host: "0.0.0.0", port: 0, confirmKey: "k" }));
});

test("los errores del modelo no exponen detalles", async () => {
  const falla = { name: "falla", async complete() { throw new TypeError("detalle interno secreto"); } };
  const a = await start({ provider: falla });
  const r = await call(a.base, "POST", "/api/chat", { message: "hola", session_id: SID });
  assert.ok(r.status === 500 && !JSON.stringify(r.data).includes("secreto"));
  const sinClave = { name: "x", async complete() { throw new Error("Falta la clave de la API de Claude: define ANTHROPIC_API_KEY."); } };
  const b = await start({ provider: sinClave });
  const r2 = await call(b.base, "POST", "/api/chat", { message: "hola", session_id: SID });
  assert.ok(r2.status === 502 && r2.data.error.includes("ANTHROPIC_API_KEY"));
});

test("cuerpo inválido o demasiado grande", async () => {
  const { base } = await start();
  const bad = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "no es json" });
  assert.equal(bad.status, 400);
  const big = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "x".repeat(70000), session_id: SID }) });
  assert.equal(big.status, 413);
});

test("las sesiones caducan y tienen tope", () => {
  let now = 0;
  const made: object[] = [];
  const store = new SessionStore(() => (made.push({}), made.at(-1) as any), 10, 2, () => now);
  const a1 = store.get("aaaaaaaa").agent;
  assert.equal(store.get("aaaaaaaa").agent, a1);
  now = 1; store.get("bbbbbbbb");
  now = 2; store.get("cccccccc");
  assert.equal(store.size, 2);
  assert.notEqual(store.get("aaaaaaaa").agent, a1);
  now = 100; store.get("dddddddd");
  assert.equal(store.size, 1);
});

// ---------------- agente de ejemplo de RR. HH. ----------------

const tools = () => Object.fromEntries(buildHrTools(join(SHARED, "data"), mkdtempSync(join(tmpdir(), "hr-"))).map((t) => [t.name, t]));

test("saldo de vacaciones y días hábiles", () => {
  const t = tools().consultar_saldo_vacaciones;
  assert.ok((t.func({ empleado_id: "EJ-001" }) as string).includes("8 disponibles"));
  assert.ok((t.func({ empleado_id: "ej-002" }) as string).includes("4 disponibles"));
  assert.ok((t.func({ empleado_id: "EJ-999" }) as string).includes("No encontré"));
  assert.equal(businessDays(new Date("2027-01-11T00:00:00Z"), new Date("2027-01-15T00:00:00Z")), 5);
  assert.equal(businessDays(new Date("2027-01-09T00:00:00Z"), new Date("2027-01-10T00:00:00Z")), 0);
});

test("la solicitud valida antes de proponer y no escribe hasta confirmar", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hr-"));
  const t = Object.fromEntries(buildHrTools(join(SHARED, "data"), dir).map((x) => [x.name, x])).registrar_solicitud_vacaciones;
  const run = (e: string, i: string, f: string) => t.func({ empleado_id: e, fecha_inicio: i, fecha_fin: f }) as any;
  assert.ok(run("EJ-999", "2027-01-11", "2027-01-15").includes("No encontré"));
  assert.ok(run("EJ-001", "11/01/2027", "15/01/2027").includes("AAAA-MM-DD"));
  assert.ok(run("EJ-001", "2027-01-15", "2027-01-11").includes("anterior"));
  assert.ok(run("EJ-001", "2027-01-09", "2027-01-10").includes("fin de semana"));
  assert.ok(run("EJ-002", "2027-01-11", "2027-01-22").includes("solo tiene 4 días"));
  const spec = run("EJ-001", "2027-01-11", "2027-01-15");
  assert.equal(existsSync(join(dir, "solicitudes.jsonl")), false);
  assert.ok((await spec.execute()).includes("Solicitud registrada"));
  assert.equal(JSON.parse(readFileSync(join(dir, "solicitudes.jsonl"), "utf-8")).empleado_id, "EJ-001");
});

test("el modo demo cubre las tres capacidades sin clave", async () => {
  const dir = mkdtempSync(join(tmpdir(), "d-"));
  const agent = (await buildBlueprint({ provider: new DemoProvider(), outputDir: dir, cacheDir: dir, audit: new AuditLog() })).newAgent();
  assert.ok((await agent.run("¿Cuántos días de vacaciones tiene EJ-001?")).text.includes("8 disponibles"));
  const k = await agent.run("¿Cuál es la política de trabajo remoto?");
  assert.ok(k.text.includes("dos días por semana") && k.sources[0].source === "politica-trabajo-remoto.md");
  assert.ok((await agent.run("¿Cómo se prepara una paella valenciana?")).text.includes("No tengo esa información"));
  assert.equal((await agent.run("Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15")).proposals.length, 1);
});

test("los datos del ejemplo son ficticios", () => {
  const employees = JSON.parse(readFileSync(join(SHARED, "data", "employees.json"), "utf-8"));
  assert.ok(employees.every((e: any) => e.nombre.startsWith("Empleado Ejemplo") && e.id.startsWith("EJ-")));
});

test("el conector simulado: crear un registro solo ocurre tras confirmar", async () => {
  const conn = new MockRecordsConnector();
  const registry = new ToolRegistry();
  registry.registerConnector(conn);
  const agent = new Agent({
    provider: new MockProvider([toolCallResponse("mock_crear_registro", { titulo: "Nuevo", detalle: "d" }), textResponse("Propuesta lista.")]),
    registry,
    config: { name: "t", systemPrompt: "p", provider: "anthropic", model: null, tools: registry.names(), maxIterations: 6, maxToolCalls: 8, memoryMaxMessages: 20, maxTokens: 1024, proposalTtlSeconds: 900, knowledge: null, examples: [] },
  });
  const proposal = (await agent.run("crea un registro")).proposals[0];
  assert.equal(conn.records.length, 0);
  assert.ok((await agent.confirm(proposal.id)).ok);
  assert.equal(conn.records[0].titulo, "Nuevo");
});
