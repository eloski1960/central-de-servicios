import { getDatabase } from "@netlify/database";
import { json, texto, numero, tokenValido, publico } from "../lib/comun.mts";

const db = getDatabase();

export default async (req: Request, context: any) => {
  const token: string | undefined = context.params?.token;
  if (req.method === "GET" && token) {
    if (!tokenValido(token)) return json({ error: "Pedido no encontrado" }, 404);
    const [p] = await db.sql`SELECT * FROM pedidos WHERE token = ${token}`;
    return p ? json(publico(p)) : json({ error: "Pedido no encontrado" }, 404);
  }
  if (req.method === "POST" && !token) {
    let b: any;
    try { b = await req.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
    const t = texto(b?.texto, 2000);
    if (!t) return json({ error: "Falta la descripción del pedido" }, 400);
    const respuestas = Array.isArray(b.respuestas)
      ? b.respuestas.slice(0, 12).map((r: any) => [texto(r?.[0], 200) ?? "", texto(r?.[1], 200) ?? ""])
      : [];
    const tk = crypto.randomUUID().replace(/-/g, "");
    const [p] = await db.sql`
      INSERT INTO pedidos (token, texto, grupo, servicio, respuestas, cuando, zona, horas, precio, visita)
      VALUES (${tk}, ${t}, ${texto(b.grupo, 80)}, ${texto(b.servicio, 120)}, ${JSON.stringify(respuestas)}::jsonb,
              ${texto(b.cuando, 40)}, ${texto(b.zona, 40)}, ${numero(b.horas)}, ${numero(b.precio)}, ${b.visita === true})
      RETURNING *`;
    return json({ token: tk, ...publico(p) }, 201);
  }
  return json({ error: "Método no permitido" }, 405);
};

export const config = { path: ["/api/pedidos", "/api/pedidos/:token"] };
