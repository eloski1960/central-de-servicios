import { getDatabase } from "@netlify/database";
import { json } from "../lib/comun.mts";
import { mpListo, consultarPago, aplicarPago, firmaValida } from "../lib/cobros.mts";

// Notificaciones de Mercado Pago. Nunca se confía en el contenido: se vuelve a consultar el pago con nuestra clave.
const db = getDatabase();

export default async (req: Request) => {
  if (!mpListo()) return json({ ok: true });
  const u = new URL(req.url);
  let b: any = {};
  if (req.method === "POST") { try { b = await req.json(); } catch { b = {}; } }
  const tipo = b?.type ?? b?.topic ?? u.searchParams.get("type") ?? u.searchParams.get("topic");
  const id = String(b?.data?.id ?? u.searchParams.get("data.id") ?? u.searchParams.get("id") ?? "").replace(/\D/g, "");
  if (!(await firmaValida(req, u.searchParams.get("data.id") ?? String(b?.data?.id ?? "")))) {
    console.error("mp webhook: firma inválida");
    return json({ error: "firma inválida" }, 401);
  }
  if (tipo === "payment" && id) {
    try { await aplicarPago(db, await consultarPago(id)); }
    catch (e: any) { console.error("mp webhook", id, e?.status, e?.message); }
  }
  return json({ ok: true });
};

export const config = {
  path: "/api/mp/webhook",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
