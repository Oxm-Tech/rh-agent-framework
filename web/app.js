"use strict";

/* Interfaz de chat genérica. Habla con la API del framework (Python o TypeScript, es la misma):
   GET /api/info · POST /api/chat · POST /api/proposals/<id>/confirm|cancel */

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const input = $("input");
const sendBtn = $("send");
const banner = $("banner");

let info = { requires_confirm_key: false };
let busy = false;

/* ---- sesión (una conversación por session_id, guardado solo en este navegador) ---- */
function newSessionId() {
  const raw = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  return raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
}
function getSession() {
  try {
    let sid = localStorage.getItem("rh-agent-session");
    if (!sid) { sid = newSessionId(); localStorage.setItem("rh-agent-session", sid); }
    return sid;
  } catch { return (window.__sid ||= newSessionId()); }
}
function resetSession() {
  const sid = newSessionId();
  try { localStorage.setItem("rh-agent-session", sid); } catch { window.__sid = sid; }
  return sid;
}

/* ---- utilidades ---- */
function esc(text) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* Markdown mínimo y seguro: se escapa TODO primero y solo después se agrega **negritas**, listas y párrafos. */
function renderText(text) {
  const blocks = esc(text).split(/\n{2,}/);
  return blocks.map((block) => {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return "<ul>" + lines.map((l) => "<li>" + inline(l.replace(/^\s*[-*•]\s+/, "")) + "</li>").join("") + "</ul>";
    }
    return "<p>" + lines.map(inline).join("<br>") + "</p>";
  }).join("");
}
function inline(s) { return s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>"); }

function showBanner(text) { banner.textContent = text; banner.hidden = !text; }
function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  let data = {};
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  return { ok: res.ok, status: res.status, data };
}

/* ---- pintar mensajes ---- */
function addUser(text) {
  const el = document.createElement("div");
  el.className = "msg user";
  el.innerHTML = '<div class="bubble">' + renderText(text) + "</div>";
  messagesEl.appendChild(el);
  scrollDown();
}

function addBot(reply) {
  const el = document.createElement("div");
  el.className = "msg bot";
  el.innerHTML = '<div class="bubble">' + renderText(reply.text || "(sin respuesta)") + "</div>";

  if (reply.sources && reply.sources.length) {
    const seen = new Set();
    const chips = document.createElement("div");
    chips.className = "chips";
    for (const s of reply.sources) {
      const key = s.title + "|" + s.source;
      if (seen.has(key)) continue;
      seen.add(key);
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = s.title + " · " + s.source;
      chips.appendChild(chip);
    }
    el.appendChild(chips);
  }

  if (reply.tool_runs && reply.tool_runs.length) {
    const det = document.createElement("details");
    det.className = "tools";
    det.innerHTML = "<summary>Herramientas usadas (" + reply.tool_runs.length + ")</summary><ul>" +
      reply.tool_runs.map((r) => "<li>" + (r.ok ? "✓" : "✗") + " " + esc(r.name) + "</li>").join("") + "</ul>";
    el.appendChild(det);
  }

  for (const proposal of reply.proposals || []) el.appendChild(proposalCard(proposal));
  messagesEl.appendChild(el);
  scrollDown();
}

function list(title, items, cls) {
  if (!items || !items.length) return null;
  const box = document.createElement("div");
  const label = document.createElement("p");
  label.className = "label";
  label.textContent = title;
  box.appendChild(label);
  if (cls === "warning") {
    for (const it of items) {
      const w = document.createElement("div");
      w.className = "warning";
      w.textContent = it;
      box.appendChild(w);
    }
  } else {
    const ul = document.createElement("ul");
    for (const it of items) { const li = document.createElement("li"); li.textContent = it; ul.appendChild(li); }
    box.appendChild(ul);
  }
  return box;
}

function proposalCard(p) {
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h3");
  h.textContent = p.title;
  card.appendChild(h);
  for (const part of [list("Qué se va a hacer", p.details), list("Al confirmar", p.effects), list("Revisa antes de confirmar", p.warnings, "warning")]) {
    if (part) card.appendChild(part);
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  let keyInput = null;
  if (info.requires_confirm_key) {
    keyInput = document.createElement("input");
    keyInput.type = "password";
    keyInput.placeholder = "Clave de confirmación";
    keyInput.setAttribute("aria-label", "Clave de confirmación");
    try { keyInput.value = sessionStorage.getItem("rh-agent-key") || ""; } catch { /* sin almacenamiento */ }
    actions.appendChild(keyInput);
  }
  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.textContent = "Confirmar";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "secondary";
  cancelBtn.textContent = "Cancelar";
  actions.append(confirmBtn, cancelBtn);
  card.appendChild(actions);

  const result = document.createElement("p");
  result.className = "result";
  result.hidden = true;
  card.appendChild(result);

  function finish(text, ok) {
    result.textContent = text;
    result.className = "result " + (ok ? "ok" : "err");
    result.hidden = false;
    if (ok) { actions.hidden = true; card.classList.add("done"); }
    else { confirmBtn.disabled = cancelBtn.disabled = false; }
  }

  confirmBtn.addEventListener("click", async () => {
    confirmBtn.disabled = cancelBtn.disabled = true;
    const headers = { "Content-Type": "application/json" };
    if (keyInput) {
      headers["X-Confirm-Key"] = keyInput.value;
      try { sessionStorage.setItem("rh-agent-key", keyInput.value); } catch { /* ok */ }
    }
    const r = await api("/api/proposals/" + encodeURIComponent(p.id) + "/confirm", { method: "POST", headers, body: JSON.stringify({ session_id: getSession() }) });
    if (r.ok) finish(r.data.message || "Hecho.", true);
    else if (r.status === 401) finish("La clave de confirmación es incorrecta.", false);
    else finish(r.data.message || r.data.error || "No se pudo ejecutar. Pídele al agente que la prepare de nuevo.", false);
  });

  cancelBtn.addEventListener("click", async () => {
    confirmBtn.disabled = cancelBtn.disabled = true;
    await api("/api/proposals/" + encodeURIComponent(p.id) + "/cancel", { method: "POST", body: JSON.stringify({ session_id: getSession() }) });
    finish("Cancelada: no se hizo nada.", true);
  });
  return card;
}

/* ---- envío ---- */
async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  sendBtn.disabled = true;
  showBanner("");
  clearEmpty();
  addUser(text);
  const typing = document.createElement("div");
  typing.className = "msg bot";
  typing.innerHTML = '<div class="bubble typing" aria-label="El agente está respondiendo">Pensando</div>';
  messagesEl.appendChild(typing);
  scrollDown();
  try {
    const r = await api("/api/chat", { method: "POST", body: JSON.stringify({ message: text, session_id: getSession() }) });
    typing.remove();
    if (r.ok) addBot(r.data);
    else showBanner(r.data.error || "No se pudo obtener respuesta (" + r.status + ").");
  } catch {
    typing.remove();
    showBanner("No se pudo contactar al servidor.");
  } finally {
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }
}

function clearEmpty() { const e = messagesEl.querySelector(".empty"); if (e) e.remove(); }

function showEmpty() {
  messagesEl.innerHTML = "";
  const box = document.createElement("div");
  box.className = "empty";
  box.innerHTML = "<p>Escribe una pregunta para empezar.</p>";
  const examples = (info.examples || []);
  if (examples.length) {
    const ul = document.createElement("ul");
    for (const ex of examples) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "secondary";
      b.textContent = ex;
      b.addEventListener("click", () => send(ex));
      li.appendChild(b);
      ul.appendChild(li);
    }
    box.appendChild(ul);
  }
  messagesEl.appendChild(box);
}

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value;
  input.value = "";
  input.style.height = "auto";
  send(text);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
});
$("new-chat").addEventListener("click", () => { resetSession(); showBanner(""); showEmpty(); input.focus(); });

/* ---- arranque ---- */
(async function init() {
  try {
    const r = await api("/api/info");
    if (r.ok) info = r.data;
  } catch { /* se muestra el aviso abajo */ }
  document.title = info.name || "Agente";
  $("agent-name").textContent = info.name || "Agente";
  const bits = [];
  if (info.model) bits.push(info.model);
  if (info.knowledge) bits.push(info.knowledge.documents + " documentos en la base de conocimiento");
  if (info.tools) bits.push(info.tools.length + " herramientas");
  $("agent-meta").textContent = bits.join(" · ") || "Sin conexión con el servidor";
  showEmpty();
  input.focus();
})();
