/** Ciclo del agente con un proveedor SIMULADO (no se llama a ninguna API). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent, type AgentConfig, AuditLog, MockProvider, ToolRegistry, type Tool, objectSchema, textResponse, tool, toolCallResponse } from "../src/index.ts";

const cfg = (over: Partial<AgentConfig> = {}): AgentConfig => ({
  name: "t", systemPrompt: "Eres un agente de prueba.", provider: "anthropic", model: null, tools: [], maxIterations: 6, maxToolCalls: 8,
  memoryMaxMessages: 20, maxTokens: 1024, proposalTtlSeconds: 900, knowledge: null, examples: [], ...over,
});

function build(script: ConstructorParameters<typeof MockProvider>[0], tools: Tool[] = [], config?: Partial<AgentConfig>, audit?: AuditLog) {
  const registry = new ToolRegistry(tools);
  const provider = new MockProvider(script);
  return { agent: new Agent({ provider, registry, config: cfg({ tools: tools.map((t) => t.name), ...config }), audit: audit ?? new AuditLog() }), provider };
}

function eco() {
  const calls: string[] = [];
  const t = tool({ name: "eco", description: "Repite", parameters: objectSchema({ texto: { type: "string" } }, ["texto"]), func: ({ texto }: { texto: string }) => (calls.push(texto), `eco:${texto}`) });
  return { t, calls };
}

test("el modelo decide la herramienta y responde con su resultado", async () => {
  const { t, calls } = eco();
  const { agent, provider } = build([toolCallResponse("eco", { texto: "hola" }), textResponse("Dijo: eco:hola")], [t]);
  const result = await agent.run("repite hola");
  assert.equal(result.text, "Dijo: eco:hola");
  assert.equal(result.stoppedBy, "final");
  assert.deepEqual(calls, ["hola"]);
  assert.deepEqual(provider.calls[1].messages.map((m) => m.role), ["user", "assistant", "tool"]);
  assert.equal(provider.calls[1].messages.at(-1)!.content, "eco:hola");
  assert.ok(provider.calls[0].system.includes("NO la ejecutan") && provider.calls[0].system.includes("Eres un agente de prueba."));
});

test("respuesta directa sin herramientas", async () => {
  const { agent, provider } = build([textResponse("Hola")], [eco().t]);
  assert.equal((await agent.run("hola")).text, "Hola");
  assert.equal(provider.calls.length, 1);
});

test("el límite de iteraciones evita bucles infinitos y deja el historial válido", async () => {
  const { t } = eco();
  const script = Array.from({ length: 20 }, (_, i) => toolCallResponse("eco", { texto: String(i) }, `c${i}`));
  const { agent, provider } = build(script, [t], { maxIterations: 3, maxToolCalls: 99 });
  const result = await agent.run("hazlo");
  assert.equal(result.stoppedBy, "max_iterations");
  assert.equal(provider.calls.length, 3);
  assert.ok(result.text.includes("límite"));
  assert.equal(agent.memory.messages.at(-1)!.role, "assistant");
});

test("el límite de llamadas: todas reciben respuesta (las APIs lo exigen)", async () => {
  const { t, calls } = eco();
  const burst = { text: "", stopReason: "tool_use", toolCalls: Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, name: "eco", arguments: { texto: String(i) } })) };
  const { agent, provider } = build([burst, textResponse("listo")], [t], { maxToolCalls: 2 });
  const result = await agent.run("x");
  assert.equal(calls.length, 2);
  const toolMsgs = provider.calls[1].messages.filter((m) => m.role === "tool");
  assert.equal(toolMsgs.length, 5);
  assert.equal(toolMsgs.filter((m) => m.isError).length, 3);
  assert.equal(result.text, "listo");
});

test("la misma llamada no se repite", async () => {
  const { t, calls } = eco();
  const { agent } = build([toolCallResponse("eco", { texto: "x" }, "c1"), toolCallResponse("eco", { texto: "x" }, "c2"), textResponse("ok")], [t]);
  await agent.run("x");
  assert.deepEqual(calls, ["x"]);
});

test("herramienta desconocida o argumentos inválidos vuelven al modelo como error", async () => {
  const { t, calls } = eco();
  const { agent, provider } = build([toolCallResponse("no_existe", {}, "c1"), toolCallResponse("eco", {}, "c2"), toolCallResponse("eco", { texto: 5 }, "c3"), textResponse("me corrijo")], [t]);
  const result = await agent.run("x");
  assert.deepEqual(calls, []);
  assert.equal(result.text, "me corrijo");
  const errors = provider.calls.at(-1)!.messages.filter((m) => m.role === "tool").map((m) => m.content);
  assert.ok(errors[0].includes("no existe") && errors[1].includes("falta el parámetro") && errors[2].includes("tipo string"));
});

test("una herramienta que truena no rompe el ciclo ni filtra detalles", async () => {
  const boom = tool({ name: "boom", description: "falla", func: () => { throw new RangeError("clave interna FALSA sk-abcdefghijklmn"); } });
  const { agent, provider } = build([toolCallResponse("boom"), textResponse("hubo un error")], [boom]);
  assert.equal((await agent.run("x")).text, "hubo un error");
  const msg = provider.calls[1].messages.find((m) => m.role === "tool")!.content;
  assert.ok(msg.includes("RangeError") && !msg.includes("sk-"));
});

test("el YAML no puede activar herramientas inexistentes y solo se ofrecen las activas", async () => {
  assert.throws(() => new Agent({ provider: new MockProvider([]), registry: new ToolRegistry([]), config: cfg({ tools: ["fantasma"] }) }), /no están registradas/);
  const a = eco().t;
  const b = tool({ name: "otra", description: "d", func: () => "x" });
  const { agent, provider } = build([textResponse("ok")], [a, b], { tools: ["eco"] });
  await agent.run("x");
  assert.deepEqual(provider.calls[0].tools, ["eco"]);
  const { agent: agent2 } = build([toolCallResponse("otra"), textResponse("ok")], [a, b], { tools: ["eco"] });
  assert.equal((await agent2.run("x")).toolRuns[0].ok, false);
});

function proposalTool() {
  const done: string[] = [];
  const t = tool({
    name: "proponer_cosa", description: "Propone", parameters: objectSchema({ cosa: { type: "string" } }, ["cosa"]), kind: "propose",
    func: ({ cosa }: { cosa: string }) => ({ title: `Hacer ${cosa}`, details: [`Cosa: ${cosa}`], effects: ["cambia algo"], warnings: ["revisa"], execute: () => (done.push(cosa), `${cosa} hecha`) }),
  });
  return { t, done };
}

test("una herramienta propose nunca ejecuta sola; confirmar ejecuta una vez y el modelo se entera", async () => {
  const { t, done } = proposalTool();
  const { agent, provider } = build([toolCallResponse("proponer_cosa", { cosa: "X" }), textResponse("Propuesta lista."), textResponse("Perfecto.")], [t]);
  const result = await agent.run("haz X");
  assert.deepEqual(done, []);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.toolRuns[0].proposalId, result.proposals[0].id);
  const told = provider.calls[1].messages.find((m) => m.role === "tool")!.content;
  assert.ok(told.includes("NO se ha ejecutado nada") && told.includes("revisa") && told.includes("cambia algo"));
  const outcome = await agent.confirm(result.proposals[0].id, "ana");
  assert.ok(outcome.ok);
  assert.deepEqual(done, ["X"]);
  assert.ok(!(await agent.confirm(result.proposals[0].id)).ok);
  await agent.run("gracias");
  assert.ok(provider.calls.at(-1)!.messages.some((m) => m.role === "user" && m.content.includes("fue confirmada")));
});

test("cancelar no ejecuta y queda en la conversación", async () => {
  const { t, done } = proposalTool();
  const { agent, provider } = build([toolCallResponse("proponer_cosa", { cosa: "X" }), textResponse("lista"), textResponse("entendido")], [t]);
  const p = (await agent.run("haz X")).proposals[0];
  assert.equal(agent.cancel(p.id), true);
  assert.deepEqual(done, []);
  await agent.run("ok");
  assert.ok(provider.calls.at(-1)!.messages.some((m) => m.role === "user" && m.content.includes("cancelada")));
});

test("propose puede devolver texto si falta un dato", async () => {
  const t = tool({ name: "p", description: "d", kind: "propose", func: () => "Falta la fecha: pregúntala." });
  const { agent, provider } = build([toolCallResponse("p"), textResponse("¿Qué fecha?")], [t]);
  const result = await agent.run("x");
  assert.equal(result.proposals.length, 0);
  assert.ok(result.toolRuns[0].ok);
  assert.equal(provider.calls[1].messages.find((m) => m.role === "tool")!.content, "Falta la fecha: pregúntala.");
});

test("cada llamada queda en la bitácora sin secretos", async () => {
  const { t } = eco();
  const audit = new AuditLog();
  const { agent } = build([toolCallResponse("eco", { texto: "mi correo es usuario@example.org" }), textResponse("ok")], [t], undefined, audit);
  await agent.run("x");
  const ev = audit.events.find((e) => e.event === "tool_call")!;
  assert.ok(ev.tool === "eco" && ev.ok === true);
  assert.ok(!JSON.stringify(ev).includes("usuario@example.org"));
});

test("las herramientas pueden devolver fuentes citables", async () => {
  const t = tool({ name: "buscar", description: "d", func: () => ({ text: "fragmento", sources: [{ title: "Guía", source: "guia.md" }] }) });
  const { agent } = build([toolCallResponse("buscar"), textResponse("según [1]")], [t]);
  assert.deepEqual((await agent.run("x")).sources, [{ title: "Guía", source: "guia.md" }]);
});
