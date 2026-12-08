const crypto = require("crypto");

// Vercel: desactivar el parseo automático para verificar el cuerpo ORIGINAL.
module.exports.config = {
  api: { bodyParser: false }
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function safeEqualHex(expected, received) {
  if (!/^[a-f0-9]{64}$/i.test(expected) || !/^[a-f0-9]{64}$/i.test(received)) {
    return false;
  }
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(received, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Método no permitido" });
  }

  const secret = process.env.CLOUDVERY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("Falta la variable CLOUDVERY_WEBHOOK_SECRET en Vercel.");
    return res.status(500).json({ ok: false, error: "Webhook no configurado" });
  }

  try {
    const rawBody = await readRawBody(req);
    const timestamp = req.headers["x-cloudvery-timestamp"];
    const signatureHeader = req.headers["x-cloudvery-signature"];
    const event = req.headers["x-cloudvery-event"];

    if (!timestamp || !signatureHeader || !event) {
      return res.status(400).json({ ok: false, error: "Faltan cabeceras del webhook" });
    }

    // Acepta el formato sha256=<hexadecimal> indicado por CloudVery.
    const receivedSignature = String(signatureHeader).replace(/^sha256=/i, "");
    const signedPayload = Buffer.concat([
      Buffer.from(String(timestamp) + ".", "utf8"),
      rawBody
    ]);
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(signedPayload)
      .digest("hex");

    if (!safeEqualHex(expectedSignature, receivedSignature)) {
      return res.status(401).json({ ok: false, error: "Firma no válida" });
    }

    let data;
    try {
      data = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({ ok: false, error: "JSON no válido" });
    }

    // No registrar el secreto ni las cabeceras de autenticación.
    console.log("[CloudVery webhook]", {
      event: String(event),
      timestamp: String(timestamp),
      receivedAt: new Date().toISOString(),
      data
    });

    return res.status(200).json({ ok: true, received: true });
  } catch (error) {
    console.error("Error procesando webhook:", error.message);
    return res.status(500).json({ ok: false, error: "Error interno" });
  }
};
