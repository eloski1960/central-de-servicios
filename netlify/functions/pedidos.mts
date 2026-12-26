import { getDatabase } from "@netlify/database";
import { json, texto, numero, tokenValido, publico, PRIV, AVISO_PRIV, nombreCorto, cobertura, resumenPros, datosEstimacion, claveEstimacion, MOTIVOS, metricasPros } from "../lib/comun.mts";
import { mpListo, normEmail, normTel, beneficioPara, crearPreferencia, consultarPago, aplicarPago, reembolsar, liberar, cobroPublico, BENEFICIO } from "../lib/cobros.mts";

const db = getDatabase();

async function ofertasDe(pedidoId: number) {
  const ofs = await db.sql`
    SELECT o.id, o.monto, o.mensaje, o.creado, o.retirada, (SELECT creado FROM pedidos WHERE id = o.pedido_id) AS ped_creado, p.nombre, p.matricula, p.id AS pro_id, p.codigo, p.verif, p.urgencias,
      (SELECT COUNT(*) FROM pedidos x WHERE x.pro_id = p.id AND x.estado = 'terminado') AS trabajos
    FROM ofertas o JOIN profesionales p ON p.id = o.pro_id
    WHERE o.pedido_id = ${pedidoId} ORDER BY o.creado`;
  const ids = ofs.map((o: any) => o.id);
  const msgs = ids.length
    ? await db.sql`SELECT oferta_id, autor, texto, creado FROM mensajes
        WHERE oferta_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::int) ORDER BY id`
    : [];
  const pids = [...new Set(ofs.map((o: any) => o.pro_id as number))] as number[];
  const res = await resumenPros(db, pids);
  const met = pids.length ? await metricasPros(db, pids) : {};
  const puntaje = (o: any) => {
    const m = met[o.pro_id], horas = Math.max(0, (new Date(o.creado).getTime() - new Date(o.ped_creado).getTime()) / 3600000);
    return (m?.destacado ? 1000 : 0) + (m?.promedio ?? 3.5) * 20 + Math.min(m?.terminados ?? 0, 50) - Math.min(horas * 2, 40) - (o.retirada ? 5000 : 0);
  };
  ofs.sort((a: any, b: any) => puntaje(b) - puntaje(a));
  return ofs.map((o: any) => ({
    destacado: !!met[o.pro_id]?.destacado,
    codigo: o.codigo, foto: res[o.pro_id]?.foto ?? null, promedio: res[o.pro_id]?.promedio ?? null, n_resenas: res[o.pro_id]?.resenas ?? 0,
    dni: !!o.verif?.dni, urgencias: !!o.urgencias,
    id: o.id, monto: o.monto, mensaje: o.mensaje, creado: o.creado, pro_id: o.pro_id, retirada: !!o.retirada,
    nombre: nombreCorto(o.nombre), matriculado: !!o.matricula || !!o.verif?.matricula, trabajos: Number(o.trabajos),
    mensajes: msgs.filter((m: any) => m.oferta_id === o.id).map((m: any) => ({ autor: m.autor, texto: m.texto, creado: m.creado })),
  }));
}

export default async (req: Request, context: any) => {
  const token: string | undefined = context.params?.token;
  const accion: string | undefined = context.params?.accion;

  if (token) {
    if (!tokenValido(token)) return json({ error: "Pedido no encontrado" }, 404);
    const [p] = await db.sql`SELECT * FROM pedidos WHERE token = ${token}`;
    if (!p) return json({ error: "Pedido no encontrado" }, 404);

    if (req.method === "GET" && !accion) {
      const ofertas = await ofertasDe(p.id);
      return json({ ...publico(p), ofertas: ofertas.map(({ pro_id, ...o }) => ({ ...o, elegida: pro_id === p.pro_id })), elegido: p.pro_id !== null, precio_final: p.precio_final, cobertura: await cobertura(db, p.rubro, p.grupo, p.zona),
        resena: (await db.sql`SELECT estrellas, texto FROM resenas WHERE pedido_id = ${p.id}`)[0] ?? null,
        soporte: await db.sql`SELECT autor, motivo, texto, creado FROM soporte WHERE pedido_id = ${p.id} ORDER BY id`,
        ...cobroPublico(p), cobro_activo: mpListo(), cliente: p.cliente_email ? { nombre: p.cliente_nombre, email: p.cliente_email, tel: p.cliente_tel } : null,
        contacto: p.pago_estado === "aprobado" && p.pro_id ? (await db.sql`SELECT nombre, telefono FROM profesionales WHERE id = ${p.pro_id}`)[0] ?? null : null });
    }
    if (req.method === "POST" && accion === "pagar") {
      if (!mpListo()) return json({ error: "El cobro con Mercado Pago todavía no está activado." }, 503);
      if (!p.pro_id || p.estado !== "asignado") return json({ error: "Primero elegí a tu profesional" }, 409);
      if (p.pago_estado === "aprobado") return json({ error: "Este pedido ya está pagado" }, 409);
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const nombre = texto(b?.nombre, 80), email = normEmail(b?.email), tel = normTel(b?.tel);
      if (!nombre) return json({ error: "Escribí tu nombre y apellido" }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Revisá tu email" }, 400);
      if (!tel) return json({ error: "Revisá tu celular (con código de área)" }, 400);
      const base = Number(p.precio_final);
      if (!(base > 0)) return json({ error: "El pedido no tiene un precio acordado" }, 409);
      const ben = await beneficioPara(db, p.pro_id, email, tel);
      const descuento = ben ? Math.round((base * ben.pct) / 100) : 0;
      const monto = base - descuento;
      let pref: any;
      try { pref = await crearPreferencia(p, monto, new URL(req.url).origin, { email, nombre }); }
      catch (e: any) { console.error("mp preferencia", e?.status, JSON.stringify(e?.data ?? e?.message)); return json({ error: "No pudimos conectar con Mercado Pago. Probá de nuevo en unos minutos." }, 502); }
      await db.sql`UPDATE pedidos SET cliente_nombre = ${nombre}, cliente_email = ${email}, cliente_tel = ${tel}, descuento = ${descuento},
        monto_cobrar = ${monto}, pago_pref = ${String(pref.id)}, pago_estado = 'pendiente' WHERE id = ${p.id}`;
      return json({ url: pref.init_point, monto, descuento, pct: ben ? ben.pct : 0 });
    }
    if (req.method === "POST" && accion === "verificar") {
      if (!mpListo()) return json({ pago: p.pago_estado ?? null });
      let b: any; try { b = await req.json(); } catch { b = {}; }
      const id = String(b?.payment_id ?? "").replace(/\D/g, "");
      if (!id) return json({ pago: p.pago_estado ?? null });
      try { const pago = await consultarPago(id); if (pago?.external_reference === `pedido-${p.id}`) { const u = await aplicarPago(db, pago); return json({ pago: u?.pago_estado ?? null }); } }
      catch (e: any) { console.error("mp verificar", e?.status, e?.message); }
      return json({ pago: p.pago_estado ?? null });
    }
    if (req.method === "POST" && accion === "conforme") {
      if (p.pago_estado !== "aprobado" || p.estado !== "terminado") return json({ error: "Todavía no se puede confirmar este trabajo" }, 409);
      if (p.liberado_en) return json({ ok: true });
      await liberar(db, p.id, "cliente");
      return json({ ok: true });
    }
    if (req.method === "POST" && accion === "reclamo") {
      if (p.pago_estado !== "aprobado" || p.liberado_en) return json({ error: "Escribile a Central de Servicios desde la sección de ayuda" }, 409);
      let b: any; try { b = await req.json(); } catch { b = {}; }
      const t = texto(b?.texto, 800) || "Servicio incompleto";
      await db.sql`UPDATE pedidos SET reclamo_en = COALESCE(reclamo_en, NOW()), actualizado = NOW() WHERE id = ${p.id}`;
      await db.sql`INSERT INTO soporte (pedido_id, autor, motivo, texto) VALUES (${p.id}, 'cli', 'Servicio incompleto', ${t})`;
      return json({ ok: true });
    }
    if (req.method === "POST" && accion === "soporte") {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const motivo = MOTIVOS.includes(b?.motivo) ? b.motivo : null;
      const t = texto(b?.texto, 800) || "";
      if (!motivo && !t) return json({ error: "Elegí un motivo o escribí tu consulta" }, 400);
      const [n] = await db.sql`SELECT COUNT(*) AS n FROM soporte WHERE pedido_id = ${p.id} AND autor = 'cli' AND creado > NOW() - INTERVAL '1 hour'`;
      if (Number(n.n) >= 10) return json({ error: "Ya nos mandaste varios mensajes. Te respondemos en breve." }, 429);
      await db.sql`INSERT INTO soporte (pedido_id, autor, motivo, texto) VALUES (${p.id}, 'cli', ${motivo}, ${t || motivo})`;
      return json({ ok: true }, 201);
    }
    if (req.method === "POST" && accion === "resena") {
      if (p.estado !== "terminado" || p.pro_id === null) return json({ error: "Podés calificar cuando el trabajo figure como terminado" }, 409);
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const estrellas = Math.round(Number(b?.estrellas));
      if (!(estrellas >= 1 && estrellas <= 5)) return json({ error: "Elegí de 1 a 5 estrellas" }, 400);
      const t = texto(b?.texto, 800);
      if (t && PRIV.test(t)) return json({ error: "La reseña no puede tener teléfonos, emails, redes ni links." }, 422);
      const r = await db.sql`INSERT INTO resenas (pedido_id, pro_id, estrellas, texto) VALUES (${p.id}, ${p.pro_id}, ${estrellas}, ${t || null})
        ON CONFLICT (pedido_id) DO NOTHING RETURNING id`;
      if (!r.length) return json({ error: "Ya calificaste este trabajo" }, 409);
      return json({ ok: true }, 201);
    }
    if (req.method === "POST" && accion === "cancelar" && p.pro_id && p.estado === "asignado") {
      // Elegido pero sin empezar: se cancela y, si pagó, se devuelve el total.
      if (p.pago_estado === "aprobado") {
        try { await reembolsar(p.pago_id); }
        catch (e: any) { console.error("mp reembolso", e?.status, JSON.stringify(e?.data ?? e?.message)); return json({ error: "No pudimos hacer la devolución automática. Escribile a Central de Servicios y la hacemos a mano." }, 502); }
        await db.sql`UPDATE pedidos SET pago_estado = 'reembolsado', reembolso = monto_pagado, reembolsado_en = NOW() WHERE id = ${p.id}`;
      }
      await db.sql`UPDATE pedidos SET estado = 'cancelado', actualizado = NOW() WHERE id = ${p.id}`;
      const [o] = await db.sql`SELECT id FROM ofertas WHERE pedido_id = ${p.id} AND pro_id = ${p.pro_id}`;
      if (o) await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', ${p.pago_estado === "aprobado" ? "El cliente canceló el pedido antes de empezar. Se le devolvió el pago." : "El cliente canceló el pedido."})`;
      return json({ ok: true, reembolso: p.pago_estado === "aprobado" });
    }
    if (req.method === "POST" && accion === "cancelar") {
      const r = await db.sql`UPDATE pedidos SET estado = 'cancelado', actualizado = NOW() WHERE id = ${p.id} AND pro_id IS NULL AND estado IN ('recibido', 'buscando') RETURNING id`;
      if (!r.length) return json({ error: p.estado === "cancelado" ? "El pedido ya estaba cancelado" : "Ya elegiste un profesional: para cancelar, comunicate con Central de Servicios" }, 409);
      return json({ ok: true });
    }
    if (req.method === "POST" && accion === "mensajes") {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Mensaje inválido" }, 400); }
      const t = texto(b?.texto, 600);
      if (!t) return json({ error: "Escribí un mensaje" }, 400);
      if (p.pago_estado !== "aprobado" && PRIV.test(t)) return json({ error: AVISO_PRIV }, 422);
      if (p.estado === "cancelado") return json({ error: "El pedido está cancelado" }, 409);
      const [o] = await db.sql`SELECT id FROM ofertas WHERE id = ${Number(b?.oferta_id) || 0} AND pedido_id = ${p.id}`;
      if (!o) return json({ error: "Profesional no encontrado" }, 404);
      await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'cli', ${t})`;
      return json({ ok: true }, 201);
    }
    if (req.method === "POST" && accion === "elegir") {
      let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
      const [o] = await db.sql`SELECT id, pro_id, monto, retirada FROM ofertas WHERE id = ${Number(b?.oferta_id) || 0} AND pedido_id = ${p.id}`;
      if (!o) return json({ error: "Profesional no encontrado" }, 404);
      if (o.retirada) return json({ error: "Este profesional ya no está disponible para este pedido" }, 409);
      if (o.monto === null) return json({ error: "Este profesional todavía no te pasó su valor" }, 409);
      const r = await db.sql`UPDATE pedidos SET pro_id = ${o.pro_id}, precio_final = ${o.monto}, estado = 'asignado', actualizado = NOW()
        WHERE id = ${p.id} AND pro_id IS NULL AND estado IN ('recibido', 'buscando') RETURNING id`;
      if (!r.length) return json({ error: "Este pedido ya tiene un profesional elegido" }, 409);
      await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', 'El cliente te eligió. Coordinen por acá los detalles del trabajo.')`;
      return json({ ok: true });
    }
    return json({ error: "Método no permitido" }, 405);
  }

  if (req.method === "GET") {
    const u = new URL(req.url).searchParams;
    const n = await cobertura(db, texto(u.get("rubro"), 80), texto(u.get("grupo"), 80), texto(u.get("zona"), 40));
    return json({ hay: n > 0 });
  }
  if (req.method === "POST") {
    let b: any;
    try { b = await req.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
    const t = texto(b?.texto, 2000);
    if (!t) return json({ error: "Falta la descripción del pedido" }, 400);
    const respuestas = Array.isArray(b.respuestas)
      ? b.respuestas.slice(0, 12).map((r: any) => [texto(r?.[0], 200) ?? "", texto(r?.[1], 200) ?? ""])
      : [];
    const tk = crypto.randomUUID().replace(/-/g, "");
    let estimacion: any = null;
    if (numero(b.precio) === null) {
      const de = datosEstimacion({ ...b, servicio: b.rubro });
      if (de.texto && de.servicio && de.zona) {
        const [e] = await db.sql`SELECT datos FROM estimaciones WHERE clave = ${await claveEstimacion(de)} AND datos IS NOT NULL`;
        estimacion = e?.datos ?? null;
      }
    }
    const [p] = await db.sql`
      INSERT INTO pedidos (token, texto, grupo, servicio, rubro, respuestas, cuando, zona, horas, precio, visita, estimacion)
      VALUES (${tk}, ${t}, ${texto(b.grupo, 80)}, ${texto(b.servicio, 120)}, ${texto(b.rubro, 80)}, ${JSON.stringify(respuestas)}::jsonb,
              ${texto(b.cuando, 40)}, ${texto(b.zona, 40)}, ${numero(b.horas)}, ${numero(b.precio)}, ${b.visita === true}, ${estimacion ? JSON.stringify(estimacion) : null}::jsonb)
      RETURNING *`;
    return json({ token: tk, ...publico(p), cobertura: await cobertura(db, p.rubro, p.grupo, p.zona) }, 201);
  }
  return json({ error: "Método no permitido" }, 405);
};

export const config = {
  path: ["/api/pedidos", "/api/pedidos/:token", "/api/pedidos/:token/:accion"],
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
