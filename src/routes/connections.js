// src/routes/connections.js
import express from "express";
import mgmtDb from "../db/adminDb.js";
import sql from "mssql";
import { requireAuth } from "../middleware/auth.js";
import { getConnectionById } from "../db/connections.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import { logMenuChange } from "../services/menuLogs.service.js";


const router = express.Router();

router.use(requireAuth);

/**
 * ============================================================
 * GET /connections/logs
 *
 * Historial de cambios de Horarios Base, Artículos y Menú Locales,
 * para la solapa "Logs" de Administración de Locales. No incluye
 * altas/ediciones/baja/estado/características de la ficha del local
 * (eso pertenece a la administración de Locales, no a esta pantalla).
 * ============================================================
 */
// No todos los ambientes tienen la columna articulos.nombre; se detecta una vez y,
// si falta, se usa la descripción del artículo como nombre.
let articulosTieneNombre;

async function expresionNombreArticulo() {
  if (articulosTieneNombre === undefined) {
    const resultado = await mgmtDb.raw(
      "select 1 from information_schema.columns where table_name = 'articulos' and column_name = 'nombre' limit 1",
    );
    articulosTieneNombre = resultado.rows.length > 0;
  }

  return articulosTieneNombre ? "a.nombre" : "a.descripcion";
}

router.get("/logs", allowRoles("Admin", "Comercial", "Zonal"), async (req, res) => {
  try {
    const { date_from, date_to, usuario, local } = req.query;
    const nombreArticulo = await expresionNombreArticulo();

    const query = mgmtDb("menu_logs as l")
      .leftJoin("connections as c", function () {
        this.on(
          mgmtDb.raw(
            `(l.entidad = 'horario_base' AND l.entidad_id = CAST(c.id AS TEXT)) OR (l.entidad = 'menu_local' AND l.entidad_id = CAST(c."codLocal" AS TEXT))`,
          ),
        );
      })
      .leftJoin("articulos as a", function () {
        this.on(
          mgmtDb.raw(
            `l.entidad = 'articulo' AND (CAST(a.id AS TEXT) = l.entidad_id OR a.codigo = l.entidad_id)`,
          ),
        );
      })
      .whereIn("l.entidad", ["horario_base", "articulo", "menu_local"])
      .select(
        "l.id",
        "l.created_at",
        "l.entidad",
        "l.entidad_id",
        "l.campo",
        "l.valor_anterior",
        "l.valor_nuevo",
        "l.usuario",
        "l.rol",
        "c.name as local_nombre",
        "c.codLocal as codlocal",
        mgmtDb.raw(`${nombreArticulo} as articulo_nombre`),
        "a.codigo as articulo_codigo",
      )
      .orderBy("l.created_at", "desc");

    if (date_from) query.where("l.created_at", ">=", `${date_from} 00:00:00`);
    if (date_to) query.where("l.created_at", "<=", `${date_to} 23:59:59`);
    if (usuario) query.whereILike("l.usuario", `%${usuario}%`);

    if (local) {
      query.where(function () {
        this.whereILike("c.name", `%${local}%`).orWhereRaw(
          `CAST(c."codLocal" AS TEXT) ILIKE ?`,
          [`%${local}%`],
        );
      });
    }

    const rows = await query.limit(1000);

    res.json({ success: true, data: rows });
  } catch (err) {
    console.error("ERROR OBTENIENDO LOGS DE LOCALES:", err);
    res.status(500).json({ success: false, message: "Error al obtener logs" });
  }
});

// Obtener locales sin zonal asignado
router.get("/zonal/id/:userId",  async (req, res) => {
  try {
    const result = await mgmtDb("connections")
      .select("codLocal", "name","zonal","empresa_id")
      .where("cerrado", false)
      .where(function () {
        this.whereNull("zonal")
            .orWhere("zonal", req.params.userId);
      })
      .orderBy("name");

    // normalizar salida
    const data = result.map(l => ({
      codLocal: l.codLocal,
      name: l.name,
      asignado: l.zonal === Number(req.params.userId)
    }));

    res.json(data);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error obteniendo locales' });
  }
});


// listar conexiones
router.get("/", async (req, res) => {
  const userId = req.user.id;
  const role = req.user.role;

  // Los locales cerrados no se listan
  let query = `SELECT c.id, c.name, c.host, c.created_by, c.created_at, c."codLocal", c.empresa_id FROM connections c WHERE c.cerrado = false`;
  const params = [];

  if (role === "Zonal") {
    query += ` AND c.zonal = ?`;
    params.push(userId);
  }
    
  const conns = await mgmtDb.raw(query, params);
  res.json(conns.rows);
});

/* SUGERENCIAS: categorías y claves ya usadas en caracteristicas de otros locales */
router.get("/caracteristicas/sugerencias", async (req, res) => {
  try {
    const categoriasResult = await mgmtDb.raw(`
      SELECT DISTINCT jsonb_object_keys(caracteristicas) AS nombre
      FROM connections
      WHERE caracteristicas IS NOT NULL AND caracteristicas != '{}'::jsonb
      ORDER BY 1
    `);

    const clavesResult = await mgmtDb.raw(`
      SELECT DISTINCT k2 AS nombre
      FROM connections c
      CROSS JOIN LATERAL jsonb_each(c.caracteristicas) AS cat(categoria, valores)
      CROSS JOIN LATERAL jsonb_object_keys(cat.valores) AS k2
      WHERE c.caracteristicas IS NOT NULL AND c.caracteristicas != '{}'::jsonb
      ORDER BY 1
    `);

    res.json({
      categorias: categoriasResult.rows.map(r => r.nombre),
      claves: clavesResult.rows.map(r => r.nombre)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error obteniendo sugerencias." });
  }
});

/* LISTAR CONNECTIONS (con filtros opcionales) */
router.get("/paneladmin",  async (req, res) => {
  try {
    const { search = "", kiosko, kds, llamador } = req.query;

    const query = mgmtDb("connections")
      .select("id", "name", "host", "codLocal", "zonal",
        "kiosko", "ck", "kds", "c_kds", "llamador", "c_llamador", "created_at","activo", "rut", "razon_social","empresa_id", "formato", "caracteristicas")
      // Estado de la incidencia más relevante del local, para mostrar un icono junto al nombre:
      // Abierta > En seguimiento > Resuelta (esta última solo si se resolvió en los últimos 7 días).
      .select(mgmtDb.raw(`(
        SELECT e.codigo
        FROM incidencias i
        JOIN estados e ON e.id = i.estado_id
        WHERE i.connection_id = connections.id
          AND (e.codigo <> 'RESUELTA' OR i.resuelta_at >= now() - interval '7 days')
        ORDER BY CASE e.codigo WHEN 'ABIERTA' THEN 1 WHEN 'EN_SEGUIMIENTO' THEN 2 ELSE 3 END, i.fecha_incidencia DESC
        LIMIT 1
      ) AS incidencia_estado`))
      .select(mgmtDb.raw(`(
        SELECT COUNT(*)::int
        FROM incidencias i
        JOIN estados e ON e.id = i.estado_id
        WHERE i.connection_id = connections.id AND e.codigo <> 'RESUELTA'
      ) AS incidencias_pendientes`))
      .where("cerrado", false)
      .orderBy("name", "asc");

    if (search) {
      query.where((q) => {
        q.whereILike("name", `%${search}%`)
          .orWhereILike("host", `%${search}%`)
          .orWhereRaw(`CAST("codLocal" AS TEXT) ILIKE ?`, [`%${search}%`]);
      });
    }

    if (kiosko !== undefined && kiosko !== "") {
      query.andWhere("kiosko", kiosko === "true");
    }

    if (kds !== undefined && kds !== "") {
      query.andWhere("kds", kds === "true");
    }

    if (llamador !== undefined && llamador !== "") {
      query.andWhere("llamador", llamador === "true");
    }

    const data = await query;
    res.json(data);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error obteniendo connections" });
  }
});

// GET DETALLE LOCAL

router.get("/detalle/:id",  async (req, res) => {

  try {

    const { id } = req.params;

    const local = await mgmtDb("connections as c")

      // 🔥 usuario zonal
      .leftJoin("users as u", "u.id", "c.zonal")
      .select(
        "c.id",
        "c.name",
        "c.host",
        "c.codLocal",
        "c.rut",
        "c.razon_social",
        "c.kiosko",
        "c.ck",
        "c.kds",
        "c.c_kds",
        "c.llamador",
        "c.c_llamador",
        "c.activo",
        "c.created_at",
        // 🔥 zonal
        "u.id as zonal_id",
        "u.full_name as zonal_nombre",
        "u.email as zonal_email",
        "c.rut as rut",
        "c.razon_social as razon_social",
        "c.empresa_id",
        "c.formato"
      )
      .where("c.id", id)
      .first();

    if (!local) {
      return res.status(404).json({
        error: "Local no encontrado"
      });
    }

    res.json(local);

  } catch (error) {

    console.error(error);

    res.status(500).json({
      error: "Error obteniendo detalle"
    });
  }
});

// ✅ Crear conexión
router.post("/",  async (req, res) => {
  try {
    const payload = normalizarBody(req.body);

    const [row] = await mgmtDb("connections")
      .insert(payload)
      .returning("*");

    await logMenuChange({
      entidad: "connection",
      entidadId: row.id,
      campo: "alta_local",
      valorAnterior: null,
      valorNuevo: `${row.name} (codLocal ${row.codLocal}, host ${row.host})`,
      usuario: req.user.username,
      rol: req.user.role,
    });

    res.status(201).json(row);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error creando registro" });
  }
});

// ✅ Editar conexión
router.put("/:id", async (req, res) => {
  try {
    const anterior = await mgmtDb("connections")
      .where({ id: req.params.id })
      .first();

    const payload = normalizarBody(req.body);

    const [row] = await mgmtDb("connections")
      .where({ id: req.params.id })
      .update(payload)
      .returning("*");

    if (anterior) {
      for (const campo of Object.keys(payload)) {
        const valorAnterior = anterior[campo];
        const valorNuevo = payload[campo];

        if (String(valorAnterior ?? "") !== String(valorNuevo ?? "")) {
          await logMenuChange({
            entidad: "connection",
            entidadId: req.params.id,
            campo,
            valorAnterior,
            valorNuevo,
            usuario: req.user.username,
            rol: req.user.role,
          });
        }
      }
    }

    res.json(row);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error actualizando registro" });
  }
});

// ✅ Editar características (JSON libre: RAM, disco, tarjeta de video, etc.)
router.put("/:id/caracteristicas", async (req, res) => {
  try {
    const { caracteristicas } = req.body;

    if (
      typeof caracteristicas !== "object" ||
      caracteristicas === null ||
      Array.isArray(caracteristicas)
    ) {
      return res.status(400).json({ error: "caracteristicas debe ser un objeto." });
    }

    const anterior = await mgmtDb("connections")
      .where({ id: req.params.id })
      .first();

    if (!anterior) {
      return res.status(404).json({ error: "Local no encontrado." });
    }

    const [row] = await mgmtDb("connections")
      .where({ id: req.params.id })
      .update({ caracteristicas: JSON.stringify(caracteristicas) })
      .returning("*");

    await logMenuChange({
      entidad: "connection",
      entidadId: req.params.id,
      campo: "caracteristicas",
      valorAnterior: JSON.stringify(anterior.caracteristicas ?? {}),
      valorNuevo: JSON.stringify(caracteristicas),
      usuario: req.user.username,
      rol: req.user.role,
    });

    res.json(row);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error actualizando características." });
  }
});

// ✅ Obtener detalle
router.get("/:id", async (req, res) => {
  try {
    const conn = await mgmtDb("connections").where({ id: req.params.id }).first();
    if (!conn) return res.status(404).json({ error: "no existe" });
    delete conn.password_enc;
    res.json(conn);
  } catch {
    res.status(500).json({ error: "Error al obtener conexión" });
  }
});

router.patch("/estado/:id", async (req, res) => {
  const { id } = req.params;
  const { activo } = req.body;
  const user = req.user;

  if (typeof activo !== "boolean") {
    return res.status(400).json({ error: "activo debe ser boolean" });
  }

  await mgmtDb("connections").where({ id }).update({ activo });

  await logMenuChange({
    entidad: "connection",
    entidadId: id,
    campo: "activo",
    valorAnterior: !activo,
    valorNuevo: activo,
    usuario: user.username,
    rol: user.role,
  });

  res.json({ ok: true });
});

// ✅ Cerrar local (reemplaza al eliminar): el local cerró definitivamente. Deja de aparecer en
// todos los listados y procesos pero conserva su historial. Solo Admin.
router.patch("/:id/cerrar", allowRoles("Admin"), async (req, res) => {
  try {
    const anterior = await mgmtDb("connections").where({ id: req.params.id }).first();

    if (!anterior) {
      return res.status(404).json({ error: "El local no existe" });
    }

    if (anterior.cerrado) {
      return res.status(409).json({ error: "El local ya está cerrado" });
    }

    await mgmtDb("connections").where({ id: req.params.id }).update({
      cerrado: true,
      activo: false,
      cerrado_at: mgmtDb.fn.now(),
      cerrado_por: req.user.id,
    });

    await logMenuChange({
      entidad: "connection",
      entidadId: req.params.id,
      campo: "cierre_local",
      valorAnterior: `${anterior.name} (codLocal ${anterior.codLocal})`,
      valorNuevo: "Cerrado",
      usuario: req.user.username,
      rol: req.user.role,
    });

    res.json({ ok: true });
  } catch (error) {
    console.error("Error cerrando local:", error);
    res.status(500).json({ error: "Error al cerrar el local" });
  }
});

/**
 * 🔹 Test de conexión a una BD externa (SQL Server)
 */
router.get("/test/:id", async (req, res) => {
  const id = req.params.id;

  try {
    const connConfig = await getConnectionById(id);
    if (!connConfig) {
      return res.status(404).json({ success: false, message: "Conexión no encontrada en BD interna" });
    }

    // Combinamos datos fijos del .env con el host dinámico
    const config = {
      user: process.env.DB_USER,
      password: process.env.DB_PASS,
      database: process.env.DB_NAME,
      server: connConfig.host,
      options: {
        encrypt: false, // usar según configuración del servidor
        trustServerCertificate: true,
        connectTimeout: 5000, // 5 segundos de timeout
      },
    };

    //console.log(`🔍 Probando conexión con host: ${connConfig.host} (${connConfig.name})...`);

    const pool = new sql.ConnectionPool(config);
    await pool.connect();
    await pool.close();

    res.json({
      success: true,
      message: `Conexión a (${connConfig.host}) OK ✅`,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: `Error al conectar con la BD externa: ${err.message}`,
    });
  }
});

// 🔹 Buscar conexión por codLocal
router.get("/by-codlocal/:codLocal",  async (req, res) => {
  try {
    const { codLocal } = req.params;
    if (!codLocal) return res.status(400).json({ error: "Falta el código local" });

    const conn = await mgmtDb("connections")
      .where({ codLocal })
      .select("id", "name", "host", "codLocal")
      .first();

    if (!conn) return res.json(null); // devuelve null si no existe

    res.json(conn);
  } catch (err) {
    console.error("❌ Error al buscar conexión por codLocal:", err);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});



// routes/zonales.js
router.post("/asignar-locales", async (req, res) => {
  const { userId, codLocales } = req.body;

  if (!userId || !Array.isArray(codLocales) || codLocales.length === 0) {
    return res.status(400).json({ message: 'Datos inválidos' });
  }
  

  try {
    await mgmtDb.transaction(async trx => {

      // desasignar todos los que tenía ese zonal
      await trx("connections").where("zonal", userId).update({ zonal: null });

      // asignar los seleccionados
      if (codLocales.length > 0) {
        await trx("connections").whereIn("codLocal", codLocales).update({ zonal: userId });
      }
    });
    res.json({ message: 'Locales asignados correctamente' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error asignando locales' });
  }
});


router.get("/:connectionId/vendedor/:rut", allowRoles("Admin", "N2"), async (req, res) => {
  const { connectionId, rut } = req.params;
  let pool;

  try {
    const connConfig = await getConnectionById(connectionId);

    if (!connConfig) {
      return res.status(404).json({
        success: false,
        message: "Conexión no encontrada en BD interna"
      });
    }

    const cuil = String(rut || "").trim().toUpperCase();

    if (!cuil) {
      return res.status(400).json({
        success: false,
        message: "Debe ingresar un RUT."
      });
    }

    const config = {
      user: process.env.DB_USER,
      password: process.env.DB_PASS,
      database: process.env.DB_NAME,
      server: connConfig.host,
      options: {
        encrypt: false,
        trustServerCertificate: true,
        connectTimeout: 5000
      }
    };

    pool = new sql.ConnectionPool(config);
    await pool.connect();

    const result = await pool
      .request()
      .input("cuil", sql.VarChar(20), cuil)
      .query(`
        SELECT
          vendedor,
          nombre,
          puesto,
          cuil,
          locales,
          debaja,
          inhab
        FROM vendedor
        WHERE UPPER(RTRIM(cuil)) = @cuil
      `);

    const vendedor = result.recordset?.[0];

    if (!vendedor) {
      return res.status(404).json({
        success: false,
        message: "El RUT no fue encontrado en el local seleccionado."
      });
    }

    return res.json({
      success: true,
      vendedor: Number(vendedor.vendedor),
      nombre: vendedor.nombre?.trim() || "",
      puesto: vendedor.puesto?.trim() || "",
      cuil: vendedor.cuil?.trim().toUpperCase() || "",
      locales: vendedor.locales?.trim() || "",
      debaja: Number(vendedor.debaja || 0),
      inhab: Number(vendedor.inhab || 0)
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: `Error al consultar vendedor: ${err.message}`
    });
  } finally {
    if (pool) {
      try {
        await pool.close();
      } catch {}
    }
  }
});

router.put("/:connectionId/vendedor/:rut", allowRoles("Admin", "N2"), async (req, res) => {
  const { connectionId, rut } = req.params;
  const { vendedor, puesto, estado, locales } = req.body;
  let pool;

  try {
    const connConfig = await getConnectionById(connectionId);

    if (!connConfig) {
      return res.status(404).json({
        success: false,
        message: "Conexión no encontrada en BD interna"
      });
    }

    const cuil = String(rut || "").trim().toUpperCase();
    const puestoNormalizado = String(puesto || "").trim().toUpperCase();
    const estadoNormalizado = String(estado || "").trim().toUpperCase();

    if (!cuil) {
      return res.status(400).json({
        success: false,
        message: "Debe indicar un RUT."
      });
    }

    if (!["CAJERO", "GERENTE"].includes(puestoNormalizado)) {
      return res.status(400).json({
        success: false,
        message: "El puesto seleccionado no es válido."
      });
    }

    if (!["ACTIVO", "INACTIVO"].includes(estadoNormalizado)) {
      return res.status(400).json({
        success: false,
        message: "El estado seleccionado no es válido."
      });
    }

    const config = {
      user: process.env.DB_USER,
      password: process.env.DB_PASS,
      database: process.env.DB_NAME,
      server: connConfig.host,
      options: {
        encrypt: false,
        trustServerCertificate: true,
        connectTimeout: 5000
      }
    };

    pool = new sql.ConnectionPool(config);
    await pool.connect();

    const actual = await pool
      .request()
      .input("vendedor", sql.Int, Number(vendedor))
      .input("cuil", sql.VarChar(20), cuil)
      .query(`
        SELECT
          vendedor,
          nombre,
          puesto,
          cuil,
          locales,
          debaja,
          inhab
        FROM vendedor
        WHERE vendedor = @vendedor
          AND UPPER(RTRIM(cuil)) = @cuil
      `);

    const registro = actual.recordset?.[0];

    if (!registro) {
      return res.status(404).json({
        success: false,
        message: "El vendedor ya no coincide con la información consultada."
      });
    }

    const debaja = estadoNormalizado === "ACTIVO" ? 0 : 1;
    const inhab = estadoNormalizado === "ACTIVO" ? 0 : 1;
    const localesNormalizado = String(locales ?? registro.locales ?? "").trim();

    const result = await pool
      .request()
      .input("vendedor", sql.Int, Number(vendedor))
      .input("cuil", sql.VarChar(20), cuil)
      .input("puesto", sql.VarChar(30), puestoNormalizado)
      .input("locales", sql.VarChar(20), localesNormalizado)
      .input("debaja", sql.Int, debaja)
      .input("inhab", sql.Int, inhab)
      .query(` UPDATE vendedor SET
          puesto = @puesto,
          locales = @locales,
          debaja = @debaja,
          inhab = @inhab
        WHERE vendedor = @vendedor
          AND UPPER(RTRIM(cuil)) = @cuil
      `);

    if (!result.rowsAffected?.[0]) {
      return res.status(409).json({
        success: false,
        message: "No se realizaron cambios en el vendedor."
      });
    }

    await mgmtDb("notificaciones").insert({
      titulo: "Modificación de vendedor",
      contenido: `RUT ${cuil} - Cambio Puesto a ${puestoNormalizado}, Locales a "${localesNormalizado}" - En Local ${connConfig.name}.`,
      leido: false,
      url: "vendedores",
      created_at: new Date()
    });

    return res.json({
      success: true,
      vendedor: Number(vendedor),
      cuil,
      nombre: registro.nombre?.trim() || "",
      puesto: puestoNormalizado,
      locales: localesNormalizado,
      estado: estadoNormalizado,
      debaja,
      inhab,
      message: "Vendedor actualizado correctamente."
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: `Error al actualizar vendedor: ${err.message}`
    });
  } finally {
    if (pool) {
      try {
        await pool.close();
      } catch {}
    }
  }
});


/* HELPERS*/
function normalizarBody(body) {
  return {
    name: body.name?.trim(),
    host: body.host?.trim(),

    codLocal: body.codLocal ? Number(body.codLocal) : null,
    zonal: body.zonal ? Number(body.zonal) : null,

    kiosko: !!body.kiosko,
    ck: body.ck ? Number(body.ck) : null,

    kds: !!body.kds,
    c_kds: body.c_kds ? Number(body.c_kds) : null,

    llamador: !!body.llamador,
    c_llamador: body.c_llamador ? Number(body.c_llamador) : null,

    activo: body.activo === undefined ? true : !!body.activo,
    rut: body.rut ? body.rut.trim() : null,
    razon_social: body.razon_social ? body.razon_social.trim() : null,

    empresa_id: body.empresa_id  ? Number(body.empresa_id) : 2,
    formato: body.formato || null,
  };
}

export default router;
