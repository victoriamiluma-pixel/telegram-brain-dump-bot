const sheets = require("./sheets");

// The "Glosario" tab of the sheet: names of clients, sales executives, suppliers, etc.
// It is read through the Apps Script and cached, so the assistant can edit the tab
// at any time without touching code. A failure here must never block an audio.

const TTL_MS = 10 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 60 * 1000;

let cache = { items: [], equipo: [], expires: 0 };

function normalize(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      term: String((r && r.termino) || "").trim(),
      tipo: String((r && r.tipo) || "").trim(),
      variants: String((r && r.variantes) || "")
        .split(/[,;]/)
        .map((v) => v.trim())
        .filter(Boolean),
      ambito: ["Miluma", "Personal"].includes(String((r && r.ambito) || "").trim())
        ? String(r.ambito).trim()
        : "",
      notes: String((r && r.notas) || "").trim(),
    }))
    .filter((r) => r.term);
}

// The "Equipo" tab (names + the nicknames Mati uses) comes in the same response.
function normalizeTeam(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      nombre: String((r && r.nombre) || "").trim(),
      alias: Array.isArray(r && r.alias) ? r.alias.map((a) => String(a).trim()).filter(Boolean) : [],
    }))
    .filter((r) => r.nombre);
}

async function refresh() {
  if (Date.now() < cache.expires) return;
  try {
    const res = await sheets.getGlossary();
    cache = { items: normalize(res.items), equipo: normalizeTeam(res.equipo), expires: Date.now() + TTL_MS };
  } catch (err) {
    console.warn("Could not load glossary (continuing without a fresh one):", err.message);
    cache = { items: cache.items, equipo: cache.equipo, expires: Date.now() + RETRY_AFTER_FAILURE_MS };
  }
}

async function getGlossary() {
  await refresh();
  return cache.items;
}

/** Team members with their aliases, as written in the "Equipo" tab ([] if unavailable). */
async function getTeam() {
  await refresh();
  return cache.equipo;
}

// Whisper reads a short "prompt" to bias spelling of names it would otherwise mishear.
// People first (executives, clients), then suppliers, then the rest.
const TYPE_ORDER = [
  "Ejecutivo comercial",
  "Cliente",
  "Proveedor",
  "Producto",
  "Sigla o término interno",
  "Persona",
  "Salud",
  "Otro",
];

function typeRank(tipo) {
  const i = TYPE_ORDER.indexOf(tipo);
  return i === -1 ? TYPE_ORDER.length : i;
}

function whisperPrompt(items, maxChars = 500) {
  if (!items || items.length === 0) return undefined;
  const sorted = [...items].sort((a, b) => typeRank(a.tipo) - typeRank(b.tipo));
  let out = "Nombres que se mencionan: ";
  const seen = new Set();
  for (const it of sorted) {
    const key = it.term.toLowerCase();
    if (seen.has(key)) continue;
    const piece = (seen.size ? ", " : "") + it.term;
    if (out.length + piece.length > maxChars) break;
    out += piece;
    seen.add(key);
  }
  return out + ".";
}

// Text block for the task-extraction prompt.
function glossaryBlock(items, maxChars = 7000) {
  if (!items || items.length === 0) return "";
  const lines = [];
  let total = 0;
  for (const it of items) {
    let line = `- ${it.term}`;
    if (it.tipo) line += ` [${it.tipo}]`;
    if (it.variants.length) line += ` (may be transcribed as: ${it.variants.join(", ")})`;
    if (it.ambito) line += ` -> always scope ${it.ambito}`;
    if (it.notes) line += ` | ${it.notes}`;
    if (total + line.length > maxChars) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join("\n");
}

module.exports = { getGlossary, getTeam, whisperPrompt, glossaryBlock, normalize, normalizeTeam };
