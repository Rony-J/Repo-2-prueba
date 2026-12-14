export const config = { runtime: "edge" };

const DOCS = "https://firestore.googleapis.com/v1/projects/descarga-d1277/databases/(default)/documents/apps/";
const CLOUDVERY = "https://cloudvery.vercel.app/api/v1";

export default async function handler(req) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return new Response("Falta la app", { status: 400 });

  const doc = await fetch(DOCS + id);
  if (!doc.ok) return new Response("App no encontrada en la base de datos", { status: 404 });
  const f = (await doc.json()).fields || {};

  const ids = f.fileIds?.arrayValue?.values?.map(v => v.stringValue).filter(Boolean)
    || (f.fileId?.stringValue ? [f.fileId.stringValue] : []);
  let urls = [];

  // Regenera los enlaces directos permanentes desde los IDs guardados.
  // Configura CLOUDVERY_API_SECRET en las variables de entorno de Vercel.
  if (ids.length && typeof EdgeRuntime !== "undefined") {
    const secret = process.env.CLOUDVERY_API_SECRET;
    if (secret) {
      for (const fileId of ids) {
        const linkRes = await fetch(CLOUDVERY + "/links.create", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + secret,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ id: fileId })
        });
        const linkData = await linkRes.json().catch(() => ({}));
        if (!linkRes.ok || !linkData.direct) {
          return new Response("CloudVery no pudo regenerar el enlace del archivo. Verifica el ID y CLOUDVERY_API_SECRET.", { status: 502 });
        }
        urls.push(linkData.direct);
      }
    }
  }

  // Compatibilidad con registros antiguos que solo guardan las URL directas.
  if (!urls.length) {
    const parts = f.parts?.arrayValue?.values?.map(v => v.stringValue).filter(Boolean);
    urls = parts?.length ? parts : [f.url?.stringValue].filter(Boolean);
  }
  if (!urls.length) return new Response("La app no tiene archivos asociados", { status: 404 });

  const readers = [];
  for (let i = 0; i < urls.length; i++) {
    const res = await fetch(urls[i]);
    if (!res.ok) return new Response("CloudVery respondió " + res.status + " al obtener la parte " + (i + 1) + ". Comprueba que el archivo siga existiendo en CloudVery.", { status: 502 });
    readers.push(res);
  }

  let index = 0;
  let currentReader = null;
  const body = new ReadableStream({
    async pull(controller) {
      while (true) {
        if (index >= readers.length) { controller.close(); return; }
        if (!currentReader) currentReader = readers[index].body.getReader();
        const { done, value } = await currentReader.read();
        if (done) {
          currentReader.releaseLock();
          currentReader = null;
          index++;
          continue;
        }
        controller.enqueue(value);
        return;
      }
    },
    async cancel() { if (currentReader) await currentReader.cancel(); }
  });

  const name = encodeURIComponent((f.name?.stringValue || "app") + ".apk");
  return new Response(body, {
    headers: {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": `attachment; filename="app.apk"; filename*=UTF-8''${name}`,
      "Cache-Control": "no-store"
    }
  });
}
