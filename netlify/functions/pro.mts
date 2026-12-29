import { getDatabase } from "@netlify/database";
import { mpListo, reembolsar, cobroPublico } from "../lib/cobros.mts";
import { getStore } from "@netlify/blobs";
import {
  json, texto, numDe, ZONAS, PRIV, AVISO_PRIV, sha256, aleatorio, hashClave, iguales, listaTexto, streamAdjunto, GARANTIAS, FOTO_MAX, FOTOS_TRABAJO_MAX, TIPOS_FOTO, servirFoto, metricasPros, DEST,
} from "../lib/comun.mts";

const db = getDatabase();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function sesion(req: Request) {
  const t = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const [p] = await db.sql`SELECT p.* FROM sesiones s JOIN profesionales p ON p.id = s.pro_id WHERE s.hash = ${await sha256(t)}`;
  return p ?? null;
}
async function nuevaSesion(proId: number) {
  const t = aleatorio(32);
  await db.sql`INSERT INTO sesiones (hash, pro_id) VALUES (${await sha256(t)}, ${proId})`;
  return t;
}
const perfil = (p: any) => ({
  nombre: p.nombre, email: p.email, telefono: p.telefono, matricula: p.matricula,
  rubros: p.rubros, grupos: p.grupos, zonas: p.zonas, estado: p.estado, rubros_pend: p.rubros_pend ?? [],
  cobro_alias: p.cobro_alias ?? "", cobro_titular: p.cobro_titular ?? "",
  codigo: p.codigo, sobre: p.sobre ?? "", garantia: p.garantia ?? "", horario: p.horario ?? "", urgencias: !!p.urgencias, verif: p.verif ?? {},
});
const fotosStore = () => getStore({ name: "fotos", consistency: "strong" });
const pedidoParaPro = (x: any) => ({
  id: x.id, num: numDe(x.id), texto: x.texto, grupo: x.grupo, servicio: x.servicio, rubro: x.rubro,
  respuestas: x.respuestas, cuando: x.cuando, zona: x.zona, precio: x.precio, visita: x.visita,
  adjuntos: (x.adjuntos ?? []).map((a: any) => ({ fid: a.fid, type: a.type })), creado: x.creado, estado: x.estado,
  estimacion: x.estimacion ? { min: x.estimacion.min, max: x.estimacion.max } : null,
  alcance: x.alcance ?? "rubro",
});

export default async (req: Request, context: any) => {
  const accion: string = context.params?.accion ?? "";
  const a1: string | undefined = context.params?.a1;
  const a2: string | undefined = context.params?.a2;

  if (req.method === "POST" && accion === "registro") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const email = (texto(b?.email, 120) ?? "").toLowerCase();
    const clave = typeof b?.clave === "string" ? b.clave : "";
    const nombre = texto(b?.nombre, 80);
    const rubros = listaTexto(b?.rubros, 30, 60);
    const grupos = listaTexto(b?.grupos, 6, 60);
    const zonas = listaTexto(b?.zonas, 4, 20).filter((z) => ZONAS.includes(z));
    if (!EMAIL.test(email)) return json({ error: "Revisá el email" }, 400);
    if (clave.length < 8) return json({ error: "La contraseña tiene que tener al menos 8 caracteres" }, 400);
    if (!nombre) return json({ error: "Falta tu nombre" }, 400);
    if (!rubros.length) return json({ error: "Elegí al menos un rubro" }, 400);
    if (!zonas.length) return json({ error: "Elegí al menos una zona" }, 400);
    const salt = aleatorio(16);
    const hash = await hashClave(clave, salt);
    const r = await db.sql`
      INSERT INTO profesionales (email, hash, salt, nombre, dni, telefono, matricula, rubros, grupos, zonas)
      VALUES (${email}, ${hash}, ${salt}, ${nombre}, ${texto(b?.dni, 20)}, ${texto(b?.telefono, 30)}, ${texto(b?.matricula, 60)},
              ${JSON.stringify(rubros)}::jsonb, ${JSON.stringify(grupos)}::jsonb, ${JSON.stringify(zonas)}::jsonb)
      ON CONFLICT (email) DO NOTHING RETURNING *`;
    if (!r.length) return json({ error: "Ya hay una cuenta con ese email. Ingresá con tu contraseña." }, 409);
    return json({ token: await nuevaSesion(r[0].id), perfil: perfil(r[0]) }, 201);
  }

  if (req.method === "POST" && accion === "login") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const email = (texto(b?.email, 120) ?? "").toLowerCase();
    const clave = typeof b?.clave === "string" ? b.clave : "";
    const [p] = await db.sql`SELECT * FROM profesionales WHERE email = ${email}`;
    const ok = p && iguales(await hashClave(clave, p.salt), p.hash);
    if (!ok) return json({ error: "Email o contraseña incorrectos" }, 401);
    return json({ token: await nuevaSesion(p.id), perfil: perfil(p) });
  }

  if (req.method === "POST" && accion === "recuperar") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const email = (texto(b?.email, 120) ?? "").toLowerCase();
    const dni = String(b?.dni ?? "").replace(/\D/g, "");
    if (email && dni) {
      await db.sql`UPDATE profesionales SET reset_pedido = NOW()
        WHERE email = ${email} AND regexp_replace(COALESCE(dni, ''), '[^0-9]', '', 'g') = ${dni}`;
    }
    return json({ ok: true });
  }
  if (req.method === "POST" && accion === "restablecer") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const tk = String(b?.token ?? "");
    const clave = typeof b?.clave === "string" ? b.clave : "";
    if (!/^[a-f0-9]{48}$/.test(tk)) return json({ error: "El link no es válido" }, 400);
    if (clave.length < 8) return json({ error: "La contraseña tiene que tener al menos 8 caracteres" }, 400);
    const [p] = await db.sql`SELECT id FROM profesionales WHERE reset_hash = ${await sha256(tk)} AND reset_vence > NOW()`;
    if (!p) return json({ error: "El link venció o ya se usó. Pedile uno nuevo a Central de Servicios." }, 410);
    const salt = aleatorio(16);
    await db.sql`UPDATE profesionales SET salt = ${salt}, hash = ${await hashClave(clave, salt)}, reset_hash = NULL, reset_vence = NULL, reset_pedido = NULL WHERE id = ${p.id}`;
    await db.sql`DELETE FROM sesiones WHERE pro_id = ${p.id}`;
    return json({ ok: true });
  }

  const pro = await sesion(req);
  if (!pro) return json({ error: "Tu sesión venció. Ingresá de nuevo." }, 401);

  if (req.method === "GET" && accion === "yo") return json(perfil(pro));

  if (req.method === "POST" && accion === "perfil") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const pares: [string, string][] = (Array.isArray(b?.rubros) ? b.rubros : []).slice(0, 40)
      .map((x: any) => [texto(x?.[0], 60), texto(x?.[1], 60)]).filter((x: any) => x[0] && x[1]);
    const zonas = listaTexto(b?.zonas, 4, 20).filter((z) => ZONAS.includes(z));
    if (!pares.length) return json({ error: "Elegí al menos un trabajo que hagas" }, 400);
    if (!zonas.length) return json({ error: "Elegí al menos una zona" }, 400);
    const telefono = texto(b?.telefono, 30);
    if (!telefono) return json({ error: "Falta tu WhatsApp" }, 400);
    const matricula = texto(b?.matricula, 60);
    const sobre = texto(b?.sobre, 600) || null, horario = texto(b?.horario, 80) || null;
    const garantia = GARANTIAS.includes(b?.garantia) ? b.garantia : null;
    for (const [nom, v] of [["Sobre mí", sobre], ["Días y horario", horario]] as const)
      if (v && PRIV.test(v)) return json({ error: `${nom}: no pongas teléfonos, emails, redes ni links. Los clientes te contactan por la plataforma.` }, 422);
    if (b?.clave_nueva) {
      if (typeof b.clave_nueva !== "string" || b.clave_nueva.length < 8) return json({ error: "La contraseña nueva tiene que tener al menos 8 caracteres" }, 400);
      if (!iguales(await hashClave(String(b?.clave_actual ?? ""), pro.salt), pro.hash)) return json({ error: "La contraseña actual no es correcta" }, 400);
    }
    const uniq = (a: string[]) => [...new Set(a)];
    const actuales: string[] = pro.rubros ?? [];
    let activos = pares, pend: [string, string][] = [];
    if (pro.estado === "aprobado") {
      activos = pares.filter(([n]) => actuales.includes(n));
      pend = pares.filter(([n]) => !actuales.includes(n));
    }
    const cobroAlias = texto(b?.cobro_alias, 60) || null, cobroTitular = texto(b?.cobro_titular, 80) || null;
    if (cobroAlias && !/^([0-9]{22}|[a-zA-Z0-9.\-]{6,20})$/.test(cobroAlias.replace(/\s/g, ""))) return json({ error: "El alias tiene que tener entre 6 y 20 letras, números, puntos o guiones; el CBU o CVU, 22 números." }, 400);
    const cambioDatos = telefono !== pro.telefono || matricula !== pro.matricula || (cobroAlias ?? null) !== (pro.cobro_alias ?? null);
    const [r] = await db.sql`UPDATE profesionales SET telefono = ${telefono}, matricula = ${matricula},
        rubros = ${JSON.stringify(uniq(activos.map((x) => x[0])))}::jsonb, grupos = ${JSON.stringify(uniq(activos.map((x) => x[1])))}::jsonb,
        rubros_pend = ${JSON.stringify(uniq(pend.map((x) => x[0])))}::jsonb, grupos_pend = ${JSON.stringify(uniq(pend.map((x) => x[1])))}::jsonb,
        zonas = ${JSON.stringify(zonas)}::jsonb, sobre = ${sobre}, horario = ${horario}, cobro_alias = ${cobroAlias ? cobroAlias.replace(/\s/g, "") : null}, cobro_titular = ${cobroTitular}, garantia = ${garantia}, urgencias = ${!!b?.urgencias},
        cambios = CASE WHEN ${cambioDatos || pend.length > 0} THEN NOW() ELSE cambios END
      WHERE id = ${pro.id} RETURNING *`;
    if (b?.clave_nueva) {
      const salt = aleatorio(16);
      await db.sql`UPDATE profesionales SET salt = ${salt}, hash = ${await hashClave(b.clave_nueva, salt)} WHERE id = ${pro.id}`;
    }
    return json({ perfil: perfil(r), pendientes: pend.map((x) => x[0]) });
  }

  if (req.method === "POST" && accion === "foto") {
    const tipo = new URL(req.url).searchParams.get("tipo") === "perfil" ? "perfil" : "trabajo";
    const type = (req.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!TIPOS_FOTO.includes(type)) return json({ error: "Subí una foto en JPG, PNG o WEBP" }, 400);
    if (tipo === "trabajo") {
      const [c] = await db.sql`SELECT COUNT(*) AS n FROM fotos WHERE pro_id = ${pro.id} AND tipo = 'trabajo' AND estado <> 'rechazada'`;
      if (Number(c.n) >= FOTOS_TRABAJO_MAX) return json({ error: `Podés tener hasta ${FOTOS_TRABAJO_MAX} fotos de trabajos. Borrá alguna para subir otra.` }, 409);
    }
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > FOTO_MAX) return json({ error: "La foto pesa demasiado (máximo 4 MB)" }, 413);
    const fid = aleatorio(8), st = fotosStore();
    await st.set(`${pro.id}/${fid}`, buf);
    if (tipo === "perfil") {
      const viejas = await db.sql`DELETE FROM fotos WHERE pro_id = ${pro.id} AND tipo = 'perfil' AND estado <> 'aprobada' RETURNING fid`;
      for (const v of viejas) await st.delete(`${pro.id}/${v.fid}`);
    }
    const [f] = await db.sql`INSERT INTO fotos (pro_id, fid, tipo, type, size) VALUES (${pro.id}, ${fid}, ${tipo}, ${type}, ${buf.byteLength}) RETURNING id, fid, tipo, estado`;
    return json(f, 201);
  }
  if (req.method === "GET" && accion === "fotos") {
    return json(await db.sql`SELECT id, fid, tipo, estado FROM fotos WHERE pro_id = ${pro.id} ORDER BY tipo, id DESC`);
  }
  if (req.method === "POST" && accion === "borrar-foto") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const [f] = await db.sql`DELETE FROM fotos WHERE id = ${Number(b?.id) || 0} AND pro_id = ${pro.id} RETURNING fid`;
    if (!f) return json({ error: "Foto no encontrada" }, 404);
    await fotosStore().delete(`${pro.id}/${f.fid}`);
    return json({ ok: true });
  }
  if (req.method === "GET" && accion === "miafoto" && a1) {
    const [f] = await db.sql`SELECT fid, type FROM fotos WHERE id = ${Number(a1) || 0} AND pro_id = ${pro.id}`;
    if (!f) return json({ error: "Foto no encontrada" }, 404);
    return servirFoto(fotosStore(), `${pro.id}/${f.fid}`, f.type, false);
  }

  if (req.method === "POST" && accion === "salir") {
    const t = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    await db.sql`DELETE FROM sesiones WHERE hash = ${await sha256(t)}`;
    return json({ ok: true });
  }

  if (pro.estado !== "aprobado") return json({ error: "Tu cuenta todavía no fue aprobada", estado: pro.estado }, 403);

  if (req.method === "GET" && accion === "pedidos") {
    const rows = await db.sql`
      SELECT * FROM (
        SELECT x.*, EXISTS (SELECT 1 FROM ofertas o WHERE o.pedido_id = x.id AND o.pro_id = ${pro.id}) AS ofertado,
          CASE WHEN EXISTS (SELECT 1 FROM invitaciones i WHERE i.pedido_id = x.id AND i.pro_id = ${pro.id}) THEN 'invitado'
               WHEN x.zona IN (SELECT jsonb_array_elements_text(${JSON.stringify(pro.zonas)}::jsonb))
                AND (x.rubro IN (SELECT jsonb_array_elements_text(${JSON.stringify(pro.rubros)}::jsonb))
                     OR (x.rubro LIKE 'Otro%' AND x.grupo IN (SELECT jsonb_array_elements_text(${JSON.stringify(pro.grupos)}::jsonb)))) THEN 'rubro'
               WHEN x.zona IN (SELECT jsonb_array_elements_text(${JSON.stringify(pro.zonas)}::jsonb))
                AND x.grupo IN (SELECT jsonb_array_elements_text(${JSON.stringify(pro.grupos)}::jsonb)) THEN 'grupo'
          END AS alcance
        FROM pedidos x
        WHERE x.estado IN ('recibido', 'buscando') AND x.pro_id IS NULL
      ) t WHERE alcance IS NOT NULL
      ORDER BY (alcance = 'invitado') DESC, (alcance = 'rubro') DESC, creado DESC LIMIT 100`;
    let lista = rows.filter((x: any) => !x.ofertado);
    const met = await metricasPros(db);
    if (!met[pro.id]?.destacado) {
      // Los destacados ven los pedidos nuevos unos minutos antes, solo si alguno cubre ese rubro y zona.
      const dest = Object.values(met).filter((m: any) => m.destacado) as any[];
      const limite = Date.now() - DEST.ventajaMin * 60000;
      lista = lista.filter((x: any) => x.alcance === "invitado" || new Date(x.creado).getTime() <= limite || !dest.some((m) =>
        (m.zonas ?? []).includes(x.zona) && ((m.rubros ?? []).includes(x.rubro) || (String(x.rubro ?? "").startsWith("Otro") && (m.grupos ?? []).includes(x.grupo)))));
    }
    return json(lista.map(pedidoParaPro));
  }
  if (req.method === "GET" && accion === "metricas") {
    const m = (await metricasPros(db, [pro.id]))[pro.id] ?? { terminados: 0, promedio: null, resenas: 0, desistidos: 0, destacado: false };
    return json({ terminados: m.terminados, promedio: m.promedio, resenas: m.resenas, desistidos: m.desistidos, destacado: m.destacado, criterios: DEST });
  }

  if (req.method === "GET" && accion === "ofertas") {
    const ofs = await db.sql`
      SELECT o.id AS oferta_id, o.monto, o.mensaje, o.retirada, x.*, x.id AS pid
      FROM ofertas o JOIN pedidos x ON x.id = o.pedido_id
      WHERE o.pro_id = ${pro.id} ORDER BY o.creado DESC LIMIT 100`;
    const ids = ofs.map((o: any) => o.oferta_id);
    const msgs = ids.length
      ? await db.sql`SELECT oferta_id, autor, texto, creado FROM mensajes
          WHERE oferta_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::int) ORDER BY id`
      : [];
    return json(ofs.map((o: any) => ({
      oferta_id: o.oferta_id, monto: o.monto, mensaje: o.mensaje,
      pedido: pedidoParaPro({ ...o, id: o.pid }),
      cobro: o.pro_id === pro.id && !o.retirada ? { ...cobroPublico(o), a_pagar: o.a_pagar_pro ?? null, comision_pct: o.comision_pct == null ? null : Number(o.comision_pct), activo: mpListo(),
        cliente: o.pago_estado === "aprobado" ? { nombre: o.cliente_nombre, tel: o.cliente_tel, email: o.cliente_email } : null } : null,
      resultado: o.retirada ? "retirada" : o.pro_id === pro.id ? "elegido" : o.pro_id ? "otro" : o.estado === "cancelado" ? "cancelado" : "pendiente",
      mensajes: msgs.filter((m: any) => m.oferta_id === o.oferta_id).map((m: any) => ({ autor: m.autor, texto: m.texto, creado: m.creado })),
    })));
  }

  if (req.method === "POST" && accion === "estado") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const acc = String(b?.accion ?? "");
    const [o] = await db.sql`SELECT o.id, x.id AS pid, x.estado, x.pago_estado, x.pago_id FROM ofertas o JOIN pedidos x ON x.id = o.pedido_id
      WHERE o.id = ${Number(b?.oferta_id) || 0} AND o.pro_id = ${pro.id} AND x.pro_id = ${pro.id} AND o.retirada = FALSE`;
    if (!o) return json({ error: "Este trabajo no está asignado a vos" }, 404);
    const nombre = pro.nombre.trim().split(/\s+/)[0];
    const pasos: Record<string, [string[], string, string]> = {
      empezar: [["asignado"], "en_curso", `${nombre} empezó el trabajo.`],
      terminar: [["asignado", "en_curso"], "terminado", `${nombre} marcó el trabajo como terminado. Si falta algo, avisale a Central de Servicios desde tu seguimiento.`],
    };
    if (acc === "desistir") {
      if (o.estado !== "asignado") return json({ error: "Solo podés desistir antes de empezar el trabajo. Escribile a Central de Servicios." }, 409);
      const motivo = texto(b?.motivo, 300);
      if (motivo && PRIV.test(motivo)) return json({ error: AVISO_PRIV }, 422);
      let devuelto = false;
      if (o.pago_estado === "aprobado") {
        try { await reembolsar(o.pago_id); devuelto = true; }
        catch (e: any) { console.error("mp reembolso desistir", e?.status, e?.message); return json({ error: "El cliente ya pagó y no pudimos devolverle el dinero automáticamente. Escribile a Central de Servicios." }, 502); }
        await db.sql`UPDATE pedidos SET reembolso = monto_pagado, reembolsado_en = NOW() WHERE id = ${o.pid}`;
      }
      await db.sql`UPDATE pedidos SET pro_id = NULL, precio_final = NULL, estado = 'buscando', actualizado = NOW(),
        pago_estado = ${devuelto ? "reembolsado" : null}, monto_cobrar = NULL, descuento = 0, pago_pref = NULL WHERE id = ${o.pid} AND pro_id = ${pro.id}`;
      await db.sql`UPDATE ofertas SET retirada = TRUE, retirada_en = NOW() WHERE id = ${o.id}`;
      await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', ${`${nombre} avisó que no va a poder hacer el trabajo${motivo ? ": " + motivo : "."} Podés elegir a otro profesional.`})`;
      return json({ ok: true, estado: "buscando" });
    }
    const paso = pasos[acc];
    if (!paso) return json({ error: "Acción inválida" }, 400);
    if (!paso[0].includes(o.estado)) return json({ error: "El trabajo ya cambió de estado. Actualizá la página." }, 409);
    if (mpListo() && o.pago_estado !== "aprobado") return json({ error: "Esperá a que el cliente pague: te avisamos apenas se acredite." }, 409);
    await db.sql`UPDATE pedidos SET estado = ${paso[1]}, actualizado = NOW(), terminado_en = CASE WHEN ${paso[1]} = 'terminado' THEN NOW() ELSE terminado_en END WHERE id = ${o.pid} AND pro_id = ${pro.id}`;
    await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', ${paso[2]})`;
    return json({ ok: true, estado: paso[1] });
  }

  if (req.method === "POST" && accion === "ofertas") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const [x] = await db.sql`SELECT * FROM pedidos WHERE id = ${Number(b?.pedido_id) || 0} AND estado IN ('recibido', 'buscando') AND pro_id IS NULL`;
    if (!x) return json({ error: "Este pedido ya no está disponible" }, 404);
    const tipo = ["aceptar", "cotizar", "consultar"].includes(b?.tipo) ? b.tipo : (x.precio !== null ? "aceptar" : "cotizar");
    const mensaje = texto(b?.mensaje, 600);
    if (mensaje && PRIV.test(mensaje)) return json({ error: AVISO_PRIV }, 422);
    let monto: number | null = null;
    if (tipo === "aceptar") {
      if (x.precio === null) return json({ error: "Este pedido no tiene precio de referencia: mandá tu presupuesto" }, 400);
      monto = x.precio;
    } else if (tipo === "cotizar") {
      monto = Math.round(Number(String(b?.monto ?? "").replace(/[^\d]/g, "")));
      if (!Number.isFinite(monto) || monto < 1000 || monto > 50000000) return json({ error: "Poné un valor válido en pesos" }, 400);
    } else if (!mensaje) return json({ error: "Escribí tu consulta para el cliente" }, 400);
    const r = await db.sql`INSERT INTO ofertas (pedido_id, pro_id, monto, mensaje) VALUES (${x.id}, ${pro.id}, ${monto}, ${mensaje})
      ON CONFLICT (pedido_id, pro_id) DO NOTHING RETURNING id`;
    if (!r.length) return json({ error: "Ya respondiste este pedido" }, 409);
    if (mensaje) await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${r[0].id}, 'pro', ${mensaje})`;
    await db.sql`UPDATE pedidos SET estado = 'buscando', actualizado = NOW() WHERE id = ${x.id} AND estado = 'recibido'`;
    return json({ ok: true, oferta_id: r[0].id }, 201);
  }

  if (req.method === "POST" && accion === "monto") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Datos inválidos" }, 400); }
    const monto = Math.round(Number(String(b?.monto ?? "").replace(/[^\d]/g, "")));
    if (!Number.isFinite(monto) || monto < 1000 || monto > 50000000) return json({ error: "Poné un valor válido en pesos" }, 400);
    const r = await db.sql`UPDATE ofertas o SET monto = ${monto}, actualizado = NOW()
      FROM pedidos x WHERE o.id = ${Number(b?.oferta_id) || 0} AND o.pro_id = ${pro.id} AND x.id = o.pedido_id
        AND x.pro_id IS NULL AND x.estado IN ('recibido', 'buscando') RETURNING o.id`;
    if (!r.length) return json({ error: "Ya no podés cambiar el valor de este pedido" }, 409);
    await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${r[0].id}, 'sis', ${"Nuevo valor: $" + monto.toLocaleString("es-AR")})`;
    return json({ ok: true, monto });
  }

  if (req.method === "POST" && accion === "mensajes") {
    let b: any; try { b = await req.json(); } catch { return json({ error: "Mensaje inválido" }, 400); }
    const t = texto(b?.texto, 600);
    if (!t) return json({ error: "Escribí un mensaje" }, 400);
    const [o] = await db.sql`SELECT o.id, x.pago_estado FROM ofertas o JOIN pedidos x ON x.id = o.pedido_id
      WHERE o.id = ${Number(b?.oferta_id) || 0} AND o.pro_id = ${pro.id} AND x.estado <> 'cancelado' AND o.retirada = FALSE
        AND (x.pro_id IS NULL OR x.pro_id = ${pro.id})`;
    if (!o) return json({ error: "Esta conversación ya está cerrada" }, 404);
    if (o.pago_estado !== "aprobado" && PRIV.test(t)) return json({ error: AVISO_PRIV }, 422);
    await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'pro', ${t})`;
    return json({ ok: true }, 201);
  }

  if (req.method === "GET" && accion === "adjunto" && a1 && a2) {
    const [x] = await db.sql`
      SELECT x.token, x.adjuntos FROM pedidos x
      WHERE x.id = ${Number(a1) || 0}
        AND ((x.pro_id IS NULL AND x.estado IN ('recibido', 'buscando')) OR x.pro_id = ${pro.id}
             OR EXISTS (SELECT 1 FROM ofertas o WHERE o.pedido_id = x.id AND o.pro_id = ${pro.id}))`;
    const a = x && (x.adjuntos ?? []).find((y: any) => y.fid === a2);
    if (!a) return json({ error: "Adjunto no encontrado" }, 404);
    return streamAdjunto(getStore({ name: "adjuntos", consistency: "strong" }), req, `${x.token}/${a2}`, a);
  }

  return json({ error: "Método no permitido" }, 405);
};

export const config = {
  path: ["/api/pro/:accion", "/api/pro/:accion/:a1/:a2"],
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
