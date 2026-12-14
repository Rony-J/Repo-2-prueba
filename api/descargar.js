export const config = { runtime: "edge" };

const DOCS = "https://firestore.googleapis.com/v1/projects/descarga-d1277/databases/(default)/documents/apps/";

export default async function handler(req) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return new Response("Falta la app", { status: 400 });

  // Solo se sirven los archivos guardados en tu base de datos
  const doc = await fetch(DOCS + id);
  if (!doc.ok) return new Response("App no encontrada", { status: 404 });
  const f = (await doc.json()).fields || {};
  const parts = f.parts?.arrayValue?.values?.map(v => v.stringValue);
  const urls = parts?.length ? parts : [f.url?.stringValue].filter(Boolean);
  if (!urls.length) return new Response("Sin archivo", { status: 404 });

  let res = await fetch(urls[0]);
  if (!res.ok) return new Response("CloudVery respondió " + res.status, { status: 502 });

  let i = 0, reader = res.body.getReader();
  const body = new ReadableStream({
    async pull(out) {
      for (;;) {
        const { done, value } = await reader.read();
        if (!done) return out.enqueue(value);
        if (++i >= urls.length) return out.close();
        res = await fetch(urls[i]);
        if (!res.ok) return out.error(new Error("Parte " + (i + 1) + ": " + res.status));
        reader = res.body.getReader();
      }
    },
    cancel() { return reader.cancel(); }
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
