import mgmtDb from "../db/adminDb.js";
import { enviarCorreoAlerta } from "./mailService.js";

/* =====================================================
   APERTURAS DE LOCALES
===================================================== */

export const ESTADOS_APERTURA = ["EN_PREPARACION", "ABIERTA", "CANCELADA"];
export const FORMATOS = ["CALLE", "MALL", "SUPER", "TERMINAL"];

// Correo al que deben responder los responsables (pueden ser personas sin usuario en el sistema)
export const CORREO_RESPUESTA = process.env.APERTURAS_MAIL_RESPUESTA || "aplicaciones@tarragona.cl";

export const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Personas externas que ya se asignaron a algún ítem, de cualquier apertura, para ofrecerlas al asignar
 * otro ítem. Una por correo (sin distinguir mayúsculas); el nombre es el más reciente que se le puso.
 */
export async function listarExternos(db = mgmtDb) {
  const { rows } = await db.raw(`
    SELECT DISTINCT ON (lower(asignado_externo_email))
           lower(asignado_externo_email) AS email,
           asignado_externo_nombre AS nombre
    FROM apertura_items
    WHERE asignado_externo_email IS NOT NULL AND asignado_externo_email <> ''
    ORDER BY lower(asignado_externo_email), (asignado_externo_nombre IS NULL), updated_at DESC, id DESC
  `);

  return rows.sort((a, b) => String(a.nombre || a.email).localeCompare(String(b.nombre || b.email), "es"));
}

/**
 * Claves de la lista estándar (tabla `apertura_item_plantilla`) que los datos de un local existente ya cumplen. Solo se detecta lo que se
 * puede comprobar con certeza; el resto (equipamiento, tótems, vendedores) queda para marcar a mano.
 */
export async function detectarClaves(connectionId, db = mgmtDb) {
  const local = await db("connections").where({ id: connectionId }).first();

  if (!local) {
    return new Set();
  }

  const hayTexto = (valor) => String(valor ?? "").trim() !== "";
  const claves = new Set(["nombre_codigo", "registro_plataforma"]);

  if (local.empresa_id) claves.add("empresa");
  if (hayTexto(local.rut) && hayTexto(local.razon_social)) claves.add("razon_social");
  if (hayTexto(local.formato)) claves.add("formato");
  if (hayTexto(local.host)) claves.add("host");
  if (local.zonal) claves.add("zonal");
  if (local.activo) claves.add("activar");

  if (await db("menu_locales").where({ idcodlocal: local.codLocal }).first("id")) claves.add("menu");

  return claves;
}

/* =====================================================
   CORREO DE NOTIFICACIÓN A UN RESPONSABLE
===================================================== */

const escapar = (texto) =>
  String(texto ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const fechaCorta = (valor) => {
  if (!valor) return null;
  const [a, m, d] = String(valor instanceof Date ? valor.toISOString() : valor).slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
};

/** Asunto y cuerpo del correo. El asunto lleva el número de apertura y de ítem para identificar la respuesta. */
export function construirCorreo({ apertura, item, destinatarioNombre, creadorNombre }) {
  const asunto = `Apertura de local · ${apertura.nombre} · ${item.titulo} [A${apertura.id}-${item.id}]`;

  const fila = (titulo, valor) =>
    `<tr><td style="padding:4px 14px 4px 0"><strong>${titulo}</strong></td><td>${escapar(valor)}</td></tr>`;

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px">
      <p>Estimado(a) <strong>${escapar(destinatarioNombre || "")}</strong>:</p>

      <p>Se le asignó un ítem para la apertura del local <strong>${escapar(apertura.nombre)}</strong>.</p>

      <table style="border-collapse:collapse">
        ${fila("Ítem", item.titulo)}
        ${item.descripcion ? fila("Detalle", item.descripcion) : ""}
        ${item.grupo ? fila("Grupo", item.grupo) : ""}
        ${fila("Fecha límite", fechaCorta(item.fecha_limite) || "Sin fecha límite")}
        ${fila("Fecha de apertura del local", fechaCorta(apertura.fecha_apertura) || "Pendiente")}
        ${creadorNombre ? fila("Asignado por", creadorNombre) : ""}
      </table>

      <p style="margin-top:18px;padding:10px 12px;background:#eaf2ff;border-left:4px solid #0b5ed7">
        <strong>Cómo responder:</strong> para informar el avance o que el ítem quedó listo, responda a
        <strong>${escapar(CORREO_RESPUESTA)}</strong> indicando en su mensaje el título de este correo:<br>
        <em>${escapar(asunto)}</em>
      </p>

      <p>No necesita tener un usuario en la plataforma para responder.</p>

      <hr>
      <small>Este correo fue generado automáticamente por el sistema de administración.</small>
    </div>
  `;

  return { asunto, html };
}

/**
 * Envía el correo de un ítem a su responsable (usuario del sistema o persona externa) y registra la
 * fecha del envío. Copia al creador de la apertura (si tiene correo) y copia oculta a la cuenta de
 * respuesta. `enviar` se puede reemplazar (pruebas).
 */
export async function notificarItem(itemId, { db = mgmtDb, enviar = enviarCorreoAlerta } = {}) {
  const item = await db("apertura_items as i")
    .leftJoin("users as ua", "ua.id", "i.asignado_a")
    .where("i.id", itemId)
    .select(
      "i.*",
      "ua.full_name as usuario_nombre",
      "ua.email as usuario_email"
    )
    .first();

  if (!item) {
    return { ok: false, status: 404, error: "El ítem no existe" };
  }

  if (item.completado) {
    return { ok: false, status: 409, error: "El ítem ya está completado: no se envían avisos. Desmárquelo si necesita avisar de nuevo" };
  }

  const email = String(item.usuario_email || item.asignado_externo_email || "").trim().toLowerCase();
  const nombre = item.usuario_nombre || item.asignado_externo_nombre || email;

  if (!item.asignado_a && !item.asignado_externo_email) {
    return { ok: false, status: 400, error: "El ítem no tiene un responsable asignado" };
  }

  if (!EMAIL_VALIDO.test(email)) {
    return {
      ok: false,
      status: 400,
      error: `${nombre || "El responsable"} no tiene un correo válido. Cárguelo en el usuario o asigne a una persona externa con su correo`
    };
  }

  const apertura = await db("aperturas as a")
    .leftJoin("users as u", "u.id", "a.creado_por")
    .where("a.id", item.apertura_id)
    .select("a.*", "u.full_name as creador_nombre", "u.email as creador_email")
    .first();

  const { asunto, html } = construirCorreo({
    apertura,
    item,
    destinatarioNombre: nombre,
    creadorNombre: apertura.creador_nombre
  });

  const creador = String(apertura.creador_email || "").trim().toLowerCase();
  const copia = EMAIL_VALIDO.test(creador) && creador !== email ? creador : null;

  const resultado = await enviar({
    subject: asunto,
    html,
    to: email,
    cc: copia,
    usarCc: Boolean(copia),
    bcc: CORREO_RESPUESTA,
    usarBcc: true,
    replyTo: CORREO_RESPUESTA
  });

  if (!resultado?.ok) {
    return { ok: false, status: 502, error: `No se pudo enviar el correo: ${resultado?.error || "error desconocido"}` };
  }

  await db("apertura_items").where({ id: itemId }).update({ notificado_at: db.fn.now() });

  return { ok: true, destinatario: email };
}
