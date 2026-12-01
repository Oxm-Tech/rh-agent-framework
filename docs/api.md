# API HTTP

La implementan por igual el servidor de Python (`agent_framework.server`) y el de TypeScript (`src/server.ts`), así que la
interfaz de `web/` funciona con cualquiera de los dos. Todo es JSON.

## `GET /api/info`

Datos para pintar la interfaz.

```json
{
  "name": "Asistente de RR. HH. (ejemplo)",
  "provider": "claude",
  "model": "claude-sonnet-5-5",
  "tools": ["buscar_en_conocimiento", "consultar_saldo_vacaciones", "registrar_solicitud_vacaciones"],
  "examples": ["¿Cuál es la política de trabajo remoto?"],
  "knowledge": { "documents": 4, "chunks": 11, "embedder": "hashing-512" },
  "requires_confirm_key": false
}
```

## `POST /api/chat`

Cuerpo: `{ "message": "…", "session_id": "…" }`. El `session_id` (8 a 64 letras, números, guion o guion bajo) lo genera el cliente: cada uno tiene
su propia conversación (memoria y propuestas).

Respuesta:

```json
{
  "text": "…respuesta del agente…",
  "proposals": [{ "id": "a1b2c3d4e5f6", "tool": "registrar_solicitud_vacaciones", "title": "…", "details": ["…"], "effects": ["…"], "warnings": ["…"], "status": "pending", "expires_at": 1796069917.2 }],
  "sources": [{ "title": "Política de trabajo remoto (ficticia) › Cuántos días se pueden trabajar a distancia", "source": "politica-trabajo-remoto.md" }],
  "tool_runs": [{ "name": "buscar_en_conocimiento", "ok": true, "arguments": { "consulta": "…" } }]
}
```

`proposals` son acciones **preparadas y todavía no ejecutadas**. Errores: `400` (petición inválida), `413` (demasiado grande),
`502` (el modelo no está configurado o no responde; el mensaje es seguro de mostrar) y `500` (error interno, sin detalles).

## `POST /api/proposals/<id>/confirm`

Cuerpo: `{ "session_id": "…" }`. Ejecuta la propuesta **una sola vez**. Si el servidor tiene `CONFIRM_KEY`, hay que mandar la
cabecera `X-Confirm-Key`. Respuesta: `{ "ok": true, "message": "…" }`. `401` si la clave falta o es incorrecta; `410` si la propuesta
ya se usó, caducó, o es de otra sesión.

## `POST /api/proposals/<id>/cancel`

Cuerpo: `{ "session_id": "…" }`. Respuesta: `{ "ok": true }` (o `false` si ya no existía).

## Archivos estáticos

`GET /` y las rutas hacia archivos de `web/`. No se sirve nada fuera de esa carpeta.

## Seguridad del servidor

- Escucha en `127.0.0.1` por defecto; para otra dirección **exige** `CONFIRM_KEY` o no arranca.
- Cuerpo máximo de 64 KB, mensaje máximo de 4 000 caracteres y un tope de conversaciones simultáneas (con caducidad).
- Confirmar y cancelar solo existen como rutas HTTP: el modelo no puede llamarlas.
