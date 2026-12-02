/**
 * Script de la planilla "Tareas de Mati".
 *
 * Se pega en Extensiones > Apps Script (ver README). Vive dentro de Google:
 * es gratis, no necesita tarjeta ni cuenta de Google Cloud.
 *
 * Hace tres cosas:
 *  1. Recibe pedidos del bot (agregar tareas, marcar como hecha, listar pendientes).
 *  2. Todos los días hábiles a la mañana arma el resumen y se lo manda a Mati por Telegram.
 *  3. Despierta al bot de Render justo antes, para que los botones respondan rápido.
 */

// ===================== CONFIGURACIÓN (lo único que hay que completar) =====================
var CONFIG = {
  // Clave compartida con el bot: tiene que ser IGUAL a APPS_SCRIPT_SECRET en Render.
  SECRET: "CAMBIAR_POR_UNA_CLAVE_PROPIA",
  // Token del bot de Telegram (el mismo que usa Render, de @BotFather).
  TELEGRAM_TOKEN: "PEGAR_EL_TOKEN_DEL_BOT",
  CHAT_ID_PRESIDENTE: "1800917918",
  CHAT_ID_ASISTENTE: "1507920694",
  NOMBRE_PRESIDENTE: "Mati",
  NOMBRE_ASISTENTE: "Victoria",
  RENDER_URL: "https://telegram-brain-dump-bot.onrender.com",
  HOJA: "Tareas",
  HOJA_GLOSARIO: "Glosario", // pestaña con nombres propios (clientes, ejecutivos, proveedores...)
  MAX_ITEMS: 6, // máximo de tareas en el resumen
  HORA_AVISO: 9, // el aviso sale entre las 9:00 y las 9:30 (Google no es exacto al minuto)
  MINUTO_AVISO: 15
};

// Nombres de las columnas (fila 1). Se buscan por nombre, así que el orden no importa.
var COLUMNAS = {
  FECHA_CARGA: "Fecha de carga",
  TAREA: "Tarea",
  AMBITO: "Ámbito",
  PRIORIDAD: "Prioridad",
  FECHA_LIMITE: "Fecha límite",
  HECHO: "Hecho",
  TRANSCRIPCION: "Transcripción original",
  ID: "ID"
};

// ===================== PEDIDOS DEL BOT =====================

function doGet() {
  return ContentService.createTextOutput("Tareas de Mati: el script está funcionando.");
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.secret !== CONFIG.SECRET) {
      return json_({ ok: false, error: "No autorizado" });
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      switch (data.action) {
        case "append":
          return json_(accionAgregar_(data));
        case "mark_done":
          return json_(accionMarcarId_(data));
        case "mark_by_number":
          return json_(accionMarcarNumero_(data));
        case "list":
          return json_(accionListar_());
        case "glossary":
          return json_(accionGlosario_());
        default:
          return json_({ ok: false, error: "Acción desconocida: " + data.action });
      }
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Agregar tareas ----------

function accionAgregar_(data) {
  var sh = hoja_();
  var c = columnas_(sh);
  var tz = zona_();
  var tareas = data.tasks || [];
  var ahora = new Date();
  var fila = proximaFila_(sh, c);
  var ids = [];

  tareas.forEach(function (t) {
    var tarea = String(t.tarea || "").trim();
    if (!tarea) return;

    var id = nuevoId_();
    var valores = [];
    for (var i = 0; i < c.ancho; i++) valores.push("");

    valores[c.FECHA_CARGA] = ahora;
    valores[c.TAREA] = tarea;
    valores[c.AMBITO] = t.ambito === "Personal" ? "Personal" : "Miluma";
    // Prioridad: la completa Victoria, queda vacía.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(t.fecha_limite || ""))) {
      valores[c.FECHA_LIMITE] = Utilities.parseDate(t.fecha_limite, tz, "yyyy-MM-dd");
    }
    valores[c.HECHO] = false;
    valores[c.TRANSCRIPCION] = String(data.transcripcion || "").slice(0, 45000);
    valores[c.ID] = id;

    if (fila > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 200);
    prepararFila_(sh, c, fila);
    sh.getRange(fila, 1, 1, c.ancho).setValues([valores]);
    ids.push(id);
    fila++;
  });

  return { ok: true, ids: ids };
}

// Si la fila cae más allá del formato original, copia validaciones y formato de la fila de arriba.
function prepararFila_(sh, c, fila) {
  if (fila <= 2) return;
  try {
    var origen = sh.getRange(fila - 1, 1, 1, c.ancho);
    var destino = sh.getRange(fila, 1, 1, c.ancho);
    origen.copyTo(destino, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
    origen.copyTo(destino, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  } catch (err) {
    // No es crítico: la tarea se guarda igual.
  }
}

// ---------- Marcar como hecha ----------

function accionMarcarId_(data) {
  var sh = hoja_();
  var c = columnas_(sh);
  var t = buscarPorId_(leerTareas_(sh, c), data.id);
  if (!t) return { ok: false, error: "No encontré esa tarea (¿se borró de la planilla?)" };
  if (t.hecho) return { ok: true, estado: "ya_estaba", tarea: t.tarea };
  marcar_(sh, c, t.fila);
  return { ok: true, estado: "marcada", tarea: t.tarea };
}

// "listo 2" (n = 2) o "listo" a secas (n = null), según la última lista enviada.
function accionMarcarNumero_(data) {
  var raw = PropertiesService.getScriptProperties().getProperty("ULTIMA_LISTA");
  var lista = raw ? JSON.parse(raw) : [];
  if (!lista.length) return { ok: true, estado: "sin_lista" };

  var sh = hoja_();
  var c = columnas_(sh);
  var tareas = leerTareas_(sh, c);

  if (data.n) {
    var n = Number(data.n);
    var item = null;
    lista.forEach(function (i) { if (i.n === n) item = i; });
    if (!item) return { ok: true, estado: "fuera_de_rango", max: lista.length };
    var t = buscarPorId_(tareas, item.id);
    if (!t) return { ok: true, estado: "no_existe" };
    if (t.hecho) return { ok: true, estado: "ya_estaba", tarea: t.tarea };
    marcar_(sh, c, t.fila);
    return { ok: true, estado: "marcada", tarea: t.tarea };
  }

  // Sin número: si queda una sola pendiente de la lista, esa; si no, se le pregunta cuál.
  var pendientes = [];
  lista.forEach(function (i) {
    var t = buscarPorId_(tareas, i.id);
    if (t && !t.hecho) pendientes.push({ id: i.id, n: i.n, tarea: t.tarea, fila: t.fila });
  });
  if (pendientes.length === 0) return { ok: true, estado: "todo_listo" };
  if (pendientes.length === 1) {
    marcar_(sh, c, pendientes[0].fila);
    return { ok: true, estado: "marcada", tarea: pendientes[0].tarea };
  }
  return {
    ok: true,
    estado: "ambigua",
    items: pendientes.map(function (p) { return { id: p.id, n: p.n, tarea: p.tarea }; })
  };
}

function marcar_(sh, c, fila) {
  var celda = sh.getRange(fila, c.HECHO + 1);
  celda.insertCheckboxes();
  celda.setValue(true);
}

// ---------- Glosario (nombres propios para el bot) ----------

// Devuelve las filas de la pestaña "Glosario" (columnas A a E). Si la pestaña no existe, devuelve una lista vacía.
function accionGlosario_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_GLOSARIO);
  if (!sh) return { ok: true, items: [] };
  var ultima = sh.getLastRow();
  if (ultima < 2) return { ok: true, items: [] };
  var filas = sh.getRange(2, 1, ultima - 1, 5).getValues();
  var items = [];
  filas.forEach(function (f) {
    var termino = String(f[0] || "").trim();
    if (!termino) return;
    items.push({
      termino: termino,
      tipo: String(f[1] || "").trim(),
      variantes: String(f[2] || "").trim(),
      ambito: String(f[3] || "").trim(),
      notas: String(f[4] || "").trim()
    });
  });
  return { ok: true, items: items.slice(0, 400) };
}

// ---------- Listar pendientes (para /pendientes) ----------

function accionListar_() {
  var lista = prepararLista_("bajo_demanda");
  return {
    ok: true,
    texto: lista.texto,
    items: lista.items.map(function (i) { return { id: i.id, n: i.n, tarea: i.tarea }; })
  };
}

// ===================== RESUMEN DIARIO =====================

// La corre Google todos los días (ver instalarAvisoDiario). Solo manda de lunes a viernes.
function enviarResumenDiario() {
  ejecutarResumen_(false);
}

// Para probar: manda el resumen ahora mismo, sea el día que sea.
function probarResumen() {
  ejecutarResumen_(true);
}

function ejecutarResumen_(forzar) {
  try {
    var dia = Number(Utilities.formatDate(new Date(), zona_(), "u")); // 1 = lunes ... 7 = domingo
    if (!forzar && dia >= 6) return;

    despertarRender_();

    var lock = LockService.getScriptLock();
    lock.waitLock(25000);
    var lista;
    try {
      lista = prepararLista_("diario");
    } finally {
      lock.releaseLock();
    }

    var teclado = lista.items.length
      ? { inline_keyboard: lista.items.map(function (i) {
          return [{ text: "✅ " + i.n + " · " + corto_(i.tarea, 32), callback_data: "done:" + i.id }];
        }) }
      : null;
    enviarTelegram_(CONFIG.CHAT_ID_PRESIDENTE, lista.texto, teclado);
  } catch (err) {
    try {
      enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, "El resumen diario de " + CONFIG.NOMBRE_PRESIDENTE + " falló: " + err, null);
    } catch (e2) {}
    throw err;
  }
}

// Activa el aviso diario. Se corre UNA vez a mano (ver README); se puede volver a correr sin problema.
function instalarAvisoDiario() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "enviarResumenDiario") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("enviarResumenDiario")
    .timeBased()
    .everyDays(1)
    .atHour(CONFIG.HORA_AVISO)
    .nearMinute(CONFIG.MINUTO_AVISO)
    .inTimezone(zona_())
    .create();
}

// Elige las tareas, arma el texto y guarda la lista para que "listo 2" sepa a qué se refiere.
function prepararLista_(modo) {
  var sh = hoja_();
  var c = columnas_(sh);
  asegurarIds_(sh, c);
  var tareas = leerTareas_(sh, c);
  var hoy = Utilities.formatDate(new Date(), zona_(), "yyyy-MM-dd");
  var sel = seleccionar_(tareas, hoy);
  var texto = armarTexto_(sel, modo);

  PropertiesService.getScriptProperties().setProperty(
    "ULTIMA_LISTA",
    JSON.stringify(sel.items.map(function (i) { return { n: i.n, id: i.id }; }))
  );
  return { texto: texto, items: sel.items };
}

var RANGO_PRIORIDAD = { alta: 0, media: 1, baja: 2 };

function rango_(prioridad) {
  var k = String(prioridad || "").toLowerCase().trim();
  return RANGO_PRIORIDAD.hasOwnProperty(k) ? RANGO_PRIORIDAD[k] : 3;
}

// Orden: primero las de hoy, después las que quedaron de antes, y para completar
// las que no tienen fecha. Dentro de cada grupo: prioridad Alta primero, luego la más antigua.
function seleccionar_(tareas, hoy) {
  var deHoy = [], vencidas = [], sinFecha = [];
  tareas.forEach(function (t) {
    if (t.hecho) return;
    if (!t.limite) { t.grupo = "sin"; sinFecha.push(t); }
    else if (t.limite === hoy) { t.grupo = "hoy"; deHoy.push(t); }
    else if (t.limite < hoy) { t.grupo = "venc"; vencidas.push(t); }
    // Con fecha futura: todavía no toca, no se muestra.
  });

  var porFechaYPrioridad = function (a, b) {
    return (rango_(a.prioridad) - rango_(b.prioridad)) ||
      (a.limite < b.limite ? -1 : a.limite > b.limite ? 1 : 0) ||
      (a.carga - b.carga);
  };
  var porPrioridad = function (a, b) {
    return (rango_(a.prioridad) - rango_(b.prioridad)) || (a.carga - b.carga);
  };
  deHoy.sort(porFechaYPrioridad);
  vencidas.sort(porFechaYPrioridad);
  sinFecha.sort(porPrioridad);

  var todas = deHoy.concat(vencidas, sinFecha);
  var items = todas.slice(0, CONFIG.MAX_ITEMS);
  items.forEach(function (t, idx) { t.n = idx + 1; });
  return { items: items, extra: todas.length - items.length };
}

function armarTexto_(sel, modo) {
  var lineas = [];

  if (modo === "diario") {
    lineas.push("Buen día, " + CONFIG.NOMBRE_PRESIDENTE + " ☀️");
    if (!sel.items.length) {
      lineas.push("No hay nada pendiente para hoy. ¡Que sea un lindo día!");
      return lineas.join("\n");
    }
    lineas.push("Esto es lo que tenemos para hoy:");
  } else {
    lineas.push("Esto es lo que queda pendiente:");
  }
  lineas.push("");

  var titulos = { hoy: "Para hoy:", venc: "Quedaron de antes:", sin: "Para ir resolviendo:" };
  var actual = "";
  sel.items.forEach(function (t) {
    if (t.grupo !== actual) {
      if (actual) lineas.push("");
      lineas.push(titulos[t.grupo]);
      actual = t.grupo;
    }
    lineas.push(t.n + ". " + t.tarea);
  });

  if (sel.extra > 0) {
    lineas.push("");
    lineas.push("Hay " + sel.extra + " más anotada" + (sel.extra === 1 ? "" : "s") +
      "; las vamos viendo con " + CONFIG.NOMBRE_ASISTENTE + ".");
  }
  lineas.push("");
  lineas.push("Cuando una esté lista, tocá su botón (o escribí \"listo 2\").");
  return lineas.join("\n");
}

function despertarRender_() {
  try {
    UrlFetchApp.fetch(CONFIG.RENDER_URL + "/health", { muteHttpExceptions: true });
  } catch (err) {
    // Si no responde, igual mandamos el resumen: lo que importa es que llegue.
  }
}

function enviarTelegram_(chatId, texto, teclado) {
  var cuerpo = { chat_id: chatId, text: texto };
  if (teclado) cuerpo.reply_markup = teclado;
  var resp = UrlFetchApp.fetch("https://api.telegram.org/bot" + CONFIG.TELEGRAM_TOKEN + "/sendMessage", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(cuerpo),
    muteHttpExceptions: true
  });
  var res = JSON.parse(resp.getContentText());
  if (!res.ok) throw new Error("Telegram respondió: " + res.description);
}

// ===================== UTILIDADES DE LA PLANILLA =====================

function hoja_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA);
  if (!sh) throw new Error("No encuentro la pestaña '" + CONFIG.HOJA + "'");
  return sh;
}

function zona_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
}

// Busca cada columna por el nombre de su encabezado (fila 1).
function columnas_(sh) {
  var encabezados = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
    .map(function (h) { return String(h).trim(); });
  var mapa = {};
  Object.keys(COLUMNAS).forEach(function (k) {
    var idx = encabezados.indexOf(COLUMNAS[k]);
    if (idx === -1) throw new Error("Falta la columna '" + COLUMNAS[k] + "' en la fila 1");
    mapa[k] = idx;
  });
  mapa.ancho = encabezados.length;
  return mapa;
}

// Última fila con una tarea escrita. (No se puede usar getLastRow(): las casillas
// de "Hecho" ocupan toda la columna y harían creer que la planilla está llena.)
function proximaFila_(sh, c) {
  var col = sh.getRange(1, c.TAREA + 1, sh.getMaxRows(), 1).getValues();
  for (var i = col.length - 1; i >= 1; i--) {
    if (String(col[i][0]).trim() !== "") return i + 2;
  }
  return 2;
}

function leerTareas_(sh, c) {
  var ultima = proximaFila_(sh, c) - 1;
  if (ultima < 2) return [];
  var tz = zona_();
  var valores = sh.getRange(2, 1, ultima - 1, c.ancho).getValues();
  var salida = [];
  valores.forEach(function (r, i) {
    var tarea = String(r[c.TAREA] || "").trim();
    if (!tarea) return;
    var carga = r[c.FECHA_CARGA];
    salida.push({
      fila: i + 2,
      id: String(r[c.ID] || "").trim(),
      tarea: tarea,
      prioridad: String(r[c.PRIORIDAD] || ""),
      limite: aIso_(r[c.FECHA_LIMITE], tz),
      hecho: r[c.HECHO] === true,
      carga: esFecha_(carga) ? carga.getTime() : 0
    });
  });
  return salida;
}

// Acepta fechas reales y también texto tipo 25/12/2026 (por si alguien la escribe a mano).
function aIso_(valor, tz) {
  if (esFecha_(valor)) {
    return Utilities.formatDate(valor, tz, "yyyy-MM-dd");
  }
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(valor || "").trim());
  if (m) return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
  return "";
}

function esFecha_(v) {
  return Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime());
}

function buscarPorId_(tareas, id) {
  for (var i = 0; i < tareas.length; i++) {
    if (tareas[i].id && tareas[i].id === String(id)) return tareas[i];
  }
  return null;
}

// Las tareas que Victoria agregue a mano no tienen ID: se les asigna uno para que los botones funcionen.
function asegurarIds_(sh, c) {
  leerTareas_(sh, c).forEach(function (t) {
    if (!t.id) sh.getRange(t.fila, c.ID + 1).setValue(nuevoId_());
  });
}

function nuevoId_() {
  return Utilities.getUuid().replace(/-/g, "").slice(0, 8);
}

function corto_(texto, max) {
  texto = String(texto || "");
  return texto.length > max ? texto.slice(0, max - 1) + "…" : texto;
}
