/**
 * Confirmación humana (human in the loop).
 *
 * El modelo y las herramientas SOLO pueden *proponer* una acción. Aquí se guarda la propuesta (qué se va a hacer, con qué
 * datos, qué dispara y qué hay que revisar) junto con la función que la ejecutaría. Nada se ejecuta hasta que una persona la
 * confirma con `confirm`.
 *
 * Garantías: una propuesta sirve UNA sola vez (se quita de la lista antes de ejecutarse), caduca, hay un tope de pendientes,
 * todo queda en la bitácora y un error al ejecutar no se oculta ni se reintenta solo.
 */
import { randomUUID } from "node:crypto";
import { AuditLog } from "./logs.ts";
import type { ProposalSpec } from "./tools.ts";

export type ProposalStatus = "pending" | "confirmed" | "cancelled" | "expired" | "failed";

export interface Proposal {
  id: string;
  toolName: string;
  title: string;
  details: string[];
  warnings: string[];
  effects: string[];
  createdAt: number;
  expiresAt: number;
  status: ProposalStatus;
}

/** Lo que se le muestra a la persona (sin la función que ejecuta). */
export const toPublic = (p: Proposal) => ({
  id: p.id,
  tool: p.toolName,
  title: p.title,
  details: p.details,
  warnings: p.warnings,
  effects: p.effects,
  status: p.status,
  expires_at: p.expiresAt,
});

export interface ConfirmResult {
  ok: boolean;
  message: string;
  status: ProposalStatus;
}

interface Stored extends Proposal {
  run: () => string | Promise<string>;
}

export class ApprovalManager {
  private readonly pendingMap = new Map<string, Stored>();
  readonly audit: AuditLog;
  private readonly opts: { ttlSeconds?: number; maxPending?: number; audit?: AuditLog; clock?: () => number };

  constructor(opts: { ttlSeconds?: number; maxPending?: number; audit?: AuditLog; clock?: () => number } = {}) {
    this.opts = opts;
    this.audit = opts.audit ?? new AuditLog();
  }

  private now(): number {
    return (this.opts.clock ?? (() => Date.now() / 1000))();
  }

  private purge(): void {
    const now = this.now();
    for (const [id, p] of this.pendingMap) {
      if (p.expiresAt <= now) {
        this.pendingMap.delete(id);
        p.status = "expired";
        this.audit.event("proposal_expired", { id, tool: p.toolName });
      }
    }
  }

  create(toolName: string, spec: ProposalSpec): Proposal {
    this.purge();
    if (this.pendingMap.size >= (this.opts.maxPending ?? 50)) {
      const oldest = [...this.pendingMap.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      this.pendingMap.delete(oldest.id);
      this.audit.event("proposal_dropped", { id: oldest.id, reason: "límite de propuestas pendientes" });
    }
    const now = this.now();
    const proposal: Stored = {
      id: randomUUID().replace(/-/g, "").slice(0, 12),
      toolName,
      title: spec.title,
      details: [...(spec.details ?? [])],
      warnings: [...(spec.warnings ?? [])],
      effects: [...(spec.effects ?? [])],
      createdAt: now,
      expiresAt: now + (this.opts.ttlSeconds ?? 900),
      status: "pending",
      run: spec.execute,
    };
    this.pendingMap.set(proposal.id, proposal);
    this.audit.event("proposal_created", { id: proposal.id, tool: toolName, title: spec.title, details: proposal.details, effects: proposal.effects });
    return proposal;
  }

  pending(): Proposal[] {
    this.purge();
    return [...this.pendingMap.values()];
  }

  get(id: string): Proposal | undefined {
    this.purge();
    return this.pendingMap.get(id);
  }

  /** Ejecuta la propuesta. Solo se llama desde una acción humana (botón, «s» en la terminal…). */
  async confirm(id: string, approver = "persona"): Promise<ConfirmResult> {
    this.purge();
    const proposal = this.pendingMap.get(id);
    this.pendingMap.delete(id); // se quita ANTES de ejecutar: un solo uso
    if (!proposal) return { ok: false, message: "La propuesta ya no existe o caducó. Pídele al agente que la prepare de nuevo.", status: "expired" };
    try {
      const message = await proposal.run();
      proposal.status = "confirmed";
      this.audit.event("proposal_confirmed", { id, tool: proposal.toolName, approver, result: String(message).slice(0, 300) });
      return { ok: true, message: String(message), status: "confirmed" };
    } catch (err) {
      proposal.status = "failed";
      this.audit.event("proposal_failed", { id, tool: proposal.toolName, approver, error: err instanceof Error ? err.name : "Error" });
      return { ok: false, message: "No se pudo ejecutar la acción. No se repitió ni se guardó nada a medias; puedes pedirla otra vez.", status: "failed" };
    }
  }

  cancel(id: string): boolean {
    this.purge();
    const proposal = this.pendingMap.get(id);
    if (!proposal) return false;
    this.pendingMap.delete(id);
    proposal.status = "cancelled";
    this.audit.event("proposal_cancelled", { id, tool: proposal.toolName });
    return true;
  }
}
