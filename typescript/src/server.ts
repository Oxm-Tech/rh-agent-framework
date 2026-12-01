/**
 * Servidor HTTP mínimo (solo `node:http`) que expone el agente y sirve la interfaz de web/.
 *
 * API (la misma que implementa la versión de Python, así un solo front sirve para las dos):
 *   GET  /api/info                          -> {name, provider, model, tools, examples, knowledge, requires_confirm_key}
 *   POST /api/chat        {message, session_id}   -> {text, proposals[], sources[], tool_runs[]}
 *   POST /api/proposals/<id>/confirm  {session_id}  (cabecera X-Confirm-Key si el servidor la exige) -> {ok, message}
 *   POST /api/proposals/<id>/cancel   {session_id}  -> {ok}
 *
 * Seguridad: escucha en 127.0.0.1 por defecto; si se expone en otra dirección EXIGE confirmKey (falla cerrado). Confirmar es la
 * única acción que cambia datos y siempre pasa por una persona: el modelo no puede llamarla. Límites de tamaño, de mensaje y de
 * conversaciones; los errores internos no se exponen.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import type { Agent } from "./agent.ts";
import { toPublic } from "./approvals.ts";
import type { AgentBlueprint } from "./builder.ts";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_MESSAGE_CHARS = 4000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

interface Session {
  agent: Agent;
  seen: number;
  /** Cola para que una conversación atienda una petición a la vez. */
  chain: Promise<unknown>;
}

/** Una conversación (agente con memoria y propuestas propias) por session_id, con caducidad y tope. */
export class SessionStore {
  private readonly items = new Map<string, Session>();
  private readonly factory: () => Agent;
  private readonly ttlSeconds: number;
  private readonly maxSessions: number;
  private readonly clock: () => number;

  constructor(factory: () => Agent, ttlSeconds = 3600, maxSessions = 200, clock: () => number = () => Date.now() / 1000) {
    this.factory = factory;
    this.ttlSeconds = ttlSeconds;
    this.maxSessions = maxSessions;
    this.clock = clock;
  }

  get(id: string): Session {
    const now = this.clock();
    for (const [sid, s] of this.items) if (now - s.seen > this.ttlSeconds) this.items.delete(sid);
    let s = this.items.get(id);
    if (!s) {
      if (this.items.size >= this.maxSessions) {
        const oldest = [...this.items.entries()].sort((a, b) => a[1].seen - b[1].seen)[0][0];
        this.items.delete(oldest);
      }
      s = { agent: this.factory(), seen: now, chain: Promise.resolve() };
      this.items.set(id, s);
    }
    s.seen = now;
    return s;
  }

  get size(): number {
    return this.items.size;
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest();

export class AgentServer {
  readonly sessions: SessionStore;
  private readonly httpd: Server;
  private readonly webDir: string | null;
  private readonly confirmKey: string | null;
  private readonly host: string;
  private readonly port: number;
  private readonly blueprint: AgentBlueprint;

  constructor(blueprint: AgentBlueprint, opts: { webDir?: string; host?: string; port?: number; confirmKey?: string | null } = {}) {
    this.blueprint = blueprint;
    this.host = opts.host ?? "127.0.0.1";
    this.port = opts.port ?? 8000;
    if (!LOOPBACK.has(this.host) && !opts.confirmKey) {
      throw new Error("Para exponer el servidor fuera de esta máquina define CONFIRM_KEY: sin ella cualquiera en la red podría confirmar acciones.");
    }
    this.webDir = opts.webDir ? resolve(opts.webDir) : null;
    this.confirmKey = opts.confirmKey || null;
    this.sessions = new SessionStore(() => blueprint.newAgent());
    this.httpd = createServer((req, res) => void this.handle(req, res));
  }

  /** Arranca y devuelve el puerto real (útil con port 0). */
  listen(): Promise<number> {
    return new Promise((ok) => this.httpd.listen(this.port, this.host, () => ok((this.httpd.address() as { port: number }).port)));
  }

  close(): Promise<void> {
    return new Promise((ok) => {
      this.httpd.closeAllConnections?.();
      this.httpd.close(() => ok());
    });
  }

  private send(res: ServerResponse, status: number, payload: unknown, type = "application/json; charset=utf-8"): void {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload), "utf-8");
    res.writeHead(status, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(body);
  }

  private async readJson(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) {
        this.send(res, 413, { error: "La petición es demasiado grande." });
        return null;
      }
      chunks.push(chunk as Buffer);
    }
    try {
      const data = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("no es un objeto");
      return data as Record<string, unknown>;
    } catch {
      this.send(res, 400, { error: "El cuerpo debe ser JSON válido." });
      return null;
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET") {
        if (path === "/api/info") return this.send(res, 200, { ...this.blueprint.info(), requires_confirm_key: Boolean(this.confirmKey) });
        if (path.startsWith("/api/")) return this.send(res, 404, { error: "No existe." });
        return await this.serveStatic(res, path);
      }
      if (req.method !== "POST") return this.send(res, 405, { error: "Método no permitido." });
      const data = await this.readJson(req, res);
      if (!data) return;
      if (path === "/api/chat") return await this.chat(res, data);
      const m = /^\/api\/proposals\/([A-Za-z0-9]+)\/(confirm|cancel)$/.exec(path);
      if (m) return await this.proposal(req, res, m[1], m[2] as "confirm" | "cancel", data);
      this.send(res, 404, { error: "No existe." });
    } catch {
      if (!res.headersSent) this.send(res, 500, { error: "Ocurrió un error procesando la petición." });
    }
  }

  private async serveStatic(res: ServerResponse, path: string): Promise<void> {
    if (!this.webDir) return this.send(res, 404, { error: "No hay interfaz web configurada." });
    let rel: string;
    try {
      rel = path === "/" || path === "" ? "index.html" : decodeURIComponent(path.replace(/^\/+/, ""));
    } catch {
      return this.send(res, 400, { error: "Ruta inválida." });
    }
    const target = resolve(this.webDir, rel);
    if (!target.startsWith(this.webDir + sep)) return this.send(res, 404, { error: "No existe." });
    try {
      this.send(res, 200, await readFile(target), MIME[extname(target)] ?? "application/octet-stream");
    } catch {
      this.send(res, 404, { error: "No existe." });
    }
  }

  private session(res: ServerResponse, data: Record<string, unknown>): Session | null {
    const sid = data.session_id;
    if (typeof sid !== "string" || !SESSION_ID_RE.test(sid)) {
      this.send(res, 400, { error: "Falta un session_id válido (8 a 64 letras, números, guion o guion bajo)." });
      return null;
    }
    return this.sessions.get(sid);
  }

  /** Una conversación atiende una petición a la vez. */
  private enqueue<T>(s: Session, job: () => Promise<T>): Promise<T> {
    const next = s.chain.then(job, job);
    s.chain = next.catch(() => undefined);
    return next;
  }

  private async chat(res: ServerResponse, data: Record<string, unknown>): Promise<void> {
    const message = data.message;
    if (typeof message !== "string" || !message.trim()) return this.send(res, 400, { error: "Falta «message»." });
    const s = this.session(res, data);
    if (!s) return;
    try {
      const result = await this.enqueue(s, () => s.agent.run(message.trim().slice(0, MAX_MESSAGE_CHARS)));
      this.send(res, 200, {
        text: result.text,
        proposals: result.proposals.map(toPublic),
        sources: result.sources,
        tool_runs: result.toolRuns.map((r) => ({ name: r.name, ok: r.ok, arguments: r.arguments })),
      });
    } catch (err) {
      // Configuración o conexión del modelo: el mensaje es seguro de mostrar; lo demás no se expone.
      const safe = err instanceof Error && /^(Falta|Faltan|No se pudo contactar|El servidor del modelo)/.test(err.message);
      this.send(res, safe ? 502 : 500, { error: safe ? (err as Error).message : "Ocurrió un error procesando la petición." });
    }
  }

  private async proposal(req: IncomingMessage, res: ServerResponse, id: string, action: "confirm" | "cancel", data: Record<string, unknown>): Promise<void> {
    const s = this.session(res, data);
    if (!s) return;
    if (action === "confirm") {
      if (this.confirmKey) {
        const given = String(req.headers["x-confirm-key"] ?? "");
        if (!timingSafeEqual(sha(given), sha(this.confirmKey))) return this.send(res, 401, { error: "Clave de confirmación incorrecta." });
      }
      const outcome = await this.enqueue(s, () => s.agent.confirm(id, "web"));
      return this.send(res, outcome.ok ? 200 : 410, { ok: outcome.ok, message: outcome.message });
    }
    const cancelled = await this.enqueue(s, async () => s.agent.cancel(id));
    this.send(res, 200, { ok: cancelled });
  }
}

export async function serve(blueprint: AgentBlueprint, opts: { webDir?: string; host?: string; port?: number; confirmKey?: string | null }): Promise<AgentServer> {
  const server = new AgentServer(blueprint, opts);
  const port = await server.listen();
  console.log(`Agente «${blueprint.config.name}» en http://${opts.host ?? "127.0.0.1"}:${port}  (Ctrl+C para salir)`);
  return server;
}
