import cron from "node-cron";
import { avisarAperturasProximas } from "../services/aperturasAlertService.js";

/*
    Aviso diario de las aperturas de locales que se acercan (faltando 7, 3 y 1 día, y el mismo día).
    Corre todos los días a las 08:15: después de la copia de códigos de Empresa 2 (08:00, días 29 y 30)
    y antes de la tarea de códigos quemables (08:30, día 1), para no coincidir con ninguna.
*/
let ejecutando = false;

const ejecutar = async () => {
  if (ejecutando) {
    console.log("[APERTURAS] Ejecución omitida: proceso anterior aún activo.");
    return;
  }

  ejecutando = true;

  try {
    const r = await avisarAperturasProximas();

    console.log(
      `[APERTURAS] Aperturas próximas con pendientes: ${r.aperturas}; avisos en campana: ${r.campanas}; ` +
      `correos: ${r.correos}; sin correo: ${r.sinCorreo}; con error: ${r.errores}`
    );
  } catch (error) {
    console.error(`[APERTURAS] Error avisando aperturas próximas: ${error.message}`);
  } finally {
    ejecutando = false;
  }
};

export const aperturasAlert = () => {
  cron.schedule("15 8 * * *", ejecutar, { timezone: "America/Santiago" });
};
