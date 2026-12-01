# La base de conocimiento (el «baúl»)

Es la parte de **RAG** del framework: el agente no responde de memoria, busca en tus documentos y cita la fuente. Existe con el
mismo comportamiento en Python (`agent_framework/knowledge.py`) y en TypeScript (`src/knowledge.ts`).

## Flujo

```
carpeta de documentos ─► fragmentos por sección ─► índice (palabras + vectores, con caché)
                                                         │
pregunta ─► BM25 (palabras clave) ┐                       │
         └► similitud de embeddings ┴─► fusión (RRF) ─► corte de relevancia ─► fragmentos numerados con fuente
```

1. **Carga.** Lee `.md`, `.markdown` y `.txt` de una carpeta (recursivo).
2. **Fragmentos por sección.** Divide por títulos (`#`, `##`…): cada fragmento sabe su documento y su ruta de secciones
   (`Reembolsos › Plazos`). Si una sección pasa de ~900 caracteres se parte por párrafos. Se ignora el *front matter* y las notas
   con `>`. En `.txt` sin títulos, la primera línea corta es el título.
3. **Búsqueda híbrida.** Dos rankings: **BM25** (palabras clave, bueno con términos exactos) y **similitud de embeddings** (bueno con
   frases parecidas). Se combinan con *Reciprocal Rank Fusion*; después se descarta lo que sea mucho menos relevante que el mejor
   resultado (corte relativo), para no devolver ruido.
4. **Citas y presupuesto.** Devuelve fragmentos numerados `[1] Título › Sección (archivo)` con un máximo de caracteres y una
   instrucción de citar. Si nada es relevante responde «Sin resultados…» para que el modelo diga que no sabe en vez de inventar.

## Embeddings

| Opción | Cuándo |
|---|---|
| `hashing` (por defecto) | Cero dependencias, instantáneo, determinista. Captura **parecido de vocabulario** (palabras y pares de palabras); **no entiende sinónimos**. Python y TypeScript dan exactamente los mismos vectores. |
| `openai_compatible` | Embeddings semánticos reales de cualquier servidor con `POST /embeddings`. Variables `CUSTOM_EMBEDDINGS_BASE_URL` (o `CUSTOM_LLM_BASE_URL`), `CUSTOM_EMBEDDINGS_MODEL` y, si hace falta, `CUSTOM_LLM_API_KEY`. |
| Propio | Implementa `Embedder` (`embed(texts) -> vectores normalizados`) y pásalo a `KnowledgeBase`. |

Los vectores se guardan en una **caché por contenido** (`<cache_dir>/embeddings.json`): solo se recalculan los fragmentos nuevos o
cambiados, y cada embedder tiene su propio espacio en la caché.

## Configuración

```yaml
knowledge:
  path: knowledge          # carpeta, relativa al YAML
  top_k: 4                 # fragmentos por búsqueda
  max_chars: 3500          # presupuesto de texto para el modelo
  embeddings: hashing      # hashing | openai_compatible
```

Y en `tools:` agrega `buscar_en_conocimiento`. Si usas `KnowledgeBase` directamente (sin YAML):

```python
from agent_framework import KnowledgeBase
kb = KnowledgeBase.from_directory("mis_documentos", cache_path=".cache/embeddings.json")
hits = kb.search("¿cuántos días de vacaciones tengo?")
```

```ts
import { KnowledgeBase } from "./src/index.ts";
const kb = await KnowledgeBase.fromDirectory("mis_documentos", { cachePath: ".cache/embeddings.json" });
const hits = await kb.search("¿cuántos días de vacaciones tengo?");
```

## Consejos para que responda bien

- Un documento por tema, con títulos claros: los títulos entran en la búsqueda y en la cita.
- Escribe las políticas como afirmaciones concretas (plazos, cantidades, responsables).
- El `system_prompt` debe pedir responder **solo** con lo que devuelva la búsqueda y decir «no tengo esa información» si no hay respuesta.
- Para vocabulario variado (sinónimos, jerga) usa embeddings reales (`openai_compatible`).
