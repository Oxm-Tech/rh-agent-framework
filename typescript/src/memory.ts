/** Memoria de conversación: historial en memoria con límite configurable. */
import type { Message } from "./types.ts";

/**
 * Guarda los últimos `maxMessages` mensajes. Al recortar siempre se descarta desde el principio y lo que queda empieza en un
 * mensaje de la persona: así nunca queda un resultado de herramienta huérfano, que las APIs de los modelos rechazan.
 */
export class ConversationMemory {
  private items: Message[] = [];
  readonly maxMessages: number;

  constructor(maxMessages = 20) {
    if (maxMessages < 1) throw new Error("maxMessages debe ser al menos 1.");
    this.maxMessages = maxMessages;
  }

  add(message: Message): void {
    this.items.push(message);
    while (this.items.length > this.maxMessages) this.items.shift();
    while (this.items.length && this.items[0].role !== "user") this.items.shift();
  }

  get messages(): Message[] {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
  }

  get length(): number {
    return this.items.length;
  }
}
