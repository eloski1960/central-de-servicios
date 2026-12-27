// Cobro con Mercado Pago (Checkout Pro), retención y liberación del pago.
// El dinero entra a la cuenta de Central; Central le transfiere al profesional su parte al liberarse.
import { metricasPros } from "./comun.mts";

export const COMISION = { normal: 20, destacado: 18 };
export const BENEFICIO = { pct: 10, meses: 6 };
export const HORAS_LIBERACION = 72;

const MP = "https://api.mercadopago.com";
export const mpListo = () => !!process.env.MP_ACCESS_TOKEN;

async function mp(path: string, init: RequestInit = {}) {
  const r = await fetch(MP + path, {
    ...init,
    headers: { authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`, "content-type": "application/json", ...(init.headers || {}) },
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d?.message || `Mercado Pago respondió ${r.status}`), { status: r.status, data: d });
  return d;
}

export const normEmail = (e: any) => String(e ?? "").trim().toLowerCase();
export const normTel = (t: any) => { const d = String(t ?? "").replace(/\D/g, "").replace(/^54/, "").replace(/^9/, "").replace(/^0/, ""); return d.length >= 8 ? d : ""; };

// Beneficio vigente (10% al volver a contratar al mismo profesional).
export async function beneficioPara(db: any, proId: number, email: string, tel: string) {
  if (!email && !tel) return null;
  const [b] = await db.sql`SELECT id, pct FROM beneficios
    WHERE pro_id = ${proId} AND usado_en IS NULL AND vence > NOW()
      AND ((${email} <> '' AND email = ${email}) OR (${tel} <> '' AND tel = ${tel}))
    ORDER BY vence LIMIT 1`;
  return b ?? null;
}

export async function crearPreferencia(p: any, monto: number, origen: string, payer: { email: string; nombre: string }) {
  return mp("/checkout/preferences", {
    method: "POST",
    headers: { "x-idempotency-key": `pref-${p.id}-${monto}-${Date.now()}` },
    body: JSON.stringify({
      items: [{ id: `pedido-${p.id}`, title: `${p.servicio || p.rubro || "Servicio"} · Pedido N.º ${1000 + p.id}`, quantity: 1, unit_price: monto, currency_id: "ARS" }],
      payer: { email: payer.email, name: payer.nombre },
      external_reference: `pedido-${p.id}`,
      back_urls: { success: `${origen}/?pedido=${p.token}`, failure: `${origen}/?pedido=${p.token}`, pending: `${origen}/?pedido=${p.token}` },
      auto_return: "approved",
      binary_mode: true,
      notification_url: `${origen}/api/mp/webhook?source_news=webhooks`,
      statement_descriptor: "CENTRAL SERVICIOS",
    }),
  });
}

export const consultarPago = (id: string) => mp(`/v1/payments/${encodeURIComponent(id)}`);

export async function reembolsar(pagoId: string, monto?: number, yaDevuelto = 0) {
  return mp(`/v1/payments/${encodeURIComponent(pagoId)}/refunds`, {
    method: "POST",
    headers: { "x-idempotency-key": `refund-${pagoId}-${yaDevuelto}-${monto ?? "total"}` },
    body: JSON.stringify(monto ? { amount: monto } : {}),
  });
}

// Aplica un pago consultado a Mercado Pago al pedido que corresponde. Devuelve el pedido actualizado o null.
export async function aplicarPago(db: any, pago: any) {
  const m = String(pago?.external_reference ?? "").match(/^pedido-(\d+)$/);
  if (!m) return null;
  const [p] = await db.sql`SELECT * FROM pedidos WHERE id = ${Number(m[1])}`;
  if (!p) return null;
  if (pago.status === "approved") {
    if (p.pago_estado === "aprobado" && p.pago_id === String(pago.id)) return p;
    if (pago.currency_id && pago.currency_id !== "ARS") { console.error("pago en otra moneda", pago.id, pago.currency_id); return null; }
    if (Number(pago.transaction_amount) + 0.5 < Number(p.monto_cobrar ?? 0)) { console.error("pago con monto menor", pago.id, pago.transaction_amount, p.monto_cobrar); return null; }
    const [u] = await db.sql`UPDATE pedidos SET pago_estado = 'aprobado', pago_id = ${String(pago.id)}, monto_pagado = ${Math.round(Number(pago.transaction_amount))},
        pagado_en = NOW(), actualizado = NOW() WHERE id = ${p.id} AND (pago_estado IS NULL OR pago_estado = 'pendiente') RETURNING *`;
    if (!u) return p;
    if (u.descuento > 0) {
      await db.sql`UPDATE beneficios SET usado_en = ${p.id} WHERE id = (SELECT id FROM beneficios WHERE pro_id = ${p.pro_id} AND usado_en IS NULL AND vence > NOW()
        AND ((email <> '' AND email = ${p.cliente_email ?? ""}) OR (tel <> '' AND tel = ${p.cliente_tel ?? ""})) ORDER BY vence LIMIT 1)`;
    }
    const [o] = await db.sql`SELECT id FROM ofertas WHERE pedido_id = ${p.id} AND pro_id = ${p.pro_id}`;
    if (o) await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', 'Pago recibido y retenido por Central de Servicios. Ya pueden ver sus datos de contacto y coordinar el trabajo.')`;
    return u;
  }
  if (["rejected", "cancelled"].includes(pago.status) && p.pago_estado === "pendiente") {
    await db.sql`UPDATE pedidos SET pago_estado = NULL WHERE id = ${p.id} AND pago_estado = 'pendiente'`;
  }
  if (pago.status === "refunded" && p.pago_estado === "aprobado") {
    await db.sql`UPDATE pedidos SET pago_estado = 'reembolsado', reembolso = COALESCE(reembolso, monto_pagado), reembolsado_en = COALESCE(reembolsado_en, NOW()) WHERE id = ${p.id}`;
  }
  return p;
}

// Libera el pago retenido: calcula comisión y lo que se le transfiere al profesional, y deja el beneficio para el cliente.
export async function liberar(db: any, pedidoId: number, por: "cliente" | "automatico" | "central") {
  const [p] = await db.sql`SELECT * FROM pedidos WHERE id = ${pedidoId} AND pago_estado = 'aprobado' AND liberado_en IS NULL AND pro_id IS NOT NULL`;
  if (!p) return null;
  const dest = !!(await metricasPros(db, [p.pro_id]))[p.pro_id]?.destacado;
  const pct = dest ? COMISION.destacado : COMISION.normal;
  // Si se le devolvió una parte al cliente, el profesional cobra sobre lo que quedó.
  const base = Math.max(0, Number(p.precio_final ?? p.monto_pagado ?? 0) - Number(p.reembolso ?? 0));
  const aPagar = Math.round((base * (100 - pct)) / 100);
  const [u] = await db.sql`UPDATE pedidos SET liberado_en = NOW(), liberado_por = ${por}, comision_pct = ${pct}, a_pagar_pro = ${aPagar},
      conforme_en = CASE WHEN ${por} = 'cliente' THEN NOW() ELSE conforme_en END, actualizado = NOW()
    WHERE id = ${p.id} AND liberado_en IS NULL RETURNING *`;
  if (!u) return null;
  const email = p.cliente_email ?? "", tel = p.cliente_tel ?? "";
  if (email || tel) {
    await db.sql`INSERT INTO beneficios (pro_id, email, tel, pedido_origen, pct, vence)
      VALUES (${p.pro_id}, ${email}, ${tel}, ${p.id}, ${BENEFICIO.pct}, NOW() + make_interval(months => ${BENEFICIO.meses}))`;
  }
  const [o] = await db.sql`SELECT id FROM ofertas WHERE pedido_id = ${p.id} AND pro_id = ${p.pro_id}`;
  if (o) await db.sql`INSERT INTO mensajes (oferta_id, autor, texto) VALUES (${o.id}, 'sis', ${por === "cliente" ? "El cliente confirmó que el trabajo quedó bien. El pago se liberó y Central de Servicios le transfiere al profesional." : "El pago se liberó. Central de Servicios le transfiere al profesional."})`;
  return u;
}

// Firma de las notificaciones (HMAC-SHA256 con la clave secreta de webhooks del panel de Mercado Pago).
export async function firmaValida(req: Request, dataId: string) {
  const secreto = process.env.MP_WEBHOOK_SECRET;
  if (!secreto) return true; // sin clave cargada se valida igual consultando el pago a Mercado Pago
  const sig = req.headers.get("x-signature") ?? "", rid = req.headers.get("x-request-id") ?? "";
  const partes = Object.fromEntries(sig.split(",").map((x) => x.trim().split("=").map((y) => y.trim())));
  const ts = partes.ts, v1 = partes.v1;
  if (!ts || !v1) return false;
  let manifest = "";
  if (dataId) manifest += `id:${/^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId};`;
  if (rid) manifest += `request-id:${rid};`;
  manifest += `ts:${ts};`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const h = Buffer.from(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(manifest))).toString("hex");
  if (h.length !== v1.length) return false;
  let d = 0; for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ v1.charCodeAt(i);
  return d === 0;
}

// Datos de cobro que ve el cliente y el profesional (sin datos de Mercado Pago internos).
export function cobroPublico(p: any) {
  return {
    pago: p.pago_estado ?? null, monto_cobrar: p.monto_cobrar ?? null, monto_pagado: p.monto_pagado ?? null, descuento: p.descuento ?? 0,
    pagado_en: p.pagado_en ?? null, terminado_en: p.terminado_en ?? null, conforme_en: p.conforme_en ?? null, reclamo_en: p.reclamo_en ?? null,
    liberado_en: p.liberado_en ?? null, liquidado_en: p.liquidado_en ?? null, reembolso: p.reembolso ?? null, reembolsado_en: p.reembolsado_en ?? null,
    libera_auto: p.terminado_en && !p.liberado_en && !p.reclamo_en ? new Date(new Date(p.terminado_en).getTime() + HORAS_LIBERACION * 3600000).toISOString() : null,
  };
}
