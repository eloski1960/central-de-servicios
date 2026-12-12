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
  };
}
