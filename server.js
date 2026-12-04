require("dotenv").config();

// Some cloud hosts have flaky outbound IPv6 routing while IPv4 works fine.
require("dns").setDefaultResultOrder("ipv4first");

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const express = require("express");
const axios = require("axios");
const TelegramBot = require("node-telegram-bot-api");

const { transcribeAudio, extractTasks } = require("./ai");
const sheets = require("./sheets");
const { getGlossary, getTeam, whisperPrompt } = require("./glossary");

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
// Comma-separated Telegram user IDs allowed to use the bot (the president + his assistant).
const ALLOWED_USER_IDS = new Set(
  (process.env.TELEGRAM_ALLOWED_USER_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
);
// The assistant: gets an alert whenever something fails or an audio has no clear tasks.
const ADMIN_ID = (process.env.TELEGRAM_ADMIN_USER_ID || "").trim();
const ASSISTANT_NAME = process.env.ASSISTANT_NAME || "Victoria";
const SHEET_URL =
  process.env.SHEET_URL ||
  "https://docs.google.com/spreadsheets/d/1Vu7JvLroleW5yTzhLghMhsYVCy030tghjwv2tkUGwpw/edit";
const PORT = process.env.PORT || 3000;

if (!TELEGRAM_BOT_TOKEN) {
  console.error("Missing TELEGRAM_BOT_TOKEN in environment. Exiting.");
  process.exit(1);
}

const MIME_TO_EXT = {
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
};

function extFromMime(mime) {
  if (!mime) return "ogg";
  return MIME_TO_EXT[mime.split(";")[0].trim().toLowerCase()] || "ogg";
}

// ---------- Small helpers ----------

function truncate(text, max) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

function formatDayMonth(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}` : iso;
}

function confirmationText(tasks, { detail = false } = {}) {
  const header = tasks.length === 1 ? "Anotada 1 tarea:" : `Anotadas ${tasks.length} tareas:`;
  const lines = tasks.map((t) => {
    const tags = [];
    if (t.tipo === "Checklist") tags.push(t.due_date ? `para llevar el ${formatDayMonth(t.due_date)}` : "para llevar");
    else if (t.due_date) tags.push(`para el ${formatDayMonth(t.due_date)}`);
    if (t.ambito === "Personal") tags.push("Personal");
    if (detail) {
      if (t.area && t.area !== "Personal") tags.push(t.area);
      if (t.ver_con) tags.push(`con ${t.ver_con}`);
    }
    return `• ${t.title}${tags.length ? ` (${tags.join(", ")})` : ""}`;
  });
  return truncate(`${header}\n${lines.join("\n")}`, 3500);
}

// One button per pending task. callback_data carries the task's ID in the sheet.
function buildKeyboard(items) {
  return {
    inline_keyboard: items.map((item) => [
      { text: `✅ ${item.n} · ${truncate(item.tarea, 32)}`, callback_data: `done:${item.id}` },
    ]),
  };
}

function isAuthorized(userId) {
  return ALLOWED_USER_IDS.has(String(userId));
}

function isAdminId(userId) {
  return ADMIN_ID !== "" && String(userId) === ADMIN_ID;
}

function senderName(msg) {
  return msg.from.first_name || msg.from.username || `user ${msg.from.id}`;
}

const bot = new TelegramBot(TELEGRAM_BOT_TOKEN);

// Render's free instance sometimes can't reach Telegram for a few seconds (ETIMEDOUT / ENETUNREACH).
// Retry a couple of times before giving up, so Mati doesn't have to resend the audio.
async function withRetry(fn, { attempts = 3, delayMs = 2000 } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      console.warn(`Attempt ${i}/${attempts} failed: ${err.message}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
  throw lastErr;
}

async function alertAdmin(text, forwardFrom) {
  if (!ADMIN_ID) return;
  try {
    await bot.sendMessage(ADMIN_ID, truncate(text, 3800));
    if (forwardFrom) {
      await bot.forwardMessage(ADMIN_ID, forwardFrom.chat.id, forwardFrom.message_id);
    }
  } catch (err) {
    console.error("Could not alert admin:", err.message);
  }
}

// ---------- Brain dump: audio or text -> tasks in the sheet ----------

async function processBrainDump(msg, transcript) {
  const chatId = msg.chat.id;
  const fromAdmin = isAdminId(msg.from.id);

  const [glossary, team] = await Promise.all([getGlossary(), getTeam()]);
  const tasks = await extractTasks(transcript, glossary, team);

  if (tasks.length === 0) {
    if (fromAdmin) {
      await bot.sendMessage(
        chatId,
        "No encontré tareas puntuales en eso. Esto es lo que entendí:\n\n" + truncate(transcript, 1500)
      );
    } else {
      await bot.sendMessage(
        chatId,
        `Lo escuché, pero no encontré tareas puntuales. Se lo paso a ${ASSISTANT_NAME} por las dudas.`
      );
      // The audio did arrive: keep the 8:15 check quiet.
      sheets.audioReceived([], { silent: true }).catch((err) => console.warn("audioReceived (silent) failed:", err.message));
      await alertAdmin(
        `Audio de ${senderName(msg)} sin tareas claras. Transcripción:\n\n${truncate(transcript, 3000)}`
      );
    }
    return;
  }

  const saved = await sheets.appendTasks(tasks, transcript);

  try {
    await bot.sendMessage(chatId, confirmationText(tasks, { detail: fromAdmin }));
  } catch (err) {
    // The tasks are already saved; don't tell the user something failed.
    console.error("Tasks saved but confirmation failed:", err.message);
  }

  // Heads-up for the assistant: new tasks arrived. The script also marks "Mati's audio arrived" (so the 8:15 check stays quiet)
  // and sends her the new + overdue tasks with the "Listo, enviar" button. If that fails, fall back to a plain alert.
  if (!fromAdmin) {
    try {
      await sheets.audioReceived((saved && saved.ids) || []);
    } catch (err) {
      console.error("audioReceived failed, falling back to plain alert:", err.message);
      const kind = msg.voice || msg.audio ? "un audio" : "un mensaje";
      const lines = tasks.map((t) => `• ${t.title}${t.ambito === "Personal" ? " (Personal)" : ""}`);
      await alertAdmin(
        truncate(
          `${senderName(msg)} mandó ${kind}: ${tasks.length === 1 ? "1 tarea nueva" : `${tasks.length} tareas nuevas`} en la planilla.\n` +
            `${lines.join("\n")}\n\nRevisala para completar la prioridad:\n${SHEET_URL}`,
          3800
        )
      );
    }
  }
}

// ---------- "Hecho": buttons, "listo", and /pendientes ----------

async function sendPendingList(chatId, intro) {
  const list = await sheets.listPending();
  if (!list.items || list.items.length === 0) {
    await bot.sendMessage(chatId, "No hay nada pendiente por ahora. ¡Todo al día!");
    return;
  }
  const text = intro ? `${intro}\n\n${list.texto}` : list.texto;
  await bot.sendMessage(chatId, text, { reply_markup: buildKeyboard(list.items) });
}

const LISTO_RE =
  /^\s*(?:listo|lista|hecho|hecha|ya\s+est[aá]|terminad[oa])\s*(?:(?:la|el|n[°º.]?|#)?\s*(\d{1,2}))?\s*[.!]*\s*$/i;

async function handleListo(msg, n) {
  const chatId = msg.chat.id;
  const r = await sheets.markByNumber(n);

  switch (r.estado) {
    case "marcada":
      await bot.sendMessage(chatId, `Listo ✓ ${r.tarea}`);
      break;
    case "ya_estaba":
      await bot.sendMessage(chatId, "Esa ya estaba marcada como lista.");
      break;
    case "todo_listo":
      await bot.sendMessage(chatId, "Ya está todo marcado. ¡Muy bien!");
      break;
    case "fuera_de_rango":
      await bot.sendMessage(chatId, `No encuentro el número ${n}. Escribí /pendientes para ver la lista.`);
      break;
    case "no_existe":
      await bot.sendMessage(chatId, "No encuentro esa tarea en la planilla.");
      break;
    case "ambigua":
      await bot.sendMessage(chatId, "¿Cuál es la que ya está lista? Tocá su botón.", {
        reply_markup: buildKeyboard(r.items),
      });
      break;
    case "sin_lista":
    default:
      await bot.sendMessage(chatId, "No tengo una lista abierta. Escribí /pendientes para ver lo que queda.");
  }
}

// Replace the buttons of a message: keep link buttons, drop the action ones, show the tapped one as done.
async function markTapped(q, label) {
  if (!q.message || !q.message.reply_markup) return;
  const keep = [];
  for (const row of q.message.reply_markup.inline_keyboard) {
    const urls = row.filter((btn) => btn.url);
    if (urls.length) keep.push(urls);
  }
  const keyboard = [[{ text: `✔ ${label}`, callback_data: "noop" }], ...keep];
  try {
    await bot.editMessageReplyMarkup(
      { inline_keyboard: keyboard },
      { chat_id: q.message.chat.id, message_id: q.message.message_id }
    );
  } catch (err) {
    console.warn("Could not edit keyboard:", err.message);
  }
}

function tappedLabel(q, data) {
  const rows = (q.message && q.message.reply_markup && q.message.reply_markup.inline_keyboard) || [];
  for (const row of rows) {
    for (const btn of row) if (btn.callback_data === data) return btn.text.replace(/^✅\s*/, "");
  }
  return "Listo";
}

// Only one "Listo, enviar" at a time: a double tap must not send everything twice.
let planInFlight = false;

async function handlePlanSend(q, data) {
  if (planInFlight) {
    await bot.answerCallbackQuery(q.id, { text: "Ya lo estoy enviando…" });
    return;
  }
  planInFlight = true;
  try {
    await bot.answerCallbackQuery(q.id, { text: "Enviando…" });
    const r = await sheets.sendPlan();
    await markTapped(q, "Enviado");
    const chatId = q.message ? q.message.chat.id : q.from.id;
    if (r.estado === "nada_nuevo") {
      await bot.sendMessage(chatId, "No hay nada nuevo para mandarle a Mati. Los avisos al equipo que faltaban te llegaron arriba.");
    } else {
      const avisos = (r.avisos || []).map((a) => `${a.nombre} (${a.n})`);
      const partes = ["Listo ✓ Le mandé el plan a Mati."];
      if (avisos.length) partes.push(`Avisos para el equipo: ${avisos.join(", ")}.`);
      else partes.push("No había avisos pendientes para el equipo.");
      if (r.loTuyo) partes.push(`Y arriba tenés "Lo tuyo".`);
      await bot.sendMessage(chatId, partes.join(" "));
    }
  } catch (err) {
    console.error("Error sending the plan:", err);
    try {
      await bot.sendMessage(
        q.message ? q.message.chat.id : q.from.id,
        `No pude enviar el plan: ${truncate(err.message, 300)}\nProbá de nuevo con el botón.`
      );
    } catch (_) {
      /* ignore */
    }
  } finally {
    planInFlight = false;
  }
}

async function handleNotified(q, data) {
  await bot.answerCallbackQuery(q.id, { text: "Anotando…" });
  try {
    const r = await sheets.markNotified(data.slice("av:".length));
    await markTapped(q, "Avisado");
    if (r.estado === "sin_datos") {
      await bot.sendMessage(q.message.chat.id, "No encontré los datos de ese aviso. Tildá Avisado a mano en la planilla.");
    }
  } catch (err) {
    console.error("Error marking notified:", err);
    try {
      await bot.sendMessage(
        q.message ? q.message.chat.id : q.from.id,
        `No pude tildar Avisado: ${truncate(err.message, 200)}. Probá de nuevo o tildalo en la planilla.`
      );
    } catch (_) {
      /* ignore */
    }
  }
}

async function onCallbackQuery(q) {
  try {
    if (!isAuthorized(q.from.id)) {
      await bot.answerCallbackQuery(q.id);
      return;
    }

    const data = q.data || "";

    // Buttons of the daily routine: only the assistant uses them.
    if (data === "plan:send" || data === "plan:wait" || data.startsWith("av:")) {
      if (!isAdminId(q.from.id)) {
        await bot.answerCallbackQuery(q.id);
        return;
      }
      if (data === "plan:send") return await handlePlanSend(q, data);
      if (data === "plan:wait") {
        await bot.answerCallbackQuery(q.id, { text: "Dale, avisame cuando esté" });
        await markTapped(q, "Todavía no");
        return;
      }
      return await handleNotified(q, data);
    }

    if (!data.startsWith("done:")) {
      // "noop" (an already-ticked button) or anything unknown
      await bot.answerCallbackQuery(q.id);
      return;
    }

    const r = await sheets.markDone(data.slice("done:".length));

    // Turn the tapped button into "✔ ..." and keep the rest as is.
    let anyLeft = true;
    if (q.message && q.message.reply_markup) {
      const keyboard = q.message.reply_markup.inline_keyboard.map((row) =>
        row.map((btn) =>
          btn.callback_data === data
            ? { text: `✔ ${btn.text.replace(/^✅\s*/, "")}`, callback_data: "noop" }
            : btn
        )
      );
      anyLeft = keyboard.some((row) => row.some((btn) => btn.callback_data && btn.callback_data.startsWith("done:")));
      try {
        await bot.editMessageReplyMarkup(
          { inline_keyboard: keyboard },
          { chat_id: q.message.chat.id, message_id: q.message.message_id }
        );
      } catch (err) {
        console.warn("Could not edit keyboard:", err.message);
      }
    }

    const toast = r.estado === "ya_estaba" ? "Ya estaba lista ✓" : anyLeft ? "Listo ✓" : "¡Eso era todo por ahora! ✓";
    await bot.answerCallbackQuery(q.id, { text: toast });
  } catch (err) {
    console.error("Error handling button:", err);
    try {
      await bot.answerCallbackQuery(q.id, { text: "No pude marcarla. Probá de nuevo." });
    } catch (_) {
      /* ignore */
    }
    await alertAdmin(`Falló un botón (${q.from.first_name || q.from.id}): ${err.message}`);
  }
}

bot.on("callback_query", onCallbackQuery);

// ---------- Incoming messages ----------

bot.on("message", async (msg) => {
  try {
    // --- Setup mode: no allowed users configured yet ---
    if (ALLOWED_USER_IDS.size === 0) {
      await bot.sendMessage(
        msg.chat.id,
        `Your Telegram user ID is: ${msg.from.id}\n\n` +
          "Add this (and anyone else who should be able to use the bot, comma-separated) as " +
          "TELEGRAM_ALLOWED_USER_IDS in the bot's environment variables and restart it."
      );
      return;
    }

    // --- Ignore anyone who isn't allowed ---
    if (!isAuthorized(msg.from.id)) {
      console.warn(`Ignored message from unauthorized user: ${msg.from.id} (${msg.from.username || "no username"})`);
      return;
    }

    // --- Commands ---
    if (msg.text && msg.text.startsWith("/")) {
      const cmd = msg.text.split(/[\s@]/)[0].toLowerCase();
      if (cmd === "/start" || cmd === "/help") {
        await bot.sendMessage(
          msg.chat.id,
          "Mandame un audio con lo que tengas en la cabeza y yo lo anoto. " +
            "Con /pendientes ves lo que queda, y con \"listo\" marcás lo que ya hiciste."
        );
      } else if (cmd === "/probaraviso") {
        // Only for the assistant: checks that alerts reach her.
        if (isAdminId(msg.from.id)) {
          await alertAdmin("Aviso de prueba: si ves este mensaje, los avisos del bot te llegan bien.");
          await bot.sendMessage(msg.chat.id, "Listo, te mandé un aviso de prueba.");
        }
      } else if (cmd === "/pendientes") {
        await sendPendingList(msg.chat.id, "Esto es lo que queda pendiente:");
      }
      return;
    }

    // --- Voice notes and audio files ---
    const audio = msg.voice || msg.audio;
    if (audio) {
      await bot.sendChatAction(msg.chat.id, "typing");

      const glossaryPromise = getGlossary(); // loads in parallel with the download
      const response = await withRetry(async () => {
        const fileLink = await bot.getFileLink(audio.file_id);
        return axios.get(fileLink, { responseType: "arraybuffer", timeout: 30000 });
      });
      const ext = extFromMime(audio.mime_type);
      const tmpPath = path.join(os.tmpdir(), `braindump-${crypto.randomUUID()}.${ext}`);
      fs.writeFileSync(tmpPath, Buffer.from(response.data));

      let transcript;
      try {
        transcript = await transcribeAudio(tmpPath, { prompt: whisperPrompt(await glossaryPromise) });
      } finally {
        fs.unlink(tmpPath, () => {});
      }

      await processBrainDump(msg, transcript);
      return;
    }

    // --- Text: "listo", "listo 2", or a plain-text brain dump ---
    if (msg.text && msg.text.trim().length > 0) {
      const listo = LISTO_RE.exec(msg.text);
      if (listo) {
        await handleListo(msg, listo[1] ? Number(listo[1]) : null);
        return;
      }
      await bot.sendChatAction(msg.chat.id, "typing");
      await processBrainDump(msg, msg.text.trim());
      return;
    }

    await bot.sendMessage(msg.chat.id, "Mandame un audio (o escribime) y lo anoto.");
  } catch (err) {
    console.error("Error handling Telegram message:", err);
    try {
      if (isAdminId(msg.from.id)) {
        await bot.sendMessage(msg.chat.id, `Algo falló: ${truncate(err.message, 300)}`);
      } else {
        await bot.sendMessage(
          msg.chat.id,
          `No pude procesar ese mensaje, pero ya le avisé a ${ASSISTANT_NAME}. No hace falta que lo repitas.`
        );
        // The audio did arrive, even if we couldn't process it: keep the 8:15 check quiet.
        sheets.audioReceived([], { silent: true }).catch(() => {});
        await alertAdmin(`Falló un mensaje de ${senderName(msg)}: ${truncate(err.message, 500)}`, msg);
      }
    } catch (_) {
      /* ignore secondary failure */
    }
  }
});

// ---------- Web server (Telegram webhook) ----------

const app = express();
app.use(express.json());
app.get("/health", (req, res) => res.status(200).send("ok"));

// Telegram re-sends an update if our server is slow to answer (e.g. while the
// free instance is waking up). Remember recent update IDs so a retry can't
// create the same tasks twice.
const seenUpdates = new Set();
function alreadySeen(updateId) {
  if (updateId === undefined || updateId === null) return false;
  if (seenUpdates.has(updateId)) return true;
  seenUpdates.add(updateId);
  if (seenUpdates.size > 500) {
    seenUpdates.delete(seenUpdates.values().next().value);
  }
  return false;
}

// The bot token doubles as a secret path segment, so only Telegram can hit this route.
const WEBHOOK_PATH = `/webhook/${TELEGRAM_BOT_TOKEN}`;
app.post(WEBHOOK_PATH, (req, res) => {
  try {
    if (!alreadySeen(req.body && req.body.update_id)) {
      bot.processUpdate(req.body);
    }
  } catch (err) {
    console.error("Error processing Telegram update:", err);
  }
  res.sendStatus(200);
});

const server = app.listen(PORT, async () => {
  console.log(`Server listening on port ${PORT}`);

  // Render sets this automatically. If it's missing (e.g. running locally), skip registration.
  const publicUrl = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL;
  if (!publicUrl) {
    console.warn("No RENDER_EXTERNAL_URL or PUBLIC_URL set — skipping Telegram webhook registration.");
    return;
  }

  try {
    await bot.setWebHook(`${publicUrl}${WEBHOOK_PATH}`);
    console.log(`Telegram webhook registered at ${publicUrl}/webhook/<token>`);
  } catch (err) {
    console.error("Failed to register Telegram webhook:", err);
  }
});

module.exports = { app, server, LISTO_RE, withRetry };
