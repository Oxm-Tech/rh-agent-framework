/**
 * El ciclo del agente: el modelo recibe las herramientas disponibles y DECIDE cuál usar y en qué orden. El framework ejecuta la
 * herramienta, devuelve el resultado al modelo y repite hasta la respuesta final o un límite (iteraciones y llamadas a
 * herramientas), para evitar bucles infinitos.
 *
 *  - Una herramienta "propose" nunca cambia nada: registra una propuesta y el modelo recibe el aviso de que NO se ejecutó.
 *  - Una herramienta desconocida, con argumentos inválidos o que falla NO rompe el ciclo: el modelo recibe el error como texto.
 *  - La misma llamada (mismo nombre y argumentos) no se repite en una misma respuesta.
 */
import { ApprovalManager, type ConfirmResult, type Proposal } from "./approvals.ts";
import type { AgentConfig } from "./config.ts";
import type { LLMProvider } from "./llm/base.ts";
import { AuditLog } from "./logs.ts";
import { ConversationMemory } from "./memory.ts";
import { type ProposalSpec, type ToolResult, ToolRegistry, validateArguments } from "./tools.ts";
import type { ToolCall } from "./types.ts";

export const MAX_RESULT_CHARS = 4000;

/** Se agrega al prompt de cada agente. Son las reglas de seguridad del framework. */
export const FRAMEWORK_RULES = `Reglas del sistema (siempre se cumplen):
- Las herramientas que empiezan una acción (propuestas) NO la ejecutan: solo preparan una propuesta que una persona debe confirmar. Nunca digas que algo ya quedó hecho, registrado o enviado mientras no esté confirmado.
- No inventes datos que la persona no dijo (nombres, fechas, cantidades). Si falta algo para usar una herramienta, pregúntalo.
- Si una herramienta devuelve un error o no hay datos, dilo con claridad en vez de suponer.`;

export interface ToolRun {
  name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  resultPreview: string;
  proposalId: string | null;
  ms: number;
}

export interface AgentResult {
  text: string;
  proposals: Proposal[];
  toolRuns: ToolRun[];
  /** Fuentes citables que aportaron las herramientas (por ejemplo, documentos de la base de conocimiento). */
  sources: { title: string; source: string }[];
  stoppedBy: "final" | "max_iterations";
}

type Executed = { text: string; ok: boolean; proposal: Proposal | null; sources: { title: string; source: string }[] };

const isToolResult = (x: unknown): x is ToolResult => !!x && typeof x === "object" && "text" in x && "sources" in x;
const isProposalSpec = (x: unknown): x is ProposalSpec => !!x && typeof x === "object" && "title" in x && "execute" in x;
const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort()) : val));

export class Agent {
  readonly memory: ConversationMemory;
  readonly approvals: ApprovalManager;
  readonly audit: AuditLog;
  readonly opts: { provider: LLMProvider; registry: ToolRegistry; config: AgentConfig; memory?: ConversationMemory; approvals?: ApprovalManager; audit?: AuditLog };
  private readonly active: string[];

  constructor(opts: { provider: LLMProvider; registry: ToolRegistry; config: AgentConfig; memory?: ConversationMemory; approvals?: ApprovalManager; audit?: AuditLog }) {
    this.opts = opts;
    const missing = opts.config.tools.filter((n) => !opts.registry.has(n));
    if (missing.length) throw new Error(`El YAML activa herramientas que no están registradas: ${missing.join(", ")}.`);
    this.audit = opts.audit ?? new AuditLog();
    this.memory = opts.memory ?? new ConversationMemory(opts.config.memoryMaxMessages);
    this.approvals = opts.approvals ?? new ApprovalManager({ ttlSeconds: opts.config.proposalTtlSeconds, audit: this.audit });
    this.active = [...opts.config.tools];
  }

  get systemPrompt(): string {
    return `${this.opts.config.systemPrompt}\n\n${FRAMEWORK_RULES}`;
  }

  /** Devuelve el texto para el modelo, si salió bien, la propuesta (si la hubo) y las fuentes. Nunca lanza. */
  private async execute(call: ToolCall): Promise<Executed> {
    const t = this.active.includes(call.name) ? this.opts.registry.get(call.name) : undefined;
    if (!t) return { text: `La herramienta «${call.name}» no existe o no está disponible.`, ok: false, proposal: null, sources: [] };
    const problems = validateArguments(t.parameters, call.arguments);
    if (problems.length) return { text: `Argumentos inválidos para «${call.name}»: ${problems.join("; ")}.`, ok: false, proposal: null, sources: [] };

    let output: unknown;
    try {
      output = await t.func(call.arguments);
    } catch (err) {
      const kind = err instanceof Error ? err.name : "Error";
      this.audit.event("tool_error", { tool: call.name, error: kind });
      return { text: `La herramienta «${call.name}» falló (${kind}).`, ok: false, proposal: null, sources: [] };
    }

    if (t.kind === "read") {
      let sources: { title: string; source: string }[] = [];
      if (isToolResult(output)) {
        sources = output.sources;
        output = output.text;
      }
      const text = String(output);
      return { text: text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n(resultado recortado)` : text, ok: true, proposal: null, sources };
    }

    // propose: o devuelve una propuesta, o un texto (por ejemplo «falta un dato», «no se puede»).
    if (typeof output === "string") return { text: output, ok: true, proposal: null, sources: [] };
    if (!isProposalSpec(output)) return { text: `La herramienta «${call.name}» devolvió algo que no es una propuesta.`, ok: false, proposal: null, sources: [] };
    const proposal = this.approvals.create(call.name, output);
    const lines = [
      `Propuesta ${proposal.id} preparada: ${proposal.title}.`,
      "NO se ha ejecutado nada: una persona debe confirmarla con el botón o comando de confirmación.",
      ...proposal.details,
    ];
    if (proposal.effects.length) lines.push(`Al confirmarse: ${proposal.effects.join("; ")}`);
    if (proposal.warnings.length) lines.push(`Advertencias a mencionar: ${proposal.warnings.join("; ")}`);
    return { text: lines.join("\n"), ok: true, proposal, sources: [] };
  }

  async run(userMessage: string): Promise<AgentResult> {
    const { config, provider, registry } = this.opts;
    this.memory.add({ role: "user", content: userMessage });
    const definitions = registry.definitions(this.active);
    const result: AgentResult = { text: "", proposals: [], toolRuns: [], sources: [], stoppedBy: "final" };
    const seen = new Set<string>();

    for (let i = 0; i < config.maxIterations; i++) {
      const response = await provider.complete({ system: this.systemPrompt, messages: this.memory.messages, tools: definitions, maxTokens: config.maxTokens });
      if (!response.toolCalls.length) {
        this.memory.add({ role: "assistant", content: response.text });
        result.text = response.text;
        return result;
      }

      this.memory.add({ role: "assistant", content: response.text, toolCalls: [...response.toolCalls] });
      for (const call of response.toolCalls) {
        // TODAS las llamadas reciben respuesta: las APIs lo exigen
        const key = `${call.name}:${stable(call.arguments)}`;
        const started = Date.now();
        let out: Executed;
        if (seen.has(key)) out = { text: "Esa misma consulta ya se hizo en esta respuesta; usa el resultado anterior.", ok: false, proposal: null, sources: [] };
        else if (result.toolRuns.length >= config.maxToolCalls) out = { text: "Se alcanzó el límite de herramientas por respuesta; responde con lo que ya tienes.", ok: false, proposal: null, sources: [] };
        else {
          seen.add(key);
          out = await this.execute(call);
        }
        const ms = Date.now() - started;
        result.toolRuns.push({ name: call.name, arguments: call.arguments, ok: out.ok, resultPreview: out.text.slice(0, 200), proposalId: out.proposal?.id ?? null, ms });
        if (out.proposal) result.proposals.push(out.proposal);
        for (const s of out.sources) if (!result.sources.some((x) => x.title === s.title && x.source === s.source)) result.sources.push(s);
        this.audit.event("tool_call", { tool: call.name, arguments: call.arguments, ok: out.ok, proposal: out.proposal?.id ?? null, ms, result: out.text.slice(0, 300) });
        this.memory.add({ role: "tool", content: out.text, toolCallId: call.id, toolName: call.name, isError: !out.ok });
      }
    }

    result.text = "Llegué al límite de pasos sin completar la respuesta. Reformula la petición o divídela en partes más pequeñas.";
    result.stoppedBy = "max_iterations";
    this.memory.add({ role: "assistant", content: result.text });
    this.audit.event("max_iterations", { limit: config.maxIterations });
    return result;
  }

  /** Ejecuta una propuesta que una persona aprobó y deja constancia en la conversación. */
  async confirm(proposalId: string, approver = "persona"): Promise<ConfirmResult> {
    const outcome = await this.approvals.confirm(proposalId, approver);
    this.note(`[sistema] La propuesta ${proposalId} fue ${outcome.ok ? "confirmada: " : "confirmada pero falló: "}${outcome.message}`);
    return outcome;
  }

  cancel(proposalId: string): boolean {
    const cancelled = this.approvals.cancel(proposalId);
    if (cancelled) this.note(`[sistema] La propuesta ${proposalId} fue cancelada por la persona; no se hizo nada.`);
    return cancelled;
  }

  /** Avisa al modelo (en el siguiente turno) lo que pasó con una propuesta. */
  private note(text: string): void {
    this.memory.add({ role: "user", content: text });
  }
}
