import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { json, nombreCorto, servirFoto, resumenPros, VERIFS, metricasPros } from "../lib/comun.mts";

const db = getDatabase();

export default async (req: Request, context: any) => {
  if (req.method !== "GET") return json({ error: "Método no permitido" }, 405);
  const codigo = String(context.params?.codigo ?? "");
  if (!/^[a-f0-9]{12}$/.test(codigo)) return json({ error: "Ficha no encontrada" }, 404);
  const [p] = await db.sql`SELECT * FROM profesionales WHERE codigo = ${codigo} AND estado = 'aprobado'`;
  if (!p) return json({ error: "Ficha no encontrada" }, 404);

  const fid = context.params?.fid;
  if (fid) {
    const [f] = await db.sql`SELECT fid, type FROM fotos WHERE pro_id = ${p.id} AND fid = ${String(fid)} AND estado = 'aprobada'`;
    if (!f) return json({ error: "Foto no encontrada" }, 404);
    return servirFoto(getStore({ name: "fotos", consistency: "strong" }), `${p.id}/${f.fid}`, f.type, true);
  }

  const [res] = Object.values(await resumenPros(db, [p.id]));
  const fotos = await db.sql`SELECT fid FROM fotos WHERE pro_id = ${p.id} AND tipo = 'trabajo' AND estado = 'aprobada' ORDER BY id DESC`;
  const resenas = await db.sql`SELECT r.estrellas, r.texto, r.creado, x.rubro, x.servicio, x.zona FROM resenas r JOIN pedidos x ON x.id = r.pedido_id
    WHERE r.pro_id = ${p.id} AND r.oculta = FALSE ORDER BY r.creado DESC LIMIT 50`;
  const dist = await db.sql`SELECT estrellas, COUNT(*) AS n FROM resenas WHERE pro_id = ${p.id} AND oculta = FALSE GROUP BY estrellas`;
  const [t] = await db.sql`SELECT COUNT(*) AS n FROM pedidos WHERE pro_id = ${p.id} AND estado = 'terminado'`;
  const verif: Record<string, boolean> = {};
  for (const k of VERIFS) verif[k] = !!p.verif?.[k];
  return json({
    destacado: !!(await metricasPros(db, [p.id]))[p.id]?.destacado,
    codigo, nombre: nombreCorto(p.nombre), foto: res.foto, promedio: res.promedio, n_resenas: res.resenas,
    distribucion: [5, 4, 3, 2, 1].map((e) => Number(dist.find((d: any) => d.estrellas === e)?.n ?? 0)),
    rubros: p.rubros, grupos: p.grupos, zonas: p.zonas, sobre: p.sobre, garantia: p.garantia, horario: p.horario,
    urgencias: p.urgencias, verif, matricula_informada: !!p.matricula, trabajos: Number(t.n), desde: p.creado,
    fotos: fotos.map((f: any) => f.fid),
    resenas: resenas.map((r: any) => ({ estrellas: r.estrellas, texto: r.texto, creado: r.creado, servicio: r.servicio || r.rubro, zona: r.zona })),
  });
};

export const config = {
  path: ["/api/ficha/:codigo", "/api/ficha/:codigo/:fid"],
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
