import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { json, texto, ESTADOS, publico, VERIFS, servirFoto } from "../lib/comun.mts";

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
  const fstore = () => getStore({ name: "fotos", consistency: "strong" });
  if (context.params?.tipo === "fotos") {
    const fid = Number(context.params?.num);
    if (req.method === "GET" && !context.params?.num) {
      return json(await db.sql`SELECT f.id, f.tipo, f.estado, f.creado, p.nombre, p.id AS pro_id, p.codigo FROM fotos f JOIN profesionales p ON p.id = f.pro_id
        ORDER BY (f.estado = 'pendiente') DESC, f.id DESC LIMIT 200`);
    }
    if (req.method === "GET" && fid > 0) {
      const [f] = await db.sql`SELECT pro_id, fid, type FROM fotos WHERE id = ${fid}`;
      if (!f) return json({ error: "Foto no encontrada" }, 404);
      return servirFoto(fstore(), `${f.pro_id}/${f.fid}`, f.type, false);
    }
    if (req.method === "PATCH" && fid > 0) {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const estado = ["aprobada", "rechazada", "pendiente"].includes(b?.estado) ? b.estado : null;
      if (!estado) return json({ error: "Estado inválido" }, 400);
      const [f] = await db.sql`UPDATE fotos SET estado = ${estado} WHERE id = ${fid} RETURNING id, pro_id, tipo, estado`;
      if (!f) return json({ error: "Foto no encontrada" }, 404);
      if (f.tipo === "perfil" && estado === "aprobada") {
        const viejas = await db.sql`DELETE FROM fotos WHERE pro_id = ${f.pro_id} AND tipo = 'perfil' AND id <> ${f.id} RETURNING fid`;
        for (const v of viejas) await fstore().delete(`${f.pro_id}/${v.fid}`);
      }
      return json(f);
    }
    return json({ error: "Método no permitido" }, 405);
  }
  if (context.params?.tipo === "resenas") {
    const rid = Number(context.params?.num);
    if (req.method === "GET" && !context.params?.num) {
      return json(await db.sql`SELECT r.id, r.estrellas, r.texto, r.oculta, r.creado, p.nombre, x.id + 1000 AS num FROM resenas r
        JOIN profesionales p ON p.id = r.pro_id JOIN pedidos x ON x.id = r.pedido_id ORDER BY r.id DESC LIMIT 200`);
    }
    if (req.method === "PATCH" && rid > 0) {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const [r] = await db.sql`UPDATE resenas SET oculta = ${!!b?.oculta} WHERE id = ${rid} RETURNING id, oculta`;
      return r ? json(r) : json({ error: "Reseña no encontrada" }, 404);
    }
    return json({ error: "Método no permitido" }, 405);
  }
  if (context.params?.tipo === "profesionales") {
    const pid = Number(context.params?.num);
    if (req.method === "GET" && !context.params?.num) {
      const rows = await db.sql`
        SELECT p.id, p.email, p.nombre, p.dni, p.telefono, p.matricula, p.rubros, p.zonas, p.estado, p.creado, p.rubros_pend, p.grupos_pend, p.grupos, p.cambios, p.verif, p.codigo,
          (SELECT COUNT(*) FROM ofertas o WHERE o.pro_id = p.id) AS ofertas
        FROM profesionales p ORDER BY (p.estado = 'pendiente' OR jsonb_array_length(p.rubros_pend) > 0) DESC, p.creado DESC LIMIT 500`;
      return json(rows.map((r: any) => ({ ...r, ofertas: Number(r.ofertas) })));
    }
    if (req.method === "PATCH" && Number.isInteger(pid) && pid > 0) {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      if (b?.verif && typeof b.verif === "object") {
        const v: Record<string, boolean> = {};
        for (const k of VERIFS) if (b.verif[k]) v[k] = true;
        const [r] = await db.sql`UPDATE profesionales SET verif = ${JSON.stringify(v)}::jsonb WHERE id = ${pid} RETURNING id, verif`;
        return r ? json(r) : json({ error: "Profesional no encontrado" }, 404);
      }
      if (b?.rubros === "aprobar" || b?.rubros === "rechazar") {
        const [p] = await db.sql`SELECT rubros, grupos, rubros_pend, grupos_pend FROM profesionales WHERE id = ${pid}`;
        if (!p) return json({ error: "Profesional no encontrado" }, 404);
        const u = (a: string[]) => [...new Set(a)];
        const rubros = b.rubros === "aprobar" ? u([...p.rubros, ...p.rubros_pend]) : p.rubros;
        const grupos = b.rubros === "aprobar" ? u([...p.grupos, ...p.grupos_pend]) : p.grupos;
        const [r] = await db.sql`UPDATE profesionales SET rubros = ${JSON.stringify(rubros)}::jsonb, grupos = ${JSON.stringify(grupos)}::jsonb,
          rubros_pend = '[]'::jsonb, grupos_pend = '[]'::jsonb WHERE id = ${pid} RETURNING id, estado, rubros, rubros_pend`;
        return json(r);
      }
      const estado = ["pendiente", "aprobado", "rechazado"].includes(b?.estado) ? b.estado : null;
      if (!estado) return json({ error: "Estado inválido" }, 400);
      const [r] = await db.sql`UPDATE profesionales SET estado = ${estado} WHERE id = ${pid} RETURNING id, estado`;
      if (estado !== "aprobado") await db.sql`DELETE FROM sesiones WHERE pro_id = ${pid}`;
      return r ? json(r) : json({ error: "Profesional no encontrado" }, 404);
    }
    return json({ error: "Método no permitido" }, 405);
  }
  const id = Number(context.params?.num) - 1000;
  if (req.method === "GET" && !context.params?.num) {
    const rows = await db.sql`
      SELECT x.*, (SELECT COUNT(*) FROM ofertas o WHERE o.pedido_id = x.id) AS n_ofertas, pr.nombre AS pro_nombre,
        (SELECT COUNT(*) FROM profesionales q WHERE q.estado = 'aprobado' AND q.zonas ? COALESCE(x.zona, '')
           AND (q.rubros ? COALESCE(x.rubro, '') OR (COALESCE(x.rubro, '') LIKE 'Otro%' AND q.grupos ? COALESCE(x.grupo, '')))) AS n_pros
      FROM pedidos x LEFT JOIN profesionales pr ON pr.id = x.pro_id
      ORDER BY x.creado DESC LIMIT 300`;
    return json(rows.map((p: any) => ({ ...publico(p), token: p.token, rubro: p.rubro, n_ofertas: Number(p.n_ofertas), n_pros: Number(p.n_pros), pro_nombre: p.pro_nombre, precio_final: p.precio_final })));
  }
  if (context.params?.tipo !== "pedidos") return json({ error: "No encontrado" }, 404);
  if (req.method === "PATCH" && Number.isInteger(id) && id > 0) {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const estado = ESTADOS.includes(b?.estado) ? b.estado : null;
    if (!estado) return json({ error: "Estado inválido" }, 400);
    const [p] = await db.sql`UPDATE pedidos SET estado = ${estado}, nota = ${texto(b.nota, 500)}, actualizado = NOW() WHERE id = ${id} RETURNING *`;
    return p ? json({ ...publico(p), token: p.token }) : json({ error: "Pedido no encontrado" }, 404);
  }
  return json({ error: "Método no permitido" }, 405);
};

export const config = {
  path: ["/api/admin/:tipo", "/api/admin/:tipo/:num"],
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
