# rh-agent-framework

Framework para construir **agentes de IA que buscan en tu base de conocimiento, usan herramientas y piden confirmación
humana antes de cambiar nada**. Trae interfaz de chat lista para usar, dos modelos de ejemplo (Claude y el tuyo) y un agente
de ejemplo de Recursos Humanos con datos ficticios. Disponible en **Python** y en **TypeScript**, con la misma configuración
y la misma API: un solo front sirve para las dos.

> **In short (English):** a framework for AI agents that search your knowledge base (hybrid keyword + embeddings RAG with
> citations), call tools, and require **human confirmation** before changing anything. Includes a ready-to-use chat UI, a
> Claude provider and a "bring your own model" provider for any OpenAI-compatible endpoint, in both **Python** and
> **TypeScript** with an identical config format and HTTP API. Ships with an HR example agent using fictional data.
> MIT licensed. Plug in your model, configure your tools, and you have a working agent.

## Qué incluye

| Pieza | Qué hace |
|---|---|
| **Ciclo del agente** | El modelo **decide** qué herramienta usar y en qué orden; el framework las ejecuta, devuelve el resultado y repite, con límites contra bucles. |
| **Base de conocimiento (el «baúl»)** | Lee una carpeta de documentos, los parte por secciones y los busca con **palabras clave + embeddings** (RAG híbrido), citando la fuente y diciendo «sin resultados» cuando no hay respuesta. Caché de embeddings incluida. |
| **Confirmación humana** | Las herramientas solo **proponen** cambios; una persona los confirma con un botón. Cada propuesta sirve una vez, caduca y queda en la bitácora. |
| **Dos modelos** | **Claude** (por defecto) o **tu propio modelo** detrás de cualquier API compatible con OpenAI. Se cambia en el YAML. |
| **Interfaz web** | Chat genérico y accesible (`web/`): respuestas con fuentes, herramientas usadas y tarjetas de confirmación. Lo mejoras a tu gusto. |
| **Memoria y bitácora** | Historial con límite y registro de cada paso con redacción de claves, correos y números. |
| **Conectores** | Un módulo por sistema externo; incluye uno simulado y una plantilla. |

## Arquitectura

![Arquitectura de rh-agent-framework: persona usuaria, interfaz web y API, agente, modelo (Claude o el tuyo), base de conocimiento, herramientas y conectores, y confirmación humana](docs/arquitectura.svg)

Una persona pregunta desde la interfaz web; el **agente** consulta al **modelo**, que decide si buscar en el **baúl** o usar una
**herramienta**. Las herramientas de lectura responden al instante; las de **propuesta** se detienen en la **confirmación humana**
y solo cambian algo si una persona las confirma. Todo corre en tu infraestructura: el framework no envía datos a otro lugar que
no sea el modelo que tú elijas.

## Empieza en 5 minutos

Elige tu lenguaje. En los dos, el **modo demo** funciona **sin ninguna clave** (un modelo simulado) para que veas todo el ciclo antes de conectar uno real.

**Python** (3.10 o superior)

```bash
cd python
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
python examples/hr_agent/serve.py --demo        # abre http://127.0.0.1:8000
```

**TypeScript** (Node 22.18 o superior)

```bash
cd typescript
npm install
npm run demo                                    # abre http://127.0.0.1:8000
```

Prueba en el chat: «¿Cuál es la política de trabajo remoto?» (busca en el baúl y cita la fuente),
«¿Cuántos días de vacaciones tiene EJ-001?» y «Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15» (te muestra
una tarjeta y **solo se registra si la confirmas**).

### Conecta tu modelo

```bash
cp .env.example .env       # y completa lo que uses
```

- **Claude:** escribe `ANTHROPIC_API_KEY` en `.env` (opcional `ANTHROPIC_MODEL`) y arranca **sin** `--demo`.
- **Tu propio modelo:** en `examples/hr-agent/config.yaml` pon `provider: openai_compatible` y define `CUSTOM_LLM_BASE_URL` y
  `CUSTOM_LLM_MODEL` (y `CUSTOM_LLM_API_KEY` si tu servidor la pide). Sirve cualquier servidor con la API de *chat completions* de
  OpenAI: modelos locales, gateways, otros proveedores. Si necesitas algo distinto, implementa la interfaz `LLMProvider`
  (un solo método, `complete`).

## La base de conocimiento (el «baúl»)

Apunta el YAML a una carpeta con documentos `.md` o `.txt` y el agente gana una herramienta `buscar_en_conocimiento`:

```yaml
knowledge:
  path: knowledge          # carpeta de documentos, relativa al YAML
  top_k: 4                 # cuántos fragmentos devuelve cada búsqueda
  max_chars: 3500          # presupuesto de texto que se le pasa al modelo
  embeddings: hashing      # hashing (sin dependencias) | openai_compatible (embeddings reales)
```

Cómo busca: **1)** parte cada documento por sus títulos (y por párrafos si la sección es larga); **2)** puntúa por palabras clave
(BM25) y por similitud de embeddings; **3)** combina ambos rankings (*Reciprocal Rank Fusion*) y descarta lo poco relevante;
**4)** devuelve fragmentos numerados con su fuente, dentro de un presupuesto de caracteres, para que el modelo cite. Si nada es
relevante responde «sin resultados» para que el modelo no invente. Los vectores se guardan en una caché por contenido.

El modo `hashing` captura parecido de vocabulario pero no entiende sinónimos; para búsqueda semántica real usa
`embeddings: openai_compatible` (variables `CUSTOM_EMBEDDINGS_*` en `.env.example`) o implementa `Embedder`.
Más detalle en [docs/conocimiento.md](docs/conocimiento.md).

## Crea tu propio agente

1. **Copia** `examples/hr-agent/` y edita `config.yaml`: nombre, `system_prompt`, proveedor, herramientas activas, base de
   conocimiento y atajos de ejemplo.
2. **Escribe tus herramientas.** Solo hay dos tipos, a propósito: **lectura** (consulta y devuelve texto) y **propuesta** (devuelve
   qué va a cambiar y se ejecuta solo si una persona confirma). No existe una herramienta que escriba directo.
3. **Arma el agente** con una llamada y sírvelo.

Python:

```python
from agent_framework import ProposalSpec, Tool, ToolKind, load_blueprint, object_schema, serve

def saldo(empleado_id: str) -> str:
    return f"{empleado_id}: 8 días disponibles"          # lee de tu sistema

tools = [Tool(name="consultar_saldo", description="Días de vacaciones disponibles de un empleado",
              parameters=object_schema({"empleado_id": {"type": "string"}}, ["empleado_id"]), func=saldo)]

blueprint = load_blueprint("mi_agente/config.yaml", tools=tools)
serve(blueprint, web_dir="web")                          # http://127.0.0.1:8000
```

TypeScript:

```ts
import { loadBlueprint, objectSchema, serve } from "./src/index.ts";

const tools = [{ name: "consultar_saldo", kind: "read" as const,
  description: "Días de vacaciones disponibles de un empleado",
  parameters: objectSchema({ empleado_id: { type: "string" } }, ["empleado_id"]),
  func: ({ empleado_id }: { empleado_id: string }) => `${empleado_id}: 8 días disponibles` }];

const blueprint = await loadBlueprint("mi_agente/config.yaml", { tools });
await serve(blueprint, { webDir: "web" });
```

Una herramienta de **propuesta** devuelve un `ProposalSpec` (título, detalles, efectos, advertencias y la función `execute`).
Mira `examples/hr-agent` y `python/examples/hr_agent/tools` o `typescript/examples/hr-agent/tools.ts`.

## Conectores

Un conector agrupa las herramientas de **un** sistema externo (una API, una hoja de cálculo en línea, un calendario, un sistema
de tickets…). Hay uno simulado y una plantilla comentada en cada lenguaje (`connectors/mock` y `connectors/template`).
Reglas: credenciales en variables de entorno, consultas como lectura y **todo cambio como propuesta**. **El framework no incluye
conectores reales.** Guía en [docs/arquitectura.md](docs/arquitectura.md).

## La interfaz y la API

`web/` es un chat sin dependencias (HTML, CSS y JS): lo sirve el propio servidor, funciona con las dos versiones y lo puedes
reemplazar por el tuyo. La API es pequeña (`/api/info`, `/api/chat`, confirmar y cancelar propuestas) y está en
[docs/api.md](docs/api.md).

## Seguridad

- El servidor escucha en `127.0.0.1` por defecto. Para exponerlo (`--host 0.0.0.0`) **debes** definir `CONFIRM_KEY`: sin ella no arranca.
- **Confirmar** es la única acción que cambia datos y siempre la hace una persona; el modelo no puede llamarla.
- Las claves se leen solo de variables de entorno; `.env` está en `.gitignore`. La bitácora redacta claves, correos y números largos.
- Límites de tamaño de petición y de conversaciones, y los errores internos no se exponen.
- Las acciones pueden tener efectos reales según las herramientas que conectes: revisa qué dispara cada propuesta y no uses datos
  reales en los ejemplos.

## Estructura

```
python/        versión de Python (src/agent_framework, tests, examples/hr_agent)
typescript/    versión de TypeScript (src, test, examples/hr-agent)
web/           interfaz de chat genérica, compartida
examples/hr-agent/   configuración, datos y documentos FICTICIOS del agente de ejemplo, compartidos
docs/          arquitectura, API HTTP y base de conocimiento
```

## Pruebas

```bash
cd python && pytest              # 86 pruebas, con un modelo simulado
cd typescript && npm test        # 56 pruebas, con un modelo simulado
```

Ninguna prueba llama a una API real. Una prueba de paridad comprueba que las dos versiones generan los mismos embeddings.

## Licencia y autoría

MIT. Ver [LICENSE](LICENSE). Copyright © 2026 **OXM Tech S.A. de C.V.** — <https://www.oxmtech.com/>
