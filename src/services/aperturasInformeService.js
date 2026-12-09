import PDFDocument from "pdfkit";

/* =====================================================
   INFORME DE APERTURA (PDF)
   Resumen de la apertura de un local: datos, avance, ítems por grupo con su responsable y estado, y
   un anexo con las imágenes de respaldo de los ítems cumplidos.
===================================================== */

const C = {
  tinta: "#1f2937",
  suave: "#6b7280",
  acento: "#0b5ed7",
  linea: "#d1d5db",
  fondo: "#f3f4f6",
  rojo: "#b02a37",
  verde: "#0a7d0a",
  naranja: "#b45309"
};

const M = { top: 56, bottom: 60, left: 50, right: 50 };

export const ESTADOS_TEXTO = {
  EN_PREPARACION: "En preparación",
  ABIERTA: "Abierta",
  CANCELADA: "Cancelada"
};

export const FORMATOS_TEXTO = { CALLE: "Calle", MALL: "Mall", SUPER: "Super", TERMINAL: "Terminal" };

const fechaCorta = (valor) => {
  if (!valor) return "";
  const [a, m, d] = String(valor instanceof Date ? valor.toISOString() : valor).slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
};

// Día en hora de Santiago de una marca de tiempo (Date o texto): "05/12/2026"
const fechaDia = (valor) =>
  valor
    ? new Date(valor)
        .toLocaleDateString("es-CL", { timeZone: "America/Santiago", day: "2-digit", month: "2-digit", year: "numeric" })
        .replace(/-/g, "/")
    : "";

const fechaHora = (valor) =>
  valor
    ? new Date(valor).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short" })
    : "";

/** Nombre del responsable de un ítem: usuario del sistema o persona externa. */
export function responsableTexto(item) {
  if (item.asignado_a) return item.usuario_nombre || "Usuario";
  if (item.asignado_externo_email) {
    return `${item.asignado_externo_nombre || item.asignado_externo_email} (externo)`;
  }
  return "Sin asignar";
}

/**
 * Genera el informe y lo devuelve como Buffer.
 * - apertura: fila de la apertura (consultaAperturas) con sus totales.
 * - items: ítems ordenados (consultaItems), con `completado_por_nombre`, `vencido`, etc.
 * - respaldos: Map itemId -> { contenido: Buffer, tipo, nombre_archivo, created_at, subido_por_nombre }.
 * - generadoPor: nombre de quien pide el informe.
 */
export function generarInformeApertura({ apertura, items, respaldos = new Map(), generadoPor = "" }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: M,
      bufferPages: true,
      info: {
        Title: `Informe de apertura - ${apertura.nombre}`,
        Author: "Tarragona - Aplicaciones",
        Subject: "Manager Crack"
      }
    });

    const partes = [];
    doc.on("data", (d) => partes.push(d));
    doc.on("end", () => resolve(Buffer.concat(partes)));
    doc.on("error", reject);

    const ancho = () => doc.page.width - M.left - M.right;
    const limiteY = () => doc.page.height - M.bottom;
    const asegurar = (alto) => {
      if (doc.y + alto > limiteY()) doc.addPage();
    };

    /* ---------------- Encabezado ---------------- */
    doc.rect(0, 0, doc.page.width, 92).fill(C.acento);
    doc.font("Helvetica").fontSize(9.5).fillColor("#cfe0ff").text("MANAGER CRACK · INFORME DE APERTURA", M.left, 22, { width: ancho() });
    doc.font("Helvetica-Bold").fontSize(22).fillColor("#ffffff").text(apertura.nombre, M.left, 40, { width: ancho(), lineBreak: false, ellipsis: true });
    doc.font("Helvetica").fontSize(10.5).fillColor("#cfe0ff").text(
      `${ESTADOS_TEXTO[apertura.estado] || apertura.estado} · ${apertura.fecha_apertura ? `Apertura ${fechaCorta(apertura.fecha_apertura)}` : "Fecha de apertura pendiente"}`,
      M.left,
      68,
      { width: ancho() }
    );

    doc.y = 112;

    /* ---------------- Datos ---------------- */
    const datos = [
      ["Local", apertura.connection_id ? `${apertura.local_codigo} - ${apertura.local_nombre}` : "Local nuevo (aún sin vincular a la plataforma)"],
      ["Empresa", apertura.empresa_nombre || "-"],
      ["Formato", FORMATOS_TEXTO[apertura.formato] || "-"],
      ["Fecha de apertura", apertura.fecha_apertura ? fechaCorta(apertura.fecha_apertura) : "Pendiente"],
      ["Creada por", `${apertura.creado_por_nombre || "-"} el ${fechaDia(apertura.created_at)}`]
    ];

    for (const [nombre, valor] of datos) {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).fillColor(C.suave).text(nombre, M.left, y, { width: 110 });
      doc.font("Helvetica").fontSize(10.5).fillColor(C.tinta).text(valor, M.left + 115, y, { width: ancho() - 115 });
      doc.y = Math.max(doc.y, y + 14) + 3;
    }

    if (apertura.notas) {
      doc.moveDown(0.3);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(C.suave).text("Notas", M.left, doc.y);
      doc.font("Helvetica").fontSize(10).fillColor(C.tinta).text(apertura.notas, M.left, doc.y + 2, { width: ancho(), lineGap: 2 });
      doc.moveDown(0.3);
    }

    /* ---------------- Avance ---------------- */
    const total = items.length;
    const completados = items.filter((i) => i.completado).length;
    const vencidos = items.filter((i) => i.vencido).length;
    const conRespaldo = items.filter((i) => respaldos.has(i.id)).length;
    const porcentaje = total ? Math.round((completados / total) * 100) : 0;

    doc.moveDown(0.6);
    asegurar(70);
    let y = doc.y;
    doc.roundedRect(M.left, y, ancho(), 56, 4).fill(C.fondo);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(C.tinta).text(`Avance: ${completados} de ${total} ítems (${porcentaje}%)`, M.left + 12, y + 9, { width: ancho() - 24 });
    doc.roundedRect(M.left + 12, y + 28, ancho() - 24, 8, 4).fill("#e5e7eb");
    if (porcentaje > 0) doc.roundedRect(M.left + 12, y + 28, ((ancho() - 24) * porcentaje) / 100, 8, 4).fill(porcentaje === 100 ? C.verde : C.acento);
    doc.font("Helvetica").fontSize(9).fillColor(C.suave).text(
      `${total - completados} pendiente(s) · ${vencidos} vencido(s) · ${conRespaldo} con imagen de respaldo`,
      M.left + 12,
      y + 41,
      { width: ancho() - 24 }
    );
    doc.y = y + 70;

    /* ---------------- Ítems por grupo ---------------- */
    const grupos = [];
    const porGrupo = new Map();

    for (const item of items) {
      const grupo = item.grupo || "Otros";
      if (!porGrupo.has(grupo)) {
        porGrupo.set(grupo, []);
        grupos.push(grupo);
      }
      porGrupo.get(grupo).push(item);
    }

    if (!items.length) {
      doc.font("Helvetica").fontSize(10.5).fillColor(C.suave).text("Esta apertura no tiene ítems.", M.left, doc.y);
    }

    const COL = { check: 18, titulo: 0.4, responsable: 0.22, limite: 0.14, estado: 0.24 };
    const anchoUtil = ancho() - COL.check;
    const colTitulo = anchoUtil * COL.titulo;
    const colResp = anchoUtil * COL.responsable;
    const colLimite = anchoUtil * COL.limite;
    const colEstado = anchoUtil * COL.estado;
    const pad = 4;

    const numeroAnexo = new Map();
    let proximo = 1;

    for (const item of items) {
      if (respaldos.has(item.id)) numeroAnexo.set(item.id, proximo++);
    }

    const casilla = (x, yy, marcada) => {
      doc.lineWidth(1).roundedRect(x, yy, 10, 10, 2).strokeColor(marcada ? C.verde : C.suave).stroke();
      if (marcada) {
        doc.save().lineWidth(1.8).strokeColor(C.verde).moveTo(x + 2.2, yy + 5.4).lineTo(x + 4.4, yy + 7.8).lineTo(x + 8, yy + 2.4).stroke().restore();
      }
    };

    const encabezadoTabla = () => {
      const yy = doc.y;
      doc.rect(M.left, yy, ancho(), 16).fill(C.fondo);
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.suave);
      doc.text("Ítem", M.left + COL.check + pad, yy + 4, { width: colTitulo - pad });
      doc.text("Responsable", M.left + COL.check + colTitulo + pad, yy + 4, { width: colResp - pad });
      doc.text("Fecha límite", M.left + COL.check + colTitulo + colResp + pad, yy + 4, { width: colLimite - pad });
      doc.text("Estado", M.left + COL.check + colTitulo + colResp + colLimite + pad, yy + 4, { width: colEstado - pad });
      doc.y = yy + 16;
    };

    for (const grupo of grupos) {
      const lista = porGrupo.get(grupo);
      const hechos = lista.filter((i) => i.completado).length;

      asegurar(70);
      doc.moveDown(0.5);
      doc.font("Helvetica-Bold").fontSize(12).fillColor(C.acento).text(`${grupo}`, M.left, doc.y, { continued: true });
      doc.font("Helvetica").fontSize(9.5).fillColor(C.suave).text(`   ${hechos} de ${lista.length}`);
      doc.moveDown(0.25);
      encabezadoTabla();

      for (const item of lista) {
        const estado = item.completado
          ? `Completado ${fechaHora(item.completado_at)}${item.completado_por_nombre ? ` por ${item.completado_por_nombre}` : ""}`
          : item.vencido
            ? "Pendiente · VENCIDO"
            : "Pendiente";

        const anexo = numeroAnexo.get(item.id);
        const textoEstado = anexo ? `${estado}\nRespaldo: anexo ${anexo}` : estado;

        doc.font("Helvetica-Bold").fontSize(9.5);
        const altoTitulo = doc.heightOfString(item.titulo, { width: colTitulo - pad * 2, lineGap: 1 });
        doc.font("Helvetica").fontSize(8.5);
        const altoDetalle = item.descripcion ? doc.heightOfString(item.descripcion, { width: colTitulo - pad * 2, lineGap: 1 }) : 0;
        const altoResp = doc.heightOfString(responsableTexto(item), { width: colResp - pad * 2 });
        const altoEstado = doc.heightOfString(textoEstado, { width: colEstado - pad * 2, lineGap: 1 });
        const alto = Math.max(altoTitulo + altoDetalle, altoResp, altoEstado, 12) + pad * 2;

        if (doc.y + alto > limiteY()) {
          doc.addPage();
          encabezadoTabla();
        }

        const yy = doc.y;
        casilla(M.left + 3, yy + pad + 1, item.completado);

        doc.font("Helvetica-Bold").fontSize(9.5).fillColor(item.completado ? C.suave : C.tinta)
          .text(item.titulo, M.left + COL.check + pad, yy + pad, { width: colTitulo - pad * 2, lineGap: 1 });

        if (item.descripcion) {
          doc.font("Helvetica").fontSize(8.5).fillColor(C.suave)
            .text(item.descripcion, M.left + COL.check + pad, yy + pad + altoTitulo, { width: colTitulo - pad * 2, lineGap: 1 });
        }

        doc.font("Helvetica").fontSize(9).fillColor(C.tinta)
          .text(responsableTexto(item), M.left + COL.check + colTitulo + pad, yy + pad, { width: colResp - pad * 2 });

        doc.font("Helvetica").fontSize(9).fillColor(item.vencido ? C.rojo : C.tinta)
          .text(item.fecha_limite ? fechaCorta(item.fecha_limite) : "-", M.left + COL.check + colTitulo + colResp + pad, yy + pad, { width: colLimite - pad * 2 });

        doc.font(item.vencido && !item.completado ? "Helvetica-Bold" : "Helvetica").fontSize(8.5)
          .fillColor(item.completado ? C.verde : item.vencido ? C.rojo : C.naranja)
          .text(textoEstado, M.left + COL.check + colTitulo + colResp + colLimite + pad, yy + pad, { width: colEstado - pad * 2, lineGap: 1 });

        doc.moveTo(M.left, yy + alto).lineTo(M.left + ancho(), yy + alto).lineWidth(0.5).strokeColor(C.linea).stroke();
        doc.y = yy + alto;
      }
    }

    /* ---------------- Anexo: imágenes de respaldo ---------------- */
    if (numeroAnexo.size) {
      doc.addPage();
      doc.font("Helvetica-Bold").fontSize(15).fillColor(C.acento).text("Anexo: imágenes de respaldo", M.left, doc.y, { width: ancho() });
      const lineaY = doc.y + 3;
      doc.moveTo(M.left, lineaY).lineTo(M.left + ancho(), lineaY).lineWidth(1.2).strokeColor(C.acento).stroke();
      doc.y = lineaY + 12;

      const ALTO_MAX = 300;

      for (const item of items) {
        const respaldo = respaldos.get(item.id);
        if (!respaldo) continue;

        const numero = numeroAnexo.get(item.id);

        // Se reserva el alto real de la imagen (más su título), no el máximo, para no dejar huecos
        let imagen = null;

        try {
          imagen = doc.openImage(respaldo.contenido);
        } catch {
          imagen = null;
        }

        const escala = imagen ? Math.min(1, ancho() / imagen.width, ALTO_MAX / imagen.height) : 0;
        const anchoImagen = imagen ? imagen.width * escala : 0;
        const altoImagen = imagen ? imagen.height * escala : 0;

        asegurar(altoImagen + 70);

        doc.font("Helvetica-Bold").fontSize(10.5).fillColor(C.tinta)
          .text(`${numero}. ${item.titulo}`, M.left, doc.y, { width: ancho() });
        doc.font("Helvetica").fontSize(8.5).fillColor(C.suave).text(
          [
            item.grupo,
            respaldo.nombre_archivo,
            respaldo.created_at ? `subida el ${fechaHora(respaldo.created_at)}` : null,
            respaldo.subido_por_nombre ? `por ${respaldo.subido_por_nombre}` : null
          ].filter(Boolean).join(" · "),
          M.left,
          doc.y + 1,
          { width: ancho() }
        );
        doc.moveDown(0.4);

        const yImagen = doc.y;

        if (imagen) {
          // Se reduce para que quepa (sin agrandar las pequeñas); doc.image no mueve doc.y
          doc.image(imagen, M.left, yImagen, { width: anchoImagen, height: altoImagen });
          doc.rect(M.left, yImagen, anchoImagen, altoImagen).lineWidth(0.5).strokeColor(C.linea).stroke();
          doc.y = yImagen + altoImagen + 18;
        } else {
          doc.font("Helvetica-Oblique").fontSize(9.5).fillColor(C.rojo).text("(No se pudo incluir la imagen en el informe)", M.left, yImagen);
          doc.moveDown(1);
        }
      }
    }

    /* ---------------- Pie de página ---------------- */
    const rango = doc.bufferedPageRange();

    for (let i = 0; i < rango.count; i++) {
      doc.switchToPage(i);
      const margenAnterior = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(8).fillColor(C.suave).text(
        `Informe de apertura · ${apertura.nombre} · Generado el ${fechaHora(new Date())}${generadoPor ? ` por ${generadoPor}` : ""}          Página ${i + 1} de ${rango.count}`,
        M.left,
        doc.page.height - 34,
        { width: ancho(), align: "center", lineBreak: false }
      );
      doc.page.margins.bottom = margenAnterior;
    }

    doc.end();
  });
}
