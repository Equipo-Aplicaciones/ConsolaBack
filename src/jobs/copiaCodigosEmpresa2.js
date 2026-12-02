import cron from "node-cron";
import { ejecutarCopiaCodigosEmpresa2 } from "../services/copiaCodigosEmpresa2.js";

/*
    Los códigos quemables del mes siguiente se generan el día 28 en la Empresa 1; se copian a la
    Empresa 2 el día 29. Los días 30, 31 y 1 son reintentos que no hacen nada si ya se copió todo
    (el 1 cubre febrero, que no siempre tiene día 29).

    ┌───────────── minuto (0)
    │ ┌─────────── hora (08)
    │ │ ┌───────── día del mes (29, 30, 31 y 1)
    │ │ │ ┌─────── mes (*)
    │ │ │ │ ┌───── día de la semana (*)
    0 8 29,30,31,1 * *
*/
export const copiaCodigosEmpresa2 = () => {
  cron.schedule(
    "0 8 29,30,31,1 * *",
    async () => {
      console.log("INICIANDO COPIA DE CÓDIGOS A EMPRESA 2");

      await ejecutarCopiaCodigosEmpresa2();
    },
    {
      timezone: "America/Santiago"
    }
  );
};
