import mgmtDb from "../db/adminDb.js";
import { CORREO_RESPUESTA, EMAIL_VALIDO } from "./aperturasService.js";

/* =====================================================
   ALERTA DE APERTURAS PRÓXIMAS

   Avisa cuando se acerca la fecha de apertura de un local que sigue En preparación y todavía tiene
   ítems sin completar. Se avisa faltando 7, 3 y 1 día, y el mismo día de la apertura.
   - Campana (notificaciones): a quien creó la apertura y a los usuarios responsables de ítems
     pendientes, solo si tienen acceso al módulo (Admin y N2).
   - Correo: a quien creó la apertura (con todos los pendientes) y a cada responsable, usuario del
     sistema o persona externa (con sus propios pendientes).
===================================================== */

export const DIAS_AVISO = [7, 3, 1, 0];

const TITULO_CAMPANA = "Apertura próxima";
const TITULO_MARCA_CORREO = "Correo: apertura próxima";
const ROLES_CON_ACCESO = ["Admin", "N2"];

// YYYY-MM-DD de hoy en hora de Santiago (no la del servidor)
function fechaHoySantiago() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Santiago" }).format(new Date());
}

const escapar = (texto) =>
  String(texto ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const fechaCorta = (valor) => {
  if (!valor) return "";
  const [a, m, d] = String(valor).slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
};

export const cuandoAbre = (dias) => (dias === 0 ? "hoy" : dias === 1 ? "mañana" : `en ${dias} días`);

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

/** Asunto y cuerpo del correo de una apertura próxima para un destinatario con sus ítems pendientes. */
export function construirCorreoProximidad({ apertura, dias, nombre, items, completados, total, esCreador }) {
  const asunto = `Apertura de local · ${apertura.nombre} · abre ${cuandoAbre(dias)} (${fechaCorta(apertura.fecha_apertura)})`;

  const filas = items
    .map(
      (i) => `
        <tr>
          <td style="padding:4px 14px 4px 0">${escapar(i.titulo)}</td>
          ${esCreador ? `<td style="padding:4px 14px 4px 0">${escapar(i.responsable || "Sin asignar")}</td>` : ""}
          <td style="padding:4px 0">${
            i.fecha_limite
              ? `${escapar(fechaCorta(i.fecha_limite))}${i.vencido ? ' <strong style="color:#b02a37">(vencido)</strong>' : ""}`
              : "-"
          }</td>
        </tr>`
    )
    .join("");

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px">
      <p>Estimado(a) <strong>${escapar(nombre || "")}</strong>:</p>

      <p>
        La apertura del local <strong>${escapar(apertura.nombre)}</strong> está programada para
        <strong>${escapar(fechaCorta(apertura.fecha_apertura))}</strong> (abre <strong>${cuandoAbre(dias)}</strong>)
        y lleva <strong>${completados} de ${total}</strong> ítems completados.
      </p>

      <p>${esCreador ? "Ítems pendientes de la apertura:" : "Ítems pendientes que tiene asignados:"}</p>

      <table style="border-collapse:collapse">
        <tr>
          <th align="left" style="padding:4px 14px 4px 0">Ítem</th>
          ${esCreador ? '<th align="left" style="padding:4px 14px 4px 0">Responsable</th>' : ""}
          <th align="left" style="padding:4px 0">Fecha límite</th>
        </tr>
        ${filas}
      </table>

      <p style="margin-top:18px;padding:10px 12px;background:#eaf2ff;border-left:4px solid #0b5ed7">
        <strong>Cómo responder:</strong> para informar el avance o que un ítem quedó listo, responda a
        <strong>${escapar(CORREO_RESPUESTA)}</strong> indicando en su mensaje el título de este correo:<br>
        <em>${escapar(asunto)}</em>
      </p>

      <hr>
      <small>Este correo fue generado automáticamente por el sistema de administración.</small>
    </div>
  `;

  return { asunto, html };
}

/**
 * Revisa las aperturas En preparación cuya fecha de apertura está a 7, 3 o 1 día (o es hoy) y que
 * aún tienen ítems pendientes, y avisa por campana y por correo. Cada aviso se manda una sola vez por
 * apertura, umbral y fecha de apertura (si la fecha cambia, se vuelve a avisar). Si un envío falla no
 * se marca, para reintentarlo en la próxima corrida.
 *
 * `enviar`, `db` y `hoy` se pueden reemplazar (pruebas).
 */
export async function avisarAperturasProximas({ db = mgmtDb, enviar = null, hoy = fechaHoySantiago() } = {}) {
  const resumen = { fecha: hoy, aperturas: 0, campanas: 0, correos: 0, sinCorreo: 0, errores: 0 };

  const aperturas = await db("aperturas as a")
    .leftJoin("users as uc", "uc.id", "a.creado_por")
    .where("a.estado", "EN_PREPARACION")
    .whereNotNull("a.fecha_apertura")
    .whereRaw(`(a.fecha_apertura - ?::date) IN (${DIAS_AVISO.map(() => "?").join(",")})`, [hoy, ...DIAS_AVISO])
    .select(
      "a.id",
      "a.nombre",
      "a.creado_por",
      db.raw("to_char(a.fecha_apertura, 'YYYY-MM-DD') AS fecha_apertura"),
      db.raw("(a.fecha_apertura - ?::date)::int AS dias", [hoy]),
      "uc.full_name as creador_nombre",
      "uc.email as creador_email",
      "uc.role as creador_role"
    )
    .orderBy("a.id");

  if (!aperturas.length) {
    return resumen;
  }

  const enviador = enviar || (await import("./mailService.js")).enviarCorreoAlerta;

  for (const apertura of aperturas) {
    const items = await db("apertura_items as i")
      .leftJoin("users as ua", "ua.id", "i.asignado_a")
      .where("i.apertura_id", apertura.id)
      .select(
        "i.id",
        "i.titulo",
        "i.completado",
        "i.asignado_a",
        "i.asignado_externo_nombre",
        "i.asignado_externo_email",
        db.raw("to_char(i.fecha_limite, 'YYYY-MM-DD') AS fecha_limite"),
        db.raw("(i.fecha_limite < ?::date) AS vencido", [hoy]),
        "ua.full_name as usuario_nombre",
        "ua.email as usuario_email",
        "ua.role as usuario_role"
      )
      .orderBy("i.orden")
      .orderBy("i.id");

    const pendientes = items.filter((i) => !i.completado);

    // Sin nada pendiente no hay a quién apurar
    if (!pendientes.length) {
      continue;
    }

    resumen.aperturas++;

    const completados = items.length - pendientes.length;
    const dias = apertura.dias;

    const responsableDe = (i) =>
      i.usuario_nombre || i.asignado_externo_nombre || i.usuario_email || i.asignado_externo_email || null;

    /* ---------- Campana ---------- */

    const paraCampana = new Map(); // usuario_id -> cantidad de pendientes sobre la que se le avisa

    if (apertura.creado_por && ROLES_CON_ACCESO.includes(apertura.creador_role)) {
      paraCampana.set(apertura.creado_por, pendientes.length);
    }

    for (const i of pendientes) {
      if (i.asignado_a && ROLES_CON_ACCESO.includes(i.usuario_role) && !paraCampana.has(i.asignado_a)) {
        paraCampana.set(i.asignado_a, pendientes.filter((p) => p.asignado_a === i.asignado_a).length);
      }
    }

    for (const [usuarioId, cantidad] of paraCampana) {
      const contenido =
        `La apertura de ${apertura.nombre} es ${cuandoAbre(dias)} (${fechaCorta(apertura.fecha_apertura)}). ` +
        `Quedan ${plural(cantidad, "ítem pendiente", "ítems pendientes")}.`;

      const yaAvisado = await db("notificaciones")
        .where({ usuario_id: usuarioId, titulo: TITULO_CAMPANA, contenido })
        .whereRaw("(created_at AT TIME ZONE 'America/Santiago')::date = ?::date", [hoy])
        .first();

      if (yaAvisado) continue;

      await db("notificaciones").insert({
        titulo: TITULO_CAMPANA,
        contenido,
        leido: false,
        url: "aperturas",
        usuario_id: usuarioId,
        created_at: new Date()
      });

      resumen.campanas++;
    }

    /* ---------- Correo ---------- */

    const destinatarios = new Map(); // correo -> { nombre, items, esCreador }

    const agregar = (correo, nombre, itemsDe, esCreador = false) => {
      const email = String(correo || "").trim().toLowerCase();

      if (!EMAIL_VALIDO.test(email)) return false;

      const actual = destinatarios.get(email);

      if (!actual) {
        destinatarios.set(email, { nombre, items: itemsDe, esCreador });
      } else if (esCreador) {
        // Quien creó la apertura recibe todos los pendientes aunque también tenga ítems propios
        destinatarios.set(email, { nombre: actual.nombre || nombre, items: itemsDe, esCreador: true });
      }

      return true;
    };

    agregar(apertura.creador_email, apertura.creador_nombre, pendientes, true);

    for (const i of pendientes) {
      const correo = i.usuario_email || i.asignado_externo_email;
      const nombre = i.usuario_nombre || i.asignado_externo_nombre || correo;

      const propios = pendientes.filter(
        (p) => (p.usuario_email || p.asignado_externo_email) === correo
      );

      if (!agregar(correo, nombre, propios) && (i.asignado_a || i.asignado_externo_email)) {
        resumen.sinCorreo++;
        console.warn(
          `[APERTURAS] Apertura #${apertura.id}: ${nombre || "el responsable"} del ítem "${i.titulo}" no tiene un correo válido; no recibe el aviso`
        );
      }
    }

    for (const [correo, destinatario] of destinatarios) {
      const contenidoMarca = `apertura #${apertura.id} · faltan ${dias} · ${apertura.fecha_apertura} · ${correo}`;

      const yaEnviado = await db("notificaciones")
        .where({ titulo: TITULO_MARCA_CORREO, contenido: contenidoMarca })
        .first();

      if (yaEnviado) continue;

      const { asunto, html } = construirCorreoProximidad({
        apertura,
        dias,
        nombre: destinatario.nombre,
        items: destinatario.items.map((i) => ({
          titulo: i.titulo,
          fecha_limite: i.fecha_limite,
          vencido: i.vencido,
          responsable: responsableDe(i)
        })),
        completados,
        total: items.length,
        esCreador: destinatario.esCreador
      });

      const resultado = await enviador({
        subject: asunto,
        html,
        to: correo,
        bcc: CORREO_RESPUESTA,
        usarCc: false,
        usarBcc: true,
        replyTo: CORREO_RESPUESTA
      });

      if (!resultado?.ok) {
        console.error(`[APERTURAS] Apertura #${apertura.id}: no se pudo enviar el aviso a ${correo}: ${resultado?.error}`);
        resumen.errores++;
        continue;
      }

      await db("notificaciones").insert({
        titulo: TITULO_MARCA_CORREO,
        contenido: contenidoMarca,
        leido: true,
        url: "sistema",
        created_at: new Date()
      });

      resumen.correos++;
    }
  }

  return resumen;
}
