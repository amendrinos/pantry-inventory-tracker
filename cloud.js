/*
 * Pantry Inventory Tracker: the online storage a pantry's devices share.
 *
 * Talks to Google Cloud Firestore over plain HTTPS as the person signed in.
 * What each person may do is decided by firestore.rules on Google's side, not
 * here. Inventory changes, names and keys are locked before they arrive, so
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
  const LOG = 100;
  // The rules look something up for each thing deleted, and Google allows 20 look-ups in one go.
  const ERASE = 18;
  const NOTHING = new Uint8Array(0);
  // The version of the changes this app sends. The access rules refuse any other, so nobody can pretend that everyone needs an update.
  const VERSION = 3;

  function encode(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const text = (v) => ({ stringValue: v });
  const num = (v) => ({ integerValue: String(v) });
  const blob = (v) => ({ bytesValue: encode(v) });
  const flag = (v) => ({ booleanValue: v });
  const when = (ms) => ({ timestampValue: new Date(ms).toISOString() });
  const map = (o) => ({ mapValue: { fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, blob(v)])) } });
  const readBlob = (f) => decode(f?.bytesValue || "");
  const lastPart = (name) => name.split("/").pop();

  /** config: { projectId, apiKey, storageHost? }. token(fresh) gives the signed-in person's ID token. */
  function connect(config, token) {
    const docs = `projects/${config.projectId}/databases/(default)/documents`;
    const base = `${config.storageHost || HOST}/v1/${docs}`;
    const person = (uid) => `${docs}/people/${uid}`;
    const pantry = (space) => `${docs}/pantries/${space}`;
    const member = (space, uid) => `${pantry(space)}/members/${uid}`;
    const epoch = (space, n) => `${pantry(space)}/epochs/${n}`;
    const change = (space, id) => `${pantry(space)}/changes/${id}`;
    const invite = (space) => `${pantry(space)}/invite/now`;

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
    /** One document's fields, and `at`, which says exactly which version of it this was. Null if there is none. */
    async function get(path) {
      try {
        const d = await call(path);
        return { f: d.fields || {}, at: d.updateTime };
      } catch (e) {
        if (e.kind === "missing") return null;
        throw e;
      }
    }

    /** Up to `limit` of a pantry's documents, as Google sends them. Always a query, because its limit is what the access rules look at. */
    const list = (space, kind, limit, more) => call(`/pantries/${space}:runQuery`, { structuredQuery: { from: [{ collectionId: kind }], limit, ...more } });
    const found = (rows) => rows.filter((r) => r.document).map((r) => r.document);

    // ----- single steps, put together below so that either all of them happen or none -----
    const make = (name, fields) => ({ update: { name, fields }, currentDocument: { exists: false } });
    /** With `at`, only if nobody has changed it since it was read. */
    const edit = (name, fields, { paths, at } = {}) => ({ update: { name, fields }, updateMask: { fieldPaths: paths || Object.keys(fields) }, currentDocument: at ? { updateTime: at } : { exists: true } });
    /** Changes nothing itself, and stops the whole step if this was changed since it was read. */
    const same = (name, at) => ({ verify: name, currentDocument: { updateTime: at } });
    const wipe = (name) => ({ delete: name });
    /** An entry in the access log. The time is the server's. */
    const note = (space, id, by, act, who) => ({
      update: { name: `${pantry(space)}/log/${id}`, fields: { by: text(by), act: text(act), who: text(who || by) } },
      updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }],
      currentDocument: { exists: false },
    });
    const personFields = (p) => ({ box: blob(p.box), home: blob(p.home || NOTHING) });
    const memberFields = (me, m) => ({
      role: text(m.role),
      email: text(me.email),
      pub: blob(m.pub),
      invite: text(m.invite || ""),
      name: blob(m.name || NOTHING),
      k: num(m.k || 0),
      welcome: blob(NOTHING),
      log: text(m.log),
    });
    const inviteFields = (i) => ({ id: text(i.id), until: when(i.until), code: blob(i.code || NOTHING), k: num(i.k || 0) });
    const closed = { id: "", until: 0 };
    const box = (space, n, uid, sealed) => edit(epoch(space, n), { boxes: map({ [uid]: sealed }) }, { paths: ["boxes.`" + uid + "`"] });
    /** The pantry's next key. Stops if anyone was given the last one, or a new copy of it, since `at`. */
    const nextEpoch = (space, n, { at, prev, boxes }) => [
      same(epoch(space, n - 1), at),
      edit(pantry(space), { epoch: num(n) }),
      make(epoch(space, n), { prev: blob(prev), boxes: map(boxes) }),
    ];

    const readMember = (uid, f, at, since) => ({
      uid,
      role: f.role?.stringValue || "",
      email: f.email?.stringValue || "",
      pub: readBlob(f.pub),
      invite: f.invite?.stringValue || "",
      name: readBlob(f.name),
      k: Number(f.k?.integerValue || 0),
      welcome: readBlob(f.welcome),
      at,
      since: since || "",
    });

    return {
      // ----- one person's own key -----
      /** { box, home }, or null for someone who has none yet. */
      async person(uid) {
        const d = await get(`/people/${uid}`);
        return d && { box: readBlob(d.f.box), home: readBlob(d.f.home) };
      },
      savePerson: (uid, p) => commit([{ update: { name: person(uid), fields: personFields(p) } }]),
      saveHome: (uid, home) => commit([edit(person(uid), { home: blob(home) })]),
      dropPerson: (uid) => commit([wipe(person(uid))]),

      // ----- starting and joining -----
      /** Start sharing, with `me` { uid, email } as the first coordinator. */
      startPantry: (space, me, { pub, name, sealed, home, log }) =>
        commit([
          make(pantry(space), { owner: text(me.uid), epoch: num(1), two: flag(false), closing: text("") }),
          make(epoch(space, 1), { prev: blob(NOTHING), boxes: map({ [me.uid]: sealed }) }),
          make(member(space, me.uid), memberFields(me, { role: "lead", pub, name, k: 1, log })),
          note(space, log, me.uid, "start"),
          ...(home ? [edit(person(me.uid), { home: blob(home) })] : []),
        ]),
      /** Ask to join. A coordinator has to say yes before this person can see anything. */
      askToJoin: (space, me, { pub, invite: id, home, log }) =>
        commit([
          { update: { name: member(space, me.uid), fields: memberFields(me, { role: "waiting", pub, invite: id, log }) } },
          note(space, log, me.uid, "ask"),
          ...(home ? [edit(person(me.uid), { home: blob(home) })] : []),
        ]),
      /** This person's place in the pantry, or null if they have none. */
      async membership(space, uid) {
        const d = await get(`/pantries/${space}/members/${uid}`);
        return d && readMember(uid, d.f, d.at);
      },
      /** Save your own name, and clear the welcome once it has been used. */
      saveName: (space, uid, name, k) => commit([edit(member(space, uid), { name: blob(name), k: num(k), welcome: blob(NOTHING) })]),
      /** With a new password: a new key pair, with the pantry's key sealed to it again. */
      changeKey: (space, me, n, { pub, sealed, person: p, log }) =>
        commit([
          { update: { name: person(me.uid), fields: personFields(p) } },
          edit(member(space, me.uid), { pub: blob(pub), log: text(log) }),
          box(space, n, me.uid, sealed),
          note(space, log, me.uid, "rekey"),
        ]),
      leave: (space, uid, log) => commit([...(log ? [note(space, log, uid, "leave")] : []), wipe(member(space, uid))]),

      // ----- the pantry and its keys -----
      /** { epoch, two, closing }, or null if it's gone. */
      async pantry(space) {
        const d = await get(`/pantries/${space}`);
        return d && { epoch: Number(d.f.epoch?.integerValue || 0), two: d.f.two?.booleanValue === true, closing: d.f.closing?.stringValue || "" };
      },
      /** { prev, boxes: { uid: bytes }, at } for one of the pantry's keys. */
      async epoch(space, n) {
        const d = await get(`/pantries/${space}/epochs/${n}`);
        return d && { prev: readBlob(d.f.prev), boxes: Object.fromEntries(Object.entries(d.f.boxes?.mapValue?.fields || {}).map(([k, v]) => [k, readBlob(v)])), at: d.at };
      },
      /** Swap the pantry's key. `boxes` holds the new one, sealed to everyone who should have it. */
      newKey: (space, n, { by, log, ...next }) => commit([...nextEpoch(space, n, next), note(space, log, by, "rotate")]),

      // ----- for coordinators -----
      /** Everyone, or only those with one role. */
      async people(space, role) {
        const rows = await list(space, "members", PEOPLE, role && { where: { fieldFilter: { field: { fieldPath: "role" }, op: "EQUAL", value: text(role) } } });
        return found(rows).map((d) => readMember(lastPart(d.name), d.fields || {}, d.updateTime, d.createTime));
      },
      /** `m` is the record the coordinator checked. Refused if it has changed since. */
      approve: (space, { uid, at }, n, { welcome, sealed, by, log }) =>
        commit([edit(member(space, uid), { role: text("member"), welcome: blob(welcome), log: text(log) }, { at }), box(space, n, uid, sealed), note(space, log, by, "approve", uid)]),
      turnAway: (space, uid, { by, log }) => commit([edit(member(space, uid), { role: text("removed"), log: text(log) }), note(space, log, by, "refuse", uid)]),
      /** role: "lead" or "member". */
      setRole: (space, uid, role, { by, log }) => commit([edit(member(space, uid), { role: text(role), log: text(log) }), note(space, log, by, role, uid)]),
      /** Take someone off the team: they lose access, the pantry gets a new key, and the open invite closes. */
      remove: (space, uid, n, { by, log, ...next }) =>
        commit([
          edit(member(space, uid), { role: text("removed"), log: text(log) }),
          ...nextEpoch(space, n, next),
          { update: { name: invite(space), fields: inviteFields(closed) } },
          note(space, log, by, "remove", uid),
        ]),
      /** The latest invite: { id, until, code, k }, with id "" if there is none. It may have run out. */
      async invite(space) {
        const { f } = (await get(`/pantries/${space}/invite/now`)) || { f: {} };
        return { id: f.id?.stringValue || "", until: Date.parse(f.until?.timestampValue || 0), code: readBlob(f.code), k: Number(f.k?.integerValue || 0) };
      },
      /** Replace the open invite, or close it if there is no `i`. */
      setInvite: (space, i, { by, log }) => commit([{ update: { name: invite(space), fields: inviteFields(i || closed) } }, note(space, log, by, i ? "invite" : "cancel")]),
      requireTwo: (space, { by, log }) => commit([edit(pantry(space), { two: flag(true) }), note(space, log, by, "two")]),
      /** The newest entries in the access log: [{ t, by, act, who }]. */
      async log(space) {
        const rows = await list(space, "log", LOG, { orderBy: [{ field: { fieldPath: "t" }, direction: "DESCENDING" }] });
        return found(rows).map((d) => ({ t: Date.parse(d.fields.t.timestampValue), by: d.fields.by.stringValue, act: d.fields.act.stringValue, who: d.fields.who.stringValue }));
      },
      note: (space, by, act, log) => commit([note(space, log, by, act)]),

      // ----- the shared inventory -----
      /** Store one locked change. Safe to repeat: the same id is only ever stored once. */
      async add(space, id, n, bytes, uid) {
        try {
          await commit([
            {
              update: { name: change(space, id), fields: { v: num(VERSION), k: num(n), by: text(uid), c: blob(bytes) } },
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
       * Returns { changes: [{ id, v, k, by, t, bytes }], cursor, more, time }. `t` is when the server got a change, and `time` is its clock now.
       */
      async since(space, cursor) {
        const [from, last] = String(cursor || "").split("|");
        const start = { values: [{ timestampValue: from }, ...(last ? [{ referenceValue: change(space, last) }] : [])], before: !last };
        const rows = await list(space, "changes", PAGE, {
          orderBy: [
            { field: { fieldPath: "t" }, direction: "ASCENDING" },
            { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
          ],
          ...(from ? { startAt: start } : {}),
        });
        const page = found(rows);
        const changes = page.map(({ name, fields: f = {} }) => ({
          id: lastPart(name),
          v: Number(f.v?.integerValue || 0),
          k: Number(f.k?.integerValue || 0),
          by: f.by?.stringValue || "",
          t: Date.parse(f.t?.timestampValue) || 0,
          bytes: readBlob(f.c),
        }));
        const time = Date.parse(rows.map((r) => r.readTime).filter(Boolean).pop()) || 0;
        if (page.length === PAGE) {
          const end = page[PAGE - 1];
          return { changes, cursor: `${end.fields.t.timestampValue}|${lastPart(end.name)}`, more: true, time };
        }
        const upTo = time ? new Date(time - LOOK_BACK_MS).toISOString() : "";
        return { changes, cursor: upTo > (from || "") ? upTo : from || "", more: false, time };
      },

      /**
       * Delete the online copy for everyone. Devices keep what they have. Safe to run again if it was cut short.
       * What stays is a marker without any names or food, which tells the other devices that sharing ended. It
       * can't be deleted, so nobody can tidy up the log by closing a pantry and opening it again.
       */
      async erase(space, uid) {
        const { epoch: last } = await this.pantry(space);
        await commit([edit(pantry(space), { closing: text(uid) })]);
        const gone = async (names) => {
          const lots = [];
          for (let i = 0; i < names.length; i += ERASE) lots.push(names.slice(i, i + ERASE).map(wipe));
          await Promise.all(lots.map(commit));
        };
        for (const kind of ["changes", "log", "members"]) {
          for (;;) {
            const rows = await list(space, kind, PAGE, { select: { fields: [{ fieldPath: "__name__" }] } });
            const names = found(rows).map((d) => d.name).filter((n) => n !== member(space, uid));
            if (!names.length) break;
            await gone(names);
          }
        }
        await gone([invite(space), ...Array.from({ length: last }, (_, i) => epoch(space, i + 1))]);
        await commit([wipe(member(space, uid))]);
      },
    };
  }

  return { connect, CloudError, HOST, VERSION, LOOK_BACK_MS };
});
