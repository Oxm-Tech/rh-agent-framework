/** Base de conocimiento: fragmentos por sección, búsqueda híbrida, caché de embeddings, fuentes. Sin red. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Agent, HashingEmbedder, KnowledgeBase, MockProvider, OpenAICompatibleEmbedder, ToolRegistry, chunkDocument, createEmbedder, textResponse, tokenize, toolCallResponse } from "../src/index.ts";

const DOC = `---
titulo: ignorado
---
# Guía de ejemplo

> Nota de ejemplo que no debe indexarse.

## Vacaciones

Las vacaciones se piden con cinco días hábiles de anticipación. El jefe directo las aprueba.

## Reembolsos

### Plazos

El reembolso de gastos se solicita en diez días hábiles con comprobante.

### Montos

Los gastos grandes necesitan autorización previa.
`;

async function kb(dir: string, opts: ConstructorParameters<typeof Object>[0] & Record<string, any> = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "vacaciones.md"), DOC);
  writeFileSync(join(dir, "remoto.txt"), "Trabajo remoto\n\nSe puede trabajar desde casa dos días por semana con acuerdo del equipo.");
  return KnowledgeBase.fromDirectory(dir, opts);
}
const tmp = () => mkdtempSync(join(tmpdir(), "kb-"));

test("tokenize quita acentos y palabras vacías", () => {
  assert.deepEqual(tokenize("¿Cuál es la política de Vacaciones?"), ["cual", "politica", "vacaciones"]);
});

test("fragmentos por sección con título y ruta; ni el front matter ni las notas se indexan", () => {
  const chunks = chunkDocument("guia.md", DOC);
  const labels = chunks.map((c) => `${c.title}|${c.section}`);
  assert.ok(labels.includes("Guía de ejemplo|Vacaciones") && labels.includes("Guía de ejemplo|Reembolsos › Plazos"));
  assert.ok(!chunks.some((c) => c.text.includes("Nota de ejemplo") || c.text.includes("titulo: ignorado")));
  assert.deepEqual(chunks.map((c) => c.id), chunks.map((_, i) => i));
});

test("las secciones largas se parten por párrafos", () => {
  const text = "# T\n\n## Larga\n\n" + Array.from({ length: 10 }, (_, i) => `Párrafo ${i} ${"palabra ".repeat(30)}`).join("\n\n");
  const chunks = chunkDocument("t.md", text, 400);
  assert.ok(chunks.length > 2 && chunks.every((c) => c.text.length <= 400) && chunks.every((c) => c.section === "Larga"));
});

test("busca por palabras clave y devuelve la fuente; los .txt usan su primera línea como título", async () => {
  const base = await kb(tmp());
  let hits = await base.search("¿con cuánta anticipación se piden las vacaciones?");
  assert.ok(hits[0].chunk.section === "Vacaciones" && hits[0].chunk.source === "vacaciones.md");
  hits = await base.search("trabajar desde casa");
  assert.ok(hits[0].chunk.source === "remoto.txt" && hits[0].chunk.title === "Trabajo remoto");
});

test("sin resultados cuando nada es relevante, y el formato cita con número y respeta el presupuesto", async () => {
  const base = await kb(tmp());
  assert.deepEqual(await base.search("receta de paella valenciana con mariscos"), []);
  assert.deepEqual(await base.search("   "), []);
  assert.ok(KnowledgeBase.formatContext([]).includes("Sin resultados"));
  const context = KnowledgeBase.formatContext(await base.search("gastos reembolso", 4), 3500);
  assert.ok(context.startsWith("[1] ") && context.includes("(vacaciones.md)") && context.includes("cita la fuente"));
  const short = KnowledgeBase.formatContext(await base.search("gastos reembolso vacaciones", 4), 120);
  assert.ok((short.match(/\[/g) ?? []).length <= 2);
});

test("los embeddings aportan cuando las palabras no coinciden exactas", async () => {
  const base = await kb(tmp(), { embedder: new HashingEmbedder() });
  const hits = await base.search("reembolsos de gastos");
  assert.ok(hits[0].chunk.section.startsWith("Reembolsos"));
  assert.notEqual(hits[0].embeddingRank, null);
});

test("caché de embeddings por contenido", async () => {
  const calls: number[] = [];
  class Contador extends HashingEmbedder {
    override async embed(texts: string[]) {
      calls.push(texts.length);
      return super.embed(texts);
    }
  }
  const root = tmp();
  const docs = join(root, "docs");
  const cache = join(root, "cache", "emb.json");
  await kb(docs, { embedder: new Contador(), cachePath: cache });
  assert.ok(calls.length > 0);
  const n = calls[0];
  calls.length = 0;
  await KnowledgeBase.fromDirectory(docs, { embedder: new Contador(), cachePath: cache });
  assert.deepEqual(calls, [], "con la caché no se vuelve a calcular nada");
  writeFileSync(join(docs, "nuevo.md"), "# Nuevo\n\nTexto nuevo sobre uniformes.");
  await KnowledgeBase.fromDirectory(docs, { embedder: new Contador(), cachePath: cache });
  assert.deepEqual(calls, [1], "solo se calcula el fragmento nuevo");
  assert.ok(n > 1);
});

test("embeddings de un servidor compatible: se normalizan y se piden por lotes; exigen configuración", async () => {
  const seen: any[] = [];
  const transport = async (url: string, headers: Record<string, string>, body: any) => (seen.push({ url, headers, body }), { data: body.input.map((_: string, index: number) => ({ index, embedding: [3, 4] })) });
  const emb = new OpenAICompatibleEmbedder({ baseUrl: "https://llm.example.com/v1/", model: "m-emb", apiKey: "clave-falsa", transport });
  const vectors = await emb.embed(Array.from({ length: 40 }, (_, i) => `t${i}`));
  assert.equal(vectors.length, 40);
  assert.deepEqual(vectors[0], [0.6, 0.8]);
  assert.deepEqual(seen.map((s) => s.body.input.length), [32, 8]);
  assert.ok(seen[0].url === "https://llm.example.com/v1/embeddings" && seen[0].headers.Authorization === "Bearer clave-falsa");
  for (const v of ["CUSTOM_EMBEDDINGS_BASE_URL", "CUSTOM_LLM_BASE_URL", "CUSTOM_EMBEDDINGS_MODEL"]) delete process.env[v];
  await assert.rejects(new OpenAICompatibleEmbedder().embed(["x"]), /CUSTOM_EMBEDDINGS_MODEL/);
  assert.ok(createEmbedder("hashing") instanceof HashingEmbedder);
  assert.throws(() => createEmbedder("otro"));
});

test("la carpeta debe existir", async () => {
  await assert.rejects(KnowledgeBase.fromDirectory(join(tmp(), "no_existe")), /no existe/);
});

test("como herramienta, el agente cita las fuentes", async () => {
  const base = await kb(tmp());
  const agent = new Agent({
    provider: new MockProvider([toolCallResponse("buscar_en_conocimiento", { consulta: "anticipación vacaciones" }), textResponse("Con cinco días hábiles [1].")]),
    registry: new ToolRegistry([base.asTool()]),
    config: { name: "t", systemPrompt: "p", provider: "anthropic", model: null, tools: ["buscar_en_conocimiento"], maxIterations: 6, maxToolCalls: 8, memoryMaxMessages: 20, maxTokens: 1024, proposalTtlSeconds: 900, knowledge: null, examples: [] },
  });
  const result = await agent.run("¿Con cuánta anticipación pido vacaciones?");
  assert.equal(result.text, "Con cinco días hábiles [1].");
  assert.deepEqual(result.sources, [{ title: "Guía de ejemplo › Vacaciones", source: "vacaciones.md" }]);
  assert.deepEqual(base.stats(), { documents: 2, chunks: base.chunks.length, embedder: "hashing-512" });
});

test("PARIDAD: los embeddings por hashing dan los mismos vectores que la versión de Python (mismo CRC32)", async () => {
  const [v] = await new HashingEmbedder().embed(["política de trabajo remoto"]);
  const nonzero = v.map((x, i) => [i, x] as const).filter(([, x]) => x !== 0).map(([i, x]) => [i, Math.round(x * 1e4) / 1e4]);
  // Valor calculado con python/src/agent_framework/knowledge.py (HashingEmbedder) para el mismo texto.
  assert.deepEqual(nonzero, [[10, -0.5013], [38, -0.5013], [60, -0.3509], [172, 0.5013], [506, -0.3509]]);
});
