# rh-agent-framework (Python)

Versión de Python de **rh-agent-framework**. La documentación completa está en el
[README del repositorio](../README.md).

```bash
pip install -e ".[dev]"
cp ../.env.example ../.env     # pon tu ANTHROPIC_API_KEY (o los CUSTOM_LLM_* de tu modelo)
python examples/hr_agent/serve.py --demo   # interfaz web en http://127.0.0.1:8000 (sin clave)
pytest
```
