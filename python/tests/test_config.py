import pytest

from agent_framework import load_agent_config, load_env_file


def write(tmp_path, text):
    p = tmp_path / "agent.yaml"
    p.write_text(text, encoding="utf-8")
    return p


def test_carga_un_yaml_valido_con_valores_por_defecto(tmp_path):
    cfg = load_agent_config(write(tmp_path, "name: A\nsystem_prompt: |\n  Hola\ntools: [x]\n"))
    assert cfg.name == "A" and cfg.system_prompt == "Hola" and cfg.tools == ["x"]
    assert cfg.provider == "anthropic" and cfg.model is None and cfg.max_iterations == 6 and cfg.memory_max_messages == 20


def test_valida_campos_obligatorios_y_tipos(tmp_path):
    with pytest.raises(ValueError, match="Falta «name»"):
        load_agent_config(write(tmp_path, "system_prompt: x\n"))
    with pytest.raises(ValueError, match="«tools»"):
        load_agent_config(write(tmp_path, "name: A\nsystem_prompt: x\ntools: uno\n"))
    with pytest.raises(ValueError, match="al menos 1"):
        load_agent_config(write(tmp_path, "name: A\nsystem_prompt: x\nmax_iterations: 0\n"))


def test_seccion_de_conocimiento(tmp_path):
    cfg = load_agent_config(write(tmp_path, "name: A\nsystem_prompt: x\nknowledge:\n  path: docs\n  top_k: 2\n"))
    assert cfg.knowledge == {"path": "docs", "top_k": 2}
    assert load_agent_config(write(tmp_path, "name: A\nsystem_prompt: x\n")).knowledge is None
    with pytest.raises(ValueError, match="path"):
        load_agent_config(write(tmp_path, "name: A\nsystem_prompt: x\nknowledge:\n  top_k: 2\n"))


def test_env_no_pisa_lo_ya_definido_y_ignora_comentarios(tmp_path, monkeypatch):
    monkeypatch.delenv("PRUEBA_UNO", raising=False)
    monkeypatch.setenv("PRUEBA_DOS", "ya")
    env = tmp_path / ".env"
    env.write_text("# comentario\nPRUEBA_UNO='valor'\nPRUEBA_DOS=otro\nVACIA=\n", encoding="utf-8")
    assert load_env_file(env) == 1
    import os

    assert os.environ["PRUEBA_UNO"] == "valor" and os.environ["PRUEBA_DOS"] == "ya" and "VACIA" not in os.environ
    assert load_env_file(tmp_path / "no_existe") == 0
