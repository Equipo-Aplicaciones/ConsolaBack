// Tarea "monitor" (tipo OTRO) para ver en Administración > Tareas el resultado de la copia de los códigos
// quemables a la Empresa 2. La ejecuta su propio cron (copiaCodigosEmpresa2.js) y solo escribe sus
// resultados en scheduled_task_results; scheduledTaskRunner.js no la toca. Se identifica por `codigo`
// (el id lo asigna la base).
const CODIGO = "COPIA-CODIGOS-EMPRESA2";

export async function up(knex) {
  const existe = await knex("scheduled_tasks").where({ codigo: CODIGO }).first("id");

  if (existe) {
    return;
  }

  await knex("scheduled_tasks").insert({
    codigo: CODIGO,
    nombre: "Copia de códigos a Empresa 2",
    descripcion:
      "Copia a la Empresa 2 los códigos quemables del mes siguiente generados el día 28 en la Empresa 1 " +
      "(días 29 y 30; el 1 de marzo si febrero no tiene esos días)",
    activo: true,
    requiere_confirmacion: false,
    dia_activar: null,
    dia_desactivar: null,
    omitir_proxima_desactivacion: false,
    visible: true,
    tipo_accion: "OTRO",
    created_at: knex.fn.now(),
    updated_at: knex.fn.now()
  });
}

export async function down(knex) {
  // Sus resultados se borran en cascada
  await knex("scheduled_tasks").where({ codigo: CODIGO }).delete();
}
