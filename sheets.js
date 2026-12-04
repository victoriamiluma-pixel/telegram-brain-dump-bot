const axios = require("axios");

// Talks to the Apps Script web app that lives inside the "Tareas de Mati"
// Google Sheet (see apps-script.gs). Free, no Google Cloud account needed.
//
// Apps Script answers a POST with a redirect that serves the JSON body;
// axios follows it automatically.

async function call(action, payload = {}, { retries = 0, timeout = 45000 } = {}) {
  const url = process.env.APPS_SCRIPT_URL;
  const secret = process.env.APPS_SCRIPT_SECRET;
  if (!url) throw new Error("Missing APPS_SCRIPT_URL in environment.");
  if (!secret) throw new Error("Missing APPS_SCRIPT_SECRET in environment.");

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await axios.post(
        url,
        { secret, action, ...payload },
        { headers: { "Content-Type": "application/json" }, timeout }
      );
      if (!res.data || res.data.ok !== true) {
        const detail = typeof res.data === "string" ? res.data.slice(0, 200) : JSON.stringify(res.data);
        throw new Error(`Apps Script "${action}" failed: ${detail}`);
      }
      return res.data;
    } catch (err) {
      lastErr = err;
      // Only retry plain network hiccups, and only where the caller says it's safe.
      const code = err && err.code;
      const transient = code === "ECONNRESET" || code === "ETIMEDOUT" || code === "ECONNABORTED";
      if (!transient || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr;
}

/**
 * Add one row per task. Not retried automatically (a retry could duplicate rows).
 * @param {Array<{title: string, ambito: string, due_date: string|null, area?: string, ver_con?: string, tipo?: string}>} tasks
 * @param {string} transcript full transcription of the audio
 */
function appendTasks(tasks, transcript) {
  return call("append", {
    transcripcion: transcript,
    tasks: tasks.map((t) => ({
      tarea: t.title,
      ambito: t.ambito,
      area: t.area || "",
      ver_con: t.ver_con || "",
      tipo: t.tipo === "Checklist" ? "Checklist" : "Tarea",
      fecha_limite: t.due_date || "",
    })),
  });
}

/** Tick the "Hecho" box of the task with this ID. */
function markDone(id) {
  return call("mark_done", { id }, { retries: 1 });
}

/** "listo 2" / bare "listo": see apps-script.gs, action "mark_by_number". */
function markByNumber(n) {
  return call("mark_by_number", { n: n || null }, { retries: 1 });
}

/** Current pending list (and remember it, so "listo 2" refers to this numbering). */
function listPending() {
  return call("list", {}, { retries: 1 });
}

/** Rows of the "Glosario" tab: [{termino, tipo, variantes, ambito, notas}]. Short timeout: never hold up an audio for this. */
function getGlossary() {
  return call("glossary", {}, { retries: 0, timeout: 12000 });
}

/**
 * Mati's audio arrived: the script remembers it (so the 8:15 check stays quiet) and tells Vicky
 * about the new and overdue tasks. `ids` are the IDs returned by appendTasks.
 * Not retried: a retry would send Vicky the message twice.
 */
function audioReceived(ids = [], { silent = false } = {}) {
  return call("audio_recibido", { ids, silencioso: silent }, { retries: 0, timeout: 30000 });
}

/** "Listo, enviar": plan to Mati, one notice per team member and "Lo tuyo" to Vicky. Not retried (would resend messages). */
function sendPlan() {
  return call("enviar_plan", {}, { retries: 0, timeout: 60000 });
}

/** "Avisado" button: ticks the Avisado column for the tasks included in the last notice to that person. */
function markNotified(clave) {
  return call("marcar_avisado", { clave }, { retries: 1 });
}

module.exports = { appendTasks, markDone, markByNumber, listPending, getGlossary, audioReceived, sendPlan, markNotified };
