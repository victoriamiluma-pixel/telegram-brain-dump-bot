# Bot de Mati — versión 3: la rutina diaria completa

## Cómo funciona ahora (días hábiles, hora de Argentina)

| Hora | Qué pasa |
|---|---|
| **21:30** (domingo a jueves) | A Mati le llega **solo** el checklist "Mañana tené listo:" (lo que dijo en audios que tiene que llevar + tu lista fija). Cierra siempre con "Mañana a las 8 te llama Vicky". |
| **7:40** | A Mati: "Buen día! ¿Qué tenés en la cabeza hoy? Mandame un audio". |
| **~8:00** | Mati manda el audio → se carga en la planilla. **A vos** te llega: las tareas nuevas + las vencidas, con el botón **"Listo, enviar"**. |
| **8:15** | Si todavía no llegó ningún audio, te avisa a vos para que lo llames igual. |
| Llamada | Ordenás prioridades y "Ver con" en la planilla. |
| **Tocás "Listo, enviar"** | (a) **Mati** recibe el plan del día: 5 tareas destacadas + "Y N más, las vemos con Vicky" + "Para hablar con tu papá". (b) **Vos** recibís un mensaje por cada persona del equipo con el texto listo, un botón que abre su WhatsApp con el mensaje cargado y un botón **Avisado** que tilda la planilla. (c) **Vos** recibís "Lo tuyo" y, si hay, "Sin responsable". |
| **9:30** | Si no tocaste el botón, el bot te pregunta: "¿Lo mando así como está?" (Sí, enviar / Todavía no). |
| Fines de semana y feriados | No se manda nada. |

Detalles que decidí (se cambian fácil si no te gustan):

- **Las 5 del plan:** por Prioridad (Alta, Media, Baja, sin prioridad). A igual prioridad: primero las de hoy, después las sin fecha, después las más viejas. No entran las vencidas (las seguís vos) ni las de fecha futura.
- **Segunda vez que tocás "Listo, enviar" el mismo día:** a Mati le llega solo lo nuevo ("Se sumó a tu plan de hoy"), y a vos solo los avisos de lo que todavía no está en **Avisado**.
- **Avisos al equipo:** solo tareas de **Ámbito Miluma**, no hechas, no Checklist, y con Avisado sin tildar. Incluye las vencidas y las de fecha futura (con su fecha). Si una tarea no tiene "Ver con", te aparece en "Sin responsable".
- **Vicky y Raúl no reciben aviso.** Las de Vicky van a "Lo tuyo" (incluidas las Personal que Mati te asigne); las de Raúl, a "Para hablar con tu papá".
- **"Ver con":** si Mati nombra a alguien en el audio ("decile a Mónica…", "hablá con mi papá…"), eso manda. Si no, se sugiere por Área (Ventas/Viveros→Mónica, Logística→Mauricio, Administración→Vicky, Finanzas→Juan, RRHH→Mili, Proveedores→Mili, Producción→Marce, Organización de planta→Facundo, Personal→vacío). Vos lo corregís en la planilla.
- **Checklist:** frases como "mañana tengo que llevar…" se cargan con Tipo = Checklist y fecha límite = mañana. Aparecen solo en el mensaje de las 21:30 del día anterior.
- **Feriados:** pestaña **Feriados** de la planilla (el bot no se salta los feriados que no estén ahí).

## Qué cambia en la carpeta del bot

| Archivo | Qué pasa |
|---|---|
| `server.js`, `ai.js`, `sheets.js`, `glossary.js` | Reemplazar por los nuevos |
| `apps-script.gs` | Es el código que se pega **dentro de la planilla** (Parte 2). Render no lo usa. |
| `package.json`, `.env.example` | Sin cambios. **No hay variables nuevas en Render.** |

---

## PARTE 1 — Completar la planilla (5 minutos)

La planilla ya está preparada (columnas nuevas, listas desplegables y pestañas nuevas). Te falta cargar tres cosas:

1. **Pestaña Equipo → columna WhatsApp**: el número de Mónica, Mauricio, Juan, Mili, Marce, Rodrigo y Facundo, en este formato, sin espacios ni signos: `5491155551234` (54 + 9 + código de área sin 0 + número sin el 15). Si falta un número, el aviso igual te llega: copiás el texto a mano.
2. **Pestaña Checklist fijo**: lo que Mati tiene que llevar *todos los días* (mochila, celular cargado, etc.), un ítem por fila, con "Sí" en la columna Activo.
3. **Pestaña Feriados**: revisá la lista. Ya están 8/12, 25/12 y 1/1. Fijate si querés agregar el 7/12, el 24/12 y el 31/12 (días no laborables). Se agregan en la columna Fecha como `24/12/2026`.

Además: en **Equipo**, la fila de **Marce** dice que Mati lo llama "Marcelo". Si es otra persona o se llama distinto, corregilo ahí.

## PARTE 2 — El script dentro de la planilla

1. En la planilla: **Extensiones → Apps Script**.
2. **Antes de borrar nada**, copiá a un bloc de notas los tres valores que ya tenés cargados arriba del código, en el bloque `CONFIG`: `SECRET`, `TELEGRAM_TOKEN` y `RENDER_URL`.
3. Borrá todo el código y pegá el contenido completo del nuevo `apps-script.gs`.
4. En el bloque `CONFIG` de arriba, volvé a poner tus tres valores (`SECRET`, `TELEGRAM_TOKEN`, `RENDER_URL`). Lo demás no se toca.
5. Guardá (disquete).
6. **Publicar la versión nueva** (importante, si no el bot sigue hablando con el script viejo): **Implementar → Administrar implementaciones →** lápiz ✏ **→ Versión: Nueva versión → Implementar**. La URL no cambia.
7. **Activar la rutina:** arriba elegí la función **`instalarRutina`** y tocá **Ejecutar** (una sola vez). Si Google pide permisos, aceptá: *Revisar permisos → tu cuenta → Configuración avanzada → Ir a… → Permitir*. Esto reemplaza al aviso viejo de las 9: no hace falta borrar nada.
8. Para confirmar: en el menú de la izquierda, **Activadores** (reloj ⏰): tiene que haber uno solo, función `reloj`, "cada 5 minutos".

## PARTE 3 — Subir el código nuevo

En PowerShell, **una línea por vez**:

```
cd C:\Users\Usuario\Downloads\telegram-brain-dump-bot
git add .
git commit -m "Bot v3: rutina diaria, plan, avisos al equipo"
git push
```

Render se actualiza solo (1–3 minutos). Esperá a que diga **Live**.

## PARTE 4 — Pruebas (sin molestar a Mati)

Para probar con tu propio chat en lugar del de Mati: en el script, cambiá **temporalmente** `CHAT_ID_PRESIDENTE` por `"1507920694"` (el tuyo), guardá. **Al terminar, devolvelo a `"1800917918"` y guardá.** (Las funciones que corrés desde el editor usan el código guardado; no hace falta publicar versión para probar así.)

1. **Buen día y checklist:** ejecutá `probarBuenDia` y `probarChecklist`. Te llegan a vos.
2. **Audio:** mandá un audio vos al bot: "Mañana tengo que llevar el contrato firmado. Decile a Mónica que revise los precios de los viveros. Llamar a Mauricio por el camión de Rosario. Sacar turno con el dentista." Mirá la planilla: deberían aparecer 4 filas con Área, Ver con y Tipo (el contrato como Checklist). Como vos sos la administradora, el bot te confirma con el detalle (área y con quién), pero **no** te manda el aviso de "Mati mandó un audio": ese solo sale cuando escribe Mati.
3. **Plan y avisos:** ejecutá `probarPlan`. Vas a ver el plan (en tu chat, por el cambio temporal), un mensaje por persona con el botón de WhatsApp y el botón **Avisado**, y "Lo tuyo". Tocá **Avisado** en uno y mirá cómo se tilda la columna en la planilla.
4. **Recordatorio:** `probarRecordatorio` te manda la pregunta de las 9:30 con sus botones; "Sí, enviar" ejecuta el envío real.
5. Para repetir las pruebas el mismo día: ejecutá **`reiniciarHoy`** (borra las marcas de hoy).
6. **Devolvé `CHAT_ID_PRESIDENTE` a `"1800917918"`**, guardá y publicá una versión nueva (paso 6 de la Parte 2).

La primera prueba real completa es el día que Mati mande su audio de la mañana.

## Cosas para saber

- **Los horarios no son exactos al minuto:** el reloj se despierta cada ~5 minutos. El buen día de las 7:40 puede salir entre 7:40 y 7:45, el control de las 8:15 entre 8:15 y 8:20, etc. Si Google se atrasa, igual manda (hasta 25 minutos después de la hora).
- **Render (gratis) se duerme.** El script lo despierta entre las 7:35 y las 9:45 de los días hábiles. Si tocás un botón fuera de ese horario, el primer toque puede tardar hasta un minuto.
- **WhatsApp no se manda solo:** el bot te prepara el mensaje y vos tocás el botón para abrirlo y enviarlo (así no hace falta ninguna cuenta paga ni tarjeta de crédito).
- **Si el script falla** al mandar un aviso programado, te lo cuenta por Telegram y reintenta unos minutos.
- **"listo" y /pendientes** siguen funcionando para Mati. Después del plan, "listo 2" se refiere a la tarea número 2 del plan.
- **Si cambiás el script más adelante:** Implementar → Administrar implementaciones → lápiz → Nueva versión → Implementar.
- El token del bot queda guardado dentro del script: no compartas la planilla con nadie que no deba verlo (cualquiera con permiso de edición puede ver el script).
