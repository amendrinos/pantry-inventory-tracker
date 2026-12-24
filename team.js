/*
 * Pantry Inventory Tracker: one inventory shared by a whole team.
 *
 * Ties together signing in (auth.js), locking (vault.js), the online storage
 * (cloud.js) and combining changes (sync.js). Every save lands on this device
 * first and is sent when there is a connection, so the app works the same
 * offline. No page access here: app.js passes in a `host`, and team-screen.js
 * draws it, so several devices can be run side by side in tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(globalThis, require("./storage.js"), require("./sync.js"), require("./vault.js"), require("./auth.js"), require("./cloud.js"));
  } else root.PantryTeam = factory(root, root.PantryStorage, root.PantrySync, root.PantryVault, root.PantryAuth, root.PantryCloud);
})(typeof self !== "undefined" ? self : this, function (root, S, Sync, Vault, Auth, Cloud) {
  "use strict";
  const { CloudError } = Auth;
  const PART = 90000; // characters in one stored change, safely under the limit in firestore.rules
  const TOKEN_SPARE_MS = 5 * 60000;
  const MAX_NAME = 40;

  const cleanName = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  const wrong = (message) => new CloudError("wrong", message);

  /** This device's sign-in and key, as read from storage. */
  function cleanTeam(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== 1) return null;
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
    const link = raw.link && Vault.readLink(`#join=${raw.link.secret}${raw.link.invite || ""}`);
    const t = {
      v: 1,
      uid: str(raw.uid, 128),
      email: str(raw.email, 320),
      confirmed: raw.confirmed === true,
      name: cleanName(raw.name),
      refreshToken: str(raw.refreshToken, 4096),
      device: /^[0-9a-z]{6}$/.test(raw.device) ? raw.device : newDevice(),
      secret: Vault.readLink(`#join=${raw.secret}`)?.secret || "",
      role: raw.role === "lead" ? "lead" : "member",
      link: link || null,
    };
    return t.uid || t.link ? t : null;
  }
  const newDevice = () => Array.from(root.crypto.getRandomValues(new Uint8Array(6)), (b) => (b % 36).toString(36)).join("");

  /** What is kept beside the inventory: see storage.js save(). */
  function cleanShared(raw) {
    if (!raw || typeof raw !== "object") return null;
    return {
      doc: Sync.cleanDoc(raw.doc),
      outbox: (Array.isArray(raw.outbox) ? raw.outbox : [])
        .map((o) => ({ id: String(o?.id || ""), patch: Sync.cleanPatch(o?.patch, o?.patch?.by) }))
        .filter((o) => /^[A-Za-z0-9_-]{20}$/.test(o.id) && o.patch),
      cursor: typeof raw.cursor === "string" ? raw.cursor.slice(0, 80) : "",
      skew: Number.isFinite(raw.skew) ? raw.skew : 0,
    };
  }

  /**
   * host: what the app provides.
   *   data(), shared()            what is saved now
   *   save(data, shared, how)     save and redraw; how is "remote" (from others) or "quiet" (nothing to redraw)
   *   reload()                    pick up a save made by another tab
   *   replaced(data)              the whole inventory was swapped, so half-finished lists are stale
   *   waiting()                   true while someone is mid-edit, so incoming changes should hold off
   *   changed()                   the status changed
   *   told(message, tone)         something the person must know
   */
  function create({ config, store, host, now = () => Date.now() }) {
    const configured = !!(config && config.projectId && config.apiKey);
    const available = configured && Vault.supported();
    const auth = available ? Auth.connect(config) : null;
    let team = null;
    let idToken = "";
    let tokenUntil = 0;
    const cloud = available ? Cloud.connect(config, token) : null;

    let vault = null; // the opened vault for team.secret
    let cursor = null; // how far this page has read; saved only along with real changes
    let seen = new Set(); // changes already combined, so a look-back doesn't redraw
    let held = null; // incoming changes waiting for someone to finish an edit
    let checked = false; // membership confirmed since the page opened
    let running = null;
    let again = false;
    let life = 0; // goes up when this device joins or leaves, so old work stops
    let fails = 0;
    const status = { state: "idle", message: "", lastChecked: 0, unreadable: 0 };

    function load() {
      try {
        team = available ? cleanTeam(store.loadTeam()) : null;
      } catch {
        team = null;
      }
    }
    load();

    const on = () => !!(team && team.uid && team.secret && host.shared());
    const pending = () => host.shared()?.outbox.length || 0;
    const clock = () => now() + (host.shared()?.skew || 0);

    function set(state, message) {
      if (status.state === state && status.message === (message || "")) return;
      status.state = state;
      status.message = message || "";
      host.changed();
    }
    function keep(changes) {
      team = { ...(team || { v: 1, uid: "", email: "", confirmed: false, name: "", refreshToken: "", device: newDevice(), secret: "", role: "member", link: null }), ...changes };
      store.saveTeam(team);
    }
    /** Forget the pantry here. `account` false also signs out. */
    function forget(account) {
      life += 1;
      vault = null;
      cursor = null;
      seen = new Set();
      held = null;
      checked = false;
      fails = 0;
      status.unreadable = 0;
      status.lastChecked = 0;
      if (account) keep({ secret: "", role: "member", link: null });
      else {
        team = null;
        idToken = "";
        store.saveTeam(null);
      }
      set("idle");
    }

    // ---------- signing in ----------
    function useSession(s) {
      const c = Auth.claims(s.idToken);
      idToken = s.idToken;
      tokenUntil = now() + c.lasts - TOKEN_SPARE_MS;
      if (!team || team.uid !== c.uid || team.refreshToken !== s.refreshToken || team.confirmed !== c.confirmed || team.email !== c.email) {
        keep({ uid: c.uid, email: c.email, confirmed: c.confirmed, refreshToken: s.refreshToken });
      }
      return c;
    }
    async function token(fresh) {
      if (idToken && !fresh && now() < tokenUntil) return idToken;
      if (!team?.refreshToken) throw new CloudError("signed-out", "Please sign in again.");
      useSession(await auth.refresh(team.refreshToken));
      return idToken;
    }
    const me = () => ({ uid: team.uid, email: team.email, confirmed: team.confirmed });
    async function myVault() {
      if (!vault) vault = await Vault.open(team.secret);
      return vault;
    }
    const lockName = (v, name) => v.lock(`name/${team.uid}`, name);

    async function signUp({ name, email, password }) {
      name = cleanName(name);
      if (!name) throw wrong("Enter your name, so the team can see who logged what.");
      if (String(password).length < Auth.MIN_PASSWORD) throw wrong(`Use a longer password, at least ${Auth.MIN_PASSWORD} characters. A few random words work well.`);
      useSession(await auth.signUp(email.trim(), password));
      keep({ name });
      host.changed();
      // If this email can't go out now, there is a button to send it again.
      await auth.sendConfirmation(idToken).catch(() => {});
    }
    async function signIn({ email, password }) {
      const s = await auth.signIn(email.trim(), password);
      const c = Auth.claims(s.idToken);
      if (team?.uid && team.uid !== c.uid && team.secret) throw wrong(`This device is shared as ${team.email}. Sign in with that email, or leave the pantry first.`);
      if (team?.uid && team.uid !== c.uid) keep({ name: "" });
      useSession(s);
      host.changed();
      if (on()) await sync();
    }
    async function resendConfirmation() {
      await auth.sendConfirmation(await token());
    }
    /** Has the person opened the link in the confirmation email yet? */
    async function checkConfirmed() {
      await token(true);
      if (team.confirmed && on()) await cloud.updateMe((await myVault()).space, me(), await lockName(vault, team.name));
      host.changed();
      return team.confirmed;
    }

    // ---------- starting and joining ----------
    const parts = (patch) => Sync.split(patch, PART).map((p) => ({ id: Vault.newId(), patch: p }));

    /** Share this device's inventory. This person becomes the coordinator. */
    async function start(data) {
      if (!(await checkConfirmed())) throw wrong("Open the link in the confirmation email first, then try again.");
      const secret = Vault.newSecret();
      const v = await Vault.open(secret);
      try {
        await cloud.startPantry(v.space, me(), await lockName(v, team.name));
      } catch (e) {
        if (e.kind !== "refused") throw e;
        throw new CloudError("refused", `${team.email} isn't approved to start sharing yet. Ask the person who gave you this tracker to approve that email, then try again.`);
      }
      const patch = Sync.diff(S.emptyData(), data) || { v: Sync.PATCH_VERSION, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} };
      patch.at = Sync.nextStamp("", now(), team.device);
      patch.by = team.uid;
      patch.who = team.name;
      patch.start = 1;
      const outbox = parts(patch);
      const r = Sync.apply(Sync.emptyDoc(), [], outbox.map((o) => o.patch));
      life += 1;
      vault = v;
      cursor = "";
      checked = true;
      keep({ secret, role: "lead", link: null });
      if (!host.save(Sync.toData(r.doc, r.transactions, data.settings), { doc: r.doc, outbox, cursor: "", skew: 0 }, "remote")) {
        await cloud.erase(v.space, team.uid).catch(() => {});
        forget(true);
        throw new CloudError("full", "This browser's storage is full, so sharing couldn't start.");
      }
      await sync();
    }

    /** Remember an invite link until the person has signed in. False if it isn't one. */
    function openLink(text) {
      const link = Vault.readLink(text);
      if (!link || !available) return false;
      if (team?.secret === link.secret && on()) return true; // already here
      keep({ link });
      host.changed();
      return true;
    }
    function dropLink() {
      if (team?.uid) keep({ link: null });
      else forget(false);
      host.changed();
    }

    /** Join the pantry from the remembered link. Replaces the inventory on this device. */
    async function join(progress) {
      const link = team?.link;
      if (!link) throw wrong("Open an invite link first.");
      const v = await Vault.open(link.secret);
      await token();
      let m = await cloud.membership(v.space, team.uid);
      let name = team.name;
      if (m && m.role !== "removed") name = (await readName(v, m)) || name;
      name = name || cleanName(team.email.split("@")[0]);
      if (!m || m.role === "removed") {
        if (!link.invite) throw wrong("That link is only for people already on the team. Ask your coordinator for an invite link.");
        try {
          await cloud.join(v.space, me(), link.invite, await lockName(v, name));
        } catch (e) {
          if (e.kind !== "refused") throw e;
          throw wrong("This invite has expired or was cancelled. Ask your coordinator for a new link.");
        }
        m = { role: "member" };
      }
      const found = await fetchAll(v, "", progress);
      const r = Sync.apply(Sync.emptyDoc(), [], found.patches);
      life += 1;
      vault = v;
      cursor = found.cursor;
      seen = found.ids;
      checked = true;
      held = null;
      status.unreadable = found.unreadable;
      const data = Sync.toData(r.doc, r.transactions, S.emptyData().settings);
      const before = team;
      keep({ name, secret: link.secret, role: m.role, link: null });
      if (!host.save(data, { doc: r.doc, outbox: [], cursor, skew: found.skew }, "remote")) {
        keep(before);
        forgetVault();
        throw new CloudError("full", "This browser's storage is full, so the pantry couldn't be opened here.");
      }
      host.replaced(data);
      status.lastChecked = now();
      set("ok");
    }
    /** The key is still here but the saved inventory isn't: fetch it again. */
    async function refetch() {
      keep({ link: { secret: team.secret, invite: "" } });
      await join();
    }
    function forgetVault() {
      vault = null;
      cursor = null;
      checked = false;
    }
    async function readName(v, m) {
      try {
        return cleanName(await v.unlock(`name/${m.uid}`, m.name));
      } catch {
        return "";
      }
    }

    // ---------- saving ----------
    /** A change made on this device: what to save, and what to send. */
    function pack(patch, data) {
      const shared = host.shared();
      patch.at = Sync.nextStamp(shared.doc.last, clock(), team.device);
      patch.by = team.uid;
      if (shared.doc.people[team.uid]?.v !== team.name) patch.who = team.name;
      const more = parts(patch);
      const r = Sync.apply(shared.doc, host.data().transactions, more.map((o) => o.patch));
      return { data: Sync.toData(r.doc, r.transactions, data.settings), shared: { ...shared, doc: r.doc, outbox: [...shared.outbox, ...more] } };
    }
    /** `after` is the inventory with a change made to it. Returns { data, shared } to save together. */
    function record(after) {
      const patch = Sync.diff(host.data(), after, host.shared().doc);
      return patch ? pack(patch, after) : { data: after, shared: host.shared() };
    }
    /** Take back the change that led from `before` to `after`, keeping whatever others did since. */
    function recordUndo(before, after) {
      const patch = Sync.inverse(before, after, host.shared().doc);
      return patch ? pack(patch, host.data()) : { data: host.data(), shared: host.shared() };
    }

    // ---------- keeping up to date ----------
    async function fetchAll(v, from, progress) {
      const out = { patches: [], ids: new Set(), cursor: from, unreadable: 0, skew: 0 };
      for (let more = true; more; ) {
        const asked = now();
        const r = await cloud.since(v.space, out.cursor);
        // Phones' clocks can be off, and order matters for counts, so follow the server's.
        const skew = r.time ? Math.round(r.time - (asked + now()) / 2) : 0;
        out.skew = Math.abs(skew) > 3000 ? skew : 0;
        for (const c of r.changes) {
          if (seen.has(c.id) || out.ids.has(c.id)) continue;
          let raw;
          try {
            raw = await v.unlock(c.id, c.bytes);
          } catch {
            raw = null;
          }
          if (Sync.isNewer(raw)) throw new CloudError("update", "Someone on your team has a newer version of this app. Reload this page to update.");
          out.ids.add(c.id);
          const patch = Sync.cleanPatch(raw, c.by);
          if (patch) out.patches.push(patch);
          else out.unreadable += 1;
        }
        out.cursor = r.cursor;
        more = r.more;
        if (progress) progress(out.patches.length);
      }
      return out;
    }

    /** Combine changes from other devices into what is saved here. */
    function takeIn() {
      if (!held || !on()) return;
      if (held.patches.length && host.waiting()) return;
      host.reload();
      const { patches, skew } = held;
      const shared = host.shared();
      const next = { ...shared, cursor: held.cursor, skew };
      if (patches.length) {
        const r = Sync.apply(shared.doc, host.data().transactions, patches);
        next.doc = r.doc;
        if (!host.save(Sync.toData(r.doc, r.transactions, host.data().settings), next, "remote")) throw new CloudError("full", "This browser's storage is full, so new changes can't be saved here.");
      } else if (Math.abs(skew - shared.skew) > 3000) host.save(host.data(), next, "quiet");
      held = null;
    }

    async function run(mine) {
      const still = () => life === mine && on();
      host.reload();
      if (!on()) return;
      if (pending() || !status.lastChecked) set("syncing");
      const v = await myVault();
      if (cursor === null) cursor = host.shared().cursor;
      if (!checked) {
        const m = await cloud.membership(v.space, team.uid);
        if (!still()) return;
        if (!m) return ended();
        if (m.role === "removed") return removed();
        checked = true;
        if (m.role !== team.role) keep({ role: m.role });
        await token();
        // Let the coordinator see that this person has confirmed their email since joining.
        if (team.confirmed && !m.confirmed) await cloud.updateMe(v.space, me(), await lockName(v, team.name));
        if (!still()) return;
      }
      while (still() && pending()) {
        const next = host.shared().outbox[0];
        await cloud.add(v.space, next.id, await v.lock(next.id, next.patch), team.uid);
        if (!still()) return;
        seen.add(next.id);
        host.reload();
        const shared = host.shared();
        host.save(host.data(), { ...shared, outbox: shared.outbox.filter((o) => o.id !== next.id) }, "quiet");
      }
      const found = await fetchAll(v, cursor);
      if (!still()) return;
      cursor = found.cursor;
      status.unreadable += found.unreadable;
      for (const id of found.ids) seen.add(id);
      held = { patches: [...(held?.patches || []), ...found.patches], cursor, skew: found.skew };
      takeIn();
      fails = 0;
      status.lastChecked = now();
      set("ok");
      host.changed();
    }

    async function failed(e, mine) {
      if (life !== mine || !on()) return;
      fails += 1;
      const kind = e instanceof CloudError ? e.kind : "problem";
      if (kind === "refused") {
        // Either this person was removed, or something is wrong with one change.
        const m = await cloud.membership((await myVault()).space, team.uid).catch(() => undefined);
        if (life !== mine) return;
        if (m === null) return ended();
        if (m?.role === "removed") return removed();
      }
      set(["offline", "busy", "signed-out", "update", "full"].includes(kind) ? kind : "problem", kind === "problem" ? "Something went wrong while checking for changes." : e.message);
    }

    /** Send what is waiting and fetch what is new. Safe to call as often as you like. */
    function sync() {
      if (!on() || status.state === "update") return Promise.resolve();
      if (running) {
        again = true;
        return running;
      }
      const mine = life;
      const go = () => run(mine).catch((e) => failed(e, mine));
      const locks = root.navigator?.locks;
      // Two tabs of the same browser take turns.
      const work = locks ? locks.request("pantry-sync", { ifAvailable: true }, (lock) => (lock ? go() : undefined)) : go();
      running = Promise.resolve(work).then(() => {
        running = null;
        if (!again) return undefined;
        again = false;
        return sync();
      });
      return running;
    }

    // ---------- leaving ----------
    function clearDevice(message) {
      const empty = S.emptyData();
      forget(false);
      host.save(empty, null, "remote");
      host.replaced(empty);
      host.told(message, "info");
    }
    function removed() {
      clearDevice("You're no longer on this pantry's team, so its inventory was cleared from this device.");
    }
    /** Sharing was turned off. This device keeps its copy and carries on alone. */
    function ended(message) {
      const shared = host.shared();
      const data = { ...host.data(), transactions: Sync.withNames(host.data().transactions, shared.doc) };
      forget(false);
      host.save(data, null, "remote");
      host.told(message || "Sharing was turned off for this pantry. This device keeps its own copy of the inventory from now on.", "info");
    }
    async function allSent() {
      await sync();
      if (pending()) throw new CloudError("offline", "Some changes from this device haven't been sent yet. Connect to the internet and try again.");
    }
    /** Sign this device out and clear the inventory from it. The person stays on the team. */
    async function signOut(anyway) {
      if (on()) {
        if (!anyway) await allSent();
        clearDevice("You're signed out, and the inventory was cleared from this device. To come back, sign in with an invite link from your team.");
      } else {
        forget(false);
        host.changed();
      }
    }
    async function leave(alsoAccount) {
      await allSent();
      if (team.role === "lead" && (await people()).filter((p) => p.role === "lead").length < 2) {
        throw wrong("You're the only coordinator. Make someone else a coordinator first, or turn sharing off for everyone.");
      }
      await cloud.leave((await myVault()).space, team.uid);
      if (alsoAccount) await auth.deleteAccount(await token(true));
      clearDevice("You left the pantry's team, and its inventory was cleared from this device.");
    }
    async function deleteAccount() {
      await auth.deleteAccount(await token(true));
      forget(false);
      host.changed();
    }
    async function stopForAll() {
      await allSent();
      await cloud.erase((await myVault()).space, team.uid);
      ended("Sharing is off, and the online copy was deleted. Every device keeps the inventory it had.");
    }

    // ---------- the team ----------
    async function people() {
      const v = await myVault();
      const list = await cloud.people(v.space);
      const out = await Promise.all(list.map(async (m) => ({ uid: m.uid, role: m.role, email: m.email, confirmed: m.confirmed, since: m.since, me: m.uid === team.uid, name: await readName(v, m) })));
      const rank = { lead: 0, member: 1, removed: 2 };
      return out.sort((a, b) => rank[a.role] - rank[b.role] || a.name.localeCompare(b.name));
    }
    async function setRole(uid, role) {
      await cloud.setRole((await myVault()).space, uid, role);
    }
    const linkFor = (page, i) => ({ link: i.invite ? Vault.makeLink(page, team.secret, i.invite) : "", until: i.until });
    async function invite(page) {
      return linkFor(page, await cloud.invite((await myVault()).space));
    }
    async function newInvite(page) {
      return linkFor(page, await cloud.setInvite((await myVault()).space, Vault.newId()));
    }
    async function cancelInvite() {
      await cloud.setInvite((await myVault()).space, "");
    }
    async function rename(name) {
      name = cleanName(name);
      if (!name) throw wrong("Enter a name.");
      const v = await myVault();
      await token();
      await cloud.updateMe(v.space, me(), await lockName(v, name));
      keep({ name });
      const r = pack({ v: Sync.PATCH_VERSION, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} }, host.data());
      host.save(r.data, r.shared, "remote");
      await sync();
    }

    return {
      available,
      /** Sharing is set up, but this browser can't do the locking. */
      tooOld: configured && !available,
      on,
      pending,
      status: () => ({ ...status, on: on(), pending: pending(), fails }),
      /** Who is signed in here, without anything secret. */
      who: () => (team ? { uid: team.uid, email: team.email, name: team.name, confirmed: team.confirmed, role: on() ? team.role : "", stranded: !!team.secret && !on(), link: !!team.link, inviteOpen: !!team.link?.invite } : null),
      nameOf: (by) => (!by ? "" : (host.shared()?.doc.people[by]?.v ?? (/^[A-Za-z0-9]{20,}$/.test(by) ? "" : by))),
      /** History with people's names in place of account ids, for files. */
      named: (transactions) => (host.shared() ? Sync.withNames(transactions, host.shared().doc) : transactions),
      holding: () => !!held?.patches.length,
      /** Another tab signed in, joined or left. */
      reread() {
        const old = team?.secret;
        load();
        if (team?.secret !== old) {
          life += 1;
          forgetVault();
          seen = new Set();
          held = null;
        }
        host.changed();
      },
      signUp, signIn, resendConfirmation, checkConfirmed, signOut, deleteAccount,
      resetPassword: (email) => auth.sendReset(email.trim()),
      start, openLink, dropLink, join, refetch, leave, stopForAll,
      record, recordUndo, sync, release: takeIn,
      people, setRole, invite, newInvite, cancelInvite, rename,
      /** For this person's own other devices. Useless to anyone not on the team. */
      deviceLink: (page) => Vault.makeLink(page, team.secret, ""),
    };
  }

  return { create, cleanTeam, cleanShared, MAX_NAME };
});
