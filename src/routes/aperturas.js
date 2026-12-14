import express from "express";
import multer from "multer";
import db from "../db/adminDb.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import {
  ESTADOS_APERTURA,
  FORMATOS,
  EMAIL_VALIDO,
  detectarClaves,
  listarExternos,
  notificarItem
} from "../services/aperturasService.js";
import { generarInformeApertura } from "../services/aperturasInformeService.js";

const router = express.Router();

router.use(allowRoles("Admin", "N2"));

const idNumerico = (_req, res, next, valor) =>
  /^\d+$/.test(valor) ? next() : res.status(404).json({ error: "No encontrado" });

router.param("id", idNumerico);
router.param("itemId", idNumerico);

/* ---------------- Utilidades ---------------- */

const limpiar = (valor, max) => {
  const texto = String(valor ?? "").trim().slice(0, max);
  return texto || null;
};

// undefined = no vino; null = se limpió ("Pendiente" / sin fecha límite); false = inválida
function fechaOpcional(valor) {
  if (valor === undefined) return undefined;
  if (valor === null || valor === "") return null;

  const texto = String(valor);

  return /^\d{4}-\d{2}-\d{2}$/.test(texto) && !Number.isNaN(new Date(`${texto}T00:00:00Z`).getTime())
    ? texto
    : false;
}

/**
 * Responsable del ítem: un usuario del sistema (`asignado_a`) o una persona externa (`externo_email`
 * y, opcionalmente, `externo_nombre`). Devuelve null si el cuerpo no trae asignación (no se toca),
 * { campos } con lo que hay que guardar, o { error }. Sin ninguno de los dos queda sin asignar.
 */
async function leerAsignacion(cuerpo) {
  const trae = ["asignado_a", "externo_email", "externo_nombre"].some((k) => k in cuerpo);

  if (!trae) return null;

  const email = limpiar(cuerpo.externo_email, 200);

  if (email) {
    if (!EMAIL_VALIDO.test(email)) {
      return { error: "El correo de la persona externa no es válido" };
    }

    return {
      campos: {
        asignado_a: null,
        asignado_externo_nombre: limpiar(cuerpo.externo_nombre, 120),
        asignado_externo_email: email.toLowerCase()
      }
    };
  }

  if (cuerpo.asignado_a) {
    const usuario = await db("users").where({ id: Number(cuerpo.asignado_a) }).first("id");

    if (!usuario) {
      return { error: "El usuario seleccionado no existe" };
    }

    return {
      campos: { asignado_a: usuario.id, asignado_externo_nombre: null, asignado_externo_email: null }
    };
  }

  return { campos: { asignado_a: null, asignado_externo_nombre: null, asignado_externo_email: null } };
}

const consultaAperturas = () =>
  db("aperturas as a")
    .leftJoin("connections as c", "c.id", "a.connection_id")
    .leftJoin("empresas as e", "e.id", "a.empresa_id")
    .leftJoin("users as u", "u.id", "a.creado_por")
    .select(
      "a.id",
      "a.nombre",
      "a.connection_id",
      "a.empresa_id",
      "a.formato",
      "a.estado",
      "a.notas",
      "a.creado_por",
      "a.created_at",
      "a.updated_at",
      db.raw("to_char(a.fecha_apertura, 'YYYY-MM-DD') AS fecha_apertura"),
      "c.codLocal as local_codigo",
      "c.name as local_nombre",
      "e.nombre as empresa_nombre",
      "u.full_name as creado_por_nombre",
      db.raw("(SELECT COUNT(*) FROM apertura_items i WHERE i.apertura_id = a.id)::int AS total_items"),
      db.raw("(SELECT COUNT(*) FROM apertura_items i WHERE i.apertura_id = a.id AND i.completado)::int AS items_completados"),
      db.raw(`(SELECT COUNT(*) FROM apertura_items i
               WHERE i.apertura_id = a.id AND NOT i.completado
                 AND i.fecha_limite < (now() AT TIME ZONE 'America/Santiago')::date)::int AS items_vencidos`)
    );

const consultaItems = () =>
  db("apertura_items as i")
    .leftJoin("users as ua", "ua.id", "i.asignado_a")
    .leftJoin("users as uc", "uc.id", "i.completado_por")
    .select(
      "i.id",
      "i.apertura_id",
      "i.plantilla_id",
      "i.clave",
      "i.grupo",
      "i.titulo",
      "i.descripcion",
      "i.orden",
      "i.completado",
      "i.completado_at",
      "i.detectado",
      "i.asignado_a",
      "i.asignado_externo_nombre",
      "i.asignado_externo_email",
      "i.notificado_at",
      db.raw("EXISTS (SELECT 1 FROM apertura_item_respaldos r WHERE r.item_id = i.id) AS tiene_respaldo"),
      db.raw("(SELECT r.nombre_archivo FROM apertura_item_respaldos r WHERE r.item_id = i.id) AS respaldo_nombre"),
      db.raw("to_char(i.fecha_limite, 'YYYY-MM-DD') AS fecha_limite"),
      db.raw("(i.fecha_limite < (now() AT TIME ZONE 'America/Santiago')::date AND NOT i.completado) AS vencido"),
      "ua.full_name as usuario_nombre",
      "ua.email as usuario_email",
      "uc.full_name as completado_por_nombre"
    )
    .orderBy("i.orden")
    .orderBy("i.id");

async function validarLocal(connectionId, excluirAperturaId = null, trx = db) {
  const local = await trx("connections").where({ id: connectionId, cerrado: false }).first();

  if (!local) {
    return { error: "El local seleccionado no existe o está cerrado" };
  }

  const consulta = trx("aperturas").where({ connection_id: connectionId, estado: "EN_PREPARACION" });

  if (excluirAperturaId) consulta.whereNot({ id: excluirAperturaId });

  if (await consulta.first("id")) {
    return { error: "Ese local ya tiene una apertura en preparación" };
  }

  return { local };
}

/* =====================================================
   GET /aperturas/usuarios
   Usuarios a los que se puede asignar un ítem.
===================================================== */

router.get("/usuarios", async (_req, res) => {
  try {
    res.json(await db("users").select("id", "full_name", "email", "role").orderBy("full_name"));
  } catch (error) {
    console.error("Error listando usuarios para aperturas:", error);
    res.status(500).json({ error: "Error obteniendo usuarios" });
  }
});

/* =====================================================
   GET /aperturas/externos
   Personas externas ya asignadas en cualquier apertura, para elegirlas de nuevo.
===================================================== */

router.get("/externos", async (_req, res) => {
  try {
    res.json(await listarExternos(db));
  } catch (error) {
    console.error("Error listando personas externas de aperturas:", error);
    res.status(500).json({ error: "Error obteniendo las personas externas" });
  }
});

/* =====================================================
   GET /aperturas   ?estado=EN_PREPARACION,ABIERTA
===================================================== */

router.get("/", async (req, res) => {
  try {
    const consulta = consultaAperturas()
      .orderByRaw("CASE a.estado WHEN 'EN_PREPARACION' THEN 1 WHEN 'ABIERTA' THEN 2 ELSE 3 END")
      .orderByRaw("a.fecha_apertura ASC NULLS LAST")
      .orderBy("a.id", "desc");

    if (req.query.estado) {
      const estados = String(req.query.estado).split(",").map((e) => e.trim().toUpperCase()).filter(Boolean);
      if (estados.length) consulta.whereIn("a.estado", estados);
    }

    res.json(await consulta);
  } catch (error) {
    console.error("Error listando aperturas:", error);
    res.status(500).json({ error: "Error listando aperturas" });
  }
});

/* =====================================================
   POST /aperturas
   BODY: { nombre?, connection_id?, empresa_id?, formato?, fecha_apertura?, notas?, usar_plantilla? }
   Con un local existente, el nombre, la empresa y el formato se toman de él si no se indican y se
   marcan los ítems que sus datos ya cumplen.
===================================================== */

router.post("/", async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const resultado = await db.transaction(async (trx) => {
      let local = null;

      if (cuerpo.connection_id) {
        const validado = await validarLocal(Number(cuerpo.connection_id), null, trx);
        if (validado.error) return { status: 409, error: validado.error };
        local = validado.local;
      }

      const nombre = limpiar(cuerpo.nombre, 200) || local?.name;

      if (!nombre) {
        return { status: 400, error: "Debe indicar el nombre del local" };
      }

      const formato = limpiar(cuerpo.formato, 20)?.toUpperCase() || local?.formato || null;

      if (formato && !FORMATOS.includes(formato)) {
        return { status: 400, error: "El formato no es válido" };
      }

      const empresaId = cuerpo.empresa_id ? Number(cuerpo.empresa_id) : local?.empresa_id || null;

      if (empresaId && !(await trx("empresas").where({ id: empresaId }).first("id"))) {
        return { status: 400, error: "La empresa seleccionada no existe" };
      }

      const fecha = fechaOpcional(cuerpo.fecha_apertura);

      if (fecha === false) {
        return { status: 400, error: "La fecha de apertura no es válida" };
      }

      const [apertura] = await trx("aperturas")
        .insert({
          nombre,
          connection_id: local?.id ?? null,
          empresa_id: empresaId,
          formato,
          fecha_apertura: fecha ?? null,
          notas: limpiar(cuerpo.notas, 5000),
          creado_por: req.user.id
        })
        .returning("id");

      const aperturaId = apertura.id ?? apertura;

      if (cuerpo.usar_plantilla !== false) {
        const cumplidas = local ? await detectarClaves(local.id, trx) : new Set();
        const ahora = new Date();

        const plantilla = await trx("apertura_item_plantilla").orderBy("orden").orderBy("id");

        if (plantilla.length) await trx("apertura_items").insert(
          plantilla.map((t) => {
            const detectado = Boolean(t.clave) && cumplidas.has(t.clave);

            return {
              apertura_id: aperturaId,
              plantilla_id: t.id,
              clave: t.clave,
              grupo: t.grupo,
              titulo: t.titulo,
              descripcion: t.descripcion,
              orden: t.orden,
              // Por defecto el responsable es quien crea la apertura
              asignado_a: req.user.id,
              completado: detectado,
              completado_at: detectado ? ahora : null,
              detectado
            };
          })
        );
      }

      return { status: 201, id: aperturaId };
    });

    if (resultado.error) {
      return res.status(resultado.status).json({ error: resultado.error });
    }

    res.status(201).json({ id: resultado.id });
  } catch (error) {
    console.error("Error creando apertura:", error);
    res.status(500).json({ error: "Error creando la apertura" });
  }
});

/* =====================================================
   GET /aperturas/:id
===================================================== */

router.get("/:id", async (req, res) => {
  try {
    const apertura = await consultaAperturas().where("a.id", req.params.id).first();

    if (!apertura) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    const items = await consultaItems().where("i.apertura_id", apertura.id);

    res.json({ ...apertura, items });
  } catch (error) {
    console.error("Error obteniendo apertura:", error);
    res.status(500).json({ error: "Error obteniendo la apertura" });
  }
});

/* =====================================================
   PUT /aperturas/:id
   Edita nombre, local vinculado, empresa, formato, fecha de apertura (null = Pendiente) y notas.
===================================================== */

router.put("/:id", async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const existente = await db("aperturas").where({ id: req.params.id }).first();

    if (!existente) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    const cambios = { updated_at: db.fn.now() };

    if ("nombre" in cuerpo) {
      const nombre = limpiar(cuerpo.nombre, 200);
      if (!nombre) return res.status(400).json({ error: "Debe indicar el nombre del local" });
      cambios.nombre = nombre;
    }

    if ("connection_id" in cuerpo) {
      if (cuerpo.connection_id) {
        const validado = await validarLocal(Number(cuerpo.connection_id), existente.id);
        if (validado.error) return res.status(409).json({ error: validado.error });
        cambios.connection_id = validado.local.id;
      } else {
        cambios.connection_id = null;
      }
    }

    if ("empresa_id" in cuerpo) {
      if (cuerpo.empresa_id && !(await db("empresas").where({ id: Number(cuerpo.empresa_id) }).first("id"))) {
        return res.status(400).json({ error: "La empresa seleccionada no existe" });
      }
      cambios.empresa_id = cuerpo.empresa_id ? Number(cuerpo.empresa_id) : null;
    }

    if ("formato" in cuerpo) {
      const formato = limpiar(cuerpo.formato, 20)?.toUpperCase() || null;
      if (formato && !FORMATOS.includes(formato)) return res.status(400).json({ error: "El formato no es válido" });
      cambios.formato = formato;
    }

    if ("fecha_apertura" in cuerpo) {
      const fecha = fechaOpcional(cuerpo.fecha_apertura);
      if (fecha === false) return res.status(400).json({ error: "La fecha de apertura no es válida" });
      cambios.fecha_apertura = fecha;
    }

    if ("notas" in cuerpo) {
      cambios.notas = limpiar(cuerpo.notas, 5000);
    }

    await db("aperturas").where({ id: existente.id }).update(cambios);

    res.json({ message: "Apertura actualizada" });
  } catch (error) {
    console.error("Error actualizando apertura:", error);
    res.status(500).json({ error: "Error actualizando la apertura" });
  }
});

/* =====================================================
   PATCH /aperturas/:id/estado   BODY: { estado }
===================================================== */

router.patch("/:id/estado", async (req, res) => {
  try {
    const estado = String(req.body?.estado || "").toUpperCase();

    if (!ESTADOS_APERTURA.includes(estado)) {
      return res.status(400).json({ error: "El estado no es válido" });
    }

    const apertura = await db("aperturas").where({ id: req.params.id }).first();

    if (!apertura) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    // Volver a preparar una apertura no puede chocar con otra en preparación del mismo local
    if (estado === "EN_PREPARACION" && apertura.connection_id) {
      const validado = await validarLocal(apertura.connection_id, apertura.id);
      if (validado.error) return res.status(409).json({ error: validado.error });
    }

    await db("aperturas").where({ id: apertura.id }).update({ estado, updated_at: db.fn.now() });

    res.json({ message: "Estado actualizado", estado });
  } catch (error) {
    console.error("Error cambiando el estado de la apertura:", error);
    res.status(500).json({ error: "Error cambiando el estado" });
  }
});

/* =====================================================
   POST /aperturas/:id/detectar
   Marca los ítems de la plantilla que los datos del local vinculado ya cumplen (no desmarca nada).
===================================================== */

router.post("/:id/detectar", async (req, res) => {
  try {
    const apertura = await db("aperturas").where({ id: req.params.id }).first();

    if (!apertura) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    if (!apertura.connection_id) {
      return res.status(400).json({ error: "La apertura aún no está vinculada a un local de la plataforma" });
    }

    const claves = [...(await detectarClaves(apertura.connection_id))];

    const marcados = claves.length
      ? await db("apertura_items")
          .where({ apertura_id: apertura.id, completado: false })
          .whereIn("clave", claves)
          .update({ completado: true, completado_at: db.fn.now(), completado_por: null, detectado: true, updated_at: db.fn.now() })
      : 0;

    res.json({ marcados });
  } catch (error) {
    console.error("Error detectando avance de la apertura:", error);
    res.status(500).json({ error: "Error revisando el avance" });
  }
});

/* =====================================================
   DELETE /aperturas/:id   (solo Admin)
===================================================== */

router.delete("/:id", allowRoles("Admin"), async (req, res) => {
  try {
    const borradas = await db("aperturas").where({ id: req.params.id }).delete();

    if (!borradas) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    res.json({ message: "Apertura eliminada" });
  } catch (error) {
    console.error("Error eliminando apertura:", error);
    res.status(500).json({ error: "Error eliminando la apertura" });
  }
});

/* =====================================================
   ÍTEMS
===================================================== */

// Resultado de un envío de correo para devolverlo junto con el cambio que lo motivó
async function enviarYResumir(itemId) {
  const envio = await notificarItem(itemId);
  return envio.ok ? { enviado: true, destinatario: envio.destinatario } : { enviado: false, error: envio.error };
}

/** POST /aperturas/:id/items   BODY: { titulo, descripcion?, grupo?, fecha_limite?, asignado_a? | externo_email?, notificar? } */
router.post("/:id/items", async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const apertura = await db("aperturas").where({ id: req.params.id }).first("id");

    if (!apertura) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    const titulo = limpiar(cuerpo.titulo, 200);

    if (!titulo) {
      return res.status(400).json({ error: "Debe indicar el título del ítem" });
    }

    const fecha = fechaOpcional(cuerpo.fecha_limite);

    if (fecha === false) {
      return res.status(400).json({ error: "La fecha límite no es válida" });
    }

    const asignacion = await leerAsignacion(cuerpo);

    if (asignacion?.error) {
      return res.status(400).json({ error: asignacion.error });
    }

    const grupo = limpiar(cuerpo.grupo, 60);
    const descripcion = limpiar(cuerpo.descripcion, 5000);

    // El ítem entra a la lista estándar y se agrega a esta apertura y a todas las que están en
    // preparación; así las aperturas nuevas también lo traen. Completado, responsable y fecha límite
    // son propios de cada apertura: en las demás el responsable por defecto es su creador.
    const itemId = await db.transaction(async (trx) => {
      const { maximo } = await trx("apertura_item_plantilla").max("orden as maximo").first();
      const orden = Number(maximo || 0) + 1;

      const [plantilla] = await trx("apertura_item_plantilla")
        .insert({ grupo, titulo, descripcion, orden })
        .returning("id");

      const plantillaId = plantilla.id ?? plantilla;

      const [item] = await trx("apertura_items")
        .insert({
          apertura_id: apertura.id,
          plantilla_id: plantillaId,
          grupo,
          titulo,
          descripcion,
          orden,
          fecha_limite: fecha ?? null,
          // Sin indicación, el responsable por defecto es quien lo crea
          ...(asignacion ? asignacion.campos : { asignado_a: req.user.id })
        })
        .returning("id");

      const otras = await trx("aperturas")
        .where({ estado: "EN_PREPARACION" })
        .whereNot({ id: apertura.id })
        .select("id", "creado_por");

      if (otras.length) {
        await trx("apertura_items").insert(
          otras.map((otra) => ({
            apertura_id: otra.id,
            plantilla_id: plantillaId,
            grupo,
            titulo,
            descripcion,
            orden,
            asignado_a: otra.creado_por
          }))
        );
      }

      return item.id ?? item;
    });

    const correo = cuerpo.notificar ? await enviarYResumir(itemId) : undefined;

    res.status(201).json({ id: itemId, correo });
  } catch (error) {
    console.error("Error creando ítem de apertura:", error);
    res.status(500).json({ error: "Error creando el ítem" });
  }
});

/** PUT /aperturas/items/:itemId   Edita título, detalle, grupo, fecha límite y responsable; con notificar envía el correo. */
router.put("/items/:itemId", async (req, res) => {
  try {
    const cuerpo = req.body || {};
    const item = await db("apertura_items").where({ id: req.params.itemId }).first("id", "plantilla_id", "completado");

    if (!item) {
      return res.status(404).json({ error: "Ítem no encontrado" });
    }

    if (item.completado) {
      return res.status(409).json({ error: "El ítem ya está completado: desmárquelo para poder editarlo" });
    }

    const cambios = { updated_at: db.fn.now() };

    // Título, detalle y grupo son de la lista estándar: el cambio vale para todas las aperturas
    const compartidos = {};

    if ("titulo" in cuerpo) {
      const titulo = limpiar(cuerpo.titulo, 200);
      if (!titulo) return res.status(400).json({ error: "Debe indicar el título del ítem" });
      compartidos.titulo = titulo;
    }

    if ("descripcion" in cuerpo) compartidos.descripcion = limpiar(cuerpo.descripcion, 5000);
    if ("grupo" in cuerpo) compartidos.grupo = limpiar(cuerpo.grupo, 60);

    Object.assign(cambios, compartidos);

    if ("fecha_limite" in cuerpo) {
      const fecha = fechaOpcional(cuerpo.fecha_limite);
      if (fecha === false) return res.status(400).json({ error: "La fecha límite no es válida" });
      cambios.fecha_limite = fecha;
    }

    const asignacion = await leerAsignacion(cuerpo);

    if (asignacion?.error) {
      return res.status(400).json({ error: asignacion.error });
    }

    if (asignacion) {
      Object.assign(cambios, asignacion.campos);
      // Cambió el responsable: el aviso anterior ya no corresponde
      cambios.notificado_at = null;
    }

    await db.transaction(async (trx) => {
      await trx("apertura_items").where({ id: item.id }).update(cambios);

      if (item.plantilla_id && Object.keys(compartidos).length) {
        await trx("apertura_items")
          .where({ plantilla_id: item.plantilla_id })
          .whereNot({ id: item.id })
          .update({ ...compartidos, updated_at: db.fn.now() });

        await trx("apertura_item_plantilla")
          .where({ id: item.plantilla_id })
          .update({ ...compartidos, updated_at: db.fn.now() });
      }
    });

    const correo = cuerpo.notificar ? await enviarYResumir(item.id) : undefined;

    res.json({ message: "Ítem actualizado", correo });
  } catch (error) {
    console.error("Error actualizando ítem de apertura:", error);
    res.status(500).json({ error: "Error actualizando el ítem" });
  }
});

/** PATCH /aperturas/items/:itemId/completado   BODY: { completado: true|false } */
router.patch("/items/:itemId/completado", async (req, res) => {
  try {
    if (typeof req.body?.completado !== "boolean") {
      return res.status(400).json({ error: "completado debe ser verdadero o falso" });
    }

    const completado = req.body.completado;

    const actualizados = await db("apertura_items")
      .where({ id: req.params.itemId })
      .update({
        completado,
        completado_at: completado ? db.fn.now() : null,
        completado_por: completado ? req.user.id : null,
        detectado: false,
        updated_at: db.fn.now()
      });

    if (!actualizados) {
      return res.status(404).json({ error: "Ítem no encontrado" });
    }

    res.json({ completado });
  } catch (error) {
    console.error("Error marcando ítem de apertura:", error);
    res.status(500).json({ error: "Error actualizando el ítem" });
  }
});

/** POST /aperturas/items/:itemId/notificar   Envía el correo al responsable del ítem. */
router.post("/items/:itemId/notificar", async (req, res) => {
  try {
    const envio = await notificarItem(req.params.itemId);

    if (!envio.ok) {
      return res.status(envio.status).json({ error: envio.error });
    }

    res.json({ message: `Correo enviado a ${envio.destinatario}`, destinatario: envio.destinatario });
  } catch (error) {
    console.error("Error notificando ítem de apertura:", error);
    res.status(500).json({ error: "Error enviando el correo" });
  }
});

/* =====================================================
   IMAGEN DE RESPALDO DE UN ÍTEM (opcional, una por ítem)
===================================================== */

const MAX_IMAGEN_BYTES = 8 * 1024 * 1024;

const subirImagen = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGEN_BYTES, files: 1 }
}).single("file");

// El tipo se comprueba por los primeros bytes del archivo, no solo por lo que declara el navegador
function tipoDeImagen(buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";

  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }

  return null;
}

/** PUT /aperturas/items/:itemId/respaldo   multipart con el campo «file» (JPG o PNG, hasta 8 MB). Reemplaza la anterior. */
router.put("/items/:itemId/respaldo", (req, res) => {
  subirImagen(req, res, async (err) => {
    if (err) {
      return res.status(400).json({
        error: err.code === "LIMIT_FILE_SIZE" ? "La imagen supera el máximo de 8 MB" : "Error recibiendo la imagen"
      });
    }

    try {
      const archivo = req.file;

      if (!archivo) {
        return res.status(400).json({ error: "Debe seleccionar una imagen" });
      }

      const tipo = tipoDeImagen(archivo.buffer);

      if (!tipo) {
        return res.status(400).json({ error: "Solo se permiten imágenes JPG o PNG" });
      }

      if (!(await db("apertura_items").where({ id: req.params.itemId }).first("id"))) {
        return res.status(404).json({ error: "Ítem no encontrado" });
      }

      const fila = {
        nombre_archivo: Buffer.from(archivo.originalname, "latin1").toString("utf8").slice(0, 255),
        tipo,
        tamano: archivo.size,
        contenido: archivo.buffer,
        subido_por: req.user.id,
        created_at: db.fn.now()
      };

      await db("apertura_item_respaldos")
        .insert({ item_id: req.params.itemId, ...fila })
        .onConflict("item_id")
        .merge();

      res.json({ message: "Imagen de respaldo guardada", nombre_archivo: fila.nombre_archivo });
    } catch (error) {
      console.error("Error guardando la imagen de respaldo:", error);
      res.status(500).json({ error: "Error guardando la imagen" });
    }
  });
});

/** GET /aperturas/items/:itemId/respaldo   Devuelve la imagen. */
router.get("/items/:itemId/respaldo", async (req, res) => {
  try {
    const respaldo = await db("apertura_item_respaldos").where({ item_id: req.params.itemId }).first();

    if (!respaldo) {
      return res.status(404).json({ error: "El ítem no tiene imagen de respaldo" });
    }

    res.setHeader("Content-Type", respaldo.tipo);
    res.setHeader("Content-Length", respaldo.contenido.length);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(respaldo.nombre_archivo)}`);
    res.send(respaldo.contenido);
  } catch (error) {
    console.error("Error obteniendo la imagen de respaldo:", error);
    res.status(500).json({ error: "Error obteniendo la imagen" });
  }
});

/** DELETE /aperturas/items/:itemId/respaldo */
router.delete("/items/:itemId/respaldo", async (req, res) => {
  try {
    const borradas = await db("apertura_item_respaldos").where({ item_id: req.params.itemId }).delete();

    if (!borradas) {
      return res.status(404).json({ error: "El ítem no tiene imagen de respaldo" });
    }

    res.json({ message: "Imagen de respaldo eliminada" });
  } catch (error) {
    console.error("Error eliminando la imagen de respaldo:", error);
    res.status(500).json({ error: "Error eliminando la imagen" });
  }
});

/* =====================================================
   GET /aperturas/:id/informe   Informe de la apertura en PDF
===================================================== */

router.get("/:id/informe", async (req, res) => {
  try {
    const apertura = await consultaAperturas().where("a.id", req.params.id).first();

    if (!apertura) {
      return res.status(404).json({ error: "Apertura no encontrada" });
    }

    const items = await consultaItems().where("i.apertura_id", apertura.id);

    const filas = await db("apertura_item_respaldos as r")
      .join("apertura_items as i", "i.id", "r.item_id")
      .leftJoin("users as u", "u.id", "r.subido_por")
      .where("i.apertura_id", apertura.id)
      .select("r.item_id", "r.contenido", "r.tipo", "r.nombre_archivo", "r.created_at", "u.full_name as subido_por_nombre");

    const respaldos = new Map(filas.map((f) => [Number(f.item_id), f]));

    const pdf = await generarInformeApertura({
      apertura,
      items: items.map((i) => ({ ...i, id: Number(i.id) })),
      respaldos,
      generadoPor: req.user.full_name || req.user.username || ""
    });

    const nombre = `Informe_apertura_${String(apertura.nombre).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || apertura.id}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", pdf.length);
    res.setHeader("Content-Disposition", `inline; filename="${nombre}"; filename*=UTF-8''${encodeURIComponent(nombre)}`);
    res.send(pdf);
  } catch (error) {
    console.error("Error generando el informe de apertura:", error);
    res.status(500).json({ error: "Error generando el informe" });
  }
});

/**
 * DELETE /aperturas/items/:itemId
 * Sin parámetros quita el ítem solo de esa apertura. Con ?todas=1 (solo Admin) lo quita de todas las
 * aperturas y de la lista estándar, así que tampoco lo traerán las aperturas nuevas.
 */
router.delete("/items/:itemId", async (req, res) => {
  try {
    const todas = req.query.todas === "1";

    if (todas && req.user.role !== "Admin") {
      return res.status(403).json({ error: "Solo un administrador puede quitar un ítem de todas las aperturas" });
    }

    const item = await db("apertura_items").where({ id: req.params.itemId }).first("id", "plantilla_id");

    if (!item) {
      return res.status(404).json({ error: "Ítem no encontrado" });
    }

    if (todas && item.plantilla_id) {
      // Los ítems de cada apertura se borran en cascada
      await db("apertura_item_plantilla").where({ id: item.plantilla_id }).delete();
    } else {
      await db("apertura_items").where({ id: item.id }).delete();
    }

    res.json({ message: "Ítem eliminado" });
  } catch (error) {
    console.error("Error eliminando ítem de apertura:", error);
    res.status(500).json({ error: "Error eliminando el ítem" });
  }
});

export default router;
