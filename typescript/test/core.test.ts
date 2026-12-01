import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApprovalManager, AuditLog, ConversationMemory, ToolRegistry, objectSchema, redact, tool, validateArguments } from "../src/index.ts";

const sumar = tool({ name: "sumar", description: "Suma dos números", parameters: objectSchema({ a: { type: "number" }, b: { type: "number" } }, ["a", "b"]), func: ({ a, b }: { a: number; b: number }) => String(a + b) });

test("la herramienta es de lectura por defecto y no existe la escritura directa", () => {
  assert.equal(sumar.kind, "read");
  assert.equal(sumar.func({ a: 1, b: 2 }), "3");
  assert.throws(() => tool({ name: "borrar", description: "x", func: () => "", kind: "write" }), /no existe un modo de escritura directa/);
  assert.throws(() => tool({ name: "x", description: "", func: () => "" }), /nombre y descripción/);
});

test("el registro agrega, busca y rechaza duplicados; las definiciones son solo de las activas", () => {
  const reg = new ToolRegistry([sumar]);
  const otra = tool({ name: "otra", description: "d", func: () => "ok" });
  reg.register(otra);
  assert.equal(reg.size, 2);
  assert.throws(() => reg.register(sumar), /Ya hay una herramienta/);
  assert.deepEqual(reg.definitions(["otra"]).map((d) => d.name), ["otra"]);
  assert.deepEqual(reg.definitions(["no_existe"]), []);
});

test("validación de argumentos", () => {
  const schema = objectSchema({ n: { type: "integer" }, modo: { type: "string", enum: ["a", "b"] } }, ["n"]);
  assert.deepEqual(validateArguments(schema, { n: 3, modo: "a" }), []);
  assert.ok(validateArguments(schema, {}).some((p) => p.includes("falta")));
  assert.ok(validateArguments(schema, { n: "3" }).some((p) => p.includes("tipo integer")));
  assert.ok(validateArguments(schema, { n: 1.5 }).some((p) => p.includes("tipo integer")));
  assert.ok(validateArguments(schema, { n: 1, modo: "z" }).some((p) => p.includes("uno de")));
  assert.ok(validateArguments(schema, { n: 1, otro: 1 }).some((p) => p.includes("desconocido")));
});

test("memoria: límite y recorte sin resultados de herramienta huérfanos", () => {
  const m = new ConversationMemory(4);
  for (let i = 0; i < 10; i++) m.add({ role: "user", content: `u${i}` });
  assert.deepEqual(m.messages.map((x) => x.content), ["u6", "u7", "u8", "u9"]);
  const m2 = new ConversationMemory(3);
  m2.add({ role: "user", content: "p1" });
  m2.add({ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "t", arguments: {} }] });
  m2.add({ role: "tool", content: "r", toolCallId: "c1" });
  m2.add({ role: "assistant", content: "resp" });
  assert.ok(m2.messages.length === 0 || m2.messages[0].role === "user");
  assert.throws(() => new ConversationMemory(0));
});

// Todos los «secretos» de estos tests son valores FALSOS de prueba.
test("redact oculta campos sensibles, correos, teléfonos y claves, pero no fechas", () => {
  const o = redact({ api_key: "abc", Authorization: "Bearer xyz", nombre: "Empleado Ejemplo 1", anidado: { password: "p" } }) as any;
  assert.equal(o.api_key, "[REDACTADO]");
  assert.equal(o.Authorization, "[REDACTADO]");
  assert.equal(o.anidado.password, "[REDACTADO]");
  assert.equal(o.nombre, "Empleado Ejemplo 1");
  const text = redact("Escribe a usuario@example.org, tel 11 2233 4455 y usa sk-abcdefghijklmnop con Bearer abcdefgh12345678") as string;
  assert.ok(!text.includes("usuario@example.org") && text.includes("[correo]"));
  assert.ok(!text.includes("4455") && text.includes("[número]"));
  assert.ok(!text.includes("sk-abcdefghijklmnop") && !text.includes("abcdefgh12345678"));
  const fecha = "Periodo: 2027-01-11 al 2027-01-15 (5 días hábiles)";
  assert.equal(redact(fecha), fecha);
  assert.equal(redact("Cuenta 0000000000000000"), "Cuenta [número]");
  assert.deepEqual(redact(["EJ-001", 12, null, true]), ["EJ-001", 12, null, true]);
});

test("la bitácora guarda en memoria y en archivo, redactada", () => {
  const path = join(mkdtempSync(join(tmpdir(), "audit-")), "logs", "audit.jsonl");
  const log = new AuditLog(path);
  log.event("tool_call", { tool: "x", arguments: { token: "secreto", correo: "otro@example.org" } });
  assert.equal((log.events[0].arguments as any).token, "[REDACTADO]");
  const raw = readFileSync(path, "utf-8");
  assert.ok(!raw.includes("secreto") && !raw.includes("otro@example.org"));
});

const spec = (calls: number[], title = "Hacer algo") => ({ title, details: ["d"], effects: ["e"], warnings: ["w"], execute: () => (calls.push(1), "hecho") });

test("aprobaciones: crear no ejecuta; confirmar ejecuta una sola vez", async () => {
  const calls: number[] = [];
  const mgr = new ApprovalManager();
  const p = mgr.create("herramienta", spec(calls));
  assert.deepEqual(calls, []);
  assert.equal(mgr.get(p.id)?.id, p.id);
  const first = await mgr.confirm(p.id, "ana");
  assert.ok(first.ok && first.message === "hecho" && calls.length === 1);
  const second = await mgr.confirm(p.id);
  assert.ok(!second.ok && calls.length === 1);
});

test("aprobaciones: cancelar, caducar, errores sin detalles y tope de pendientes", async () => {
  const calls: number[] = [];
  const mgr = new ApprovalManager();
  const p = mgr.create("t", spec(calls));
  assert.equal(mgr.cancel(p.id), true);
  assert.equal(mgr.cancel(p.id), false);
  assert.ok(!(await mgr.confirm(p.id)).ok && calls.length === 0);

  let now = 1000;
  const m2 = new ApprovalManager({ ttlSeconds: 60, clock: () => now });
  const q = m2.create("t", spec(calls));
  now += 61;
  assert.deepEqual(m2.pending(), []);
  assert.ok(!(await m2.confirm(q.id)).ok);

  const m3 = new ApprovalManager();
  const bad = m3.create("t", { title: "falla", execute: () => { throw new Error("detalle interno secreto"); } });
  const r = await m3.confirm(bad.id);
  assert.ok(!r.ok && r.status === "failed" && !r.message.includes("secreto"));
  assert.ok(!(await m3.confirm(bad.id)).ok);

  let t = 0;
  const m4 = new ApprovalManager({ maxPending: 2, clock: () => t });
  const first = m4.create("t", spec(calls, "uno"));
  t += 1; m4.create("t", spec(calls, "dos"));
  t += 1; m4.create("t", spec(calls, "tres"));
  assert.equal(m4.pending().length, 2);
  assert.equal(m4.get(first.id), undefined);
});

test("todo queda en la bitácora de aprobaciones", async () => {
  const audit = new AuditLog();
  const mgr = new ApprovalManager({ audit });
  const calls: number[] = [];
  const a = mgr.create("t", spec(calls));
  const b = mgr.create("t", spec(calls));
  await mgr.confirm(a.id);
  mgr.cancel(b.id);
  assert.deepEqual(audit.events.map((e) => e.event), ["proposal_created", "proposal_created", "proposal_confirmed", "proposal_cancelled"]);
});
