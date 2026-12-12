import { getDatabase } from "@netlify/database";
import { json, texto, ESTADOS, publico } from "../lib/comun.mts";

const db = getDatabase();

async function autorizado(req: Request) {
  const clave = process.env.ADMIN_PASSWORD;
  const dada = req.headers.get("x-admin-key") ?? "";
  if (!clave) return "sin-clave";
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(clave)), crypto.subtle.digest("SHA-256", enc.encode(dada))]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0 ? "ok" : "no";
}

export default async (req: Request, context: any) => {
  const auth = await autorizado(req);
  if (auth === "sin-clave") return json({ error: "Falta configurar ADMIN_PASSWORD en Netlify" }, 503);
  if (auth !== "ok") return json({ error: "Contraseña incorrecta" }, 401);
  const id = Number(context.params?.num) - 1000;
  if (req.method === "GET" && !context.params?.num) {
    const rows = await db.sql`SELECT * FROM pedidos ORDER BY creado DESC LIMIT 300`;
    return json(rows.map((p: any) => ({ ...publico(p), token: p.token })));
  }
  if (req.method === "PATCH" && Number.isInteger(id) && id > 0) {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const estado = ESTADOS.includes(b?.estado) ? b.estado : null;
    if (!estado) return json({ error: "Estado inválido" }, 400);
    const [p] = await db.sql`UPDATE pedidos SET estado = ${estado}, nota = ${texto(b.nota, 500)}, actualizado = NOW() WHERE id = ${id} RETURNING *`;
    return p ? json({ ...publico(p), token: p.token }) : json({ error: "Pedido no encontrado" }, 404);
  }
  return json({ error: "Método no permitido" }, 405);
};

export const config = { path: ["/api/admin/pedidos", "/api/admin/pedidos/:num"] };
