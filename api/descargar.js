export const config = { runtime: "edge" };

const DOCS = "https://firestore.googleapis.com/v1/projects/descarga-d1277/databases/(default)/documents/apps/";
const CLOUDVERY = "https://cloudvery.vercel.app/api/v1";
// Misma clave que usa la web. Mejor: ponla en Vercel > Settings > Environment Variables como CLOUDVERY_API_SECRET.
const FALLBACK_SECRET = "cv_live_8C0msXnIVMv9x5OJJS3IqDJfeNy2DZZ2xsewUbUTakw";

const text = (msg, status) =>
  new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

// Abre una parte (con reintentos y, si hace falta, reanudando desde un byte)
async function abrir(url, desde, n) {
  let ultimo = "";
  for (let intento = 0; intento < 3; intento++) {
    try {
      const headers = desde > 0 ? { Range: "bytes=" + desde + "-" } : {};
      const res = await fetch(url, { redirect: "follow", headers });
      if (res.body && (res.status === 200 || res.status === 206)) {
        // Si pedimos reanudar y el servidor ignoró el Range, no podemos continuar
        if (desde > 0 && res.status !== 206) { await res.body.cancel(); throw new Error("el servidor no permite reanudar"); }
        return res;
      }
      ultimo = "respondió " + res.status;
      if (res.body) await res.body.cancel();
    } catch (e) { ultimo = e.message; }
    await new Promise(r => setTimeout(r, 500 * (intento + 1)));
  }
  throw new Error("parte " + n + ": " + ultimo);
}

export default async function handler(req) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return text("Falta la app", 400);

  let doc;
  try { doc = await fetch(DOCS + id, { cache: "no-store" }); }
  catch { return text("No se pudo conectar con la base de datos", 502); }
  if (!doc.ok) return text("App no encontrada en la base de datos", 404);
  const f = (await doc.json()).fields || {};

  const ids = f.fileIds?.arrayValue?.values?.map(v => v.stringValue).filter(Boolean)
    || (f.fileId?.stringValue ? [f.fileId.stringValue] : []);

  // Enlaces guardados (pueden caducar)
  const parts = f.parts?.arrayValue?.values?.map(v => v.stringValue).filter(Boolean);
  const saved = parts?.length ? parts : [f.url?.stringValue].filter(Boolean);

  // 1) Regenera enlaces directos nuevos desde los IDs (todas las partes a la vez)
  let urls = [];
  let detail = "";
  if (ids.length) {
    const secret = (typeof process !== "undefined" && process.env?.CLOUDVERY_API_SECRET) || FALLBACK_SECRET;
    try {
      const results = await Promise.all(ids.map(async fileId => {
        const r = await fetch(CLOUDVERY + "/links.create", {
          method: "POST",
          headers: { "Authorization": "Bearer " + secret, "Content-Type": "application/json" },
          body: JSON.stringify({ id: fileId })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.direct) throw new Error("links.create " + r.status + " " + (d.error || ""));
        return d.direct;
      }));
      urls = results;
    } catch (e) {
      detail = e.message;
      urls = [];
    }
  }

  // 2) Si no se pudo, usa los enlaces guardados
  if (!urls.length) urls = saved;
  if (!urls.length) return text("La app no tiene archivos asociados" + (detail ? " (" + detail + ")" : ""), 404);

  // Comprueba la primera parte antes de empezar, para dar un error claro si falla
  let first;
  try { first = await abrir(urls[0], 0, 1); }
  catch (e) { return text("CloudVery no responde. " + e.message + (detail ? ". " + detail : ""), 502); }

  // Une las partes en un solo APK: UNA conexión abierta a la vez (las demás se abren cuando toca)
  let index = 0;
  let reader = null;
  let recibidos = 0;
  let actual = first;
  const body = new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          if (index >= urls.length) { controller.close(); return; }
          if (!reader) {
            if (!actual) { actual = await abrir(urls[index], 0, index + 1); recibidos = 0; }
            reader = actual.body.getReader();
          }
          let chunk;
          try { chunk = await reader.read(); }
          catch (e) {
            // Corte a mitad de una parte: reanuda desde el último byte recibido
            reader = null;
            actual = await abrir(urls[index], recibidos, index + 1);
            continue;
          }
          if (chunk.done) { reader = null; actual = null; index++; continue; }
          recibidos += chunk.value.byteLength;
          controller.enqueue(chunk.value);
          return;
        }
      } catch (e) { controller.error(e); }
    },
    async cancel() { if (reader) await reader.cancel(); }
  });

  const base = (f.name?.stringValue || "app").replace(/[\\/:*?"<>|\r\n]/g, "_");
  const encoded = encodeURIComponent(base + ".apk").replace(/'/g, "%27");
  return new Response(body, {
    headers: {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": `attachment; filename="app.apk"; filename*=UTF-8''${encoded}`,
      "Cache-Control": "no-store"
    }
  });
}
