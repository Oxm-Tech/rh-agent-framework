"""Base de conocimiento: fragmentos por sección, búsqueda híbrida, caché de embeddings, fuentes. Sin red."""

import json

import pytest

from agent_framework import Agent, AgentConfig, HashingEmbedder, KnowledgeBase, MockProvider, OpenAICompatibleEmbedder, ToolRegistry
from agent_framework.knowledge import chunk_document, create_embedder, tokenize
from agent_framework.llm import text_response, tool_call_response

DOC = """---
titulo: ignorado
---
# Guía de ejemplo

> Nota de ejemplo que no debe indexarse.

## Vacaciones

Las vacaciones se piden con cinco días hábiles de anticipación. El jefe directo las aprueba.

## Reembolsos

### Plazos

El reembolso de gastos se solicita en diez días hábiles con comprobante.

### Montos

Los gastos grandes necesitan autorización previa.
"""


def kb(tmp_path, **kw):
    (tmp_path / "vacaciones.md").write_text(DOC, encoding="utf-8")
    (tmp_path / "remoto.txt").write_text("Trabajo remoto\n\nSe puede trabajar desde casa dos días por semana con acuerdo del equipo.", encoding="utf-8")
    return KnowledgeBase.from_directory(tmp_path, **kw)


def test_tokenize_quita_acentos_y_palabras_vacias():
    assert tokenize("¿Cuál es la política de Vacaciones?") == ["cual", "politica", "vacaciones"]


def test_fragmentos_por_seccion_con_titulo_y_ruta():
    chunks = chunk_document("guia.md", DOC)
    labels = [(c.title, c.section) for c in chunks]
    assert ("Guía de ejemplo", "Vacaciones") in labels
    assert ("Guía de ejemplo", "Reembolsos › Plazos") in labels
    assert not any("Nota de ejemplo" in c.text or "titulo: ignorado" in c.text for c in chunks), "ni el front matter ni las notas > se indexan"
    assert [c.id for c in chunks] == list(range(len(chunks)))


def test_las_secciones_largas_se_parten_por_parrafos():
    text = "# T\n\n## Larga\n\n" + "\n\n".join(f"Párrafo {i} " + "palabra " * 30 for i in range(10))
    chunks = chunk_document("t.md", text, max_chars=400)
    assert len(chunks) > 2 and all(len(c.text) <= 400 for c in chunks) and {c.section for c in chunks} == {"Larga"}


def test_busca_por_palabras_clave_y_devuelve_la_fuente(tmp_path):
    base = kb(tmp_path)
    hits = base.search("¿con cuánta anticipación se piden las vacaciones?")
    assert hits and hits[0].chunk.section == "Vacaciones" and hits[0].chunk.source == "vacaciones.md"
    hits = base.search("trabajar desde casa")
    assert hits[0].chunk.source == "remoto.txt" and hits[0].chunk.title == "Trabajo remoto"


def test_sin_resultados_cuando_nada_es_relevante(tmp_path):
    base = kb(tmp_path)
    assert base.search("receta de paella valenciana con mariscos") == []
    assert "Sin resultados" in base.format_context([])
    assert base.search("   ") == []


def test_el_formato_cita_con_numero_y_respeta_el_presupuesto(tmp_path):
    base = kb(tmp_path)
    context = base.format_context(base.search("gastos reembolso", top_k=4), max_chars=3500)
    assert context.startswith("[1] ") and "(vacaciones.md)" in context and "cita la fuente" in context
    short = base.format_context(base.search("gastos reembolso vacaciones", top_k=4), max_chars=120)
    assert short.count("[") <= 2


def test_los_embeddings_aportan_cuando_las_palabras_no_coinciden_exactas(tmp_path):
    base = kb(tmp_path, embedder=HashingEmbedder())
    hits = base.search("reembolsos de gastos")  # «reembolsos» ≠ «reembolso» para BM25, pero comparte pares de palabras
    assert hits and hits[0].chunk.section.startswith("Reembolsos")
    assert hits[0].embedding_rank is not None


def test_cache_de_embeddings_por_contenido(tmp_path):
    calls = []

    class Contador(HashingEmbedder):
        def embed(self, texts):
            calls.append(len(texts))
            return super().embed(texts)

    cache = tmp_path / "cache" / "emb.json"
    docs = tmp_path / "docs"
    docs.mkdir()
    kb(docs, embedder=Contador(), cache_path=cache)
    assert calls and cache.is_file()
    n = calls[0]
    calls.clear()
    KnowledgeBase.from_directory(docs, embedder=Contador(), cache_path=cache)
    assert calls == [], "con la caché no se vuelve a calcular nada"
    (docs / "nuevo.md").write_text("# Nuevo\n\nTexto nuevo sobre uniformes.", encoding="utf-8")
    KnowledgeBase.from_directory(docs, embedder=Contador(), cache_path=cache)
    assert calls == [1], "solo se calcula el fragmento nuevo"
    assert n > 1


def test_embeddings_de_un_servidor_compatible_se_normalizan_y_se_piden_por_lotes():
    seen = []

    def transport(url, headers, body):
        seen.append((url, headers, body))
        return {"data": [{"index": i, "embedding": [3.0, 4.0]} for i, _ in enumerate(body["input"])]}

    emb = OpenAICompatibleEmbedder(base_url="https://llm.example.com/v1/", model="m-emb", api_key="clave-falsa", transport=transport)
    vectors = emb.embed([f"t{i}" for i in range(40)])
    assert len(vectors) == 40 and vectors[0] == [0.6, 0.8]
    assert [len(b["input"]) for _, _, b in seen] == [32, 8]
    assert seen[0][0] == "https://llm.example.com/v1/embeddings" and seen[0][1]["Authorization"] == "Bearer clave-falsa"


def test_embeddings_exigen_configuracion(monkeypatch):
    for var in ("CUSTOM_EMBEDDINGS_BASE_URL", "CUSTOM_LLM_BASE_URL", "CUSTOM_EMBEDDINGS_MODEL"):
        monkeypatch.delenv(var, raising=False)
    with pytest.raises(RuntimeError, match="CUSTOM_EMBEDDINGS_MODEL"):
        OpenAICompatibleEmbedder().embed(["x"])
    assert isinstance(create_embedder("hashing"), HashingEmbedder)
    with pytest.raises(ValueError):
        create_embedder("otro")


def test_la_carpeta_debe_existir(tmp_path):
    with pytest.raises(FileNotFoundError):
        KnowledgeBase.from_directory(tmp_path / "no_existe")


def test_como_herramienta_el_agente_cita_las_fuentes(tmp_path):
    base = kb(tmp_path)
    registry = ToolRegistry([base.as_tool()])
    agent = Agent(
        provider=MockProvider([tool_call_response("buscar_en_conocimiento", {"consulta": "anticipación vacaciones"}), text_response("Con cinco días hábiles [1].")]),
        registry=registry,
        config=AgentConfig(name="t", system_prompt="p", tools=["buscar_en_conocimiento"]),
    )
    result = agent.run("¿Con cuánta anticipación pido vacaciones?")
    assert result.text == "Con cinco días hábiles [1]."
    assert result.sources == [{"title": "Guía de ejemplo › Vacaciones", "source": "vacaciones.md"}]
    assert base.stats() == {"documents": 2, "chunks": len(base.chunks), "embedder": "hashing-512"}
