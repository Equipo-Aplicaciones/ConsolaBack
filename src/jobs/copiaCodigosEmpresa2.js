import cron from "node-cron";
import { ejecutarCopiaCodigosEmpresa2 } from "../services/copiaCodigosEmpresa2.js";

/*
    Los códigos quemables del mes siguiente se generan el día 28 en la Empresa 1; se copian a la
    Empresa 2 el día 29 a las 08:00. El día 30 es un reintento que no hace nada si ya se copió todo.

    Febrero no tiene día 29 ni 30 (salvo el 29 de los años bisiestos): los códigos de marzo, generados
    el 28 de febrero, se copian el 1 de marzo a las 07:00. Se hace a las 07:00 para no coincidir con
    la tarea de códigos quemables (correo), que corre el día 1 a las 08:30. Si febrero tuvo día 29,
    esa copia ya está hecha y la del 1 de marzo no hace nada.

    ┌───────────── minuto (0)
    │ ┌─────────── hora (08)
    │ │ ┌───────── día del mes (29 y 30)
    │ │ │ ┌─────── mes (*)
    │ │ │ │ ┌───── día de la semana (*)
    0 8 29,30 * *

    0 7 1 3 *   → solo el 1 de marzo
*/
const ejecutar = async () => {
  console.log("INICIANDO COPIA DE CÓDIGOS A EMPRESA 2");

  await ejecutarCopiaCodigosEmpresa2();
};

export const copiaCodigosEmpresa2 = () => {
  cron.schedule("0 8 29,30 * *", ejecutar, { timezone: "America/Santiago" });

  // Respaldo de febrero (que no siempre tiene día 29): antes de la tarea de correo de las 08:30
  cron.schedule("0 7 1 3 *", ejecutar, { timezone: "America/Santiago" });
};
