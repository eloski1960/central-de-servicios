export const ESTADOS = ["recibido", "buscando", "asignado", "en_curso", "terminado", "cancelado"];
export const CHUNK = 3 * 1024 * 1024;
export const MAX_ARCHIVOS = 8;
export const MAX_BYTES = 50 * 1024 * 1024;
export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
export const texto = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : null);
export const numero = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9 ? v : null);
export const tokenValido = (t: string | undefined) => !!t && /^[a-f0-9]{32}$/.test(t);
export const numDe = (id: number) => String(1000 + id);
export function publico(p: any) {
  return {
    num: numDe(p.id), texto: p.texto, grupo: p.grupo, servicio: p.servicio, respuestas: p.respuestas,
    cuando: p.cuando, zona: p.zona, horas: p.horas === null ? null : Number(p.horas), precio: p.precio,
    visita: p.visita, estado: p.estado, nota: p.nota, adjuntos: p.adjuntos, creado: p.creado, actualizado: p.actualizado,
    estimacion: p.estimacion ?? null,
  };
}

export const ZONAS = ["CABA", "GBA Norte", "GBA Oeste", "GBA Sur"];
export const PRIV = /\d[\d\s.\-()]{6,}\d|@|wa\.me|whats?app|instagram|facebook|telegram|https?:\/\//i;
export const AVISO_PRIV = "Por seguridad, no se pueden compartir teléfonos, emails, redes ni links hasta confirmar y pagar.";
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const aleatorio = (n = 16) => hex(crypto.getRandomValues(new Uint8Array(n)).buffer);
export async function hashClave(clave: string, salt: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(clave), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 120000 }, k, 256);
  return hex(bits);
}
export function iguales(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export const listaTexto = (v: unknown, maxItems: number, maxLen: number) =>
  Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string").map((x: string) => x.trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxItems) : [];
export const nombrePila = (n: string) => (n || "").trim().split(/\s+/)[0] || "Profesional";

export async function streamAdjunto(store: any, req: Request, clave: string, a: { type: string; size: number }) {
  let start = 0, end = a.size - 1, status = 200;
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range) {
    if (range[1] === "" && range[2] !== "") start = Math.max(0, a.size - Number(range[2]));
    else { start = Number(range[1] || 0); if (range[2] !== "") end = Math.min(end, Number(range[2])); }
    if (start > end || start >= a.size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${a.size}` } });
    status = 206;
  }
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const stream = new ReadableStream({
    async start(ctrl) {
      for (let i = first; i <= last; i++) {
        const buf = (await store.get(`${clave}/${i}`, { type: "arrayBuffer" })) as ArrayBuffer | null;
        if (!buf) { ctrl.error(new Error("parte faltante")); return; }
        const from = i === first ? start - i * CHUNK : 0;
        const to = i === last ? end - i * CHUNK + 1 : buf.byteLength;
        ctrl.enqueue(new Uint8Array(buf, from, to - from));
      }
      ctrl.close();
    },
  });
  const h: Record<string, string> = { "content-type": a.type, "content-length": String(end - start + 1), "accept-ranges": "bytes", "cache-control": "private, max-age=3600" };
  if (status === 206) h["content-range"] = `bytes ${start}-${end}/${a.size}`;
  return new Response(stream, { status, headers: h });
}

// Cantidad de profesionales aprobados que reciben el pedido en esa zona: los de ese rubro y también
// los demás del mismo grupo (un plomero puede cambiar el flotante de un tanque aunque no lo tenga anotado).
export async function cobertura(db: any, rubro: string | null, grupo: string | null, zona: string | null): Promise<number> {
  const r = await db.sql`
    SELECT COUNT(*) AS n FROM profesionales p
    WHERE p.estado = 'aprobado' AND p.zonas ? ${zona ?? ""}
      AND (p.rubros ? ${rubro ?? ""} OR p.grupos ? ${grupo ?? ""})`;
  return Number(r[0]?.n ?? 0);
}

// ---------- Ficha del profesional ----------
export const nombreCorto = (n: string) => {
  const p = (n || "").trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}.` : p[0] || "Profesional";
};
export const GARANTIAS = ["30 días", "3 meses", "6 meses", "1 año", "2 años"];
export const VERIFS = ["dni", "matricula", "antecedentes", "domicilio"];
export const FOTO_MAX = 4 * 1024 * 1024;
export const FOTOS_TRABAJO_MAX = 12;
export const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp"];

export async function servirFoto(store: any, clave: string, type: string, publica: boolean) {
  const b = await store.get(clave, { type: "arrayBuffer" });
  if (!b) return json({ error: "Foto no encontrada" }, 404);
  return new Response(b, { headers: { "content-type": type, "cache-control": publica ? "public, max-age=86400" : "private, max-age=600" } });
}

// Puntaje promedio, cantidad de reseñas y foto de perfil aprobada de varios profesionales.
export async function resumenPros(db: any, ids: number[]) {
  const out: Record<number, { promedio: number | null; resenas: number; foto: string | null }> = {};
  if (!ids.length) return out;
  const lista = JSON.stringify(ids);
  const rs = await db.sql`SELECT pro_id, AVG(estrellas)::float AS prom, COUNT(*) AS n FROM resenas
    WHERE oculta = FALSE AND pro_id IN (SELECT jsonb_array_elements_text(${lista}::jsonb)::int) GROUP BY pro_id`;
  const fs = await db.sql`SELECT DISTINCT ON (pro_id) pro_id, fid FROM fotos
    WHERE tipo = 'perfil' AND estado = 'aprobada' AND pro_id IN (SELECT jsonb_array_elements_text(${lista}::jsonb)::int)
    ORDER BY pro_id, id DESC`;
  for (const id of ids) out[id] = { promedio: null, resenas: 0, foto: null };
  for (const r of rs) out[r.pro_id] = { ...out[r.pro_id], promedio: Math.round(Number(r.prom) * 10) / 10, resenas: Number(r.n) };
  for (const f of fs) out[f.pro_id].foto = f.fid;
  return out;
}

// Valida un rango orientativo de precio (de /api/estimar) antes de guardarlo o mostrarlo.
export function estimacionValida(e: any) {
  if (!e || typeof e !== "object") return null;
  const min = Math.round(Number(e.min)), max = Math.round(Number(e.max));
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 1000 || max < min || max > 50000000 || max > min * 6) return null;
  const fuentes = (Array.isArray(e.fuentes) ? e.fuentes : []).slice(0, 3)
    .map((f: any) => ({ titulo: texto(f?.titulo, 120), url: texto(f?.url, 400) }))
    .filter((f: any) => /^https:\/\/[^\s"<>]+$/.test(f.url));
  return { min, max, nota: texto(e.nota, 240), incluye: texto(e.incluye, 160), confianza: ["alta", "media", "baja"].includes(e.confianza) ? e.confianza : "media", fuentes };
}

// Clave de caché de una estimación: el mismo pedido (texto, servicio, zona y respuestas) reutiliza la búsqueda.
export function datosEstimacion(b: any) {
  return {
    texto: texto(b?.texto, 600) ?? "", servicio: texto(b?.servicio, 80) ?? "", grupo: texto(b?.grupo, 60) ?? "",
    zona: ZONAS.includes(b?.zona) ? b.zona : "", cuando: texto(b?.cuando, 40) ?? "",
    respuestas: (Array.isArray(b?.respuestas) ? b.respuestas : []).slice(0, 8)
      .map((x: any) => [texto(x?.[0], 120) ?? "", texto(x?.[1], 120) ?? ""]).filter((x: string[]) => x[0] && x[1]),
  };
}
export const claveEstimacion = (d: ReturnType<typeof datosEstimacion>) =>
  sha256(JSON.stringify([d.texto.toLowerCase().replace(/\s+/g, " "), d.servicio, d.zona, d.respuestas]));

export const MOTIVOS = ["No recibí ofertas", "No vino el profesional", "Servicio incompleto", "Quiero cancelar", "Otra consulta"];

// ---------- Profesionales destacados ----------
export const DEST = { trabajos: 10, promedio: 4.5, meses: 3, ventajaMin: 10 };
export type Metricas = { terminados: number; promedio: number | null; resenas: number; desistidos: number; destacado: boolean };
// Métricas de los profesionales aprobados (todos, o los ids indicados).
export async function metricasPros(db: any, ids?: number[]): Promise<Record<number, Metricas>> {
  const filtro = ids ? JSON.stringify(ids) : null;
  const rows = await db.sql`
    SELECT p.id, p.rubros, p.grupos, p.zonas,
      (SELECT COUNT(*) FROM pedidos x WHERE x.pro_id = p.id AND x.estado = 'terminado') AS terminados,
      (SELECT AVG(r.estrellas)::float FROM resenas r WHERE r.pro_id = p.id AND r.oculta = FALSE) AS prom,
      (SELECT COUNT(*) FROM resenas r WHERE r.pro_id = p.id AND r.oculta = FALSE) AS n_res,
      (SELECT COUNT(*) FROM ofertas o WHERE o.pro_id = p.id AND o.retirada
         AND COALESCE(o.retirada_en, o.creado) > NOW() - make_interval(months => ${DEST.meses})) AS desist
    FROM profesionales p
    WHERE p.estado = 'aprobado' AND (${filtro}::jsonb IS NULL OR p.id IN (SELECT jsonb_array_elements_text(${filtro}::jsonb)::int))`;
  const out: Record<number, any> = {};
  for (const r of rows) {
    const prom = r.prom == null ? null : Math.round(Number(r.prom) * 10) / 10;
    const m = { terminados: Number(r.terminados), promedio: prom, resenas: Number(r.n_res), desistidos: Number(r.desist) } as Metricas;
    m.destacado = m.terminados >= DEST.trabajos && prom != null && prom >= DEST.promedio && m.desistidos === 0;
    out[r.id] = Object.assign(m, { rubros: r.rubros, grupos: r.grupos, zonas: r.zonas });
  }
  return out;
}
