/*
 * Pantry Inventory Tracker: the online storage a pantry's devices share.
 *
 * Talks to Google Cloud Firestore over plain HTTPS as the person signed in.
 * What each person may do is decided by firestore.rules on Google's side, not
 * here. Inventory changes and people's names are locked before they arrive, so
 * nothing in this file can read them.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./auth.js"));
  else root.PantryCloud = factory(root.PantryAuth);
})(typeof self !== "undefined" ? self : this, function (Auth) {
  "use strict";
  const { CloudError, ask } = Auth;
  const HOST = "https://firestore.googleapis.com";
  // Changes saved at nearly the same moment can become visible slightly out of
  // order, so each check looks back a little. Seeing one twice is harmless.
  const LOOK_BACK_MS = 30000;
  const PAGE = 100;
  const PEOPLE = 200;
  const INVITE_DAYS = 7;

  function encode(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const text = (v) => ({ stringValue: v });
  const lastPart = (name) => name.split("/").pop();

  /** config: { projectId, apiKey, storageHost? }. token(fresh) gives the signed-in person's ID token. */
  function connect(config, token) {
    const docs = `projects/${config.projectId}/databases/(default)/documents`;
    const base = `${config.storageHost || HOST}/v1/${docs}`;
    const pantry = (space) => `${docs}/pantries/${space}`;
    const member = (space, uid) => `${pantry(space)}/members/${uid}`;
    const change = (space, id) => `${pantry(space)}/changes/${id}`;

    async function call(path, body, query, retried) {
      const q = new URLSearchParams({ key: config.apiKey, ...query });
      const r = await ask(`${base}${path}?${q}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${await token(retried)}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.ok) return r.answer;
      const code = (Array.isArray(r.answer) ? r.answer[0] : r.answer)?.error?.status || String(r.status);
      if (r.status === 401 && !retried) return call(path, body, query, true);
      if (r.status === 401) throw new CloudError("signed-out", "Please sign in again.", code);
      if (r.status === 404) throw new CloudError("missing", "Not found.", code);
      if (r.status === 429 || r.status >= 500 || code === "ABORTED") throw new CloudError("busy", "The online storage is busy. It will be tried again.", code);
      throw new CloudError("refused", "The online storage refused this.", code);
    }
    const commit = (writes) => call(":commit", { writes });

    const pantryFields = (owner, invite, until) => ({ owner: text(owner), invite: text(invite), until: { timestampValue: new Date(until).toISOString() } });
    const memberFields = (me, role, invite, name) => ({
      role: text(role),
      email: text(me.email),
      confirmed: { booleanValue: me.confirmed },
      invite: text(invite),
      name: { bytesValue: encode(name) },
    });
    const readMember = (d) => ({
      uid: lastPart(d.name),
      role: d.fields?.role?.stringValue || "",
      email: d.fields?.email?.stringValue || "",
      confirmed: d.fields?.confirmed?.booleanValue === true,
      name: decode(d.fields?.name?.bytesValue || ""),
      since: d.createTime || "",
    });
    const setInviteWrite = (space, invite, until) => ({
      update: { name: pantry(space), fields: { invite: text(invite), until: { timestampValue: new Date(until).toISOString() } } },
      updateMask: { fieldPaths: ["invite", "until"] },
      currentDocument: { exists: true },
    });

    return {
      /** Start sharing. `me` is { uid, email, confirmed }; `name` is locked bytes. */
      startPantry: (space, me, name) =>
        commit([
          { update: { name: pantry(space), fields: pantryFields(me.uid, "", 0) }, currentDocument: { exists: false } },
          { update: { name: member(space, me.uid), fields: memberFields(me, "lead", "", name) } },
        ]),

      /** This person's place in the pantry, or null if they have none. */
      async membership(space, uid) {
        try {
          return readMember(await call(`/pantries/${space}/members/${uid}`));
        } catch (e) {
          if (e.kind === "missing") return null;
          throw e;
        }
      },
      join: (space, me, invite, name) => commit([{ update: { name: member(space, me.uid), fields: memberFields(me, "member", invite, name) } }]),
      /** Change your own name, or record that your email is now confirmed. */
      updateMe: (space, me, name) =>
        commit([
          {
            update: { name: member(space, me.uid), fields: { confirmed: { booleanValue: me.confirmed }, email: text(me.email), name: { bytesValue: encode(name) } } },
            updateMask: { fieldPaths: ["confirmed", "email", "name"] },
            currentDocument: { exists: true },
          },
        ]),
      leave: (space, uid) => commit([{ delete: member(space, uid) }]),

      // ----- for coordinators -----
      async people(space) {
        const r = await call(`/pantries/${space}/members`, null, { pageSize: String(PEOPLE) });
        return (r.documents || []).map(readMember);
      },
      /** The open invite: { invite, until }, with invite "" if there is none. */
      async invite(space) {
        const d = await call(`/pantries/${space}`);
        const until = Date.parse(d.fields?.until?.timestampValue || 0);
        const invite = d.fields?.invite?.stringValue || "";
        return invite && until > Date.now() ? { invite, until } : { invite: "", until: 0 };
      },
      async setInvite(space, invite) {
        const until = invite ? Date.now() + INVITE_DAYS * 86400000 : 0;
        await commit([setInviteWrite(space, invite, until)]);
        return { invite, until };
      },
      /** role: "lead", "member" or "removed". Removing someone also cancels the open invite. */
      setRole: (space, uid, role) =>
        commit([
          { update: { name: member(space, uid), fields: { role: text(role) } }, updateMask: { fieldPaths: ["role"] }, currentDocument: { exists: true } },
          ...(role === "removed" ? [setInviteWrite(space, "", 0)] : []),
        ]),

      // ----- the shared inventory -----
      /** Store one locked change. Safe to repeat: the same id is only ever stored once. */
      async add(space, id, bytes, uid) {
        try {
          await commit([
            {
              update: { name: change(space, id), fields: { v: { integerValue: "1" }, by: text(uid), c: { bytesValue: encode(bytes) } } },
              updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }],
              currentDocument: { exists: false },
            },
          ]);
        } catch (e) {
          if (e.kind !== "refused") throw e;
          // An earlier try may have arrived even though its answer never came back.
          await call(`/pantries/${space}/changes/${id}`).catch(() => {
            throw e;
          });
        }
      },

      /**
       * Changes since `cursor` ("" for all of them), oldest first.
       * Returns { changes: [{ id, by, bytes }], cursor, more, time } where time is the server's clock.
       */
      async since(space, cursor) {
        const [from, last] = String(cursor || "").split("|");
        const start = { values: [{ timestampValue: from }, ...(last ? [{ referenceValue: change(space, last) }] : [])], before: !last };
        const rows = await call(`/pantries/${space}:runQuery`, {
          structuredQuery: {
            from: [{ collectionId: "changes" }],
            orderBy: [
              { field: { fieldPath: "t" }, direction: "ASCENDING" },
              { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
            ],
            limit: PAGE,
            ...(from ? { startAt: start } : {}),
          },
        });
        const found = rows.filter((r) => r.document).map((r) => r.document);
        const changes = found.map((d) => ({ id: lastPart(d.name), by: d.fields?.by?.stringValue || "", bytes: decode(d.fields?.c?.bytesValue || "") }));
        const time = Date.parse(rows.map((r) => r.readTime).filter(Boolean).pop()) || 0;
        if (found.length === PAGE) {
          const end = found[PAGE - 1];
          return { changes, cursor: `${end.fields.t.timestampValue}|${lastPart(end.name)}`, more: true, time };
        }
        const upTo = time ? new Date(time - LOOK_BACK_MS).toISOString() : "";
        return { changes, cursor: upTo > (from || "") ? upTo : from || "", more: false, time };
      },

      /** Delete the online copy for everyone. Devices keep what they have. */
      async erase(space, uid) {
        for (;;) {
          const r = await call(`/pantries/${space}/changes`, null, { pageSize: String(PAGE), "mask.fieldPaths": "v" });
          if (!r.documents?.length) break;
          await commit(r.documents.map((d) => ({ delete: d.name })));
        }
        const people = (await call(`/pantries/${space}/members`, null, { pageSize: String(PEOPLE) })).documents || [];
        const others = people.filter((d) => lastPart(d.name) !== uid);
        if (others.length) await commit(others.map((d) => ({ delete: d.name })));
        await commit([{ delete: pantry(space) }, { delete: member(space, uid) }]);
      },
    };
  }

  return { connect, CloudError, INVITE_DAYS, HOST };
});
