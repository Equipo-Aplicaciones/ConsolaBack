import sql from "mssql";
import mgmtDb from "../db/adminDb.js";
import { getSqlServerPool } from "../db/dbCentral.js";

/* =====================================================
   COPIA DE CÓDIGOS QUEMABLES: EMPRESA 1 → EMPRESA 2

   Los códigos se generan automáticamente el día 28 en el servidor de la Empresa 1
   (CodigoUnico.dbo.codigos) y corresponden al MES SIGUIENTE. Se copian a la misma tabla del servidor
   de la Empresa 2 los días 29 y 30 (el 30 es un reintento: si ya está todo copiado no hace nada) y,
   como febrero no tiene esos días, el 1 de marzo a las 07:00, antes de la tarea de códigos quemables
   (correo) de las 08:30.

   Solo se AGREGAN los códigos que faltan en la Empresa 2. Lo que ya existe allá (incluidos los códigos
   ya quemados) no se modifica ni se borra, así que se puede ejecutar las veces que haga falta.
   Los códigos son "51" + mes (MM) + resto: por ejemplo 5101 son los de enero y 5112 los de diciembre.
===================================================== */

const TABLA = "CodigoUnico.dbo.codigos";

const TITULO_NOTIFICACION = "Copia de códigos a Empresa 2";

// Tarea (tipo OTRO) en la que se ve el resultado: se busca por código (la crea la migración
// 20261203100000). Los resultados se guardan contra un local, igual que la tarea de códigos quemables.
const CODIGO_TAREA = "COPIA-CODIGOS-EMPRESA2";
const CONEXION_RESULTADO = 10;

// Columnas que se copian. `id` es identity en cada servidor y no se copia.
const COLUMNAS = [
  { nombre: "codigo", tipo: () => sql.Char(30) },
  { nombre: "estado", tipo: () => sql.Char(30) },
  { nombre: "fecha", tipo: () => sql.DateTime },
  { nombre: "hora", tipo: () => sql.Char(10) },
  { nombre: "local", tipo: () => sql.Numeric(8, 0) },
  { nombre: "pos", tipo: () => sql.Numeric(8, 0) },
  { nombre: "cajero", tipo: () => sql.Char(50) },
  { nombre: "promocion", tipo: () => sql.Char(10) },
  { nombre: "observacio", tipo: () => sql.Char(100) },
  { nombre: "version", tipo: () => sql.Char(30) }
];

// 10 parámetros por fila: 150 filas = 1.500 parámetros (SQL Server admite hasta 2.100)
const FILAS_POR_INSERT = 150;

// Si faltaran más códigos que esto, algo está mal (se esperan ~6.000 por mes): no se copia nada
const MAX_FALTANTES = 20000;

// { anio, mes (1-12), dia } según la hora de Santiago
function fechaSantiago(ahora = new Date()) {
  const [anio, mes, dia] = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Santiago" })
    .format(ahora)
    .split("-")
    .map(Number);

  return { anio, mes, dia };
}

const prefijoDeMes = (mes) => `51${String(mes).padStart(2, "0")}`;

/**
 * Prefijos que se revisan: el del mes en curso y el del mes siguiente, y el que se espera que ya
 * exista (el del mes siguiente desde el día 28; el del mes en curso el día 1, por si la copia del
 * día 29 no pudo hacerse).
 */
export function prefijosAProcesar(ahora = new Date()) {
  const { mes, dia } = fechaSantiago(ahora);

  const actual = prefijoDeMes(mes);
  const siguiente = prefijoDeMes((mes % 12) + 1);

  return {
    prefijos: [actual, siguiente],
    esperado: dia >= 28 ? siguiente : actual
  };
}

/** Filas del origen cuyo código no está en `codigosDestino` (sin repetir códigos). */
export function calcularFaltantes(filasOrigen, codigosDestino) {
  const vistos = new Set();
  const faltantes = [];

  for (const fila of filasOrigen) {
    const codigo = String(fila.codigo ?? "").trim();

    if (!codigo || vistos.has(codigo) || codigosDestino.has(codigo)) {
      continue;
    }

    vistos.add(codigo);
    faltantes.push(fila);
  }

  return faltantes;
}

const condicionPrefijos = (prefijos) =>
  prefijos.map((_, i) => `codigo LIKE @p${i}`).join(" OR ");

function pedirCodigos(solicitud, prefijos, columnas, tabla = TABLA) {
  prefijos.forEach((prefijo, i) => solicitud.input(`p${i}`, sql.VarChar(10), `${prefijo}%`));

  return solicitud.query(
    `SELECT ${columnas} FROM ${tabla} WHERE ${condicionPrefijos(prefijos)}`
  );
}

async function leerFilas(pool, prefijos, columnas, tabla = TABLA) {
  const resultado = await pedirCodigos(pool.request(), prefijos, columnas, tabla);
  return resultado.recordset;
}

async function direccionServidor(pool) {
  const r = await pool.request().query("SELECT CAST(CONNECTIONPROPERTY('local_net_address') AS VARCHAR(64)) AS ip");
  return r.recordset[0].ip;
}

async function insertarFilas(transaccion, filas, tabla = TABLA) {
  for (let inicio = 0; inicio < filas.length; inicio += FILAS_POR_INSERT) {
    const lote = filas.slice(inicio, inicio + FILAS_POR_INSERT);
    const solicitud = new sql.Request(transaccion);

    const valores = lote.map((fila, i) => {
      const parametros = COLUMNAS.map((columna, c) => {
        const nombre = `v${i}_${c}`;
        solicitud.input(nombre, columna.tipo(), fila[columna.nombre] ?? null);
        return `@${nombre}`;
      });

      return `(${parametros.join(", ")})`;
    });

    await solicitud.query(
      `INSERT INTO ${tabla} (${COLUMNAS.map((c) => c.nombre).join(", ")}) VALUES ${valores.join(", ")}`
    );
  }
}

// Nombre de tabla permitido (la tabla real o una temporal de pruebas): evita armar SQL con otro texto
const TABLA_VALIDA = /^[#A-Za-z0-9_.]+$/;

/**
 * Copia a la Empresa 2 los códigos de la Empresa 1 que falten. Con `simular` solo calcula qué se
 * copiaría. `origen`, `destino` y `tablaDestino` se pueden reemplazar (pruebas).
 */
export async function copiarCodigosAEmpresa2({
  ahora = new Date(),
  origen = null,
  destino = null,
  tablaDestino = TABLA,
  simular = false
} = {}) {
  if (!TABLA_VALIDA.test(tablaDestino)) {
    throw new Error("Tabla de destino no válida");
  }

  const { prefijos, esperado } = prefijosAProcesar(ahora);

  const poolOrigen = origen || (await getSqlServerPool("EMPRESA1"));
  const poolDestino = destino || (await getSqlServerPool("EMPRESA2"));

  // Seguridad: no copiar un servidor sobre sí mismo
  if ((await direccionServidor(poolOrigen)) === (await direccionServidor(poolDestino))) {
    throw new Error("El origen y el destino son el mismo servidor; no se copió nada");
  }

  const columnasOrigen = ["id", ...COLUMNAS.map((c) => c.nombre)].join(", ");

  const filasOrigen = await leerFilas(poolOrigen, prefijos, columnasOrigen);
  const filasDestino = await leerFilas(poolDestino, prefijos, "codigo", tablaDestino);

  const codigosDestino = new Set(filasDestino.map((f) => String(f.codigo).trim()));
  const faltantes = calcularFaltantes(filasOrigen, codigosDestino);

  const contar = (filas, prefijo) =>
    filas.filter((f) => String(f.codigo).trim().startsWith(prefijo)).length;

  const resultado = {
    prefijos,
    esperado,
    enOrigen: filasOrigen.length,
    enDestino: filasDestino.length,
    faltantes: faltantes.length,
    copiados: 0,
    simulado: simular,
    // No hay ningún código del mes esperado en ninguno de los dos servidores
    faltaMesEsperado: contar(filasOrigen, esperado) === 0 && contar(filasDestino, esperado) === 0
  };

  if (!faltantes.length || simular) {
    return resultado;
  }

  if (faltantes.length > MAX_FALTANTES) {
    throw new Error(
      `Faltan ${faltantes.length} códigos en la Empresa 2 (más de ${MAX_FALTANTES}); no se copió nada`
    );
  }

  // Todo o nada: si algo falla o no cuadra, no queda una copia a medias
  const transaccion = new sql.Transaction(poolDestino);
  await transaccion.begin();

  try {
    await insertarFilas(transaccion, faltantes, tablaDestino);

    const despues = await pedirCodigos(new sql.Request(transaccion), prefijos, "codigo", tablaDestino);
    const presentes = new Set(despues.recordset.map((f) => String(f.codigo).trim()));
    const sinCopiar = faltantes.filter((f) => !presentes.has(String(f.codigo).trim())).length;

    if (sinCopiar > 0) {
      throw new Error(`No se pudieron verificar ${sinCopiar} códigos copiados; se revirtió la copia`);
    }

    await transaccion.commit();
  } catch (error) {
    await transaccion.rollback().catch(() => {});
    throw error;
  }

  resultado.copiados = faltantes.length;

  return resultado;
}

/* =====================================================
   TAREA PROGRAMADA: copia + aviso a los Admin
===================================================== */

async function avisarAdmins(contenido, db = mgmtDb) {
  // Sin usuario_id: llega a todos los Admin por la regla de "scheduled-tasks"
  await db("notificaciones").insert({
    titulo: TITULO_NOTIFICACION,
    contenido,
    leido: false,
    url: "scheduled-tasks",
    created_at: new Date()
  });
}

/**
 * Guarda el resultado para verlo en Administración > Tareas, como hace la tarea de códigos quemables:
 * las tareas de tipo OTRO guardan su resultado contra un local (10 = LABORATORIO TARRAGONA). La tarea
 * se busca por su código; si no existe (falta la migración) se avisa en el log y no se rompe nada.
 *
 * Un reintento sin cambios (día 30, o el 1 de marzo tras un febrero bisiesto) no pisa el resultado de
 * una copia hecha hace menos de 3 días: así se sigue viendo cuántos códigos se copiaron.
 */
async function registrarResultado({ estado, mensaje, sinCambios = false }, db = mgmtDb) {
  try {
    const tarea = await db("scheduled_tasks").where({ codigo: CODIGO_TAREA }).first("id");

    if (!tarea) {
      console.warn(`[CÓDIGOS EMPRESA 2] No existe la tarea ${CODIGO_TAREA}; no se guardó el resultado`);
      return;
    }

    const previo = await db("scheduled_task_results")
      .where({ task_id: tarea.id, connection_id: CONEXION_RESULTADO })
      .first("estado", "mensaje", "created_at");

    const reciente = previo && Date.now() - new Date(previo.created_at).getTime() < 3 * 24 * 60 * 60 * 1000;

    if (sinCambios && reciente && previo.estado === "OK" && String(previo.mensaje).startsWith("Se copiaron")) {
      return;
    }

    const ahora = new Date();

    await db("scheduled_task_results")
      .insert({ task_id: tarea.id, connection_id: CONEXION_RESULTADO, estado, mensaje, created_at: ahora })
      .onConflict(["task_id", "connection_id"])
      .merge({ estado, mensaje, created_at: ahora });

    await db("scheduled_tasks").where({ id: tarea.id }).update({ ultima_ejecucion: ahora, updated_at: ahora });
  } catch (error) {
    console.error("[CÓDIGOS EMPRESA 2] No se pudo guardar el resultado de la tarea:", error.message);
  }
}

// `db` (base de gestión donde se guardan avisos y resultados) se puede reemplazar en pruebas
export async function ejecutarCopiaCodigosEmpresa2({ db = mgmtDb, ...opciones } = {}) {
  try {
    const r = await copiarCodigosAEmpresa2(opciones);

    console.log(
      `[CÓDIGOS EMPRESA 2] prefijos ${r.prefijos.join(", ")}: origen ${r.enOrigen}, destino ${r.enDestino}, ` +
      `faltaban ${r.faltantes}, copiados ${r.copiados}${r.simulado ? " (simulación)" : ""}`
    );

    if (r.simulado) {
      return r;
    }

    if (r.copiados > 0) {
      const mensaje = `Se copiaron ${r.copiados} código(s) quemable(s) (prefijos ${r.prefijos.join(", ")}) a la Empresa 2.`;

      await avisarAdmins(mensaje, db);
      await registrarResultado({ estado: "OK", mensaje }, db);
    } else if (r.faltaMesEsperado) {
      const mensaje =
        `No hay códigos quemables con prefijo ${r.esperado} ni en la Empresa 1 ni en la Empresa 2: ` +
        "revise la generación automática del día 28. No se copió nada.";

      await avisarAdmins(mensaje, db);
      await registrarResultado({ estado: "ERROR", mensaje }, db);
    } else {
      await registrarResultado(
        {
          estado: "OK",
          mensaje: `Sin cambios: la Empresa 2 ya tiene todos los códigos (prefijos ${r.prefijos.join(", ")}).`,
          sinCambios: true
        },
        db
      );
    }

    return r;
  } catch (error) {
    console.error("[CÓDIGOS EMPRESA 2] Error en la copia:", error);

    const mensaje = `Error copiando los códigos quemables a la Empresa 2: ${error.message}`;

    await avisarAdmins(mensaje, db).catch(() => {});
    await registrarResultado({ estado: "ERROR", mensaje }, db);

    return { error: error.message };
  }
}
