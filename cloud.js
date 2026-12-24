/*
 * Pantry Inventory Tracker: the storage shared changes pass through.
 *
 * Talks to Google Cloud Firestore over plain HTTPS. It can add locked changes
 * and read them back, and nothing else: firestore.rules refuses everything
 * apart from those two things. Nothing here can read what the changes say.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryCloud = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const HOST = "https://firestore.googleapis.com";
  const TIMEOUT_MS = 20000;
  // Changes saved at nearly the same moment can become visible slightly out of
  // order, so each check looks back a little. Seeing one twice is harmless.
  const LOOK_BACK_MS = 30000;
  const PAGE = 100;

  class CloudError extends Error {
    /** kind: "offline" (try again), "busy" (try later), "refused" (won't work) */
    constructor(kind, detail) {
      super(detail || kind);
      this.kind = kind;
    }
  }

  const encode = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  };
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  /** config: { projectId, apiKey, host? } */
  function connect(config) {
    const docs = `projects/${config.projectId}/databases/(default)/documents`;
    const base = `${config.host || HOST}/v1/${docs}`;
    const key = config.apiKey ? `?key=${encodeURIComponent(config.apiKey)}` : "";

    async function call(path, body) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
      let r;
      let answer;
      try {
        r = await root.fetch(`${base}${path}${key}`, {
          method: body ? "POST" : "GET",
          headers: body ? { "content-type": "application/json" } : {},
          body: body ? JSON.stringify(body) : undefined,
          signal: stop.signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
        });
        answer = await r.json().catch(() => null);
      } catch {
        throw new CloudError("offline");
      } finally {
        clearTimeout(timer);
      }
      if (r.ok) return answer;
      const why = (Array.isArray(answer) ? answer[0] : answer)?.error?.status || String(r.status);
      throw new CloudError(r.status === 429 || r.status >= 500 ? "busy" : "refused", why);
    }

    /** Store one locked change. Safe to repeat: the same id is only ever stored once. */
    async function add(space, id, bytes) {
      const name = `/pantries/${space}/changes/${id}`;
      try {
        await call(":commit", {
          writes: [
            {
              update: { name: docs + name, fields: { v: { integerValue: "1" }, c: { bytesValue: encode(bytes) } } },
              updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }],
              currentDocument: { exists: false },
            },
          ],
        });
      } catch (e) {
        if (e.kind !== "refused") throw e;
        // An earlier try may have arrived even though its answer never came back.
        await call(name).catch(() => {
          throw e;
        });
      }
    }

    /**
     * Changes since `cursor` ("" for all of them), oldest first.
     * Returns { changes: [{ id, bytes }], cursor, more }.
     */
    async function since(space, cursor) {
      const [from, last] = String(cursor || "").split("|");
      const rows = await call(`/pantries/${space}:runQuery`, {
        structuredQuery: {
          from: [{ collectionId: "changes" }],
          orderBy: [{ field: { fieldPath: "t" }, direction: "ASCENDING" }, { field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
          limit: PAGE,
          ...(from ? { startAt: { values: [{ timestampValue: from }, { referenceValue: `${docs}/pantries/${space}/changes/${last || "-"}` }], before: !last } } : {}),
        },
      });
      const found = rows.filter((r) => r.document).map((r) => r.document);
      const changes = found
        .map((d) => ({ id: d.name.split("/").pop(), bytes: d.fields?.c?.bytesValue ? decode(d.fields.c.bytesValue) : null }))
        .filter((c) => c.bytes);
      if (found.length === PAGE) {
        const end = found[PAGE - 1];
        return { changes, cursor: `${end.fields.t.timestampValue}|${end.name.split("/").pop()}`, more: true };
      }
      const read = rows.map((r) => r.readTime).filter(Boolean).pop();
      const upTo = read ? new Date(new Date(read).getTime() - LOOK_BACK_MS).toISOString() : from || "";
      return { changes, cursor: upTo > (from || "") ? upTo : from, more: false };
    }
    return { add, since };
  }

  return { connect, CloudError, HOST };
});
