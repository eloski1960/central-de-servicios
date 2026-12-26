import { getDatabase } from "@netlify/database";
import { liberar, HORAS_LIBERACION } from "../lib/cobros.mts";

// Cada hora: libera los pagos de trabajos terminados hace más de 72 h, sin reclamo ni conformidad del cliente.
const db = getDatabase();

export default async () => {
  const rows = await db.sql`SELECT id FROM pedidos WHERE pago_estado = 'aprobado' AND estado = 'terminado' AND liberado_en IS NULL
    AND reclamo_en IS NULL AND terminado_en < NOW() - make_interval(hours => ${HORAS_LIBERACION})`;
  for (const r of rows) { try { await liberar(db, r.id, "automatico"); } catch (e) { console.error("liberar", r.id, e); } }
  return new Response(`liberados: ${rows.length}`);
};

export const config = { schedule: "@hourly" };
