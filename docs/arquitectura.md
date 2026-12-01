# Arquitectura

El framework es pequeño a propósito: un ciclo de agente, un registro de herramientas, una base de conocimiento (RAG),
confirmación humana, memoria, configuración, bitácora, proveedores de modelo intercambiables, un servidor HTTP y una interfaz web.
Está implementado en **Python** (`python/src/agent_framework`) y en **TypeScript** (`typescript/src`) con la misma estructura, el mismo
formato de configuración y la misma API HTTP.

```
persona ──► Agent.run() ──► LLMProvider.complete() ──► ¿pidió herramientas?
                ▲                                         │ sí
                │                                         ▼
          resultado ◄─────────── ToolRegistry ◄── validar argumentos
                │                     │
                │            READ ────┴──── PROPOSE
                │          (se ejecuta)    (solo crea una Proposal)
                │                              │
                │                              ▼
                │                    ApprovalManager ◄── persona: confirm / cancel
                ▼                              │
        respuesta final                        ▼
                                  bitácora (AuditLog, con redacción)
```

## Piezas

| Archivo | Responsabilidad |
|---|---|
| `agent.py` | El ciclo: el modelo decide, el framework ejecuta y devuelve el resultado, y se repite hasta la respuesta final o un límite. |
| `llm/base.py` | `LLMProvider`: una sola función, `complete(system, messages, tools, max_tokens)`. |
| `llm/anthropic_provider.py` | Claude con el SDK oficial. Convierte mensajes y herramientas al formato de Anthropic. |
| `llm/openai_compatible.py` | "Trae tu propio modelo": cualquier API compatible con *chat completions*. Solo biblioteca estándar. |
| `llm/mock.py` | Proveedor simulado con guion, para tests y modo demo. |
| `tools/base.py` | `Tool`, `ToolKind` (READ / PROPOSE), `ProposalSpec`, `ToolRegistry`, validación de argumentos. |
| `approvals.py` | `ApprovalManager`: propuestas pendientes, caducidad, un solo uso, confirmar/cancelar y bitácora. |
| `memory.py` | Historial en memoria con límite; el recorte nunca deja un resultado de herramienta huérfano. |
| `config.py` | YAML por agente (`AgentConfig`) y un cargador simple de `.env`. |
| `logs.py` | `AuditLog` (JSONL) y `redact()`. |
| `connectors/` | Un módulo por sistema externo: `base`, `mock` (ejemplo) y `template` (plantilla). |
| `knowledge` | Base de conocimiento (RAG): fragmentos por sección, BM25 + embeddings, caché y citas. Ver [conocimiento.md](conocimiento.md). |
| `builder` | `load_blueprint` / `loadBlueprint`: del YAML a un agente listo. Una conversación = un agente nuevo que comparte proveedor, herramientas y conocimiento. |
| `server` | Servidor HTTP mínimo (sin dependencias) con la API de [api.md](api.md) que sirve también `web/`. |
| `web/` (raíz del repo) | Interfaz de chat genérica, compartida por las dos versiones. |

## Decisiones de diseño

1. **El modelo decide.** Recibe las herramientas con nombre, descripción y esquema; no hay enrutamiento por
   palabras clave. La calidad de las descripciones es la palanca principal.
2. **Solo dos tipos de herramienta.** `READ` se ejecuta; `PROPOSE` solo propone. No hay un tipo que escriba
   directo: registrarlo con otro valor falla al crear la herramienta.
3. **Confirmar es una acción humana fuera del modelo.** `Agent.confirm()` la llama tu interfaz (un botón, un
   comando…), nunca el modelo. Al confirmar o cancelar, la conversación recibe una nota `[sistema]` para que el
   modelo sepa qué pasó en el siguiente turno.
4. **El modelo no puede afirmar lo que no ocurrió.** El framework agrega al prompt reglas fijas: las propuestas no
   se ejecutan, no se inventan datos que la persona no dijo y los errores se reportan tal cual.
5. **Los errores no rompen el ciclo.** Herramienta desconocida, argumentos inválidos o una excepción vuelven al
   modelo como texto (sin detalles internos) para que se corrija o lo explique.
6. **Límites explícitos.** `max_iterations`, `max_tool_calls` (con respuesta para *todas* las llamadas, como
   exigen las APIs), la misma llamada no se repite en una respuesta y el resultado de una herramienta se recorta.
7. **Dependencias mínimas.** Python: `pyyaml` (el SDK de Anthropic se importa solo si se usa Claude). TypeScript: `yaml` y el SDK de Anthropic (también diferido). El servidor y los embeddings por defecto no usan nada externo.
8. **El baúl no inventa.** La búsqueda devuelve fragmentos con su fuente o «sin resultados»; el prompt de ejemplo exige responder solo con eso.
9. **Un front, dos backends.** La interfaz solo conoce la API HTTP; por eso funciona igual con Python o TypeScript.
10. **Falla cerrado.** Sin `CONFIRM_KEY` el servidor solo escucha en la máquina local; las propuestas caducan y se usan una vez.

## Agregar un conector

1. Copia `connectors/template.py` y dale nombre a tu sistema.
2. Lee la configuración de variables de entorno (agrega los nombres, sin valores, a `.env.example`).
3. Expón consultas como `READ` y cualquier cambio como `PROPOSE` con su `ProposalSpec`: qué hará, qué dispara y
   qué revisar. Dentro de `execute` es lo único que llama al sistema.
4. Captura errores de red y devuelve texto claro; no imprimas claves.
5. Pruébalo con un transporte simulado; los tests no deben llamar a servicios reales.
6. Regístralo: `registry.register_connector(MiConector())` y actívalo en el YAML con los nombres de sus herramientas.

## Ideas para después (fuera del MVP)

- Guardas por herramienta que comprueben que los datos de una acción salieron de lo que dijo la persona.
- Identidad y permisos por persona (quién puede confirmar qué).
- Memoria a largo plazo con permiso explícito y caducidad.
- Respuestas en tiempo real (streaming) en la API y en la interfaz.
- Reordenamiento (*reranking*) de los fragmentos recuperados y búsqueda semántica con modelos de embeddings locales.
- Tareas programadas de solo lectura (resúmenes, recordatorios) con bitácora.
- Streaming de respuestas y una interfaz web para las tarjetas de confirmación.
