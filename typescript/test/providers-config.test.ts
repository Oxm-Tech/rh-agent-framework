/** Conversión de mensajes, selección de proveedor y configuración. Sin red ni claves reales. */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ClaudeProvider, DEFAULT_MODEL, OpenAICompatibleProvider, createProvider, loadAgentConfig, loadEnvFile, parseAgentConfig, type Message } from "../src/index.ts";
import { parseAnthropicResponse, toAnthropicMessages, toAnthropicTools } from "../src/llm/anthropic.ts";
import { parseOpenAIResponse, toOpenAIMessages, toOpenAITools } from "../src/llm/openaiCompatible.ts";

const HISTORY: Message[] = [
  { role: "user", content: "consulta" },
  { role: "assistant", content: "voy a revisar", toolCalls: [{ id: "a1", name: "buscar", arguments: { q: "x" } }, { id: "a2", name: "otra", arguments: {} }] },
  { role: "tool", content: "resultado 1", toolCallId: "a1", toolName: "buscar" },
  { role: "tool", content: "falló", toolCallId: "a2", toolName: "otra", isError: true },
  { role: "assistant", content: "listo" },
];
const TOOLS = [{ name: "buscar", description: "Busca", parameters: { type: "object", properties: {} } }];

test("Anthropic agrupa los resultados de herramientas en un mensaje de usuario", () => {
  const msgs = toAnthropicMessages(HISTORY);
  assert.deepEqual(msgs.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.deepEqual((msgs[1].content as any[]).map((b) => b.type), ["text", "tool_use", "tool_use"]);
  const results = msgs[2].content as any[];
  assert.deepEqual(results.map((b) => b.tool_use_id), ["a1", "a2"]);
  assert.equal(results[1].is_error, true);
  assert.equal(results[0].is_error, undefined);
  assert.deepEqual(toAnthropicTools(TOOLS)[0], { name: "buscar", description: "Busca", input_schema: TOOLS[0].parameters });
});

test("Anthropic parsea texto y herramientas", () => {
  const parsed = parseAnthropicResponse({ content: [{ type: "text", text: "hola" }, { type: "tool_use", id: "t1", name: "buscar", input: { q: 1 } }], stop_reason: "tool_use" });
  assert.equal(parsed.text, "hola");
  assert.deepEqual(parsed.toolCalls, [{ id: "t1", name: "buscar", arguments: { q: 1 } }]);
  assert.equal(parsed.stopReason, "tool_use");
});

test("ClaudeProvider usa el cliente inyectado, el modelo por defecto y pide la clave sin inventarla", async () => {
  delete process.env.ANTHROPIC_MODEL;
  let seen: Record<string, any> = {};
  const client = { messages: { create: async (p: Record<string, unknown>) => ((seen = p), { content: [], stop_reason: "end_turn" }) } };
  const p = new ClaudeProvider({ client });
  await p.complete({ system: "s", messages: HISTORY.slice(0, 1), tools: TOOLS, maxTokens: 50 });
  assert.ok(seen.model === DEFAULT_MODEL && seen.system === "s" && seen.max_tokens === 50 && seen.tools);
  await p.complete({ system: "s", messages: HISTORY.slice(0, 1), tools: [], maxTokens: 50 });
  assert.equal(seen.tools, undefined);
  delete process.env.ANTHROPIC_API_KEY;
  await assert.rejects(new ClaudeProvider().complete({ system: "s", messages: HISTORY.slice(0, 1), tools: [] }), /ANTHROPIC_API_KEY/);
  process.env.ANTHROPIC_MODEL = "otro-modelo";
  assert.equal(new ClaudeProvider().model, "otro-modelo");
  assert.equal(new ClaudeProvider({ model: "explicito" }).model, "explicito");
  delete process.env.ANTHROPIC_MODEL;
});

test("OpenAI-compatible convierte mensajes, parsea y tolera argumentos rotos", () => {
  const msgs = toOpenAIMessages("sistema", HISTORY);
  assert.deepEqual(msgs[0], { role: "system", content: "sistema" });
  const calls = (msgs[2] as any).tool_calls;
  assert.deepEqual(calls.map((c: any) => c.function.name), ["buscar", "otra"]);
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { q: "x" });
  assert.deepEqual(msgs.slice(3, 5).map((m: any) => m.role), ["tool", "tool"]);
  assert.equal(toOpenAITools(TOOLS)[0].function.name, "buscar");
  const parsed = parseOpenAIResponse({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "x", function: { name: "buscar", arguments: '{"q": "a"}' } }, { id: "y", function: { name: "otra", arguments: "{no json" } }] } }] });
  assert.equal(parsed.text, "");
  assert.deepEqual(parsed.toolCalls[0].arguments, { q: "a" });
  assert.deepEqual(parsed.toolCalls[1].arguments, {});
});

test("tu propio modelo: usa la URL y el modelo configurados, con o sin clave, y exige configuración", async () => {
  let captured: any = {};
  const transport = async (url: string, headers: Record<string, string>, body: Record<string, unknown>) => ((captured = { url, headers, body }), { choices: [{ message: { content: "hola" }, finish_reason: "stop" }] });
  const p = new OpenAICompatibleProvider({ baseUrl: "https://llm.example.com/v1/", model: "mi-modelo", apiKey: "clave-de-prueba", transport });
  assert.equal((await p.complete({ system: "s", messages: HISTORY.slice(0, 1), tools: TOOLS })).text, "hola");
  assert.equal(captured.url, "https://llm.example.com/v1/chat/completions");
  assert.ok(captured.body.model === "mi-modelo" && captured.headers.Authorization === "Bearer clave-de-prueba");
  delete process.env.CUSTOM_LLM_API_KEY;
  await new OpenAICompatibleProvider({ baseUrl: "https://llm.example.com/v1", model: "m", transport }).complete({ system: "s", messages: HISTORY.slice(0, 1), tools: [] });
  assert.equal(captured.headers.Authorization, undefined);
  delete process.env.CUSTOM_LLM_BASE_URL;
  delete process.env.CUSTOM_LLM_MODEL;
  await assert.rejects(new OpenAICompatibleProvider().complete({ system: "s", messages: HISTORY.slice(0, 1), tools: [] }), /CUSTOM_LLM_BASE_URL/);
});

test("createProvider elige por nombre", () => {
  assert.ok(createProvider("anthropic") instanceof ClaudeProvider);
  assert.ok(createProvider("openai_compatible") instanceof OpenAICompatibleProvider);
  assert.throws(() => createProvider("otro"), /Proveedor desconocido/);
});

test("configuración: valores por defecto, validaciones, conocimiento y .env", () => {
  const cfg = parseAgentConfig("name: A\nsystem_prompt: |\n  Hola\ntools: [x]\n");
  assert.deepEqual([cfg.name, cfg.systemPrompt, cfg.tools, cfg.provider, cfg.model, cfg.maxIterations, cfg.memoryMaxMessages], ["A", "Hola", ["x"], "anthropic", null, 6, 20]);
  assert.throws(() => parseAgentConfig("system_prompt: x\n"), /Falta «name»/);
  assert.throws(() => parseAgentConfig("name: A\nsystem_prompt: x\ntools: uno\n"), /«tools»/);
  assert.throws(() => parseAgentConfig("name: A\nsystem_prompt: x\nmax_iterations: 0\n"), /al menos 1/);
  assert.deepEqual(parseAgentConfig("name: A\nsystem_prompt: x\nknowledge:\n  path: docs\n  top_k: 2\n").knowledge, { path: "docs", top_k: 2 });
  assert.equal(parseAgentConfig("name: A\nsystem_prompt: x\n").knowledge, null);
  assert.throws(() => parseAgentConfig("name: A\nsystem_prompt: x\nknowledge:\n  top_k: 2\n"), /path/);

  const dir = mkdtempSync(join(tmpdir(), "env-"));
  delete process.env.PRUEBA_UNO;
  process.env.PRUEBA_DOS = "ya";
  writeFileSync(join(dir, ".env"), "# comentario\nPRUEBA_UNO='valor'\nPRUEBA_DOS=otro\nVACIA=\n");
  assert.equal(loadEnvFile(join(dir, ".env")), 1);
  assert.ok(process.env.PRUEBA_UNO === "valor" && process.env.PRUEBA_DOS === "ya" && !("VACIA" in process.env));
  assert.equal(loadEnvFile(join(dir, "no_existe")), 0);
});

test("el YAML compartido del ejemplo carga igual que en Python", () => {
  const cfg = loadAgentConfig(join(import.meta.dirname, "..", "..", "examples", "hr-agent", "config.yaml"));
  assert.deepEqual(cfg.tools, ["buscar_en_conocimiento", "consultar_saldo_vacaciones", "registrar_solicitud_vacaciones"]);
  assert.equal(cfg.knowledge?.path, "knowledge");
  assert.equal(cfg.examples.length, 3);
});
