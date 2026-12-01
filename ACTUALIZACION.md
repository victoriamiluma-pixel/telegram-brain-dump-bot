# Bot de Mati — versión 2 (Google Sheets + resumen de las 9 + botón "Hecho")

## Cómo funciona ahora

1. Mati manda un audio por Telegram.
2. El bot lo transcribe, lo separa en tareas y agrega **una fila por tarea** en la planilla **"Tareas de Mati"**
   (Fecha de carga, Tarea, Ámbito, Prioridad vacía, Fecha límite solo si la dijo, Hecho, Transcripción, ID).
3. Todos los días hábiles, entre las 9:00 y las 9:30, le llega a Mati un mensaje corto con lo de hoy, lo que quedó de antes
   y (para completar, hasta 6 en total) lo que está sin fecha. Cada tarea tiene un botón **✅**.
4. Mati toca el botón (o escribe "listo" / "listo 2") y la casilla **Hecho** se tilda sola.
5. Vos abrís la planilla cuando quieras: completás Prioridad, corregís Ámbito, ves todo.

Si algo falla o un audio no se entiende, el aviso te llega **a vos** (Victoria), no a Mati.

## Qué cambia en la carpeta del bot

| Archivo | Qué pasa |
|---|---|
| `server.js`, `ai.js`, `package.json`, `.env.example` | Reemplazar por los nuevos |
| `sheets.js` | Nuevo |
| `notion.js` | Ya no se usa (queda con un comentario, se puede borrar) |
| `apps-script.gs` | Es el código que se pega **dentro de la planilla** (Parte 1); el bot de Render no lo usa. Si lo subís a GitHub no pasa nada: tiene solo marcadores, no claves reales. |

---

## PARTE 1 — El script dentro de la planilla (en Google)

La planilla ya está creada en tu Drive: https://docs.google.com/spreadsheets/d/1Vu7JvLroleW5yTzhLghMhsYVCy030tghjwv2tkUGwpw/edit

1. Abrí la planilla → menú **Extensiones → Apps Script**.
2. Borrá todo lo que aparece en el editor y pegá el contenido completo de `apps-script.gs`.
3. Arriba del código, en el bloque `CONFIG`, cambiá **tres cosas**:
   - `SECRET`: inventá una clave larga (por ejemplo 20 letras y números mezclados). Anotala: la vas a necesitar en la Parte 2.
   - `TELEGRAM_TOKEN`: el token del bot (en Telegram, @BotFather → `/mybots` → tu bot → API Token; es el mismo que ya tenés en Render).
   - `RENDER_URL`: la dirección de tu bot en Render (la ves arriba a la izquierda en el panel de Render, termina en `.onrender.com`).
4. Guardá (ícono del disquete).
5. **Implementar → Nueva implementación** → engranaje ⚙ → **Aplicación web**:
   - Ejecutar como: **Yo**
   - Quién tiene acceso: **Cualquier persona**
   - **Implementar**. Google te pide autorizar: *Revisar permisos* → elegí tu cuenta → si dice "Google no verificó esta app": **Configuración avanzada → Ir a (nombre del proyecto) → Permitir**.
   - Copiá la **URL de la aplicación web** (termina en `/exec`).
   - Si aparece el error "OAuth client not fully created yet", esperá 5–10 minutos y reintentá.
6. Activar el aviso de las 9: en la barra de arriba elegí la función **`instalarAvisoDiario`** y tocá **Ejecutar** (una sola vez).
7. Probar: elegí **`probarResumen`** y **Ejecutar**. A Mati le llega el resumen de prueba ahora mismo (avisale antes).

## PARTE 2 — Render (variables de entorno)

En Render → tu servicio → **Environment**:

- **Agregar**: `APPS_SCRIPT_URL` (la URL `/exec` de arriba), `APPS_SCRIPT_SECRET` (la misma clave que pusiste en `SECRET`), `TELEGRAM_ADMIN_USER_ID` = `1507920694`
- **Confirmar**: `TELEGRAM_ALLOWED_USER_IDS` = `1507920694,1800917918`
- **Borrar**: todas las de Notion (`NOTION_API_KEY`, `NOTION_DATABASE_ID`, `NOTION_PROP_TITLE`, `NOTION_PROP_STATUS`)

## PARTE 3 — Subir el código nuevo

En PowerShell:

```
cd C:\Users\Usuario\Downloads\telegram-brain-dump-bot
git add .
git commit -m "Bot v2: Google Sheets, resumen diario y botones Hecho"
git push
```

Render se actualiza solo (1–3 minutos).

## PARTE 4 — Prueba

1. Mandá un audio vos (Victoria): "mañana tengo que llamar a Pérez por la factura, y también sacar turno con el dentista".
2. Mirá la planilla: deberían aparecer 2 filas (la del dentista como Personal).
3. Escribí `/pendientes` en el bot, tocá un botón ✅ y mirá cómo se tilda **Hecho** en la planilla.
4. Cuando Mati ya lo use: probá `probarResumen` otra vez si querés ver el mensaje con sus tareas reales.

## Cosas para saber

- **Hora del resumen:** Google no es exacto al minuto: sale entre las 9:00 y las 9:30. Para pasarlo a las 8, cambiá `HORA_AVISO: 8` en `CONFIG` y volvé a ejecutar `instalarAvisoDiario`.
- **Feriados:** el resumen sale todos los lunes a viernes, también feriados.
- **Primer mensaje lento:** Render (gratis) se duerme tras ~15 minutos. El script lo despierta antes del resumen, pero si Mati manda un audio después de un rato, el primero puede tardar hasta un minuto.
- **Si cambiás el script más adelante:** Implementar → **Administrar implementaciones** → lápiz → Versión: *Nueva versión* → Implementar (así la URL no cambia).
- **Tareas que cargás a mano** en la planilla: se les asigna un ID solas la próxima vez que se arma una lista, y entran en el resumen.
- **Qué tareas aparecen en el resumen:** primero las de hoy, después las vencidas, y para completar las sin fecha (las de prioridad Alta primero, después las más antiguas). Las que tienen fecha futura no aparecen hasta ese día. Máximo 6.
- El token del bot queda guardado dentro del script: no compartas la planilla con nadie que no deba verlo (cualquiera con permiso de edición puede ver el script).
