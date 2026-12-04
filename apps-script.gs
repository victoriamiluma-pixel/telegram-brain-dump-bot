/**
 * Script de la planilla "Tareas de Mati".
 *
 * Se pega en Extensiones > Apps Script (ver la guía). Vive dentro de Google:
 * es gratis, no necesita tarjeta ni cuenta de Google Cloud.
 *
 * Hace cuatro cosas:
 *  1. Recibe pedidos del bot (agregar tareas, marcar como hecha, listar pendientes, glosario).
 *  2. Corre la rutina diaria con un reloj que se despierta cada 5 minutos:
 *       21:30 (dom a jue)  checklist "Mañana tené listo:" para Mati
 *       07:40              "Buen día! ¿Qué tenés en la cabeza hoy?" a Mati
 *       08:15              aviso a Vicky si Mati todavía no mandó audio
 *       09:30              pregunta a Vicky si manda el plan sin su OK
 *  3. Cuando Vicky toca "Listo, enviar": plan del día a Mati, un aviso por persona del
 *     equipo (con enlace de WhatsApp) y "Lo tuyo" para Vicky.
 *  4. Despierta al bot de Render cuando hace falta, para que los botones respondan rápido.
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
  NOMBRE_ASISTENTE: "Vicky",
  RENDER_URL: "https://telegram-brain-dump-bot.onrender.com",

  // --- Lo de abajo no hace falta tocarlo ---
  HOJA: "Tareas",
  HOJA_GLOSARIO: "Glosario",
  HOJA_EQUIPO: "Equipo",
  HOJA_FERIADOS: "Feriados",
  HOJA_CHECKLIST: "Checklist fijo",
  MAX_PLAN: 5, // tareas destacadas en el plan de Mati
  MAX_RAUL: 8, // temas de Raúl en el plan
  MAX_LISTA: 8, // tareas en /pendientes
  HORA_CHECKLIST: "21:30",
  HORA_BUEN_DIA: "07:40",
  HORA_CONTROL: "08:15",
  HORA_RECORDATORIO: "09:30",
  VENTANA_MIN: 25 // si el reloj se atrasa, todavía manda hasta 25 minutos tarde
};

// Nombres de las columnas (fila 1). Se buscan por nombre, así que el orden no importa.
var COLUMNAS = {
  AREA: "Área",
  VER_CON: "Ver con",
  FECHA_CARGA: "Fecha de carga",
  TAREA: "Tarea",
  AMBITO: "Ámbito",
  PRIORIDAD: "Prioridad",
  FECHA_LIMITE: "Fecha límite",
  HECHO: "Hecho",
  TRANSCRIPCION: "Transcripción original",
  ID: "ID",
  TIPO: "Tipo",
  AVISADO: "Avisado"
};

var FERIADOS_CACHE_ = null;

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
      FERIADOS_CACHE_ = null;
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
        case "audio_recibido":
          return json_(accionAudioRecibido_(data));
        case "enviar_plan":
          return json_(accionEnviarPlan_());
        case "marcar_avisado":
          return json_(accionMarcarAvisado_(data));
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
    valores[c.AREA] = String(t.area || "");
    valores[c.VER_CON] = String(t.ver_con || "");
    valores[c.TIPO] = t.tipo === "Checklist" ? "Checklist" : "Tarea";
    // Prioridad: la completa Vicky, queda vacía.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(t.fecha_limite || ""))) {
      valores[c.FECHA_LIMITE] = Utilities.parseDate(t.fecha_limite, tz, "yyyy-MM-dd");
    }
    valores[c.HECHO] = false;
    valores[c.AVISADO] = false;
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

function marcarAvisado_(sh, c, fila) {
  var celda = sh.getRange(fila, c.AVISADO + 1);
  celda.insertCheckboxes();
  celda.setValue(true);
}

// ---------- Glosario y equipo (para que el bot escriba bien los nombres) ----------

function accionGlosario_() {
  var items = [];
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_GLOSARIO);
  if (sh && sh.getLastRow() >= 2) {
    var filas = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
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
  }
  var equipo = leerEquipo_().map(function (p) { return { nombre: p.nombre, alias: p.alias }; });
  return { ok: true, items: items.slice(0, 400), equipo: equipo };
}

// ---------- /pendientes (lo mismo que el plan: hoy y sin fecha, sin vencidas) ----------

function accionListar_() {
  var sh = hoja_();
  var c = columnas_(sh);
  asegurarIds_(sh, c);
  var hoy = ahora_().fecha;
  var sel = seleccionarPool_(leerTareas_(sh, c), hoy);
  var items = sel.pool.slice(0, CONFIG.MAX_LISTA);
  items.forEach(function (t, i) { t.n = i + 1; });
  guardarUltimaLista_(items);

  var lineas = ["Esto es lo que queda pendiente:", ""];
  items.forEach(function (t) { lineas.push(t.n + ". " + t.tarea + conQuien_(t)); });
  var extra = sel.pool.length - items.length;
  if (extra > 0) {
    lineas.push("");
    lineas.push("Y " + extra + " más anotada" + (extra === 1 ? "" : "s") + "; las vemos con " + CONFIG.NOMBRE_ASISTENTE + ".");
  }
  return {
    ok: true,
    texto: lineas.join("\n"),
    items: items.map(function (i) { return { id: i.id, n: i.n, tarea: i.tarea }; })
  };
}

function guardarUltimaLista_(items) {
  PropertiesService.getScriptProperties().setProperty(
    "ULTIMA_LISTA",
    JSON.stringify(items.map(function (i) { return { n: i.n, id: i.id }; }))
  );
}

// ===================== RUTINA DIARIA =====================

// Se corre UNA vez a mano (ver la guía). Se puede volver a correr sin problema.
function instalarRutina() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === "reloj" || f === "enviarResumenDiario") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("reloj").timeBased().everyMinutes(5).create();
}

// Lo corre Google cada 5 minutos. Decide si toca mandar algo y lo manda una sola vez por día.
function reloj() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    FERIADOS_CACHE_ = null;
    ejecutarReloj_();
  } finally {
    lock.releaseLock();
  }
}

function ejecutarReloj_() {
  var t = ahora_();
  var props = PropertiesService.getScriptProperties();
  var habilHoy = esHabil_(t.fecha);

  // Mantener despierto al bot de Render mientras Mati y Vicky lo usan (7:35 a 9:45).
  if (habilHoy && t.min >= 455 && t.min <= 585) despertarRender_();

  var manana = sumarDias_(t.fecha, 1);
  var trabajos = [
    { clave: "checklist", hora: CONFIG.HORA_CHECKLIST, toca: esHabil_(manana), accion: function () { enviarChecklist_(manana); } },
    { clave: "buendia", hora: CONFIG.HORA_BUEN_DIA, toca: habilHoy, accion: enviarBuenDia_ },
    { clave: "control", hora: CONFIG.HORA_CONTROL, toca: habilHoy && !props.getProperty("AUDIO_" + t.fecha) && !props.getProperty("PLAN_" + t.fecha), accion: enviarControl_ },
    { clave: "recordatorio", hora: CONFIG.HORA_RECORDATORIO, toca: habilHoy && !props.getProperty("PLAN_" + t.fecha), accion: enviarRecordatorio_ }
  ];

  trabajos.forEach(function (j) {
    var desde = hm_(j.hora);
    if (t.min < desde || t.min >= desde + CONFIG.VENTANA_MIN) return;
    var flag = "DONE_" + j.clave + "_" + t.fecha;
    if (props.getProperty(flag)) return;
    props.setProperty(flag, t.hora);
    if (!j.toca) return;
    try {
      j.accion();
    } catch (err) {
      props.deleteProperty(flag); // se reintenta en el próximo ciclo (hasta que cierre la ventana)
      var alerta = "ALERTA_" + j.clave + "_" + t.fecha;
      if (!props.getProperty(alerta)) {
        props.setProperty(alerta, "1");
        try {
          enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, "No pude mandar el aviso de las " + j.hora + " (" + j.clave + "): " + err + ". Lo sigo intentando unos minutos.", null);
        } catch (e2) {}
      }
    }
  });

  limpiarProps_(t.fecha);
}

// ---------- Cada mensaje de la rutina ----------

function enviarBuenDia_() {
  enviarTelegram_(CONFIG.CHAT_ID_PRESIDENTE, "Buen día! ¿Qué tenés en la cabeza hoy? Mandame un audio", null);
}

function enviarChecklist_(manana) {
  var sh = hoja_();
  var c = columnas_(sh);
  var items = [];
  var vistos = {};
  function sumar(texto) {
    var k = norm_(texto);
    if (!k || vistos[k]) return;
    vistos[k] = true;
    items.push(texto);
  }
  leerTareas_(sh, c).forEach(function (t) {
    if (t.tipo === "Checklist" && !t.hecho && t.limite === manana) sumar(t.tarea);
  });
  leerChecklistFijo_().forEach(sumar);

  var lineas = [];
  if (items.length) {
    lineas.push("Mañana tené listo:");
    items.forEach(function (i) { lineas.push("• " + i); });
    lineas.push("");
  }
  lineas.push("Mañana a las 8 te llama " + CONFIG.NOMBRE_ASISTENTE);
  enviarTelegram_(CONFIG.CHAT_ID_PRESIDENTE, lineas.join("\n"), null);
}

function enviarControl_() {
  enviarTelegram_(
    CONFIG.CHAT_ID_ASISTENTE,
    "Son las 8:15 y " + CONFIG.NOMBRE_PRESIDENTE + " todavía no mandó el audio de hoy. ¿Lo llamás igual?",
    null
  );
}

function enviarRecordatorio_() {
  enviarTelegram_(
    CONFIG.CHAT_ID_ASISTENTE,
    "Son las 9:30 y todavía no enviaste el plan del día a " + CONFIG.NOMBRE_PRESIDENTE + ". ¿Lo mando así como está?",
    { inline_keyboard: [[
      { text: "Sí, enviar", callback_data: "plan:send" },
      { text: "Todavía no", callback_data: "plan:wait" }
    ]] }
  );
}

// ---------- Para probar a mano desde el editor (mandan el mensaje ahora mismo) ----------
// OJO: probarBuenDia, probarChecklist y probarPlan le llegan a Mati de verdad.
// Para probar sin molestarlo, cambiá CHAT_ID_PRESIDENTE por tu propio número mientras probás (y devolvelo después).
function probarBuenDia() { enviarBuenDia_(); }
function probarChecklist() { enviarChecklist_(sumarDias_(ahora_().fecha, 1)); }
function probarControl() { enviarControl_(); }
function probarRecordatorio() { enviarRecordatorio_(); }
function probarPlan() {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    Logger.log(JSON.stringify(accionEnviarPlan_()));
  } finally {
    lock.releaseLock();
  }
}

// Borra las marcas de HOY (audio recibido, plan enviado, avisos ya mandados) para poder repetir las pruebas.
function reiniciarHoy() {
  var props = PropertiesService.getScriptProperties();
  var hoy = ahora_().fecha;
  Object.keys(props.getProperties()).forEach(function (k) {
    if (/^(DONE|AUDIO|PLAN|PLANIDS|VISTOVICKY|ALERTA)_/.test(k) && k.slice(-10) === hoy) props.deleteProperty(k);
  });
  Logger.log("Listo: se borraron las marcas de hoy (" + hoy + ").");
}

// ---------- Cuando Mati manda un audio: aviso a Vicky ----------

function accionAudioRecibido_(data) {
  var t = ahora_();
  var props = PropertiesService.getScriptProperties();
  props.setProperty("AUDIO_" + t.fecha, t.hora);
  if (data.silencioso) return { ok: true };

  var sh = hoja_();
  var c = columnas_(sh);
  asegurarIds_(sh, c);
  var tareas = leerTareas_(sh, c);

  var nuevas = [];
  (data.ids || []).forEach(function (id) {
    var x = buscarPorId_(tareas, id);
    if (x) nuevas.push(x);
  });
  var vencidas = tareas.filter(function (x) { return !x.hecho && x.tipo !== "Checklist" && x.limite && x.limite < t.fecha; });
  vencidas.sort(function (a, b) { return a.limite < b.limite ? -1 : a.limite > b.limite ? 1 : 0; });

  var yaEnviado = !!props.getProperty("PLAN_" + t.fecha);
  var lineas = [];
  lineas.push(CONFIG.NOMBRE_PRESIDENTE + " mandó un audio (" + t.hora + "): " +
    (nuevas.length === 1 ? "1 tarea nueva" : nuevas.length + " tareas nuevas"));
  lineas.push("");
  nuevas.slice(0, 12).forEach(function (x) {
    var det = [];
    if (x.tipo === "Checklist") det.push("Checklist");
    if (x.area) det.push(x.area);
    if (x.verCon) det.push("con " + x.verCon);
    if (x.limite) det.push("para el " + diaMes_(x.limite));
    lineas.push("• " + x.tarea + (det.length ? " — " + det.join(" · ") : ""));
  });
  if (nuevas.length > 12) lineas.push("… y " + (nuevas.length - 12) + " más");

  if (vencidas.length) {
    lineas.push("");
    lineas.push("Vencidas (en rojo en la planilla): " + vencidas.length);
    vencidas.slice(0, 10).forEach(function (x) {
      lineas.push("• " + x.tarea + " (venció el " + diaMes_(x.limite) + ")" + conQuien_(x));
    });
    if (vencidas.length > 10) lineas.push("… y " + (vencidas.length - 10) + " más");
  }
  lineas.push("");
  lineas.push(yaEnviado
    ? "Ya enviaste el plan de hoy: el botón manda solo lo nuevo."
    : "Cuando termines de ordenar con " + CONFIG.NOMBRE_PRESIDENTE + ", tocá el botón.");

  var teclado = { inline_keyboard: [
    [{ text: yaEnviado ? "Enviar lo nuevo a " + CONFIG.NOMBRE_PRESIDENTE : "Listo, enviar", callback_data: "plan:send" }],
    [{ text: "Abrir la planilla", url: SpreadsheetApp.getActiveSpreadsheet().getUrl() }]
  ] };
  enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, lineas.join("\n"), teclado);
  return { ok: true };
}

// ---------- "Listo, enviar": plan a Mati + avisos al equipo + "Lo tuyo" ----------

function accionEnviarPlan_() {
  var t = ahora_();
  var props = PropertiesService.getScriptProperties();
  var sh = hoja_();
  var c = columnas_(sh);
  asegurarIds_(sh, c);
  var tareas = leerTareas_(sh, c);

  // 1) Plan del día para Mati
  var yaEnviado = !!props.getProperty("PLAN_" + t.fecha);
  var previos = {};
  if (yaEnviado) {
    var rawIds = props.getProperty("PLANIDS_" + t.fecha);
    (rawIds ? JSON.parse(rawIds) : []).forEach(function (id) { previos[id] = true; });
  }
  var sel = seleccionarPool_(tareas, t.fecha);
  var pool = sel.pool.filter(function (x) { return !previos[x.id]; });
  var raul = sel.raul.filter(function (x) { return !previos[x.id]; });
  var top = pool.slice(0, CONFIG.MAX_PLAN);
  top.forEach(function (x, i) { x.n = i + 1; });
  var mas = pool.length - top.length;
  var raulMostrar = raul.slice(0, CONFIG.MAX_RAUL);

  var resultado = { ok: true, estado: "enviado", plan: top.length, mas: mas, raul: raulMostrar.length, avisos: [], loTuyo: 0, sinResponsable: 0 };

  if (yaEnviado && !top.length && !raulMostrar.length) {
    resultado.estado = "nada_nuevo";
  } else {
    var lineas = [];
    lineas.push(yaEnviado ? "Se sumó a tu plan de hoy:" : "Tu plan de hoy ☀️");
    lineas.push("");
    if (top.length) {
      if (!yaEnviado) { lineas.push("Lo principal:"); }
      top.forEach(function (x) { lineas.push(x.n + ". " + x.tarea + conQuien_(x)); });
      if (mas > 0) {
        lineas.push("");
        lineas.push("Y " + mas + " más anotada" + (mas === 1 ? "" : "s") + "; las vemos con " + CONFIG.NOMBRE_ASISTENTE + ".");
      }
    } else if (!yaEnviado && !raulMostrar.length) {
      lineas.push("Hoy no hay tareas anotadas. ¡Que sea un lindo día!");
    }
    if (raulMostrar.length) {
      lineas.push("");
      lineas.push("Para hablar con tu papá:");
      raulMostrar.forEach(function (x) { lineas.push("• " + x.tarea); });
      if (raul.length > raulMostrar.length) lineas.push("… y " + (raul.length - raulMostrar.length) + " más");
    }
    if (top.length) {
      lineas.push("");
      lineas.push("Cuando una esté lista, tocá su botón.");
    }
    var teclado = top.length
      ? { inline_keyboard: top.map(function (x) {
          return [{ text: "✅ " + x.n + " · " + corto_(x.tarea, 32), callback_data: "done:" + x.id }];
        }) }
      : null;
    enviarTelegram_(CONFIG.CHAT_ID_PRESIDENTE, lineas.join("\n"), teclado);

    if (top.length) guardarUltimaLista_(top);
    var todos = Object.keys(previos);
    sel.pool.concat(sel.raul).forEach(function (x) { if (!previos[x.id]) todos.push(x.id); });
    props.setProperty("PLANIDS_" + t.fecha, JSON.stringify(todos));
    props.setProperty("PLAN_" + t.fecha, t.hora);
  }

  // 2) Avisos al equipo (uno por persona) y 3) "Lo tuyo"
  var equipo = leerEquipo_();
  var porClave = {};
  equipo.forEach(function (p) { porClave[p.clave] = p; });
  var grupos = {};
  var sinResp = [];
  tareas.forEach(function (x) {
    if (x.hecho || x.tipo === "Checklist" || x.avisado || x.ambito !== "Miluma") return;
    var p = porClave[norm_(x.verCon)];
    if (!x.verCon) { sinResp.push(x); return; }
    if (!p || !p.aviso) return; // Vicky y Raúl no reciben aviso
    if (!grupos[p.clave]) grupos[p.clave] = [];
    grupos[p.clave].push(x);
  });

  equipo.forEach(function (p) {
    var lista = grupos[p.clave];
    if (!lista || !lista.length) return;
    enviarAvisoPersona_(p, lista, props);
    resultado.avisos.push({ nombre: p.nombre, n: lista.length, sinNumero: !p.whatsapp });
  });

  // "Lo tuyo" y "Sin responsable": en el segundo envío del día solo lo que no se le mostró antes.
  var rawVistos = props.getProperty("VISTOVICKY_" + t.fecha);
  var vistos = {};
  (rawVistos ? JSON.parse(rawVistos) : []).forEach(function (id) { vistos[id] = true; });
  var nuevosVistos = Object.keys(vistos);

  var suyas = tareas.filter(function (x) {
    return !x.hecho && x.tipo !== "Checklist" && norm_(x.verCon) === norm_(CONFIG.NOMBRE_ASISTENTE) && !vistos[x.id];
  });
  suyas.forEach(function (x) { nuevosVistos.push(x.id); });
  sinResp = sinResp.filter(function (x) { return !vistos[x.id]; });
  sinResp.forEach(function (x) { nuevosVistos.push(x.id); });
  props.setProperty("VISTOVICKY_" + t.fecha, JSON.stringify(nuevosVistos));

  if (suyas.length) {
    var ls = ["Lo tuyo (" + suyas.length + "):"];
    suyas.slice(0, 15).forEach(function (x) {
      ls.push("• " + x.tarea + (x.ambito === "Personal" ? " (Personal)" : "") + (x.limite ? " (para el " + diaMes_(x.limite) + ")" : ""));
    });
    if (suyas.length > 15) ls.push("… y " + (suyas.length - 15) + " más");
    var tec = { inline_keyboard: suyas.slice(0, 8).map(function (x) {
      return [{ text: "✅ " + corto_(x.tarea, 36), callback_data: "done:" + x.id }];
    }) };
    enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, ls.join("\n"), tec);
    resultado.loTuyo = suyas.length;
  }

  if (sinResp.length) {
    var lr = ["Sin responsable (" + sinResp.length + "): completá \"Ver con\" en la planilla para poder avisarles."];
    sinResp.slice(0, 12).forEach(function (x) { lr.push("• " + x.tarea); });
    if (sinResp.length > 12) lr.push("… y " + (sinResp.length - 12) + " más");
    enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, lr.join("\n"), null);
    resultado.sinResponsable = sinResp.length;
  }

  return resultado;
}

function enviarAvisoPersona_(p, lista, props) {
  var cuerpo = ["Hola " + p.nombre + ", de parte de " + CONFIG.NOMBRE_PRESIDENTE + " quedaron estos temas:"];
  var max = Math.min(lista.length, 15);
  for (var i = 0; i < max; i++) {
    var x = lista[i];
    cuerpo.push("• " + x.tarea + (x.limite ? " (para el " + diaMes_(x.limite) + ")" : ""));
  }
  if (lista.length > max) cuerpo.push("… y " + (lista.length - max) + " más en la planilla.");
  var texto = cuerpo.join("\n");

  var botones = [];
  if (p.whatsapp) {
    var url = "https://wa.me/" + p.whatsapp + "?text=" + encodeURIComponent(texto);
    // Telegram acepta enlaces de hasta ~2000 caracteres: si se pasa, se acorta la lista.
    while (url.length > 1900 && cuerpo.length > 3) {
      cuerpo.splice(cuerpo.length - 1, 1);
      texto = cuerpo.join("\n") + "\n… y más en la planilla.";
      url = "https://wa.me/" + p.whatsapp + "?text=" + encodeURIComponent(texto);
    }
    botones.push([{ text: "Abrir WhatsApp de " + p.nombre, url: url }]);
  }
  botones.push([{ text: "Avisado", callback_data: "av:" + p.clave }]);

  var msg = ["Para avisar a " + p.nombre + " (" + lista.length + (lista.length === 1 ? " tarea" : " tareas") + "):", "", texto];
  if (!p.whatsapp) msg.push("", "Falta cargar el WhatsApp de " + p.nombre + " en la pestaña Equipo: copiá el texto de arriba.");
  enviarTelegram_(CONFIG.CHAT_ID_ASISTENTE, msg.join("\n"), { inline_keyboard: botones });

  props.setProperty("AV_" + p.clave, JSON.stringify({ nombre: p.nombre, ids: lista.map(function (x) { return x.id; }) }));
}

// Botón "Avisado": tilda la columna Avisado de las tareas incluidas en el último aviso a esa persona.
function accionMarcarAvisado_(data) {
  var clave = String(data.clave || "");
  var raw = PropertiesService.getScriptProperties().getProperty("AV_" + clave);
  if (!raw) return { ok: true, estado: "sin_datos" };
  var info = JSON.parse(raw);
  var sh = hoja_();
  var c = columnas_(sh);
  var tareas = leerTareas_(sh, c);
  var n = 0;
  info.ids.forEach(function (id) {
    var x = buscarPorId_(tareas, id);
    if (x && !x.avisado) { marcarAvisado_(sh, c, x.fila); n++; }
  });
  return { ok: true, estado: "marcado", nombre: info.nombre, n: n };
}

// ---------- Selección de tareas ----------

var RANGO_PRIORIDAD = { alta: 0, media: 1, baja: 2 };

function rango_(prioridad) {
  var k = String(prioridad || "").toLowerCase().trim();
  return RANGO_PRIORIDAD.hasOwnProperty(k) ? RANGO_PRIORIDAD[k] : 3;
}

// Para Mati: tareas pendientes de hoy o sin fecha. No van las vencidas (las sigue Vicky),
// ni las de fecha futura, ni los checklists. Los temas de Raúl van aparte.
function seleccionarPool_(tareas, hoy) {
  var pool = [], raul = [];
  tareas.forEach(function (t) {
    if (t.hecho || t.tipo === "Checklist") return;
    if (t.limite && t.limite !== hoy) return;
    if (norm_(t.verCon) === norm_("Raúl")) raul.push(t); else pool.push(t);
  });
  var orden = function (a, b) {
    return (rango_(a.prioridad) - rango_(b.prioridad)) ||
      ((a.limite ? 0 : 1) - (b.limite ? 0 : 1)) ||
      (a.carga - b.carga);
  };
  pool.sort(orden);
  raul.sort(orden);
  return { pool: pool, raul: raul };
}

function conQuien_(t) {
  return t.verCon ? " (con " + t.verCon + ")" : "";
}

function diaMes_(iso) {
  return iso.slice(8, 10) + "/" + iso.slice(5, 7);
}

// ===================== TELEGRAM Y RENDER =====================

function despertarRender_() {
  try {
    UrlFetchApp.fetch(CONFIG.RENDER_URL + "/health", { muteHttpExceptions: true });
  } catch (err) {
    // Si no responde, igual mandamos los mensajes: lo que importa es que lleguen.
  }
}

function enviarTelegram_(chatId, texto, teclado) {
  var cuerpo = { chat_id: chatId, text: String(texto).slice(0, 3900) };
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

// ===================== FECHAS Y TEXTOS =====================

function ahora_() {
  var tz = zona_();
  var d = new Date();
  var hm = Utilities.formatDate(d, tz, "HH:mm").split(":");
  return {
    fecha: Utilities.formatDate(d, tz, "yyyy-MM-dd"),
    hora: hm[0] + ":" + hm[1],
    min: Number(hm[0]) * 60 + Number(hm[1])
  };
}

function hm_(s) {
  var p = String(s).split(":");
  return Number(p[0]) * 60 + Number(p[1]);
}

function sumarDias_(iso, n) {
  var p = iso.split("-");
  var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n));
  return d.getUTCFullYear() + "-" + ("0" + (d.getUTCMonth() + 1)).slice(-2) + "-" + ("0" + d.getUTCDate()).slice(-2);
}

function diaSemana_(iso) {
  var p = iso.split("-");
  return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))).getUTCDay(); // 0 = domingo
}

// Día hábil: lunes a viernes y que no esté en la pestaña Feriados.
function esHabil_(iso) {
  var d = diaSemana_(iso);
  if (d === 0 || d === 6) return false;
  return !feriados_()[iso];
}

function feriados_() {
  if (FERIADOS_CACHE_) return FERIADOS_CACHE_;
  var mapa = {};
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_FERIADOS);
  if (sh && sh.getLastRow() >= 2) {
    var tz = zona_();
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (f) {
      var iso = aIso_(f[0], tz);
      if (iso) mapa[iso] = true;
    });
  }
  FERIADOS_CACHE_ = mapa;
  return mapa;
}

// Minúsculas y sin tildes, para comparar nombres ("Mónica" = "monica").
function norm_(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

function corto_(texto, max) {
  texto = String(texto || "");
  return texto.length > max ? texto.slice(0, max - 1) + "…" : texto;
}

// Borra las marcas de días viejos (más de 14 días) para que no se acumulen.
function limpiarProps_(hoy) {
  var props = PropertiesService.getScriptProperties();
  var limite = sumarDias_(hoy, -14);
  var todas = props.getProperties();
  Object.keys(todas).forEach(function (k) {
    var m = /^(DONE|AUDIO|PLAN|PLANIDS|VISTOVICKY|ALERTA)_.*?(\d{4}-\d{2}-\d{2})$/.exec(k);
    if (m && m[2] < limite) props.deleteProperty(k);
  });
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
      ambito: String(r[c.AMBITO] || "").trim(),
      area: String(r[c.AREA] || "").trim(),
      verCon: String(r[c.VER_CON] || "").trim(),
      tipo: String(r[c.TIPO] || "").trim() === "Checklist" ? "Checklist" : "Tarea",
      prioridad: String(r[c.PRIORIDAD] || ""),
      limite: aIso_(r[c.FECHA_LIMITE], tz),
      hecho: r[c.HECHO] === true,
      avisado: r[c.AVISADO] === true,
      carga: esFecha_(carga) ? carga.getTime() : 0
    });
  });
  return salida;
}

// Acepta fechas reales y también texto escrito a mano: 25/12/2026, 25/12 o 4/12.
// Si no trae año, se toma el actual (o el que viene si la fecha quedaría muy atrás).
function aIso_(valor, tz) {
  if (esFecha_(valor)) {
    return Utilities.formatDate(valor, tz, "yyyy-MM-dd");
  }
  var txt = String(valor || "").trim();
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(txt);
  if (m) return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(txt);
  if (m) {
    var hoy = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    var anio = Number(hoy.slice(0, 4));
    var iso = anio + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
    if (iso < sumarDias_(hoy, -90)) iso = (anio + 1) + iso.slice(4);
    return iso;
  }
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

// Las tareas que Vicky agregue a mano no tienen ID: se les asigna uno para que los botones funcionen.
// También repara IDs que Google convirtió en número (por ejemplo 6,72E+12).
function asegurarIds_(sh, c) {
  leerTareas_(sh, c).forEach(function (t) {
    if (!t.id || /^[\d.,]+(e[+-]?\d+)?$/i.test(t.id)) {
      var celda = sh.getRange(t.fila, c.ID + 1);
      celda.setNumberFormat("@");
      celda.setValue(nuevoId_());
    }
  });
}

// Siempre empieza con una letra: así Google nunca lo toma por un número.
function nuevoId_() {
  return "t" + Utilities.getUuid().replace(/-/g, "").slice(0, 7);
}

// ---------- Equipo y checklist fijo ----------

function soloNumero_(v) {
  var n = String(v == null ? "" : v).replace(/\D/g, "");
  if (!n) return "";
  if (n.indexOf("54") !== 0 && n.length === 10) n = "549" + n;
  return n;
}

function leerEquipo_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_EQUIPO);
  if (!sh || sh.getLastRow() < 2) return [];
  var salida = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (f) {
    var nombre = String(f[0] || "").trim();
    if (!nombre) return;
    var clave = norm_(nombre);
    var aviso = String(f[2] || "").trim() === ""
      ? (clave !== norm_(CONFIG.NOMBRE_ASISTENTE) && clave !== "raul")
      : /^s[ií]$/i.test(String(f[2]).trim());
    salida.push({
      nombre: nombre,
      clave: clave,
      whatsapp: soloNumero_(f[1]),
      aviso: aviso,
      alias: String(f[3] || "").split(/[,;]/).map(function (a) { return a.trim(); }).filter(Boolean)
    });
  });
  return salida;
}

function leerChecklistFijo_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_CHECKLIST);
  if (!sh || sh.getLastRow() < 2) return [];
  var salida = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (f) {
    var item = String(f[0] || "").trim();
    if (!item) return;
    var activo = String(f[1] || "").trim();
    if (activo !== "" && !/^s[ií]$/i.test(activo)) return;
    salida.push(item);
  });
  return salida;
}
