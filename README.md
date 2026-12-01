# rh-agent-framework

Framework mínimo para construir **agentes de IA que usan herramientas y piden confirmación humana**
antes de cambiar nada. Incluye un agente de ejemplo de Recursos Humanos que funciona con datos ficticios.

> **In short (English):** a small Python framework for tool-using AI agents. The model decides which tool to
> call and in what order; read-only tools run on their own, while anything that changes data is only a
> *proposal* that a human must confirm. Ships with a Claude provider, a "bring your own model" provider for
> any OpenAI-compatible endpoint, a conversation memory, structured audit logs with redaction, a connector
> system, and a runnable HR example with fictional data. MVP, MIT licensed.

## Qué es y para qué sirve

Muchos asistentes responden bien, pero dan miedo cuando pueden *hacer* cosas. Este framework resuelve eso con
una regla simple: **el modelo propone, una persona decide**.

- El modelo **elige** qué herramienta usar y en qué orden (no hay palabras clave escritas a mano).
- Las herramientas de **lectura** se ejecutan solas.
- Las herramientas que **cambian algo** solo preparan una *propuesta*: qué se va a hacer, con qué datos, qué
  dispara y qué conviene revisar. Nada ocurre hasta que una persona la **confirma**; cada propuesta sirve una sola
  vez, caduca y queda en la bitácora.
- Hay límites (iteraciones, llamadas a herramientas, tamaño de la memoria) para evitar bucles y gastos de más.

## Instalación y primer uso (menos de 5 minutos)

Necesitas Python 3.10 o superior.

```bash
git clone <URL-DE-TU-REPOSITORIO> rh-agent-framework
cd rh-agent-framework
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env          # y escribe tu ANTHROPIC_API_KEY en .env
python examples/hr_agent/run.py
```

¿Sin clave todavía? Prueba el ciclo completo con respuestas guionadas (no llama a ninguna API):

```bash
python examples/hr_agent/run.py --demo
```

Ejemplos para escribirle: «¿Cuántos días de vacaciones tiene EJ-001?», «¿Cuál es la política de trabajo remoto?»,
«Registra vacaciones para EJ-001 del 2027-01-11 al 2027-01-15». En ese último caso verás una tarjeta con la
propuesta y la terminal te preguntará si confirmas (`s`/`n`).

> **Los datos del ejemplo son ficticios.** Los empleados («Empleado Ejemplo 1…»), los ids y las políticas están
> inventados y no corresponden a ninguna persona ni empresa reales.

## Dos modelos: Claude o el tuyo

| Proveedor | Cómo se elige | Variables de entorno |
|---|---|---|
| **Claude** (predeterminado) | `provider: anthropic` en el YAML | `ANTHROPIC_API_KEY`, y opcional `ANTHROPIC_MODEL` |
| **Tu propio modelo** | `provider: openai_compatible` en el YAML | `CUSTOM_LLM_BASE_URL`, `CUSTOM_LLM_MODEL`, y `CUSTOM_LLM_API_KEY` si tu servidor la pide |

Cualquier servidor que hable la API de *chat completions* de OpenAI sirve (modelos locales, gateways, otros
proveedores). Si necesitas otra cosa, implementa la clase `LLMProvider` (un solo método, `complete`).

## Usar el framework en tu código

```python
from agent_framework import (Agent, ToolRegistry, create_provider, load_agent_config,
                             object_schema, tool)

@tool(description="Suma dos números",
      parameters=object_schema({"a": {"type": "number"}, "b": {"type": "number"}}, ["a", "b"]))
def sumar(a, b):
    return str(a + b)

config = load_agent_config("mi_agente/config.yaml")
agent = Agent(provider=create_provider(config.provider, config.model),
              registry=ToolRegistry([sumar]), config=config)

result = agent.run("¿Cuánto es 2 + 3?")
print(result.text)
for proposal in result.proposals:        # solo si usaste herramientas PROPOSE
    print(proposal.title, proposal.details)
    agent.confirm(proposal.id)           # <- únicamente cuando una PERSONA lo aprobó
```

## Cómo crear un agente nuevo

1. Crea una carpeta con un `config.yaml` (copia `examples/hr_agent/config.yaml`): nombre, `system_prompt`,
   proveedor, modelo, lista de `tools` activas y límites.
2. Escribe sus herramientas. Hay dos tipos:
   - `ToolKind.READ` (por defecto): consulta algo y devuelve texto.
   - `ToolKind.PROPOSE`: devuelve un `ProposalSpec` (título, detalles, avisos, efectos y la función `execute`).
     **No existe una herramienta que escriba directamente a propósito.**
3. Regístralas en un `ToolRegistry` y arma el `Agent` (ver `examples/hr_agent/run.py`).
4. Pruébalo con `MockProvider` (un guion de respuestas) para no gastar llamadas a la API.

## Cómo agregar un conector

Un conector es un módulo que agrupa las herramientas de **un** sistema externo (una API, una hoja de cálculo
en línea, un calendario, un sistema de tickets…). Mira `src/agent_framework/connectors/`:

- `mock.py` es el conector de ejemplo (un sistema simulado en memoria).
- `template.py` es la plantilla comentada para uno nuevo.

En resumen: hereda de `Connector`, lee credenciales de variables de entorno (agrega sus nombres, sin valores, a
`.env.example`), expón consultas como `READ` y cualquier cambio como `PROPOSE`, y regístralo con
`registry.register_connector(MiConector())`. **El MVP no incluye conectores reales.**

## Estructura

```
src/agent_framework/   núcleo: agent, approvals, memory, config, logs, llm/, tools/, connectors/
examples/hr_agent/     agente de RR. HH. de ejemplo (config.yaml, tools/, data/ ficticios, run.py)
tests/                 pytest, con un proveedor de modelo simulado (no se llama a ninguna API)
docs/arquitectura.md   cómo encaja todo
```

## Pruebas

```bash
pytest
```

Los tests no llaman a la API real: usan un proveedor simulado.

## Seguridad

- Las claves se leen **solo** de variables de entorno; `.env` está en `.gitignore`.
- La bitácora redacta claves, tokens, correos y números largos antes de escribir.
- Las acciones requieren confirmación humana, caducan y solo se ejecutan una vez.
- Cambiar datos reales de personas es responsabilidad de quien conecte sus propios sistemas: revisa qué avisos
  dispara cada propuesta y no uses datos reales en los ejemplos.

## Licencia

MIT. Ver [LICENSE](LICENSE).
