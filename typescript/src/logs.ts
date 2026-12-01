/**
 * Registro de cada paso del agente, con redacción de datos sensibles. Cada llamada a herramienta, propuesta y confirmación
 * queda como una línea JSON; antes de escribir, `redact` enmascara claves, tokens, correos y números largos.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const REDACTED = "[REDACTADO]";
/** Si el nombre de un campo contiene alguna de estas palabras, su valor se oculta completo. */
export const SENSITIVE_KEY_PARTS = ["key", "token", "secret", "password", "passwd", "authorization", "credential", "bearer"];

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const BEARER_RE = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const API_KEY_RE = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g;
const LONG_SECRET_RE = /\b[A-Za-z0-9_-]{32,}\b/g;
const NUMBER_RE = /(?<![\w-])\+?\d[\d\s().-]{7,}\d(?![\w-])/g;
const ISO_DATE_RE = /\d{4}-\d{2}-\d{2}/g;

/** Oculta teléfonos y números largos (9 dígitos o más); deja fechas ISO y cantidades cortas. */
const maskNumber = (m: string) => (m.replace(ISO_DATE_RE, "").replace(/\D/g, "").length >= 9 ? "[número]" : m);

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_PARTS.some((p) => k.toLowerCase().includes(p)) ? REDACTED : redact(v);
    }
    return out;
  }
  if (typeof value === "string") {
    return value
      .replace(BEARER_RE, `Bearer ${REDACTED}`)
      .replace(API_KEY_RE, REDACTED)
      .replace(EMAIL_RE, "[correo]")
      .replace(LONG_SECRET_RE, REDACTED)
      .replace(NUMBER_RE, maskNumber);
  }
  return value;
}

/** Bitácora de eventos. Siempre guarda en memoria (`events`); si se da `path`, también en un archivo JSONL. */
export class AuditLog {
  readonly events: Record<string, unknown>[] = [];
  private readonly path: string | undefined;
  private readonly clock: () => number;

  constructor(path?: string, clock: () => number = () => Date.now() / 1000) {
    this.path = path;
    this.clock = clock;
  }

  event(kind: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
    const entry = { ts: Math.round(this.clock() * 1000) / 1000, event: kind, ...(redact(fields) as Record<string, unknown>) };
    this.events.push(entry);
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, JSON.stringify(entry) + "\n", "utf-8");
    }
    return entry;
  }
}
