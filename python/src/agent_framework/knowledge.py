"""Base de conocimiento (el «baúl»): documentos → fragmentos → búsqueda híbrida → fuentes citables.

Cómo funciona (RAG):
  1. **Carga:** lee una carpeta de documentos ``.md`` / ``.txt``.
  2. **Fragmentos por sección:** parte cada documento por sus títulos (``#``, ``##``…) y, si una sección es
     larga, por párrafos. Cada fragmento sabe de qué documento y sección viene.
  3. **Búsqueda híbrida:** combina dos rankings con *Reciprocal Rank Fusion*:
       - palabras clave (BM25), buenas para términos exactos;
       - similitud de embeddings, buena para frases parecidas.
  4. **Embeddings enchufables:** por defecto ``HashingEmbedder`` (sin dependencias, determinista; captura
     parecido léxico, no significado). Para embeddings semánticos reales usa ``OpenAICompatibleEmbedder``
     (cualquier servidor con ``/embeddings``) o implementa ``Embedder``. Los vectores se guardan en una caché
     en disco, por contenido, para no recalcularlos.
  5. **Citas y presupuesto:** devuelve los mejores fragmentos con su fuente, dentro de un límite de caracteres, y
     dice claramente «sin resultados» cuando nada es relevante (para que el modelo no invente).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import unicodedata
import urllib.request
import zlib
from abc import ABC, abstractmethod
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .tools.base import Tool, ToolResult, object_schema

_STOPWORDS = frozenset(
    "de la el en y a los las un una unos unas que se por con para del al es su sus lo como mas pero o si no ni le les me mi tu "
    "esta este esto ese esa son ser fue hay muy sin sobre entre cada".split()
)
_WORD_RE = re.compile(r"[a-z0-9]+")
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")


def normalize(text: str) -> str:
    return unicodedata.normalize("NFD", text.lower()).encode("ascii", "ignore").decode()


def tokenize(text: str) -> list[str]:
    """Palabras en minúsculas y sin acentos, sin palabras vacías («de», «la»…)."""
    return [w for w in _WORD_RE.findall(normalize(text)) if len(w) >= 2 and w not in _STOPWORDS]


@dataclass
class Chunk:
    id: int
    source: str  # ruta relativa del documento
    title: str  # título del documento
    section: str  # ruta de secciones, por ejemplo «Cómo se solicitan»
    text: str

    @property
    def label(self) -> str:
        return f"{self.title} › {self.section}" if self.section and self.section != self.title else self.title


@dataclass
class SearchHit:
    chunk: Chunk
    score: float
    bm25_rank: int | None = None
    embedding_rank: int | None = None
    similarity: float = 0.0


# ------------------------------------------------------------------ fragmentos


def _strip_front_matter(text: str) -> str:
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            return text[end + 4 :].lstrip("\n")
    return text


def _split_long(text: str, max_chars: int) -> list[str]:
    """Parte un texto largo por párrafos, sin pasar de ``max_chars`` (salvo un párrafo enorme)."""
    parts: list[str] = []
    current = ""
    for paragraph in re.split(r"\n\s*\n", text):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        if current and len(current) + len(paragraph) + 2 > max_chars:
            parts.append(current)
            current = paragraph
        else:
            current = f"{current}\n\n{paragraph}" if current else paragraph
    if current:
        parts.append(current)
    return parts


def chunk_document(source: str, text: str, max_chars: int = 900, first_id: int = 0) -> list[Chunk]:
    """Parte un documento Markdown (o texto plano) en fragmentos por sección."""
    text = _strip_front_matter(text.replace("\r\n", "\n"))
    lines = text.split("\n")
    title = Path(source).stem.replace("-", " ").replace("_", " ").strip().capitalize()
    found_heading = False
    for line in lines:
        m = _HEADING_RE.match(line)
        if m and len(m.group(1)) == 1:
            title, found_heading = m.group(2), True
            break
    if not found_heading:
        # Texto plano: si la primera línea es corta y va seguida de una línea en blanco, es el título.
        first = next((i for i, ln in enumerate(lines) if ln.strip()), None)
        if first is not None and len(lines[first].strip()) <= 80 and (first + 1 >= len(lines) or not lines[first + 1].strip()) and len(lines) > first + 1:
            title = lines[first].strip()
            lines = lines[first + 1 :]

    sections: list[tuple[str, list[str]]] = []
    path: list[tuple[int, str]] = []
    buffer: list[str] = []
    current_section = ""

    def flush() -> None:
        if any(line.strip() for line in buffer):
            sections.append((current_section, buffer[:]))
        buffer.clear()

    for line in lines:
        m = _HEADING_RE.match(line)
        if m:
            flush()
            level, name = len(m.group(1)), m.group(2)
            while path and path[-1][0] >= level:
                path.pop()
            path.append((level, name))
            current_section = " › ".join(n for lv, n in path if not (lv == 1 and n == title))
        else:
            buffer.append(line)
    flush()

    chunks: list[Chunk] = []
    for section, body in sections:
        body_text = "\n".join(body).strip()
        for piece in _split_long(body_text, max_chars):
            # Las notas «> ...» del documento (avisos de ejemplo) no aportan a la búsqueda.
            if all(ln.startswith(">") for ln in piece.splitlines() if ln.strip()):
                continue
            chunks.append(Chunk(id=first_id + len(chunks), source=source, title=title, section=section, text=piece))
    return chunks


# ------------------------------------------------------------------ embeddings


class Embedder(ABC):
    name: str = "embedder"

    @abstractmethod
    def embed(self, texts: list[str]) -> list[list[float]]:
        """Un vector por texto (ya normalizado a longitud 1)."""


class HashingEmbedder(Embedder):
    """Embeddings sin dependencias: *feature hashing* de palabras y pares de palabras.

    Es determinista y rápido, y captura parecido de vocabulario. No entiende sinónimos: para eso usa
    ``OpenAICompatibleEmbedder`` o tu propio ``Embedder``.
    """

    def __init__(self, dim: int = 512) -> None:
        self.dim = dim
        self.name = f"hashing-{dim}"

    def _vector(self, text: str) -> list[float]:
        words = tokenize(text)
        vec = [0.0] * self.dim
        for feature, weight in [(w, 1.0) for w in words] + [(f"{a}_{b}", 0.7) for a, b in zip(words, words[1:])]:
            h = zlib.crc32(feature.encode("utf-8"))
            vec[h % self.dim] += weight if (h >> 16) & 1 else -weight
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._vector(t) for t in texts]


Transport = Callable[[str, dict[str, str], dict[str, Any]], dict[str, Any]]


def _post_json(url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310 - la URL la configura quien despliega
        return json.loads(response.read().decode("utf-8"))


class OpenAICompatibleEmbedder(Embedder):
    """Embeddings reales vía un servidor compatible con ``POST /embeddings``.

    Variables de entorno: ``CUSTOM_EMBEDDINGS_BASE_URL`` (o ``CUSTOM_LLM_BASE_URL``), ``CUSTOM_EMBEDDINGS_MODEL`` y
    ``CUSTOM_LLM_API_KEY`` si tu servidor la pide.
    """

    def __init__(self, base_url: str | None = None, model: str | None = None, api_key: str | None = None, transport: Transport | None = None) -> None:
        self.base_url = (base_url or os.environ.get("CUSTOM_EMBEDDINGS_BASE_URL") or os.environ.get("CUSTOM_LLM_BASE_URL") or "").rstrip("/")
        self.model = model or os.environ.get("CUSTOM_EMBEDDINGS_MODEL") or ""
        self._api_key = api_key if api_key is not None else os.environ.get("CUSTOM_LLM_API_KEY")
        self._transport = transport or _post_json
        self.name = f"openai-compatible-{self.model}"

    def embed(self, texts: list[str]) -> list[list[float]]:
        if not self.base_url or not self.model:
            raise RuntimeError("Faltan CUSTOM_EMBEDDINGS_BASE_URL (o CUSTOM_LLM_BASE_URL) y CUSTOM_EMBEDDINGS_MODEL para los embeddings (ver .env.example).")
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        out: list[list[float]] = []
        for start in range(0, len(texts), 32):
            data = self._transport(f"{self.base_url}/embeddings", headers, {"model": self.model, "input": texts[start : start + 32]})
            for item in sorted(data["data"], key=lambda d: d.get("index", 0)):
                vec = item["embedding"]
                norm = math.sqrt(sum(v * v for v in vec)) or 1.0
                out.append([v / norm for v in vec])
        return out


def create_embedder(kind: str = "hashing") -> Embedder:
    if kind == "hashing":
        return HashingEmbedder()
    if kind == "openai_compatible":
        return OpenAICompatibleEmbedder()
    raise ValueError(f"Embeddings desconocidos: {kind!r}. Opciones: hashing, openai_compatible.")


# ------------------------------------------------------------------ base de conocimiento


class KnowledgeBase:
    def __init__(
        self,
        chunks: list[Chunk],
        embedder: Embedder | None = None,
        cache_path: str | Path | None = None,
        min_similarity: float = 0.2,
        relative_cutoff: float = 0.55,
    ) -> None:
        self.chunks = chunks
        self.relative_cutoff = relative_cutoff
        self.embedder = embedder or HashingEmbedder()
        self.min_similarity = min_similarity
        self._cache_path = Path(cache_path) if cache_path else None
        self._tokens = [tokenize(f"{c.title} {c.section} {c.text}") for c in chunks]
        self._df: Counter[str] = Counter()
        for toks in self._tokens:
            self._df.update(set(toks))
        self._avg_len = (sum(len(t) for t in self._tokens) / len(self._tokens)) if self._tokens else 0.0
        self._vectors = self._embed_chunks()

    @classmethod
    def from_directory(
        cls,
        path: str | Path,
        *,
        embedder: Embedder | None = None,
        cache_path: str | Path | None = None,
        chunk_chars: int = 900,
        min_similarity: float = 0.2,
    ) -> KnowledgeBase:
        root = Path(path)
        if not root.is_dir():
            raise FileNotFoundError(f"La carpeta de conocimiento no existe: {root}")
        chunks: list[Chunk] = []
        for file in sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in {".md", ".markdown", ".txt"}):
            text = file.read_text(encoding="utf-8", errors="replace")
            chunks.extend(chunk_document(file.relative_to(root).as_posix(), text, chunk_chars, first_id=len(chunks)))
        return cls(chunks, embedder, cache_path, min_similarity)

    # --- embeddings con caché por contenido ---

    def _embed_chunks(self) -> list[list[float]]:
        if not self.chunks:
            return []
        cache: dict[str, list[float]] = {}
        if self._cache_path and self._cache_path.is_file():
            try:
                cache = json.loads(self._cache_path.read_text(encoding="utf-8")).get(self.embedder.name, {})
            except (OSError, ValueError):
                cache = {}
        keys = [hashlib.sha1(c.text.encode("utf-8")).hexdigest() for c in self.chunks]
        missing = [i for i, k in enumerate(keys) if k not in cache]
        if missing:
            for i, vec in zip(missing, self.embedder.embed([self.chunks[i].text for i in missing])):
                cache[keys[i]] = vec
            if self._cache_path:
                try:
                    everything = json.loads(self._cache_path.read_text(encoding="utf-8")) if self._cache_path.is_file() else {}
                    everything[self.embedder.name] = cache
                    self._cache_path.parent.mkdir(parents=True, exist_ok=True)
                    self._cache_path.write_text(json.dumps(everything), encoding="utf-8")
                except (OSError, ValueError):
                    pass  # la caché es una optimización: si falla, se sigue sin ella
        return [cache[k] for k in keys]

    # --- búsqueda ---

    def _bm25(self, query_tokens: list[str]) -> list[float]:
        n = len(self.chunks)
        scores = [0.0] * n
        for i, toks in enumerate(self._tokens):
            tf = Counter(toks)
            for term in set(query_tokens):
                if term not in tf:
                    continue
                idf = math.log(1 + (n - self._df[term] + 0.5) / (self._df[term] + 0.5))
                freq = tf[term]
                scores[i] += idf * freq * 2.5 / (freq + 1.5 * (0.25 + 0.75 * len(toks) / (self._avg_len or 1)))
        return scores

    def search(self, query: str, top_k: int = 4) -> list[SearchHit]:
        """Los mejores fragmentos para la consulta (vacío si nada es relevante)."""
        if not self.chunks or not query.strip():
            return []
        bm25 = self._bm25(tokenize(query))
        qvec = self.embedder.embed([query])[0]
        sims = [sum(a * b for a, b in zip(qvec, v)) for v in self._vectors]

        pool = 20
        by_bm25 = [i for i in sorted(range(len(bm25)), key=lambda i: -bm25[i])[:pool] if bm25[i] > 0]
        by_emb = [i for i in sorted(range(len(sims)), key=lambda i: -sims[i])[:pool] if sims[i] >= self.min_similarity]
        rank_b = {i: r for r, i in enumerate(by_bm25, 1)}
        rank_e = {i: r for r, i in enumerate(by_emb, 1)}
        k = 60  # Reciprocal Rank Fusion
        fused = {i: 1 / (k + rank_b[i]) if i in rank_b else 0.0 for i in set(rank_b) | set(rank_e)}
        for i, r in rank_e.items():
            fused[i] += 1 / (k + r)
        ordered = sorted(fused, key=lambda i: -fused[i])
        if ordered:  # corte relativo: fuera lo que es mucho menos relevante que lo mejor
            ordered = [i for i in ordered if fused[i] >= self.relative_cutoff * fused[ordered[0]]]
        return [SearchHit(self.chunks[i], fused[i], rank_b.get(i), rank_e.get(i), sims[i]) for i in ordered[:top_k]]

    @staticmethod
    def format_context(hits: list[SearchHit], max_chars: int = 3500) -> str:
        """Texto para el modelo: fragmentos numerados con su fuente, dentro de un presupuesto de caracteres."""
        if not hits:
            return "Sin resultados: la base de conocimiento no tiene información sobre eso. Dilo claramente; no inventes."
        blocks: list[str] = []
        used = 0
        for n, hit in enumerate(hits, 1):
            block = f"[{n}] {hit.chunk.label} ({hit.chunk.source})\n{hit.chunk.text}"
            if used + len(block) > max_chars and blocks:
                break
            blocks.append(block[: max_chars - used] if not blocks else block)
            used += len(block)
        return "\n\n".join(blocks) + "\n\nResponde solo con estos fragmentos y cita la fuente con su número. Si no responden la pregunta, dilo."

    def stats(self) -> dict[str, Any]:
        return {"documents": len({c.source for c in self.chunks}), "chunks": len(self.chunks), "embedder": self.embedder.name}

    # --- como herramienta del agente ---

    def as_tool(self, top_k: int = 4, max_chars: int = 3500, name: str = "buscar_en_conocimiento") -> Tool:
        def search(consulta: str) -> ToolResult:
            hits = self.search(consulta, top_k)
            sources = [{"title": h.chunk.label, "source": h.chunk.source} for h in hits]
            return ToolResult(text=self.format_context(hits, max_chars), sources=sources)

        return Tool(
            name=name,
            description=(
                "Busca en la base de conocimiento (políticas, procedimientos y guías) y devuelve los fragmentos más relevantes con su fuente. "
                "Úsala para cualquier pregunta sobre cómo funciona algo o qué dice una política. Responde solo con lo que devuelva."
            ),
            parameters=object_schema({"consulta": {"type": "string", "description": "Lo que se quiere saber, en palabras clave o una frase."}}, ["consulta"]),
            func=search,
        )
