/*
 * Pantry Inventory Tracker: one inventory shared by a whole team.
 *
 * Ties together signing in (auth.js), keys and locks (vault.js), the online
 * storage (cloud.js) and combining changes (sync.js). Every save lands on this
 * device first and is sent when there is a connection, so the app works the
 * same offline. No page access here: app.js passes in a `host`, and
 * team-screen.js draws it, so several devices can be run side by side in tests.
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
  const MINUTE = 60000;
  // Kept a little shorter than the limits in firestore.rules, so the app asks before Google refuses.
  const SESSION_MS = 30 * 24 * 60 * MINUTE - 60 * MINUTE;
  const PROOF_MS = 12 * MINUTE;
  const IDLE_MS = 30 * MINUTE;
  const ROLES = ["lead", "member", "waiting"];

  const cleanName = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  const wrong = (message) => new CloudError("wrong", message);
  const newDevice = () => Array.from(root.crypto.getRandomValues(new Uint8Array(6)), (b) => (b % 36).toString(36)).join("");

  /** Who is signed in on this device, as read from storage. Nothing here can open anything by itself. */
  function cleanTeam(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== 2) return null;
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
    const space = /^[A-Za-z0-9_-]{22}$/.test(raw.space) ? raw.space : "";
    const t = {
      v: 2,
      uid: str(raw.uid, 128),
      email: str(raw.email, 320),
      confirmed: raw.confirmed === true,
      name: cleanName(raw.name),
      device: /^[0-9a-z]{6}$/.test(raw.device) ? raw.device : newDevice(),
      space,
      role: space && ROLES.includes(raw.role) ? raw.role : "",
      n: Number.isInteger(raw.n) && raw.n > 0 ? raw.n : 0, // the newest of the pantry's keys seen here
      link: raw.link ? Vault.readLink(`#join=${raw.link.space}${raw.link.code}`) : null,
      borrowed: raw.borrowed === true, // a shared computer: sign out when nobody is using it
      used: Number.isFinite(raw.used) ? raw.used : 0,
    };
    return t.uid || t.link ? t : null;
  }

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
   * keychain: where the private key and sign-in are kept, see keychain.js.
   * host: what the app provides.
   *   data(), shared()            what is saved now
   *   save(data, shared, how)     save and redraw; how is "remote" (from others) or "quiet" (nothing to redraw)
   *   reload()                    pick up a save made by another tab
   *   replaced(data)              the whole inventory was swapped, so half-finished lists are stale
   *   waiting()                   true while someone is mid-edit, so incoming changes should hold off
   *   changed()                   the status changed
   *   told(message, tone)         something the person must know
   */
  function create({ config, store, keychain, host, now = () => Date.now() }) {
    const configured = !!(config && config.projectId && config.apiKey);
    const available = configured && Vault.supported();
    const auth = available ? Auth.connect(config) : null;
    const cloud = available ? Cloud.connect(config, token) : null;

    let team = null; // saved: who this is
    let mine = null; // in the keychain: { uid, refreshToken, priv, pub, home }
    let own = null; // a lock only this person can open
    let ring = null; // the pantry's keys. Only ever in memory
    let idToken = "";
    let tokenUntil = 0;
    let typedAt = 0; // when the password was last typed, by this device's clock
    let second = false; // signed in with a second step
    let wrapNow = null; // unlocks this person's key online, for a while after the password is typed
    let half = null; // a sign-in waiting for its code

    let cursor = null; // how far this page has read; saved only along with real changes
    let seen = new Set(); // changes already combined, so a look-back doesn't redraw
    let held = null; // incoming changes waiting for someone to finish an edit
    let checked = false; // membership confirmed since the page opened
    let running = null;
    let again = false;
    let life = 0; // goes up when this device joins or leaves, so old work stops
    let fails = 0;
    let asked = 0; // people waiting to be let in, for coordinators
    const status = { state: "idle", message: "", lastChecked: 0, unreadable: 0 };

    function load() {
      try {
        team = available ? cleanTeam(store.loadTeam()) : null;
      } catch {
        team = null;
      }
    }
    load();

    const inPantry = () => !!(team && team.uid && team.space && (team.role === "lead" || team.role === "member"));
    const on = () => !!(inPantry() && host.shared());
    const pending = () => host.shared()?.outbox.length || 0;
    const clock = () => now() + (host.shared()?.skew || 0);

    function set(state, message) {
      if (status.state === state && status.message === (message || "")) return;
      status.state = state;
      status.message = message || "";
      host.changed();
    }
    function keep(changes) {
      team = { ...(team || { v: 2, uid: "", email: "", confirmed: false, name: "", device: newDevice(), space: "", role: "", n: 0, link: null, borrowed: false, used: 0 }), ...changes };
      store.saveTeam(team);
    }
    function forgetPantry() {
      life += 1;
      ring = null;
      cursor = null;
      seen = new Set();
      held = null;
      checked = false;
      fails = 0;
      asked = 0;
      status.unreadable = 0;
      status.lastChecked = 0;
    }
    function forgetPerson() {
      forgetPantry();
      mine = own = wrapNow = half = null;
      idToken = "";
      tokenUntil = typedAt = 0;
      second = false;
    }
    /** Sign out here. Keys and sign-in are deleted from this device. */
    async function signedOut() {
      forgetPerson();
      team = null;
      store.saveTeam(null);
      set("idle");
      await keychain.clear();
    }

    // ---------- signing in ----------
    async function me() {
      if (mine?.uid !== team?.uid) mine = await keychain.get();
      if (!mine || mine.uid !== team?.uid || !mine.priv) throw new CloudError("signed-out", "Please sign in again.");
      return mine;
    }
    async function myLock() {
      if (!own) own = await Vault.ownLock(await me());
      return own;
    }
    async function useSession(s) {
      const c = Auth.claims(s.idToken);
      idToken = s.idToken;
      tokenUntil = now() + c.lasts - TOKEN_SPARE_MS;
      typedAt = now() - c.age;
      second = c.second;
      if (mine?.uid !== c.uid) mine = await keychain.get();
      if (mine?.uid !== c.uid) mine = { uid: c.uid };
      if (mine.refreshToken !== s.refreshToken) {
        mine = { ...mine, refreshToken: s.refreshToken };
        await keychain.set(mine);
      }
      if (!team || team.uid !== c.uid || team.confirmed !== c.confirmed || team.email !== c.email) keep({ uid: c.uid, email: c.email, confirmed: c.confirmed });
      return c;
    }
    /** Another tab of this browser may have signed in again or changed the password. True if it left newer keys. */
    async function catchUp() {
      const kept = await keychain.get();
      if (!kept?.priv || kept.uid !== team?.uid) return false;
      if (kept.refreshToken === mine?.refreshToken && Vault.toText(kept.pub) === Vault.toText(mine?.pub || [])) return false;
      mine = kept;
      own = null;
      return true;
    }
    /** Do something that needs what is in the keychain, and once more if another tab has left something newer. */
    const orNewer = (fn) => fn().catch(async (e) => {
      if (!(await catchUp())) throw e;
      return fn();
    });
    async function token(fresh) {
      if (!idToken || fresh || now() >= tokenUntil) {
        if (!team?.uid) throw new CloudError("signed-out", "Please sign in again.");
        if (mine?.uid !== team.uid) mine = await keychain.get();
        if (mine?.uid !== team.uid || !mine.refreshToken) throw new CloudError("signed-out", "Please sign in again.");
        await useSession(await orNewer(() => auth.refresh(mine.refreshToken)));
      }
      if (now() - typedAt > SESSION_MS) throw new CloudError("signed-out", "It has been a month, so please sign in again.");
      return idToken;
    }
    const who = () => ({ uid: team.uid, email: team.email });

    // Changing who has access takes a password typed a few minutes ago, on this page.
    const proved = () => !!(idToken && wrapNow && now() - typedAt < PROOF_MS);
    function needProof() {
      if (!proved()) throw new CloudError("prove", "Type your password to confirm it's you.");
    }

    /** What's wrong with a new password, checked here and against known leaks. */
    async function checkNew(password, email) {
      const problem = Auth.problemWith(password, email);
      if (problem) throw wrong(problem);
      const times = await Auth.leaked(password, config.leaksHost);
      if (times === null) throw new CloudError("offline", "That password couldn't be checked against lists of leaked ones, so it wasn't used. Check your connection and try again.");
      if (times) throw wrong("That password is in a list of leaked ones that attackers try first. Choose a different one.");
    }

    async function signUp({ name, email, password, borrowed }) {
      name = cleanName(name);
      email = String(email).trim();
      if (!name) throw wrong("Enter your name, so the team can see who logged what.");
      await checkNew(password, email);
      const p = await Vault.fromPassword(email, password);
      await arrive(await auth.signUp(email, p.login), p.wrap, { name, borrowed });
      // If this email can't go out now, there is a button to send it again.
      await auth.sendConfirmation(idToken).catch(() => {});
    }
    /** Returns "code" when a code from the person's authenticator app is needed next: see enterCode(). */
    async function signIn({ email, password, borrowed }) {
      email = String(email).trim();
      const p = await Vault.fromPassword(email, password);
      const s = await auth.signIn(email, p.login);
      if (s.pending) {
        half = { ...s, wrap: p.wrap, borrowed, until: now() + 4 * MINUTE };
        host.changed();
        return "code";
      }
      await arrive(s, p.wrap, { borrowed });
      return "";
    }
    async function enterCode(code) {
      if (!half || now() > half.until) {
        half = null;
        throw wrong("That took too long. Enter your password again.");
      }
      const s = await auth.finishSignIn(half.pending, half.factor, String(code).replace(/\D/g, ""));
      const { wrap, borrowed } = half;
      half = null;
      await arrive(s, wrap, { borrowed });
    }
    function dropCode() {
      half = null;
      host.changed();
    }

    /** Signed in: open this person's own key with the password, or make one if they have none. */
    async function arrive(s, wrap, { name, borrowed } = {}) {
      const c = Auth.claims(s.idToken);
      if (inPantry() && team.uid !== c.uid) throw wrong(`This device is signed in as ${team.email}. Use that email, or sign out first.`);
      const before = await keychain.get();
      const old = before?.uid === c.uid && before.priv ? before : null;
      const newHere = !old;
      if (team?.uid && team.uid !== c.uid) {
        const { link } = team;
        forgetPerson();
        team = null;
        if (link) keep({ link });
      }
      mine = old || { uid: c.uid };
      own = null;
      await useSession(s);
      wrapNow = wrap;
      const online = await cloud.person(c.uid);
      let keys = null;
      if (online) {
        keys = await Vault.unwrapPerson(wrap, c.uid, online.box, true).catch(() => null);
        // A password change that was cut short: Google still has the old password.
        if (!keys && online.was.length) keys = await Vault.unwrapPerson(wrap, c.uid, online.was, true).catch(() => null);
        if (keys && online.was.length) await cloud.savePerson(c.uid, { box: await Vault.wrapPerson(wrap, c.uid, keys), home: online.home });
      }
      if (keys) {
        await hold(keys, online.home);
      } else if (!online || !old || !(await moveKeys(old, online, wrap).catch(() => false))) {
        // Someone new, or a reset password with no device left that holds the old key.
        const fresh = await Vault.newPerson();
        await cloud.savePerson(c.uid, { box: await Vault.wrapPerson(wrap, c.uid, fresh) });
        await hold(fresh, new Uint8Array(0));
        if (online?.home.length) host.told("Your password was reset, so your old key can't be opened any more. Ask a coordinator for a new invite link to get back in.", "info");
      }
      let home = await myHome();
      let { link } = team;
      if (home && link?.space === home.space) {
        // A link to the pantry they already belong to only matters if they have to ask again.
        const m = home.root ? await cloud.membership(home.space, c.uid) : null;
        if (home.root ? inTeam(m) : home.code === link.code) link = null;
        else if (home.root && m?.role !== "waiting") {
          await setHome(null);
          home = null;
        }
      }
      const role = home?.space ? (home.space === team.space && team.role) || (home.root ? "member" : "waiting") : "";
      keep({ ...(name ? { name } : {}), space: home?.space || "", role, link, borrowed: !!borrowed, used: now() });
      checked = false;
      host.changed();
      if (newHere && home?.root) await cloud.note(home.space, c.uid, "device", Vault.newId()).catch(() => {});
      if (on()) await sync();
    }
    /** Keep a key pair on this device, in a form that can be used but not copied. */
    async function hold(keys, home) {
      const settled = await Vault.settle(keys);
      mine = { ...mine, priv: settled.priv, pub: settled.pub, home };
      own = null;
      await keychain.set(mine);
    }
    /** Where this person belongs: { space, root } in a pantry, { space, code } while waiting, or null. */
    async function myHome() {
      const { home } = await me();
      if (!home?.length) return null;
      return (await myLock()).unlock("home", home).catch(() => null);
    }
    async function setHome(value, saveOnline = true) {
      const home = value ? await (await myLock()).lock("home", value) : new Uint8Array(0);
      if (saveOnline) await cloud.saveHome(team.uid, home);
      mine = { ...mine, home };
      await keychain.set(mine);
      return home;
    }

    /**
     * A new password needs the key pair locked again, and the copy on this device
     * can't be read out to do it. So make a new pair, and hand the pantry's key
     * over to it. False if this device can't: then a coordinator has to.
     */
    async function moveKeys(old, online, wrap, wrapOld) {
      const fresh = await Vault.newPerson();
      const freshLock = await Vault.ownLock(fresh);
      const uid = old.uid;
      const oldLock = await Vault.ownLock(old);
      let home = null;
      for (const copy of [old.home, online.home]) if (!home && copy?.length) home = await oldLock.unlock("home", copy).catch(() => null);
      const person = {
        box: await Vault.wrapPerson(wrap, uid, fresh),
        was: wrapOld ? await Vault.wrapPerson(wrapOld, uid, fresh) : null,
        home: home ? await freshLock.lock("home", home) : null,
      };
      if (home?.root) {
        const { epoch: n } = await cloud.pantry(home.space);
        const boxes = (await cloud.epoch(home.space, n)).boxes;
        const label = keyLabel(home.space, n, uid);
        const key = await Vault.openSeal(old, home.root, label, boxes[uid]);
        await cloud.changeKey(home.space, { uid }, n, { pub: fresh.pub, sealed: await Vault.seal(fresh.pub, home.root, label, key), person, log: Vault.newId() });
      } else if (home || wrapOld) {
        await cloud.savePerson(uid, person);
      } else return false;
      await hold(fresh, person.home || new Uint8Array(0));
      ring = null;
      return true;
    }
    async function changePassword(password) {
      needProof();
      await checkNew(password, team.email);
      const p = await Vault.fromPassword(team.email, password);
      const online = await cloud.person(team.uid);
      if (!online || !(await moveKeys(await me(), online, p.wrap, wrapNow))) throw new CloudError("problem", "Something went wrong. Your password wasn't changed.");
      const s = await auth.setLogin(await token(), p.login);
      wrapNow = p.wrap;
      const again = await auth.signIn(team.email, p.login).catch(() => s);
      await useSession(again.pending ? s : again);
      // The copy locked with the old password was only there in case this was cut short.
      const now2 = await cloud.person(team.uid);
      await cloud.savePerson(team.uid, { box: now2.box, home: now2.home }).catch(() => {});
      host.changed();
    }

    async function resendConfirmation() {
      await auth.sendConfirmation(await token());
    }
    /** Has the person opened the link in the confirmation email yet? */
    async function checkConfirmed() {
      const was = team.confirmed;
      await token(true);
      if (team.confirmed !== was) host.changed();
      return team.confirmed;
    }

    // ---------- links in emails ----------
    const readEmailLink = (code) => auth.readLink(code);
    async function useEmailLink(code) {
      await auth.useLink(code);
      if (team?.uid) await checkConfirmed().catch(() => {});
    }
    /** Set a new password from the link in a reset email, then sign in with it. */
    async function finishReset(code, email, password) {
      await checkNew(password, email);
      const p = await Vault.fromPassword(email, password);
      await auth.resetLogin(code, p.login);
      return signIn({ email, password });
    }

    // ---------- two-step sign-in ----------
    async function startSecond() {
      needProof();
      if (!(await checkConfirmed())) throw wrong("Confirm your email first, then try again.");
      try {
        const s = await auth.startSecond(idToken);
        const label = encodeURIComponent(`Pantry Tracker:${team.email}`);
        return { ...s, link: `otpauth://totp/${label}?secret=${s.key}&issuer=${encodeURIComponent("Pantry Tracker")}` };
      } catch (e) {
        if (e.code === "OPERATION_NOT_ALLOWED") throw new CloudError("refused", "Two-step sign-in hasn't been switched on for this site yet.", e.code);
        throw e;
      }
    }
    async function finishSecond(session, code) {
      await useSession(await auth.finishSecond(await token(), session, String(code).replace(/\D/g, "")));
      if (on() && team.role === "lead" && second && !ring?.two) {
        await cloud.requireTwo(team.space, { by: team.uid, log: Vault.newId() });
        if (ring) ring.two = true;
      }
      host.changed();
    }
    async function dropSecond() {
      needProof();
      const s = await auth.dropSecond(await token());
      if (s) await useSession(s);
      host.changed();
    }

    // ---------- the pantry's keys ----------
    const keyLabel = (space, n, uid) => `key/${space}/${n}/${uid}`;
    const welcomeLabel = (space, uid) => `welcome/${space}/${uid}`;
    const by = () => ({ by: team.uid, log: Vault.newId() });

    /** Holds the current key and finds older ones when an old change needs them. */
    function makeRing(space, rootKey) {
      const known = new Map(); // number → { key, vault, prev }
      const r = {
        root: rootKey,
        n: 0,
        two: false,
        async learn(n, key, prev) {
          known.set(n, { key, prev, vault: await Vault.openPantry(space, n, key) });
        },
        key: () => known.get(r.n).key,
        vault: () => known.get(r.n).vault,
        /** Ask which key is current, and open this person's copy of it. */
        async refresh() {
          const p = await cloud.pantry(space);
          if (!p || p.closing) throw new CloudError("ended", "Sharing was turned off for this pantry.");
          // Numbers only go up. An older one would mean someone put back a key that was replaced for a reason.
          if (p.epoch < Math.max(r.n, team.n)) throw new CloudError("problem", "This pantry's key went back to an older one, which should never happen. Nothing was sent. Tell the person who runs this site.");
          r.two = p.two;
          if (p.epoch === r.n) return;
          const e = await cloud.epoch(space, p.epoch);
          const box = e?.boxes[team.uid];
          if (!box) throw new CloudError("no-key", "The pantry's key was just changed. You'll get the new one as soon as a coordinator opens the app.");
          let mineNow;
          try {
            mineNow = await orNewer(async () => Vault.openSeal(await me(), rootKey, keyLabel(space, p.epoch, team.uid), box));
          } catch {
            // Sealed to a newer key pair than the one here, unless the password was typed just now.
            if (proved()) throw new CloudError("problem", "The copy of this pantry's key that was sent to you doesn't open. Ask a coordinator to remove you and let you in again.");
            throw new CloudError("signed-out", "Your password was changed on another device. Sign in again here.");
          }
          await r.learn(p.epoch, mineNow.key, e.prev);
          r.n = p.epoch;
          if (team.n !== r.n) keep({ n: r.n });
        },
        /** The vault for key number k. Each key also locks away the one before it. */
        async at(k) {
          if (k > r.n) await r.refresh();
          if (!Number.isInteger(k) || k < 1 || k > r.n) throw new Error("no such key");
          for (let i = Math.min(...[...known.keys()].filter((x) => x >= k)); i > k; i--) {
            const from = known.get(i);
            const prev = from.prev || (await cloud.epoch(space, i)).prev;
            if (!known.has(i - 1)) await r.learn(i - 1, await from.vault.unlock("prev", prev));
          }
          return known.get(k).vault;
        },
      };
      return r;
    }
    async function keys() {
      if (ring) return ring;
      const home = await myHome();
      if (!home?.root || home.space !== team.space) throw new CloudError("signed-out", "Please sign in again.");
      const r = makeRing(home.space, home.root);
      await r.refresh();
      ring = r;
      return r;
    }
    const lockName = async (r, name) => r.vault().lock(`name/${team.uid}`, name);
    async function readName(r, m) {
      try {
        return m.name.length ? cleanName(await (await r.at(m.k)).unlock(`name/${m.uid}`, m.name)) : "";
      } catch {
        return "";
      }
    }

    // ---------- starting and joining ----------
    const parts = (patch) => Sync.split(patch, PART).map((p) => ({ id: Vault.newId(), patch: p }));

    /** Share this device's inventory. This person becomes the coordinator. */
    async function start(data) {
      if (!(await checkConfirmed())) throw wrong("Open the link in the confirmation email first, then try again.");
      const { pub } = await me();
      const space = Vault.newSpace();
      const r = makeRing(space, Vault.newKey());
      await r.learn(1, Vault.newKey());
      r.n = 1;
      const home = await (await myLock()).lock("home", { space, root: r.root });
      try {
        await cloud.startPantry(space, who(), {
          pub,
          name: await lockName(r, team.name),
          sealed: await Vault.seal(pub, r.root, keyLabel(space, 1, team.uid), { key: r.key() }),
          home,
          log: Vault.newId(),
        });
      } catch (e) {
        if (e.kind !== "refused") throw e;
        throw new CloudError("refused", `${team.email} isn't approved to start sharing yet. Ask the person who gave you this tracker to approve that email, then try again.`);
      }
      mine = { ...mine, home };
      await keychain.set(mine);
      const patch = Sync.diff(S.emptyData(), data) || { v: Sync.PATCH_VERSION, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} };
      patch.at = Sync.nextStamp("", now(), team.device);
      patch.by = team.uid;
      patch.who = team.name;
      patch.start = 1;
      const outbox = parts(patch);
      const made = Sync.apply(Sync.emptyDoc(), [], outbox.map((o) => o.patch));
      forgetPantry();
      ring = r;
      cursor = "";
      checked = true;
      keep({ space, role: "lead", n: 1, link: null });
      if (!host.save(Sync.toData(made.doc, made.transactions, data.settings), { doc: made.doc, outbox, cursor: "", skew: 0 }, "remote")) {
        await cloud.erase(space, team.uid).catch(() => {});
        await setHome(null).catch(() => {});
        forgetPantry();
        keep({ space: "", role: "", n: 0 });
        throw new CloudError("full", "This browser's storage is full, so sharing couldn't start.");
      }
      await sync();
    }

    /** Remember an invite link until the person has signed in. False if it isn't one. */
    function openLink(text) {
      const link = Vault.readLink(text);
      if (!link || !available) return false;
      if (inPantry()) {
        if (team.space !== link.space) host.told("That link is for a different pantry. To join it, leave this one first.", "error");
        return true;
      }
      keep({ link });
      host.changed();
      return true;
    }
    async function dropLink() {
      if (!team?.uid) await signedOut();
      else keep({ link: null });
      host.changed();
    }

    /** Ask to join the pantry in the remembered link. A coordinator has to say yes. */
    async function ask() {
      const { link } = team;
      if (!link) throw wrong("Open an invite link first.");
      if (!(await checkConfirmed())) throw wrong("Open the link in the confirmation email first, then try again.");
      const { pub } = await me();
      const value = { space: link.space, code: link.code };
      const home = await (await myLock()).lock("home", value);
      try {
        await cloud.askToJoin(link.space, who(), { pub, invite: await Vault.inviteId(link.code), home, log: Vault.newId() });
      } catch (e) {
        if (e.kind !== "refused") throw e;
        throw wrong("This invite has expired or was cancelled. Ask your coordinator for a new link.");
      }
      mine = { ...mine, home };
      await keychain.set(mine);
      keep({ space: link.space, role: "waiting", n: 0, link: null });
      host.changed();
    }
    async function takeBack() {
      await cloud.leave(team.space, team.uid);
      await setHome(null);
      keep({ space: "", role: "" });
      host.changed();
    }
    /** While waiting: true once a coordinator has let this person in. */
    async function checkIn() {
      if (team?.role !== "waiting") return inPantry();
      const { space } = team;
      const m = await cloud.membership(space, team.uid);
      if (m?.role === "waiting") return false;
      if (!m || m.role === "removed") {
        await setHome(null);
        keep({ space: "", role: "" });
        host.told("Your request to join wasn't approved. If that's a mistake, ask your coordinator for a new invite link.", "info");
        host.changed();
        return false;
      }
      let home = await myHome();
      if (!home?.root) {
        // Another of this person's devices may have been let in first.
        const online = await cloud.person(team.uid);
        mine = { ...mine, home: online?.home || new Uint8Array(0) };
        await keychain.set(mine);
        home = await myHome();
        if (!home) throw new CloudError("signed-out", "Please sign in again.");
      }
      if (!home.root) {
        let welcome;
        try {
          welcome = await Vault.openSeal(await me(), home.code, welcomeLabel(space, team.uid), m.welcome);
        } catch {
          // Only a coordinator who has the code from the invite link can make one that opens.
          throw new CloudError("problem", "The approval you were sent doesn't match your invite link, so it wasn't used. Ask your coordinator for a new link, and tell them about this message.");
        }
        await setHome({ space, root: welcome.root });
      }
      keep({ role: m.role });
      host.changed();
      return true;
    }

    /** Open the pantry on this device. Replaces the inventory that is here. */
    async function enter(progress) {
      if (team.role === "waiting" && !(await checkIn())) return;
      const { space } = team;
      const m = await cloud.membership(space, team.uid);
      if (!m || m.role === "removed") {
        await setHome(null).catch(() => {});
        keep({ space: "", role: "" });
        host.changed();
        throw wrong("You're not on that pantry's team any more. Ask a coordinator for a new invite link.");
      }
      if (m.role === "waiting") {
        keep({ role: "waiting" });
        host.changed();
        return;
      }
      const r = await keys();
      const saved = await readName(r, m);
      const name = saved || team.name || cleanName(team.email.split("@")[0]);
      if (!saved || m.welcome.length) await cloud.saveName(space, team.uid, await lockName(r, name), r.n);
      const found = await fetchAll(r, "", progress);
      const made = Sync.apply(Sync.emptyDoc(), [], found.patches);
      const keepRing = ring;
      forgetPantry();
      ring = keepRing;
      cursor = found.cursor;
      seen = found.ids;
      checked = true;
      status.unreadable = found.unreadable;
      const data = Sync.toData(made.doc, made.transactions, S.emptyData().settings);
      keep({ name, role: m.role, link: null });
      if (!host.save(data, { doc: made.doc, outbox: [], cursor, skew: found.skew }, "remote")) {
        throw new CloudError("full", "This browser's storage is full, so the pantry couldn't be opened here.");
      }
      host.replaced(data);
      status.lastChecked = now();
      set("ok");
      host.changed();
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
    const changeLabel = (id, uid) => `change/${id}/${uid}`;
    async function send(r, next) {
      const one = async () => cloud.add(team.space, next.id, r.n, await r.vault().lock(changeLabel(next.id, team.uid), next.patch), team.uid);
      try {
        await one();
      } catch (e) {
        if (e.kind !== "refused") throw e;
        const { n } = r;
        await r.refresh();
        if (r.n === n) throw e;
        await one(); // the key had been changed since
      }
    }
    async function fetchAll(r, from, progress) {
      const out = { patches: [], ids: new Set(), cursor: from, unreadable: 0, skew: 0 };
      for (let more = true; more; ) {
        const asked = now();
        const got = await cloud.since(team.space, out.cursor);
        // Phones' clocks can be off, and order matters for counts, so follow the server's.
        const skew = got.time ? Math.round(got.time - (asked + now()) / 2) : 0;
        out.skew = Math.abs(skew) > 3000 ? skew : 0;
        for (const c of got.changes) {
          if (seen.has(c.id) || out.ids.has(c.id)) continue;
          let raw = null;
          const vault = await r.at(c.k).catch((e) => {
            if (e instanceof CloudError) throw e;
            return null;
          });
          try {
            // Who made it is part of the lock, so a change can't be passed off as someone else's.
            raw = await vault.unlock(changeLabel(c.id, c.by), c.bytes);
          } catch {
            raw = null;
          }
          if (Sync.isNewer(raw)) throw new CloudError("update", "Someone on your team has a newer version of this app. Reload this page to update.");
          out.ids.add(c.id);
          const patch = Sync.cleanPatch(raw, c.by);
          if (patch) out.patches.push(patch);
          else out.unreadable += 1;
        }
        out.cursor = got.cursor;
        more = got.more;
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

    async function run(mineLife) {
      const still = () => life === mineLife && on();
      host.reload();
      if (!on()) return;
      if (pending() || !status.lastChecked) set("syncing");
      if (cursor === null) cursor = host.shared().cursor;
      if (!checked) {
        const m = await cloud.membership(team.space, team.uid);
        if (!still()) return;
        if (!inTeam(m)) return outOf(m);
        if (m.role !== team.role) keep({ role: m.role });
      }
      const r = await keys();
      if (!still()) return;
      if (!checked) {
        await mend(r).catch((e) => {
          if (e.kind === "offline") throw e;
        });
        if (!still()) return;
        checked = true;
      }
      while (still() && pending()) {
        const next = host.shared().outbox[0];
        await send(r, next);
        if (!still()) return;
        seen.add(next.id);
        host.reload();
        const shared = host.shared();
        host.save(host.data(), { ...shared, outbox: shared.outbox.filter((o) => o.id !== next.id) }, "quiet");
      }
      const found = await fetchAll(r, cursor);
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

    const inTeam = (m) => m?.role === "lead" || m?.role === "member";
    /** This person has no place in the pantry any more, or has to be let in again. */
    async function outOf(m) {
      if (!m) return ended();
      if (m.role === "waiting") return clearDevice("You asked to join again from another device, so this one was signed out. Sign in here again once you've been let in.");
      return clearDevice("You're no longer on this pantry's team, so its inventory was cleared from this device.");
    }

    async function failed(e, mineLife) {
      if (life !== mineLife || !on()) return;
      fails += 1;
      const kind = e instanceof CloudError ? e.kind : "problem";
      if (kind === "ended") return ended();
      if (kind === "refused") {
        // Either this person was removed, or something is wrong with one change.
        const m = await cloud.membership(team.space, team.uid).catch(() => undefined);
        if (life !== mineLife) return;
        if (m !== undefined && !inTeam(m)) return outOf(m);
      }
      set(["offline", "busy", "signed-out", "update", "full", "no-key"].includes(kind) ? kind : "problem", kind === "problem" && !(e instanceof CloudError) ? "Something went wrong while checking for changes." : e.message);
    }

    /** Send what is waiting and fetch what is new. Safe to call as often as you like. */
    function sync() {
      if (!on() || status.state === "update") return Promise.resolve();
      if (running) {
        again = true;
        return running;
      }
      const mineLife = life;
      const go = () => run(mineLife).catch((e) => failed(e, mineLife));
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
    async function clearDevice(message) {
      const empty = S.emptyData();
      await signedOut();
      host.save(empty, null, "remote");
      host.replaced(empty);
      host.told(message, "info");
    }
    /** Sharing was turned off. This device keeps its copy and carries on alone. */
    async function ended(message) {
      const shared = host.shared();
      const data = { ...host.data(), transactions: Sync.withNames(host.data().transactions, shared.doc) };
      await setHome(null).catch(() => {});
      await signedOut();
      host.save(data, null, "remote");
      host.told(message || "Sharing was turned off for this pantry. This device keeps its own copy of the inventory from now on.", "info");
    }
    async function allSent() {
      await sync();
      if (pending()) throw new CloudError("offline", "Some changes from this device haven't been sent yet. Connect to the internet and try again.");
    }
    /** Sign this device out and clear the inventory from it. The person stays on the team. */
    async function signOut({ anyway, why } = {}) {
      if (on()) {
        if (!anyway) await allSent();
        if (on()) await clearDevice(why || "You're signed out, and the inventory was cleared from this device. Sign in to open it again.");
      } else {
        await signedOut();
        host.changed();
      }
    }
    async function leave(alsoAccount) {
      needProof();
      await allSent();
      if (team.role === "lead" && (await people()).filter((p) => p.role === "lead").length < 2) {
        throw wrong("You're the only coordinator. Make someone else a coordinator first, or turn sharing off for everyone.");
      }
      await cloud.leave(team.space, team.uid, Vault.newId());
      await setHome(null).catch(() => {});
      if (alsoAccount) await dropAccount();
      await clearDevice("You left the pantry's team, and its inventory was cleared from this device.");
    }
    async function dropAccount() {
      await cloud.dropPerson(team.uid);
      await auth.deleteAccount(await token());
    }
    async function deleteAccount() {
      needProof();
      await dropAccount();
      await signedOut();
      host.changed();
    }
    async function stopForAll() {
      needProof();
      await allSent();
      await cloud.erase(team.space, team.uid);
      await ended("Sharing is off, and the online copy was deleted. Every device keeps the inventory it had.");
    }

    // ---------- the team ----------
    async function people() {
      const r = await keys();
      const list = await cloud.people(team.space);
      const out = [];
      for (const m of list) out.push({ uid: m.uid, role: m.role, email: m.email, since: m.since, me: m.uid === team.uid, name: await readName(r, m) });
      countWaiting(list.filter((m) => m.role === "waiting").length);
      const rank = { waiting: 0, lead: 1, member: 2, removed: 3 };
      return out.sort((a, b) => rank[a.role] - rank[b.role] || (a.name || a.email).localeCompare(b.name || b.email));
    }
    function countWaiting(n) {
      if (n === asked) return;
      asked = n;
      host.changed();
    }
    /** How many people are waiting to be let in. */
    async function countAsked() {
      if (!on() || team.role !== "lead") return 0;
      const r = await keys();
      if (r.two && !second) return 0;
      const n = (await cloud.people(team.space, "waiting")).length;
      countWaiting(n);
      return n;
    }
    /** Let someone in: hand them the pantry's key, sealed so that only they can open it. */
    async function approve(uid) {
      needProof();
      const r = await keys();
      await r.refresh();
      const m = (await cloud.people(team.space, "waiting")).find((x) => x.uid === uid);
      if (!m) throw wrong("That request was taken back.");
      const i = await cloud.invite(team.space);
      if (!i.id || m.invite !== i.id) throw wrong(`${m.email} asked with an older invite. Send them the current link, and ask them to open it.`);
      const code = await (await r.at(i.k)).unlock("invite", i.code);
      await cloud.approve(team.space, uid, r.n, {
        welcome: await Vault.seal(m.pub, code, welcomeLabel(team.space, uid), { root: r.root }),
        sealed: await Vault.seal(m.pub, r.root, keyLabel(team.space, r.n, uid), { key: r.key() }),
        ...by(),
      });
      asked = Math.max(0, asked - 1);
      host.changed();
    }
    async function turnAway(uid) {
      needProof();
      await cloud.turnAway(team.space, uid, by());
      asked = Math.max(0, asked - 1);
      host.changed();
    }
    /** Make the pantry's next key and seal it to everyone in `list`. */
    async function nextKey(r, list) {
      const n = r.n + 1;
      const key = Vault.newKey();
      const boxes = {};
      for (const m of list) boxes[m.uid] = await Vault.seal(m.pub, r.root, keyLabel(team.space, n, m.uid), { key });
      const prev = await (await Vault.openPantry(team.space, n, key)).lock("prev", r.key());
      return { n, prev, boxes };
    }
    /** Take someone off the team. The pantry gets a new key, which they never receive. */
    async function remove(uid) {
      needProof();
      const r = await keys();
      await r.refresh();
      const list = (await cloud.people(team.space)).filter((m) => inTeam(m) && m.uid !== uid);
      const { n, prev, boxes } = await nextKey(r, list);
      await cloud.remove(team.space, uid, n, { prev, boxes, ...by() });
      await r.refresh();
    }
    async function setRole(uid, role) {
      needProof();
      await cloud.setRole(team.space, uid, role, by());
    }
    /**
     * Run by coordinators' devices when they open the app. Makes sure everyone on
     * the team has the current key, and that nobody who left still does.
     */
    async function mend(r) {
      if (team.role !== "lead" || (r.two && !second)) return;
      if (second && !r.two) {
        await cloud.requireTwo(team.space, by());
        r.two = true;
      }
      const list = await cloud.people(team.space);
      asked = list.filter((m) => m.role === "waiting").length;
      const active = list.filter(inTeam);
      const { boxes } = await cloud.epoch(team.space, r.n);
      if (Object.keys(boxes).some((uid) => !active.some((m) => m.uid === uid))) {
        const { n, prev, boxes: next } = await nextKey(r, active);
        await cloud.newKey(team.space, n, { prev, boxes: next, ...by() });
        await r.refresh();
      } else {
        for (const m of active) if (!boxes[m.uid]) await cloud.giveKey(team.space, r.n, m.uid, await Vault.seal(m.pub, r.root, keyLabel(team.space, r.n, m.uid), { key: r.key() }));
      }
    }
    /** The open invite as { link, until }, with link "" if there is none. */
    async function invite(page) {
      const r = await keys();
      const i = await cloud.invite(team.space);
      if (!i.id || i.until < now()) return { link: "", until: 0 };
      return { link: Vault.makeLink(page, team.space, await (await r.at(i.k)).unlock("invite", i.code)), until: i.until };
    }
    async function newInvite(page) {
      const r = await keys();
      await r.refresh();
      const code = Vault.newCode();
      const until = await cloud.setInvite(team.space, { id: await Vault.inviteId(code), code: await r.vault().lock("invite", code), k: r.n }, by());
      return { link: Vault.makeLink(page, team.space, code), until };
    }
    const cancelInvite = () => cloud.setInvite(team.space, null, by());
    /** Who was given or lost access, newest first: [{ t, act, by, who }], with names. */
    async function history() {
      const list = await people();
      const name = (uid) => {
        const p = list.find((x) => x.uid === uid);
        return p ? p.name || p.email : "Someone who left";
      };
      return (await cloud.log(team.space)).map((e) => ({ t: e.t, act: e.act, by: name(e.by), who: name(e.who), self: e.by === e.who }));
    }
    async function rename(name) {
      name = cleanName(name);
      if (!name) throw wrong("Enter a name.");
      const r = await keys();
      await cloud.saveName(team.space, team.uid, await lockName(r, name), r.n);
      keep({ name });
      const packed = pack({ v: Sync.PATCH_VERSION, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} }, host.data());
      host.save(packed.data, packed.shared, "remote");
      await sync();
    }

    // ---------- shared computers ----------
    /** Someone is using this device. */
    function touch() {
      if (team?.borrowed && now() - team.used > MINUTE) keep({ used: now() });
    }
    /** How long a shared computer has gone unused, in milliseconds. Always 0 on a person's own device. */
    function unused() {
      if (!team?.borrowed || !team.uid) return 0;
      const ms = now() - team.used;
      return ms < -MINUTE ? Infinity : Math.max(0, ms); // if its clock was set back, nobody can say
    }

    return {
      available,
      /** Sharing is set up, but this browser can't do the locking. */
      tooOld: configured && !available,
      on,
      pending,
      status: () => ({ ...status, on: on(), pending: pending(), fails, asked }),
      /** Who is signed in here, without anything secret. */
      who: () =>
        team
          ? {
              uid: team.uid, email: team.email, name: team.name, confirmed: team.confirmed, borrowed: team.borrowed,
              role: team.role, link: !!team.link, closed: inPantry() && !on(), second, mustSecond: !!ring?.two,
            }
          : null,
      needsCode: () => !!half,
      nameOf: (id) => (!id ? "" : (host.shared()?.doc.people[id]?.v ?? (/^[A-Za-z0-9]{20,}$/.test(id) ? "" : id))),
      /** History with people's names in place of account ids, for files. */
      named: (transactions) => (host.shared() ? Sync.withNames(transactions, host.shared().doc) : transactions),
      holding: () => !!held?.patches.length,
      /** Another tab signed in, joined or left. */
      reread() {
        const old = team;
        load();
        if (team?.uid !== old?.uid) forgetPerson();
        else if (["confirmed", "space", "role"].some((k) => team?.[k] !== old?.[k])) {
          // This page's keys and sign-in are from before that, so read both again when they're next needed.
          mine = own = null;
          tokenUntil = 0;
          if (team?.space !== old?.space || team?.role !== old?.role) forgetPantry();
        }
        host.changed();
      },
      /** Before version 4 the pantry's key was kept as text. Sharing starts over with the new sign-in. */
      dropOld() {
        if (!store.dropOldTeam()) return;
        const shared = host.shared();
        if (!shared) return;
        host.save({ ...host.data(), transactions: Sync.withNames(host.data().transactions, shared.doc) }, null, "remote");
        host.told("Sharing has a new, safer sign-in. This device kept its copy of the inventory. Sign in to share it again.", "info");
      },
      signUp, signIn, enterCode, dropCode, resendConfirmation, checkConfirmed, signOut, deleteAccount, changePassword, proved,
      resetPassword: (email) => auth.sendReset(String(email).trim()),
      readEmailLink, useEmailLink, finishReset,
      startSecond, finishSecond, dropSecond,
      start, openLink, dropLink, ask, takeBack, checkIn, enter, leave, stopForAll,
      record, recordUndo, sync, release: takeIn,
      people, countAsked, approve, turnAway, remove, setRole, invite, newInvite, cancelInvite, rename, history,
      touch, unused,
    };
  }

  return { create, cleanTeam, cleanShared, IDLE_MS };
});
