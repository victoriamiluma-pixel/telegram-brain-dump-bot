const fs = require("fs");
const path = require("path");
const OpenAI = require("openai");
const { toFile } = require("openai");
const { glossaryBlock } = require("./glossary");

// Groq's API is compatible with OpenAI's client libraries, so we just point
// the OpenAI SDK at Groq's endpoint. Free tier, no credit card.
const groq = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
});

const TIMEZONE = "America/Argentina/Buenos_Aires";

function isTransientNetworkError(err) {
  const code = err && (err.code || (err.cause && err.cause.code));
  return (
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "EAI_AGAIN" ||
    (err && err.name === "APIConnectionError")
  );
}

/**
 * Transcribe an audio file on disk using Groq's hosted Whisper model.
 * @param {string} filePath
 * @returns {Promise<string>} transcript text
 */
async function transcribeAudio(filePath, { prompt } = {}, attempt = 1) {
  const MAX_ATTEMPTS = 3;
  try {
    const buffer = fs.readFileSync(filePath);
    const file = await toFile(buffer, path.basename(filePath));
    const transcription = await groq.audio.transcriptions.create({
      file,
      model: "whisper-large-v3-turbo",
      language: "es",
      ...(prompt ? { prompt } : {}),
    });
    return transcription.text;
  } catch (err) {
    if (isTransientNetworkError(err) && attempt < MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      return transcribeAudio(filePath, { prompt }, attempt + 1);
    }
    throw err;
  }
}

/**
 * Today's date in Argentina (not the server's UTC date, which is already
 * "tomorrow" after 21:00 in Buenos Aires).
 * @returns {{iso: string, weekday: string}} e.g. {iso: "2026-12-01", weekday: "martes"}
 */
function todayInArgentina(now = new Date()) {
  const iso = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const weekday = new Intl.DateTimeFormat("es-AR", {
    timeZone: TIMEZONE,
    weekday: "long",
  }).format(now);
  return { iso, weekday };
}

const AMBITOS = ["Miluma", "Personal"];

// Closed list of areas (same values as the dropdown in the sheet) and who usually handles each one.
const AREAS = [
  "Ventas / Viveros",
  "Logística",
  "Administración",
  "Finanzas",
  "RRHH",
  "Proveedores y materias primas",
  "Producción",
  "Organización de planta",
  "Personal",
];
const AREA_DEFAULT_PERSON = {
  "Ventas / Viveros": "Mónica",
  "Logística": "Mauricio",
  "Administración": "Vicky",
  "Finanzas": "Juan",
  "RRHH": "Mili",
  "Proveedores y materias primas": "Mili",
  "Producción": "Marce",
  "Organización de planta": "Facundo",
  "Personal": "",
};

// Fallback if the "Equipo" tab can't be read. Names must match the "Ver con" dropdown.
const DEFAULT_TEAM = [
  { nombre: "Vicky", alias: ["Victoria"] },
  { nombre: "Mónica", alias: [] },
  { nombre: "Mauricio", alias: [] },
  { nombre: "Juan", alias: [] },
  { nombre: "Mili", alias: [] },
  { nombre: "Marce", alias: ["Marcelo"] },
  { nombre: "Rodrigo", alias: [] },
  { nombre: "Facundo", alias: [] },
  { nombre: "Raúl", alias: ["papá", "mi papá", "Raul"] },
];

function norm(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

// Sheet team first (so the assistant can add nicknames), defaults fill any gap.
function mergeTeam(equipo = []) {
  const byKey = new Map();
  for (const p of DEFAULT_TEAM) byKey.set(norm(p.nombre), { nombre: p.nombre, alias: [...p.alias] });
  for (const p of equipo || []) {
    if (!p || !p.nombre) continue;
    const k = norm(p.nombre);
    const cur = byKey.get(k) || { nombre: p.nombre, alias: [] };
    cur.nombre = p.nombre;
    cur.alias = [...new Set([...(cur.alias || []), ...(p.alias || [])])];
    byKey.set(k, cur);
  }
  return [...byKey.values()];
}

/** "Mónica", "monica", "mi papá", "Marcelo" -> the exact name used in the sheet, or "" if it is not a team member. */
function matchPerson(raw, team) {
  const k = norm(raw).replace(/^(a|con|de|para)\s+/, "");
  if (!k) return "";
  for (const p of team) {
    if (norm(p.nombre) === k) return p.nombre;
    if ((p.alias || []).some((a) => norm(a) === k)) return p.nombre;
  }
  return "";
}

/**
 * Who should the task be seen with? Someone named in the audio wins over the area default.
 * Personal tasks have nobody by default.
 */
function resolveVerCon(personRaw, area, team) {
  const named = matchPerson(personRaw, team);
  if (named) return named;
  const def = AREA_DEFAULT_PERSON[area] || "";
  return def ? matchPerson(def, team) || def : "";
}

function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function tomorrowInArgentina(now = new Date()) {
  return addDays(todayInArgentina(now).iso, 1);
}

function teamBlock(team) {
  return team
    .map((p) => `- ${p.nombre}` + (p.alias.length ? ` (he may also say: ${p.alias.join(", ")})` : ""))
    .join("\n");
}

/**
 * Turn a rambling voice-memo transcript into a clean list of tasks.
 * @param {string} transcript
 * @returns {Promise<Array<{title: string, ambito: "Miluma"|"Personal", due_date: string|null, area: string, ver_con: string, tipo: "Tarea"|"Checklist"}>>}
 */
async function extractTasks(transcript, glossary = [], equipo = []) {
  const today = todayInArgentina();
  const tomorrow = addDays(today.iso, 1);
  const names = glossaryBlock(glossary);
  const team = mergeTeam(equipo);

  const completion = await groq.chat.completions.create({
    model: "openai/gpt-oss-120b",
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You turn rambling voice-memo brain dumps from the president of a company into a clean list " +
          "of tasks. He talks fast, jumps between topics, repeats himself and sometimes changes his mind. Rules:\n" +
          "- Extract every distinct action item, follow-up, call to make, thing to decide or thing to delegate.\n" +
          "- Do NOT invent tasks or details that were not said. Ignore filler, greetings and venting with no action.\n" +
          "- If he repeats himself, keep one task. If he corrects or cancels something later in the same audio, keep only the final version.\n" +
          "- If he says he already did something, do not create a task for it.\n" +
          "- Write each title as a short, clear phrase (max about 12 words) that makes sense on its own, " +
          "keeping names, places and numbers (e.g. 'Llamar a Pérez por la factura de octubre').\n" +
          "- Write titles in the SAME language as the transcript (usually Spanish). Do not translate.\n" +
          "- scope: 'Miluma' for anything about the company's business: clients and retail stores (Easy, etc.), suppliers, deliveries and " +
          "delivery slots ('turnos' for trucks, pallets, distribution centers, transport), stock, production, staff, sales, invoices and payments of the company, " +
          "bank and accounting matters of the company, meetings, analysis. 'Personal' for his private life: his own health (doctor and specialist appointments, " +
          "'sacar turno' with a doctor, dentist, studies, medication), family, home, personal errands, personal finances, vacations, leisure. " +
          "The word 'turno' is ambiguous: a turno with a doctor/dentist/specialist is Personal; a turno for a delivery, truck or warehouse is Miluma. " +
          "Medical exams for the company's employees (ART, periodic exams) are Miluma. If unsure, use 'Miluma'.\n" +
          (names
            ? "- KNOWN NAMES. The transcript comes from speech recognition and often misspells names. Whenever a word sounds like one of these names " +
              "(or one of its listed variants), write the name EXACTLY as listed in the task title (e.g. 'Issy' -> 'Easy', 'los crinólogos' -> 'endocrinólogo'). " +
              "If a name has a fixed scope, use it. Names:\n" + names + "\n"
            : "") +
          "- due_date: ONLY when he explicitly gives a day or deadline ('hoy', 'mañana', 'el viernes', 'antes del 15', 'el 3 de diciembre'). " +
          "Resolve it to YYYY-MM-DD. Do NOT infer a date from urgency words like 'urgente' or vague phrases like 'esta semana' or 'cuando puedas' (use null). " +
          `Today is ${today.weekday} ${today.iso} (Argentina time); a weekday name means its next occurrence after today.\n` +
          `- area: for Miluma tasks pick exactly one of: ${AREAS.filter((a) => a !== "Personal").join(" | ")}. ` +
          "Guide: Ventas / Viveros = selling, clients, stores, nurseries; Logística = transport, deliveries, trucks, dispatch; " +
          "Administración = paperwork, office, purchases orders admin, contracts; Finanzas = payments, collections, banks, taxes, budgets; " +
          "RRHH = employees, hiring, payroll, absences, medical exams of staff; Proveedores y materias primas = suppliers and raw materials (tierra, turba, perlita, resaca, packaging); " +
          "Producción = production, plant output, quality; Organización de planta = plant layout, maintenance, warehouse organization. " +
          "For Personal tasks use \"Personal\". If none fits, use null.\n" +
          "- person: ONLY if he explicitly names a TEAM member who should do it or with whom it must be seen or talked ('decile a Mónica', 'hablá con Mauricio', 'que lo vea Juan'). " +
          "Write the name as he said it. A client, supplier or a person who is not in the team list is NOT a team member (use null). Do not guess from the topic. Team:\n" +
          teamBlock(team) + "\n" +
          "- type: 'Checklist' when it is something physical he must carry, bring or have ready tomorrow (backpack, documents, a laptop, samples, a contract to bring: " +
          "'mañana tengo que llevar...', 'acordate de llevar...', 'tengo que tener listo el pendrive'). Everything else is 'Tarea'. " +
          `For a Checklist with no other day mentioned, due_date is tomorrow (${tomorrow}).\n` +
          "- If there are no actionable tasks at all, return an empty tasks array.\n" +
          'Respond ONLY with JSON of the shape: {"tasks": [{"title": "...", "scope": "Miluma or Personal", "area": "one of the areas or null", "person": "name or null", "type": "Tarea or Checklist", "due_date": "YYYY-MM-DD or null"}]}',
      },
      {
        role: "user",
        content: transcript,
      },
    ],
  });

  const raw = completion.choices[0].message.content;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse task extraction JSON: ${err.message}\nRaw: ${raw}`);
  }

  if (!parsed || !Array.isArray(parsed.tasks)) {
    return [];
  }

  return parsed.tasks
    .filter((t) => t && t.title && String(t.title).trim().length > 0)
    .map((t) => {
      const ambito = AMBITOS.includes(t.scope) ? t.scope : "Miluma";
      const tipo = String(t.type || "").toLowerCase() === "checklist" ? "Checklist" : "Tarea";
      let due = t.due_date && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date) ? t.due_date : null;
      if (tipo === "Checklist" && !due) due = tomorrow;

      // Area: Personal scope always goes to "Personal"; otherwise only values from the closed list.
      let area = AREAS.includes(t.area) ? t.area : "";
      if (ambito === "Personal") area = "Personal";
      else if (area === "Personal") area = "";

      // Checklists are things to carry: no area and nobody to "see it with".
      if (tipo === "Checklist") {
        return { title: String(t.title).trim().slice(0, 300), ambito, due_date: due, area: "", ver_con: "", tipo };
      }
      return {
        title: String(t.title).trim().slice(0, 300),
        ambito,
        due_date: due,
        area,
        ver_con: resolveVerCon(t.person, area, team),
        tipo,
      };
    });
}

module.exports = {
  transcribeAudio,
  extractTasks,
  todayInArgentina,
  tomorrowInArgentina,
  resolveVerCon,
  matchPerson,
  mergeTeam,
  AREAS,
};
