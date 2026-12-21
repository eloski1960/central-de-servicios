import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { json, texto, ESTADOS, publico, VERIFS, servirFoto, aleatorio, sha256, metricasPros } from "../lib/comun.mts";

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
        SELECT p.id, p.email, p.nombre, p.dni, p.telefono, p.matricula, p.rubros, p.zonas, p.estado, p.creado, p.rubros_pend, p.grupos_pend, p.grupos, p.cambios, p.verif, p.codigo, p.reset_pedido,
          (SELECT COUNT(*) FROM ofertas o WHERE o.pro_id = p.id) AS ofertas
        FROM profesionales p ORDER BY (p.estado = 'pendiente' OR jsonb_array_length(p.rubros_pend) > 0) DESC, p.creado DESC LIMIT 500`;
      const met = await metricasPros(db);
      return json(rows.map((r: any) => ({ ...r, ofertas: Number(r.ofertas), metricas: met[r.id] ? { terminados: met[r.id].terminados, promedio: met[r.id].promedio, desistidos: met[r.id].desistidos, destacado: met[r.id].destacado } : null })));
    }
    if (req.method === "PATCH" && Number.isInteger(pid) && pid > 0) {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      if (b?.reset === true) {
        const tk = aleatorio(24);
        const [r] = await db.sql`UPDATE profesionales SET reset_hash = ${await sha256(tk)}, reset_vence = NOW() + INTERVAL '24 hours', reset_pedido = NULL
          WHERE id = ${pid} RETURNING id, nombre, telefono`;
        if (!r) return json({ error: "Profesional no encontrado" }, 404);
        return json({ id: r.id, nombre: r.nombre, telefono: r.telefono, link: new URL(req.url).origin + "/profesionales.html#restablecer-" + tk });
      }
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
        (SELECT MAX(m.creado) FROM mensajes m JOIN ofertas o ON o.id = m.oferta_id WHERE o.pedido_id = x.id) AS ult_msg,
        (SELECT COUNT(*) FROM soporte s WHERE s.pedido_id = x.id AND s.autor = 'cli'
           AND s.id > COALESCE((SELECT MAX(a.id) FROM soporte a WHERE a.pedido_id = x.id AND a.autor = 'adm'), 0)) AS sop_pend,
        (SELECT COUNT(*) FROM soporte s WHERE s.pedido_id = x.id) AS n_sop,
        (SELECT COUNT(*) FROM profesionales q WHERE q.estado = 'aprobado' AND q.zonas ? COALESCE(x.zona, '')
           AND (q.rubros ? COALESCE(x.rubro, '') OR (COALESCE(x.rubro, '') LIKE 'Otro%' AND q.grupos ? COALESCE(x.grupo, '')))) AS n_pros
      FROM pedidos x LEFT JOIN profesionales pr ON pr.id = x.pro_id
      ORDER BY x.creado DESC LIMIT 300`;
    return json(rows.map((p: any) => ({ ...publico(p), token: p.token, rubro: p.rubro, n_ofertas: Number(p.n_ofertas), n_pros: Number(p.n_pros), pro_nombre: p.pro_nombre, precio_final: p.precio_final,
      ult_msg: p.ult_msg, sop_pend: Number(p.sop_pend), n_sop: Number(p.n_sop) })));
  }
  if (context.params?.tipo !== "pedidos") return json({ error: "No encontrado" }, 404);
  if (req.method === "GET" && Number.isInteger(id) && id > 0) {
    const ofs = await db.sql`SELECT o.id, o.monto, o.retirada, o.creado, p.nombre FROM ofertas o JOIN profesionales p ON p.id = o.pro_id WHERE o.pedido_id = ${id} ORDER BY o.id`;
    const msgs = await db.sql`SELECT m.oferta_id, m.autor, m.texto, m.creado FROM mensajes m JOIN ofertas o ON o.id = m.oferta_id WHERE o.pedido_id = ${id} ORDER BY m.id`;
    const sop = await db.sql`SELECT autor, motivo, texto, creado FROM soporte WHERE pedido_id = ${id} ORDER BY id`;
    return json({ ofertas: ofs.map((o: any) => ({ ...o, mensajes: msgs.filter((m: any) => m.oferta_id === o.id) })), soporte: sop });
  }
  if (req.method === "DELETE" && Number.isInteger(id) && id > 0) {
    const [p] = await db.sql`DELETE FROM pedidos WHERE id = ${id} RETURNING token`;
    if (!p) return json({ error: "Pedido no encontrado" }, 404);
    try {
      const st = getStore({ name: "adjuntos", consistency: "strong" });
      const { blobs } = await st.list({ prefix: p.token + "/" });
      for (const x of blobs) await st.delete(x.key);
    } catch (e) { console.error("borrar adjuntos", e); }
    return json({ ok: true });
  }
  if (req.method === "POST" && Number.isInteger(id) && id > 0) {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const t = texto(b?.texto, 800);
    if (!t) return json({ error: "Escribí el mensaje" }, 400);
    if (b?.oferta_id) {
      const r = await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) SELECT o.id, 'adm', ${t} FROM ofertas o WHERE o.id = ${Number(b.oferta_id) || 0} AND o.pedido_id = ${id} RETURNING id`;
      return r.length ? json({ ok: true }, 201) : json({ error: "Conversación no encontrada" }, 404);
    }
    const r = await db.sql`INSERT INTO soporte (pedido_id, autor, texto) SELECT x.id, 'adm', ${t} FROM pedidos x WHERE x.id = ${id} RETURNING id`;
    return r.length ? json({ ok: true }, 201) : json({ error: "Pedido no encontrado" }, 404);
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

export const config = {
  path: ["/api/admin/:tipo", "/api/admin/:tipo/:num"],
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
