const FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

const response = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

/** Internal-only Durable Object; no public route or reset/rotation operation. */
export class HostKeyPinStore {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/pin") {
      return response(404, { error: "not_found" });
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 256) return response(413, { error: "request_too_large" });
      body = JSON.parse(raw);
    } catch {
      return response(400, { error: "invalid_body" });
    }

    const fingerprint = body?.fingerprint;
    if (typeof fingerprint !== "string" || !FINGERPRINT_PATTERN.test(fingerprint)) {
      return response(400, { error: "invalid_fingerprint" });
    }

    let outcome = "mismatch";
    await this.storage.transaction(async (transaction) => {
      const pinned = await transaction.get("host-key-fingerprint");
      if (pinned === undefined) {
        await transaction.put("host-key-fingerprint", fingerprint);
        outcome = "pinned";
      } else if (pinned === fingerprint) {
        outcome = "verified";
      }
    });

    if (outcome === "mismatch") return response(409, { error: "host_key_changed" });
    return response(200, { status: outcome });
  }
}
