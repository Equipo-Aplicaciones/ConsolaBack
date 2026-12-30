import express from "express";
import { enviarCorreoAlerta } from "../services/mailService.js";
import mgmtDb from "../db/adminDB.js";
import  {getSqlServerPool }  from "../db/dbCentral.js";
const router = express.Router();


function parseFecha(fecha) {
  const f = new Date(fecha);
  if (!isNaN(f)) return f;

  // fallback simple para formato Windows
  const partes = fecha.split(" ");
  if (partes.length >= 2) {
    const [d, m, y] = partes[0].split("-");
    return new Date(`${y}-${m}-${d} ${partes[1]}`);
  }

  return null;
}
/* 
curl -X POST "http://tu-api.local/actualizaciones" ^
  -H "Content-Type: application/json" ^
  -H "x-api-key: kjhlkjhljkhlkjhlkjhlkjh" ^
  -d "{\"equipo\":\"%COMPUTERNAME%\",\"modulo\":\"ACTPTOVENTA\",\"estado\":\"actualizado\",\"fecha\":\"%date% %time%\"}"
*/

function obtenerDiaSemana() {
  // JS: domingo=0 ... sábado=6
  // Nosotros: lunes=1 ... domingo=7

  const dia = new Date().getDay();

  return dia === 0 ? 7 : dia;
}

router.post("/", async (req, res) => {

  try {

    /* VALIDAR API KEY */
    const apiKey = req.headers["x-api-key"];

    if (apiKey !== process.env.API_KEY) {
      return res.status(401).json({
        error: "No autorizado"
      });
    }

    /* =========================
       DATA
    ========================== */
    const { equipo, modulo, estado, fecha } = req.body;

    if (!equipo || !modulo || !estado || !fecha) {
      return res.status(400).json({
        error: "Datos incompletos"
      });
    }

    const fechaParseada = parseFecha(fecha);

    if (isNaN(fechaParseada)) {
      return res.status(400).json({
        error: "Fecha inválida"
      });
    }

    /* =========================
       INSERT BD
    ========================== */
    // Un equipo puede reportar dos veces el mismo módulo en el mismo segundo: el último reporte
    // reemplaza al anterior en vez de fallar por la llave única (equipo, modulo, fecha)
    await mgmtDb("actualizaciones")
      .insert({ equipo, modulo, estado, fecha: fechaParseada, ip: req.ip })
      .onConflict(["equipo", "modulo", "fecha"])
      .merge({ estado, ip: req.ip, created_at: mgmtDb.fn.now() });

    res.json({
      ok: true,
      message: "Actualización registrada"
    });

  } catch (err) {

    console.error("❌ Error:", err);

    res.status(500).json({
      error: "Error interno"
    });

  }

});

router.get("/estado-equipos", async (req, res) => {
  try {

    const result = await mgmtDb.raw(`SELECT DISTINCT ON (equipo, modulo)
      equipo, modulo, estado, fecha, ip FROM actualizaciones
      ORDER BY equipo, modulo, fecha DESC`);

    const rows = result.rows;

    // 🔥 Agrupar por equipo
    const agrupado = rows.reduce((acc, row) => {
      if (!acc[row.equipo]) {
        acc[row.equipo] = {
          equipo: row.equipo,
          modulos: []
        };
      }

      acc[row.equipo].modulos.push({
        modulo: row.modulo,
        estado: row.estado,
        fecha: row.fecha,
        ip: row.ip
      });

      return acc;
    }, {});

    res.json(Object.values(agrupado));

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: "Error obteniendo estado"
    });
  }
});

router.get("/estado-horario/resumen", async (req, res) => {

  const apiKey = req.headers["x-api-key"];

  if (apiKey !== process.env.API_KEY) {
    return res.status(401).json({
      error: "No autorizado"
    });
  }

  try {

    /* =====================================================
       EMPRESA
    ===================================================== */

    const empresaSeleccionada = Number(req.query.empresa_id);

    if (!empresaSeleccionada) {
      return res.status(400).json({
        message: "Debe indicar empresa_id"
      });
    }

    const mapaEmpresas = {
      1: {
        sqlServer: "QA",
        empresaInternaId: 2
      },

      3: {
        sqlServer: "EMPRESA2",
        empresaInternaId: 3
      }
    };

    const empresaConfig =
      mapaEmpresas[empresaSeleccionada];

    if (!empresaConfig) {
      return res.status(400).json({
        message: "Empresa no soportada para esta consulta"
      });
    }

    const {
      sqlServer,
      empresaInternaId
    } = empresaConfig;


    /* =====================================================
       NORMALIZAR CODLOCAL
    ===================================================== */

    const normalizarCodLocal = (valor) => {

      if (
        valor === null ||
        valor === undefined
      ) {
        return null;
      }

      const numero = Number(
        String(valor).trim()
      );

      return Number.isFinite(numero)
        ? numero
        : null;
    };


    /* CONNECTIONS ACTUALES DE LA EMPRESA */

    const conexiones = await mgmtDb("connections")
      .where("empresa_id", empresaInternaId )
      .where("cerrado", false)
      .select("id", "codLocal", "name", "activo");


    /*  MAPA CONNECTIONS */

    const mapaConexiones = new Map();

    conexiones.forEach(connection => {

      const codigo = normalizarCodLocal(connection.codLocal);

      if (codigo !== null) {
        mapaConexiones.set(
          codigo, connection);
      }

    });


    /*  SQL SERVER  */

    const pool = await getSqlServerPool( sqlServer );


    /*  CONSULTA CENTRAL      
       Solo traemos actividad de los últimos 30 días.       
       Esto evita considerar locales históricos
       cerrados hace meses o años. */

    const result = await pool.request().query(`
      SELECT e.Local AS codLocal, l.Nom_local,
        CASE
          WHEN MAX(e.fecha) < CAST(GETDATE() AS DATE)
            THEN 'Sin ventas hoy'

          WHEN DATEDIFF(
            MINUTE,
            MAX(
              DATEADD(
                SECOND,
                DATEDIFF(
                  SECOND,
                  '00:00:00',
                  e.hora
                ),
                CAST(e.fecha AS DATETIME)
              )
            ),
            GETDATE()
          ) <= 10
            THEN 'En horario'

          WHEN DATEDIFF(
            MINUTE,
            MAX(
              DATEADD(
                SECOND,
                DATEDIFF(
                  SECOND,
                  '00:00:00',
                  e.hora
                ),
                CAST(e.fecha AS DATETIME)
              )
            ),
            GETDATE()
          ) BETWEEN 11 AND 59
            THEN 'Demora leve'

          ELSE 'Critica'

        END AS estado

      FROM emitidos e

      LEFT JOIN locales l
        ON e.Local = l.Num_local

      WHERE e.anulado = 0

      GROUP BY
        e.Local,
        l.Nom_local

      HAVING
        MAX(e.fecha) >= DATEADD(
          DAY,
          -30,
          CAST(GETDATE() AS DATE)
        )

      ORDER BY
        e.Local;
    `);


    let data =
      result.recordset || [];


    /* SOLO LOCALES QUE EXISTEN ACTUALMENTE EN CONNECTIONS
       connections define qué locales forman parte
       actualmente de la empresa.
       
       Esto elimina locales históricos del central. */

    data = data
      .filter(item => {
        const codigo = normalizarCodLocal(item.codLocal);
        return mapaConexiones.has(codigo);
      })
      .map(item => {
        const codigo = normalizarCodLocal( item.codLocal );
        const connection = mapaConexiones.get( codigo );

        return {
          ...item,
          codLocal: codigo,
          connection_id: connection.id,
          Nom_local: connection.name || item.Nom_local,
          activo: connection.activo
        };

      });


    /* LOCALES INACTIVOS = CERRADO */

    data = data.map(local => {
      if (local.activo === false) {
        return {
          ...local,
          estado: "Cerrado"
        };
      }
      return local;

    });


    /* =====================================================
       AGREGAR CONNECTIONS QUE NO APARECIERON
       EN LOS ÚLTIMOS 30 DÍAS
    =====================================================
       
       Si existe en connections:
       
       activo   → Sin ventas hoy
       inactivo → Cerrado
    ===================================================== */

    const codigosData =
      new Set(
        data.map(
          local =>
            normalizarCodLocal(
              local.codLocal
            )
        )
      );


    conexiones.forEach(connection => {
      const codigo = normalizarCodLocal( connection.codLocal );
      if (
        codigo === null ||
        codigosData.has(codigo)
      ) {
        return;
      }

      data.push({
        codLocal: codigo,
        Nom_local: connection.name,
        connection_id: connection.id,
        activo: connection.activo,
        estado: connection.activo ? "Sin ventas hoy" : "Cerrado"
      });

    });


    /*  VALIDAR HORARIOS CERRADOS  */
    const diaSemana = obtenerDiaSemana();
    const conexionesSinVentas =
      data
        .filter(local =>
          local.estado === "Sin ventas hoy" &&
          local.activo === true &&
          local.connection_id !== null )
        .map(local =>Number(local.connection_id))
        .filter(Number.isFinite);


    if ( conexionesSinVentas.length > 0 ) {
      const horarios =
        await mgmtDb("local_horarios_base")
          .select("connection_id")
          .where({
            dia_semana: diaSemana,
            activo:true,
            cerrado:true })
          .whereIn("connection_id",conexionesSinVentas);


      const conexionesCerradas =
        new Set(
          horarios.map(
            horario =>Number(horario.connection_id))
        );


      data = data.map(local => {

        if (
          local.estado === "Sin ventas hoy" &&
          conexionesCerradas.has( Number(local.connection_id) ) ) {

          return {
            ...local,
            estado: "Cerrado"
          };

        }
        return local;
      });
    }

    /*   ALERTAS  */

    const alertas = data.filter(
      item =>
        item.estado === "Critica" ||
        item.estado === "Sin ventas hoy"
    );


    /*  RESUMEN  */

    const resumen = Object.values(
      data.reduce((acc, item) => {

        if (!acc[item.estado]) {
          acc[item.estado] = {
            estado: item.estado,
            cantidad: 0
          };
        }
        acc[item.estado].cantidad++;

        return acc;

      }, {})
    );


    /* ORDEN */

    const prioridad = {
      "Sin ventas hoy": 1,
      "Critica": 2,
      "Demora leve": 3,
      "En horario": 4,
      "Cerrado": 5
    };


    data.sort((a, b) => {

      const prioridadA = prioridad[a.estado] ?? 99;
      const prioridadB = prioridad[b.estado] ?? 99;

      if ( prioridadA !== prioridadB ) {
        return ( prioridadA - prioridadB );
      }


      return ( Number(a.codLocal) - Number(b.codLocal) );
    });


    /* RESPUESTA */

    return res.json({
      empresa_id: empresaSeleccionada,
      empresa_interna_id: empresaInternaId,
      empresa: sqlServer,
      total: data.length,
      alertas: alertas.length,
      resumen,
      data
    });
  } catch (err) {
    console.error(
      "Error generando resumen estado horario:",err
    );

    return res.status(500).json({
      message: "Error generando resumen de estados" });
  }
});


// Carga masiva de tickets
router.post("/zendesks/bulk", async (req, res) => {

  /* VALIDAR API KEY */
    const apiKey = req.headers["x-api-key"];

    if (apiKey !== process.env.API_KEY) {
      return res.status(401).json({
        error: "No autorizado"
      });
    }
    
  try {
    const tickets = req.body;

    if (!Array.isArray(tickets) || tickets.length === 0) {
      return res.status(400).json({ error: "Array requerido" });
    }

    const data = tickets.map(t => ({
      ticket_id: t.ticket_id,
      zd_created_at: t.created_at,
      zd_updated_at: t.updated_at,
      status: t.status,
      codigo_local: t.codigo_local,
      tipo_ticket: t.tipo_ticket,
      tipo_consulta: t.tipo_consulta,
      tipo_servicio: t.tipo_servicio,
      requerimiento_completado: t.requerimiento_completado
    }));

    await mgmtDb("zendesks")
      .insert(data)
      .onConflict("ticket_id")
      .merge();

    res.json({
      ok: true,
      total: data.length
    });

  } catch (error) {
    console.error("ERROR BULK ZENDESK:", error);
    res.status(500).json({ error: "Error carga masiva" });
  }
});


//Estado de servicio deliverhub - POST para que los locales envíen su respuesta
router.post("/deliverhub", async (req, res) => {
  /* VALIDAR API KEY */
    const apiKey = req.headers["x-api-key"];

    if (apiKey !== process.env.API_KEY) {
      return res.status(401).json({
        error: "No autorizado"
      });
    }

  try {
    const {
      codlocal,
      respuesta
    } = req.body;

    if (!codlocal || !respuesta) {
      return res.status(400).json({
        error: "codlocal y respuesta son requeridos"
      });
    }

    // 🔥 Validar local existente
    const local = await db("connections")
      .where({ codLocal: codlocal })
      .first();

    if (!local) {
      return res.status(404).json({
        error: "Local no encontrado"
      });
    }

    const [row] = await db("pc_respuestas")
      .insert({
        codlocal,
        respuesta
      })
      .returning("*");

    res.status(201).json({
      ok: true,
      data: row
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      error: "Error guardando respuesta"
    });
  }
});

/* LISTAR RESPUESTAS */

router.get("/deliverhub", async (req, res) => {

  try {

    const data = await db("pc_respuestas as p")
      .join("connections as c", "c.codLocal", "p.codlocal")
      .where("c.cerrado", false)
      .select(
        "p.id",
        "p.codlocal",
        "c.name as local",
        "p.respuesta",
        "p.leido",
        "p.created_at"
      )
      .orderBy("p.created_at", "desc");

    res.json(data);

  } catch (error) {

    console.error(error);

    res.status(500).json({
      error: "Error obteniendo respuestas"
    });
  }
});

/* MARCAR LEIDO */

router.put("/deliverhub/leido/:id", async (req, res) => {
  try {
    await db("pc_respuestas")
      .where({ id: req.params.id })
      .update({
        leido: true
      });

    res.json({
      ok: true
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Error actualizando"
    });
  }
});

export default router;