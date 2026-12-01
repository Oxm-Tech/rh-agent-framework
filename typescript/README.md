# rh-agent-framework (TypeScript)

Versión de TypeScript de **rh-agent-framework**. La documentación completa está en el
[README del repositorio](../README.md).

```bash
npm install
cp ../.env.example ../.env       # pon tu ANTHROPIC_API_KEY (o los CUSTOM_LLM_* de tu modelo)
npm run demo                     # interfaz web en http://127.0.0.1:8000 (sin clave)
npm test
```

Requiere Node 22.18 o superior (ejecuta TypeScript directamente; para publicar, `npm run build`).
