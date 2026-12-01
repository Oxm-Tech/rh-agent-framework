/**
 * Base de conocimiento (el «baúl»): documentos → fragmentos → búsqueda híbrida → fuentes citables. Mismos algoritmos que la
 * versión de Python, así las dos se comportan igual:
 *  1. Carga: lee una carpeta de documentos .md / .txt.
 *  2. Fragmentos por sección: parte cada documento por sus títulos y, si una sección es larga, por párrafos.
 *  3. Búsqueda híbrida: palabras clave (BM25) + similitud de embeddings, combinadas con Reciprocal Rank Fusion.
 *  4. Embeddings enchufables: por defecto HashingEmbedder (sin dependencias; captura parecido léxico, no significado). Para
 *     embeddings semánticos usa OpenAICompatibleEmbedder (cualquier servidor con /embeddings) o implementa Embedder.
 *     Los vectores se guardan en una caché en disco, por contenido.
 *  5. Citas y presupuesto: devuelve los mejores fragmentos con su fuente, dentro de un límite de caracteres, y dice «sin
 *     resultados» cuando nada es relevante (para que el modelo no invente).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { type Tool, type ToolResult, objectSchema } from "./tools.ts";

const STOPWORDS = new Set(
  "de la el en y a los las un una unos unas que se por con para del al es su sus lo como mas pero o si no ni le les me mi tu esta este esto ese esa son ser fue hay muy sin sobre entre cada".split(" "),
);
const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;

export const normalize = (text: string): string => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Palabras en minúsculas y sin acentos, sin palabras vacías («de», «la»…). */
export const tokenize = (text: string): string[] => (normalize(text).match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 2 && !STOPWORDS.has(w));

export interface Chunk {
  id: number;
  /** Ruta relativa del documento. */
  source: string;
  title: string;
  section: string;
  text: string;
}

export const chunkLabel = (c: Chunk): string => (c.section && c.section !== c.title ? `${c.title} › ${c.section}` : c.title);

export interface SearchHit {
  chunk: Chunk;
  score: number;
  bm25Rank: number | null;
  embeddingRank: number | null;
  similarity: number;
}

// ------------------------------------------------------------------ fragmentos

function stripFrontMatter(text: string): string {
  if (text.startsWith("---")) {
    const end = text.indexOf("\n---", 3);
    if (end !== -1) return text.slice(end + 4).replace(/^\n+/, "");
  }
  return text;
}

/** Parte un texto largo por párrafos, sin pasar de maxChars (salvo un párrafo enorme). */
function splitLong(text: string, maxChars: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const raw of text.split(/\n\s*\n/)) {
    const paragraph = raw.trim();
    if (!paragraph) continue;
    if (current && current.length + paragraph.length + 2 > maxChars) {
      parts.push(current);
      current = paragraph;
    } else current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) parts.push(current);
  return parts;
}

const stem = (source: string) => source.split("/").pop()!.replace(/\.[^.]+$/, "");

/** Parte un documento Markdown (o texto plano) en fragmentos por sección. */
export function chunkDocument(source: string, rawText: string, maxChars = 900, firstId = 0): Chunk[] {
  let lines = stripFrontMatter(rawText.replace(/\r\n/g, "\n")).split("\n");
  const base = stem(source).replace(/[-_]/g, " ").trim();
  let title = base.charAt(0).toUpperCase() + base.slice(1);
  let foundHeading = false;
  for (const line of lines) {
    const m = HEADING_RE.exec(line);
    if (m && m[1].length === 1) {
      title = m[2];
      foundHeading = true;
      break;
    }
  }
  if (!foundHeading) {
    // Texto plano: si la primera línea es corta y va seguida de una línea en blanco, es el título.
    const first = lines.findIndex((l) => l.trim());
    if (first !== -1 && lines[first].trim().length <= 80 && lines.length > first + 1 && !lines[first + 1].trim()) {
      title = lines[first].trim();
      lines = lines.slice(first + 1);
    }
  }

  const sections: [string, string[]][] = [];
  const path: [number, string][] = [];
  let buffer: string[] = [];
  let currentSection = "";
  const flush = () => {
    if (buffer.some((l) => l.trim())) sections.push([currentSection, [...buffer]]);
    buffer = [];
  };
  for (const line of lines) {
    const m = HEADING_RE.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      while (path.length && path[path.length - 1][0] >= level) path.pop();
      path.push([level, m[2]]);
      currentSection = path.filter(([lv, n]) => !(lv === 1 && n === title)).map(([, n]) => n).join(" › ");
    } else buffer.push(line);
  }
  flush();

  const chunks: Chunk[] = [];
  for (const [section, body] of sections) {
    for (const piece of splitLong(body.join("\n").trim(), maxChars)) {
      // Las notas «> ...» del documento (avisos de ejemplo) no aportan a la búsqueda.
      if (piece.split("\n").filter((l) => l.trim()).every((l) => l.startsWith(">"))) continue;
      chunks.push({ id: firstId + chunks.length, source, title, section, text: piece });
    }
  }
  return chunks;
}

// ------------------------------------------------------------------ embeddings

export interface Embedder {
  readonly name: string;
  /** Un vector por texto (ya normalizado a longitud 1). */
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Embeddings sin dependencias: *feature hashing* de palabras y pares de palabras (con el mismo CRC32 que la versión de
 * Python). Captura parecido de vocabulario; no entiende sinónimos.
 */
export class HashingEmbedder implements Embedder {
  readonly name: string;
  private readonly dim: number;
  constructor(dim = 512) {
    this.dim = dim;
    this.name = `hashing-${dim}`;
  }

  private vector(text: string): number[] {
    const words = tokenize(text);
    const vec = new Array<number>(this.dim).fill(0);
    const features: [string, number][] = [...words.map((w): [string, number] => [w, 1]), ...words.slice(1).map((w, i): [string, number] => [`${words[i]}_${w}`, 0.7])];
    for (const [feature, weight] of features) {
      const h = crc32(Buffer.from(feature, "utf-8"));
      vec[h % this.dim] += (h >>> 16) & 1 ? weight : -weight;
    }
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
    return vec.map((v) => v / norm);
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }
}

export type Transport = (url: string, headers: Record<string, string>, body: Record<string, unknown>) => Promise<Record<string, any>>;

const postJson: Transport = async (url, headers, body) => {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`El servidor de embeddings respondió ${res.status}.`);
  return (await res.json()) as Record<string, any>;
};

/**
 * Embeddings reales vía un servidor compatible con POST /embeddings. Variables: CUSTOM_EMBEDDINGS_BASE_URL (o
 * CUSTOM_LLM_BASE_URL), CUSTOM_EMBEDDINGS_MODEL y CUSTOM_LLM_API_KEY si tu servidor la pide.
 */
export class OpenAICompatibleEmbedder implements Embedder {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly transport: Transport;

  constructor(opts: { baseUrl?: string; model?: string; apiKey?: string; transport?: Transport } = {}) {
    this.baseUrl = (opts.baseUrl || process.env.CUSTOM_EMBEDDINGS_BASE_URL || process.env.CUSTOM_LLM_BASE_URL || "").replace(/\/+$/, "");
    this.model = opts.model || process.env.CUSTOM_EMBEDDINGS_MODEL || "";
    this.apiKey = opts.apiKey ?? process.env.CUSTOM_LLM_API_KEY;
    this.transport = opts.transport ?? postJson;
    this.name = `openai-compatible-${this.model}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!this.baseUrl || !this.model) {
      throw new Error("Faltan CUSTOM_EMBEDDINGS_BASE_URL (o CUSTOM_LLM_BASE_URL) y CUSTOM_EMBEDDINGS_MODEL para los embeddings (ver .env.example).");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    const out: number[][] = [];
    for (let start = 0; start < texts.length; start += 32) {
      const data = await this.transport(`${this.baseUrl}/embeddings`, headers, { model: this.model, input: texts.slice(start, start + 32) });
      for (const item of [...data.data].sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))) {
        const vec: number[] = item.embedding;
        const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
        out.push(vec.map((v) => v / norm));
      }
    }
    return out;
  }
}

export function createEmbedder(kind = "hashing"): Embedder {
  if (kind === "hashing") return new HashingEmbedder();
  if (kind === "openai_compatible") return new OpenAICompatibleEmbedder();
  throw new Error(`Embeddings desconocidos: '${kind}'. Opciones: hashing, openai_compatible.`);
}

// ------------------------------------------------------------------ base de conocimiento

export interface KnowledgeOptions {
  embedder?: Embedder;
  cachePath?: string;
  minSimilarity?: number;
  relativeCutoff?: number;
}

export class KnowledgeBase {
  readonly embedder: Embedder;
  private readonly minSimilarity: number;
  private readonly relativeCutoff: number;
  private readonly cachePath: string | undefined;
  private readonly tokens: string[][];
  private readonly df = new Map<string, number>();
  private readonly avgLen: number;
  private vectors: number[][] = [];
  readonly chunks: Chunk[];

  private constructor(chunks: Chunk[], opts: KnowledgeOptions) {
    this.chunks = chunks;
    this.embedder = opts.embedder ?? new HashingEmbedder();
    this.minSimilarity = opts.minSimilarity ?? 0.2;
    this.relativeCutoff = opts.relativeCutoff ?? 0.55;
    this.cachePath = opts.cachePath;
    this.tokens = chunks.map((c) => tokenize(`${c.title} ${c.section} ${c.text}`));
    for (const toks of this.tokens) for (const t of new Set(toks)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.avgLen = this.tokens.length ? this.tokens.reduce((s, t) => s + t.length, 0) / this.tokens.length : 0;
  }

  /** Construye la base (los embeddings son asíncronos, por eso es un método estático). */
  static async fromChunks(chunks: Chunk[], opts: KnowledgeOptions = {}): Promise<KnowledgeBase> {
    const kb = new KnowledgeBase(chunks, opts);
    kb.vectors = await kb.embedChunks();
    return kb;
  }

  static async fromDirectory(dir: string, opts: KnowledgeOptions & { chunkChars?: number } = {}): Promise<KnowledgeBase> {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`La carpeta de conocimiento no existe: ${dir}`);
    const files: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else if ([".md", ".markdown", ".txt"].includes(extname(entry.name).toLowerCase())) files.push(p);
      }
    };
    walk(dir);
    const chunks: Chunk[] = [];
    for (const file of files.sort()) {
      chunks.push(...chunkDocument(relative(dir, file).split(sep).join("/"), readFileSync(file, "utf-8"), opts.chunkChars ?? 900, chunks.length));
    }
    return KnowledgeBase.fromChunks(chunks, opts);
  }

  // --- embeddings con caché por contenido ---

  private async embedChunks(): Promise<number[][]> {
    if (!this.chunks.length) return [];
    let everything: Record<string, Record<string, number[]>> = {};
    if (this.cachePath && existsSync(this.cachePath)) {
      try {
        everything = JSON.parse(readFileSync(this.cachePath, "utf-8"));
      } catch {
        everything = {};
      }
    }
    const cache = everything[this.embedder.name] ?? {};
    const keys = this.chunks.map((c) => createHash("sha1").update(c.text).digest("hex"));
    const missing = keys.map((k, i) => (k in cache ? -1 : i)).filter((i) => i >= 0);
    if (missing.length) {
      const vectors = await this.embedder.embed(missing.map((i) => this.chunks[i].text));
      missing.forEach((i, n) => (cache[keys[i]] = vectors[n]));
      if (this.cachePath) {
        try {
          everything[this.embedder.name] = cache;
          mkdirSync(dirname(this.cachePath), { recursive: true });
          writeFileSync(this.cachePath, JSON.stringify(everything), "utf-8");
        } catch {
          /* la caché es una optimización: si falla, se sigue sin ella */
        }
      }
    }
    return keys.map((k) => cache[k]);
  }

  // --- búsqueda ---

  private bm25(queryTokens: string[]): number[] {
    const n = this.chunks.length;
    const scores = new Array<number>(n).fill(0);
    this.tokens.forEach((toks, i) => {
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const term of new Set(queryTokens)) {
        const freq = tf.get(term);
        if (!freq) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        scores[i] += (idf * freq * 2.5) / (freq + 1.5 * (0.25 + (0.75 * toks.length) / (this.avgLen || 1)));
      }
    });
    return scores;
  }

  /** Los mejores fragmentos para la consulta (vacío si nada es relevante). */
  async search(query: string, topK = 4): Promise<SearchHit[]> {
    if (!this.chunks.length || !query.trim()) return [];
    const bm25 = this.bm25(tokenize(query));
    const qvec = (await this.embedder.embed([query]))[0];
    const sims = this.vectors.map((v) => v.reduce((s, x, i) => s + x * qvec[i], 0));

    const pool = 20;
    const idx = [...bm25.keys()];
    const byBm25 = idx.sort((a, b) => bm25[b] - bm25[a]).slice(0, pool).filter((i) => bm25[i] > 0);
    const byEmb = [...sims.keys()].sort((a, b) => sims[b] - sims[a]).slice(0, pool).filter((i) => sims[i] >= this.minSimilarity);
    const rankB = new Map(byBm25.map((i, r) => [i, r + 1]));
    const rankE = new Map(byEmb.map((i, r) => [i, r + 1]));
    const k = 60; // Reciprocal Rank Fusion
    const fused = new Map<number, number>();
    for (const i of new Set([...rankB.keys(), ...rankE.keys()])) {
      fused.set(i, (rankB.has(i) ? 1 / (k + rankB.get(i)!) : 0) + (rankE.has(i) ? 1 / (k + rankE.get(i)!) : 0));
    }
    let ordered = [...fused.keys()].sort((a, b) => fused.get(b)! - fused.get(a)!);
    if (ordered.length) {
      const best = fused.get(ordered[0])!; // corte relativo: fuera lo que es mucho menos relevante que lo mejor
      ordered = ordered.filter((i) => fused.get(i)! >= this.relativeCutoff * best);
    }
    return ordered.slice(0, topK).map((i) => ({ chunk: this.chunks[i], score: fused.get(i)!, bm25Rank: rankB.get(i) ?? null, embeddingRank: rankE.get(i) ?? null, similarity: sims[i] }));
  }

  /** Texto para el modelo: fragmentos numerados con su fuente, dentro de un presupuesto de caracteres. */
  static formatContext(hits: SearchHit[], maxChars = 3500): string {
    if (!hits.length) return "Sin resultados: la base de conocimiento no tiene información sobre eso. Dilo claramente; no inventes.";
    const blocks: string[] = [];
    let used = 0;
    hits.forEach((hit, n) => {
      const block = `[${n + 1}] ${chunkLabel(hit.chunk)} (${hit.chunk.source})\n${hit.chunk.text}`;
      if (used + block.length > maxChars && blocks.length) return;
      blocks.push(blocks.length ? block : block.slice(0, maxChars - used));
      used += block.length;
    });
    return `${blocks.join("\n\n")}\n\nResponde solo con estos fragmentos y cita la fuente con su número. Si no responden la pregunta, dilo.`;
  }

  stats() {
    return { documents: new Set(this.chunks.map((c) => c.source)).size, chunks: this.chunks.length, embedder: this.embedder.name };
  }

  /** Como herramienta del agente. */
  asTool(opts: { topK?: number; maxChars?: number; name?: string } = {}): Tool {
    return {
      name: opts.name ?? "buscar_en_conocimiento",
      description:
        "Busca en la base de conocimiento (políticas, procedimientos y guías) y devuelve los fragmentos más relevantes con su fuente. " +
        "Úsala para cualquier pregunta sobre cómo funciona algo o qué dice una política. Responde solo con lo que devuelva.",
      parameters: objectSchema({ consulta: { type: "string", description: "Lo que se quiere saber, en palabras clave o una frase." } }, ["consulta"]),
      kind: "read",
      func: async ({ consulta }: { consulta: string }): Promise<ToolResult> => {
        const hits = await this.search(consulta, opts.topK ?? 4);
        return {
          text: KnowledgeBase.formatContext(hits, opts.maxChars ?? 3500),
          sources: hits.map((h) => ({ title: chunkLabel(h.chunk), source: h.chunk.source })),
        };
      },
    };
  }
}
