import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { liberar, reembolsar, cobroPublico, mpListo } from "../lib/cobros.mts";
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
  if (context.params?.tipo === "cobros") {
    const num = Number(context.params?.num), pid = num - 1000;
    if (req.method === "GET" && !context.params?.num) {
      const rows = await db.sql`SELECT x.*, pr.nombre AS pro_nombre, pr.telefono AS pro_tel, pr.cobro_alias, pr.cobro_titular
        FROM pedidos x LEFT JOIN profesionales pr ON pr.id = x.pro_id
        WHERE x.pago_estado IN ('aprobado', 'reembolsado') ORDER BY x.pagado_en DESC NULLS LAST LIMIT 300`;
      const m = (x: any) => ({ num: 1000 + x.id, servicio: x.servicio, zona: x.zona, estado: x.estado, precio_final: x.precio_final, ...cobroPublico(x),
        a_pagar_pro: x.a_pagar_pro, comision_pct: x.comision_pct == null ? null : Number(x.comision_pct), liberado_por: x.liberado_por, liquidacion_ref: x.liquidacion_ref,
        pago_id: x.pago_id, cliente_nombre: x.cliente_nombre, cliente_email: x.cliente_email, cliente_tel: x.cliente_tel,
        pro_nombre: x.pro_nombre, pro_tel: x.pro_tel, cobro_alias: x.cobro_alias, cobro_titular: x.cobro_titular });
      const ap = rows.filter((x: any) => x.pago_estado === "aprobado");
      return json({
        activo: mpListo(),
        retenidos: ap.filter((x: any) => !x.liberado_en).map(m),
        a_liquidar: ap.filter((x: any) => x.liberado_en && !x.liquidado_en).map(m),
        liquidados: ap.filter((x: any) => x.liquidado_en).slice(0, 50).map(m),
        reembolsados: rows.filter((x: any) => x.pago_estado === "reembolsado").slice(0, 50).map(m),
      });
    }
    if (req.method === "POST" && pid > 0) {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const [x] = await db.sql`SELECT * FROM pedidos WHERE id = ${pid}`;
      if (!x) return json({ error: "Pedido no encontrado" }, 404);
      if (b?.accion === "liberar") {
        const u = await liberar(db, pid, "central");
        return u ? json({ ok: true }) : json({ error: "Este pago no se puede liberar (no está pagado o ya se liberó)" }, 409);
      }
      if (b?.accion === "liquidar") {
        const ref = texto(b?.ref, 120);
        const [u] = await db.sql`UPDATE pedidos SET liquidado_en = NOW(), liquidacion_ref = ${ref} WHERE id = ${pid} AND liberado_en IS NOT NULL AND liquidado_en IS NULL RETURNING a_pagar_pro, pro_id`;
        if (!u) return json({ error: "Este pago todavía no se liberó o ya estaba liquidado" }, 409);
        const [o] = await db.sql`SELECT id FROM ofertas WHERE pedido_id = ${pid} AND pro_id = ${u.pro_id}`;
        if (o) await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', ${`Central de Servicios le transfirió $${Number(u.a_pagar_pro).toLocaleString("es-AR")} al profesional.`})`;
        return json({ ok: true });
      }
      if (b?.accion === "reembolsar") {
        if (x.pago_estado !== "aprobado" || !x.pago_id) return json({ error: "Este pedido no tiene un pago para devolver" }, 409);
        if (x.liquidado_en) return json({ error: "Ya le pagaste al profesional: la devolución hay que hacerla a mano" }, 409);
        const ya = Number(x.reembolso ?? 0), max = Number(x.monto_pagado) - ya;
        const monto = b?.monto ? Math.round(Number(b.monto)) : max;
        if (!(monto > 0 && monto <= max)) return json({ error: `El monto tiene que ser entre $1 y $${max.toLocaleString("es-AR")}` }, 400);
        try { await reembolsar(x.pago_id, monto < max || ya ? monto : undefined, ya); }
        catch (e: any) { console.error("mp reembolso admin", e?.status, JSON.stringify(e?.data ?? e?.message)); return json({ error: "Mercado Pago no aceptó la devolución: " + (e?.message ?? "error") }, 502); }
        const total = ya + monto >= Number(x.monto_pagado);
        await db.sql`UPDATE pedidos SET reembolso = ${ya + monto}, reembolsado_en = NOW(), pago_estado = ${total ? "reembolsado" : "aprobado"},
          estado = CASE WHEN ${total} AND liberado_en IS NULL THEN 'cancelado' ELSE estado END, actualizado = NOW() WHERE id = ${pid}`;
        await db.sql`INSERT INTO soporte (pedido_id, autor, texto) VALUES (${pid}, 'adm', ${`Te devolvimos $${monto.toLocaleString("es-AR")} por Mercado Pago. Puede tardar unos días en verse según tu medio de pago.`})`;
        return json({ ok: true, total });
      }
      return json({ error: "Acción inválida" }, 400);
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
           AND (q.rubros ? COALESCE(x.rubro, '') OR (COALESCE(x.rubro, '') LIKE 'Otro%' AND q.grupos ? COALESCE(x.grupo, '')))) AS n_pros,
        (SELECT COUNT(*) FROM profesionales q WHERE q.estado = 'aprobado' AND q.zonas ? COALESCE(x.zona, '')
           AND (q.rubros ? COALESCE(x.rubro, '') OR q.grupos ? COALESCE(x.grupo, ''))) AS n_grupo,
        (SELECT COUNT(*) FROM invitaciones i WHERE i.pedido_id = x.id) AS n_inv
      FROM pedidos x LEFT JOIN profesionales pr ON pr.id = x.pro_id
      ORDER BY x.creado DESC LIMIT 300`;
    return json(rows.map((p: any) => ({ ...publico(p), token: p.token, rubro: p.rubro, n_ofertas: Number(p.n_ofertas), n_pros: Number(p.n_pros), n_grupo: Number(p.n_grupo), n_inv: Number(p.n_inv), pro_nombre: p.pro_nombre, precio_final: p.precio_final,
      ult_msg: p.ult_msg, sop_pend: Number(p.sop_pend), n_sop: Number(p.n_sop), ...cobroPublico(p), a_pagar_pro: p.a_pagar_pro, comision_pct: p.comision_pct == null ? null : Number(p.comision_pct),
      cliente_nombre: p.cliente_nombre, cliente_email: p.cliente_email, cliente_tel: p.cliente_tel })));
  }
  if (context.params?.tipo !== "pedidos") return json({ error: "No encontrado" }, 404);
  if (req.method === "GET" && Number.isInteger(id) && id > 0) {
    const ofs = await db.sql`SELECT o.id, o.monto, o.retirada, o.creado, p.nombre FROM ofertas o JOIN profesionales p ON p.id = o.pro_id WHERE o.pedido_id = ${id} ORDER BY o.id`;
    const msgs = await db.sql`SELECT m.oferta_id, m.autor, m.texto, m.creado FROM mensajes m JOIN ofertas o ON o.id = m.oferta_id WHERE o.pedido_id = ${id} ORDER BY m.id`;
    const sop = await db.sql`SELECT autor, motivo, texto, creado FROM soporte WHERE pedido_id = ${id} ORDER BY id`;
    // Candidatos para mandarle el pedido a mano: primero los del rubro y la zona, después los del grupo, después el resto.
    const [x] = await db.sql`SELECT rubro, grupo, zona FROM pedidos WHERE id = ${id}`;
    const cand = x ? await db.sql`
      SELECT p.id, p.nombre, p.telefono, p.rubros, p.zonas,
        (p.rubros ? COALESCE(${x.rubro}, '')) AS de_rubro, (p.grupos ? COALESCE(${x.grupo}, '')) AS de_grupo, (p.zonas ? COALESCE(${x.zona}, '')) AS de_zona,
        EXISTS (SELECT 1 FROM invitaciones i WHERE i.pedido_id = ${id} AND i.pro_id = p.id) AS invitado,
        EXISTS (SELECT 1 FROM ofertas o WHERE o.pedido_id = ${id} AND o.pro_id = p.id) AS respondio
      FROM profesionales p WHERE p.estado = 'aprobado'
      ORDER BY (p.rubros ? COALESCE(${x.rubro}, '')) DESC, (p.grupos ? COALESCE(${x.grupo}, '')) DESC, (p.zonas ? COALESCE(${x.zona}, '')) DESC, p.nombre
      LIMIT 300` : [];
    return json({ ofertas: ofs.map((o: any) => ({ ...o, mensajes: msgs.filter((m: any) => m.oferta_id === o.id) })), soporte: sop, candidatos: cand });
  }
  if (req.method === "DELETE" && Number.isInteger(id) && id > 0) {
    // Un pedido con dinero cobrado y sin liquidar solo se borra si el panel lo confirma expresamente.
    const forzar = new URL(req.url).searchParams.get("forzar") === "1";
    const [p] = await db.sql`DELETE FROM pedidos WHERE id = ${id} AND (${forzar} OR pago_estado IS DISTINCT FROM 'aprobado' OR liquidado_en IS NOT NULL) RETURNING token`;
    if (!p) {
      const [x] = await db.sql`SELECT id FROM pedidos WHERE id = ${id}`;
      return x ? json({ error: "Este pedido tiene un pago sin liquidar. Actualizá el panel y probá de nuevo." }, 409) : json({ error: "Pedido no encontrado" }, 404);
    }
    try {
      const st = getStore({ name: "adjuntos", consistency: "strong" });
      const { blobs } = await st.list({ prefix: p.token + "/" });
      for (const x of blobs) await st.delete(x.key);
    } catch (e) { console.error("borrar adjuntos", e); }
    return json({ ok: true });
  }
  if (req.method === "POST" && Number.isInteger(id) && id > 0) {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    if (b?.invitar) {
      const [x] = await db.sql`SELECT id FROM pedidos WHERE id = ${id} AND estado IN ('recibido', 'buscando') AND pro_id IS NULL`;
      if (!x) return json({ error: "Este pedido ya no está buscando profesional" }, 409);
      const [p] = await db.sql`SELECT id, nombre, telefono FROM profesionales WHERE id = ${Number(b.invitar) || 0} AND estado = 'aprobado'`;
      if (!p) return json({ error: "Profesional no encontrado" }, 404);
      await db.sql`INSERT INTO invitaciones (pedido_id, pro_id) VALUES (${id}, ${p.id}) ON CONFLICT DO NOTHING`;
      return json({ ok: true, nombre: p.nombre, telefono: p.telefono, link: new URL(req.url).origin + "/profesionales.html" }, 201);
    }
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
