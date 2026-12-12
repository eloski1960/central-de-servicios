import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { json, tokenValido, CHUNK, MAX_ARCHIVOS, MAX_BYTES } from "../lib/comun.mts";

const db = getDatabase();
const store = () => getStore({ name: "adjuntos", consistency: "strong" });

export default async (req: Request, context: any) => {
  const { token, fid } = context.params ?? {};
  if (!tokenValido(token) || !/^[a-z0-9]{12,32}$/.test(fid ?? "")) return json({ error: "Adjunto no encontrado" }, 404);
  const [p] = await db.sql`SELECT id, adjuntos FROM pedidos WHERE token = ${token}`;
  if (!p) return json({ error: "Adjunto no encontrado" }, 404);
  const lista: any[] = p.adjuntos ?? [];

  if (req.method === "POST") {
    const u = new URL(req.url);
    const part = Number(u.searchParams.get("part"));
    const size = Number(u.searchParams.get("size"));
    const type = u.searchParams.get("type") ?? "";
    const parts = Math.ceil(size / CHUNK);
    if (!/^(image|video)\/[a-z0-9.+-]+$/i.test(type)) return json({ error: "Solo fotos o videos" }, 400);
    if (!Number.isInteger(size) || size <= 0 || size > MAX_BYTES) return json({ error: "El archivo supera los 50 MB" }, 400);
    if (!Number.isInteger(part) || part < 0 || part >= parts) return json({ error: "Parte inválida" }, 400);
    if (lista.some((a) => a.fid === fid)) return json({ error: "Ese archivo ya está cargado" }, 409);
    if (lista.length >= MAX_ARCHIVOS) return json({ error: "Ya hay 8 archivos en este pedido" }, 409);
    const body = await req.arrayBuffer();
    const esperado = part === parts - 1 ? size - CHUNK * (parts - 1) : CHUNK;
    if (body.byteLength !== esperado) return json({ error: "Parte incompleta" }, 400);
    await store().set(`${token}/${fid}/${part}`, body);
    if (part === parts - 1) {
      const nuevo = [{ fid, type, size, parts }];
      const r = await db.sql`
        UPDATE pedidos SET adjuntos = adjuntos || ${JSON.stringify(nuevo)}::jsonb, actualizado = NOW()
        WHERE token = ${token} AND jsonb_array_length(adjuntos) < ${MAX_ARCHIVOS}
        RETURNING id`;
      if (!r.length) return json({ error: "Ya hay 8 archivos en este pedido" }, 409);
      return json({ ok: true, completo: true }, 201);
    }
    return json({ ok: true, completo: false }, 202);
  }

  if (req.method === "GET") {
    const a = lista.find((x) => x.fid === fid);
    if (!a) return json({ error: "Adjunto no encontrado" }, 404);
    let start = 0, end = a.size - 1, status = 200;
    const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (range) {
      if (range[1] === "" && range[2] !== "") { start = Math.max(0, a.size - Number(range[2])); }
      else { start = Number(range[1] || 0); if (range[2] !== "") end = Math.min(end, Number(range[2])); }
      if (start > end || start >= a.size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${a.size}` } });
      status = 206;
    }
    const s = store();
    const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
    const stream = new ReadableStream({
      async start(ctrl) {
        for (let i = first; i <= last; i++) {
          const buf = (await s.get(`${token}/${fid}/${i}`, { type: "arrayBuffer" })) as ArrayBuffer | null;
          if (!buf) { ctrl.error(new Error("parte faltante")); return; }
          const from = i === first ? start - i * CHUNK : 0;
          const to = i === last ? end - i * CHUNK + 1 : buf.byteLength;
          ctrl.enqueue(new Uint8Array(buf, from, to - from));
        }
        ctrl.close();
      },
    });
    const h: Record<string, string> = {
      "content-type": a.type, "content-length": String(end - start + 1), "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
    };
    if (status === 206) h["content-range"] = `bytes ${start}-${end}/${a.size}`;
    return new Response(stream, { status, headers: h });
  }
  return json({ error: "Método no permitido" }, 405);
};

export const config = { path: "/api/adjuntos/:token/:fid" };
