export const config = { runtime: "edge" };

const DOCS = "https://firestore.googleapis.com/v1/projects/descarga-d1277/databases/(default)/documents/apps/";
const CLOUDVERY = "https://cloudvery.vercel.app/api/v1";
// Misma clave que usa la web. Mejor: ponla en Vercel > Settings > Environment Variables como CLOUDVERY_API_SECRET.
const FALLBACK_SECRET = "cv_live_8C0msXnIVMv9x5OJJS3IqDJfeNy2DZZ2xsewUbUTakw";

const text = (msg, status) =>
  new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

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

  // 1) Intenta regenerar enlaces directos nuevos desde los IDs
  let urls = [];
  let detail = "";
  if (ids.length) {
    const secret = (typeof process !== "undefined" && process.env?.CLOUDVERY_API_SECRET) || FALLBACK_SECRET;
    try {
      for (const fileId of ids) {
        const linkRes = await fetch(CLOUDVERY + "/links.create", {
          method: "POST",
          headers: { "Authorization": "Bearer " + secret, "Content-Type": "application/json" },
          body: JSON.stringify({ id: fileId })
        });
        const linkData = await linkRes.json().catch(() => ({}));
        if (!linkRes.ok || !linkData.direct) {
          detail = "links.create " + linkRes.status + " " + (linkData.error || "");
          urls = [];
          break;
        }
        urls.push(linkData.direct);
      }
    } catch (e) {
      detail = "links.create falló: " + e.message;
      urls = [];
    }
  }

  // 2) Si no se pudo, usa los enlaces guardados
  if (!urls.length) urls = saved;
  if (!urls.length) return text("La app no tiene archivos asociados" + (detail ? " (" + detail + ")" : ""), 404);

  const responses = [];
  for (let i = 0; i < urls.length; i++) {
    let res;
    try { res = await fetch(urls[i], { redirect: "follow" }); }
    catch (e) { return text("No se pudo conectar con CloudVery (parte " + (i + 1) + "): " + e.message, 502); }
    if (!res.ok || !res.body) {
      return text("CloudVery respondió " + res.status + " en la parte " + (i + 1) + ". " + (detail ? detail + ". " : "") + "Comprueba que el archivo siga en CloudVery.", 502);
    }
    responses.push(res);
  }

  // Une las partes en un solo APK
  let index = 0;
  let reader = null;
  const body = new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          if (index >= responses.length) { controller.close(); return; }
          if (!reader) reader = responses[index].body.getReader();
          const { done, value } = await reader.read();
          if (done) { reader = null; index++; continue; }
          controller.enqueue(value);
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
