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
  const MINUTE = 60000;
  // Kept a little shorter than the limits in firestore.rules, so the app asks before Google refuses.
  const SESSION_MS = 30 * 24 * 60 * MINUTE - 60 * MINUTE;
  const PROOF_MS = 12 * MINUTE;
  const IDLE_MS = 30 * MINUTE;
  const INVITE_MS = 7 * 24 * 60 * MINUTE;
  const ROLES = ["lead", "member", "waiting"];
  const NO_KEY = "The pantry's lock was changed, and no copy of the new key was made for you. To get back in, ask a coordinator for a new invite link.";
  const NO_NAME = "Enter your name, so the team can see who logged what.";
  const NO_CONFIRM = "Open the link in the confirmation email first, then try again.";
  const NO_SECOND = "Coordinators need two-step sign-in for this. Set it up on this screen first.";

  const { cleanName } = Sync;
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
      second: raw.second === true, // signed in with a code from an authenticator app too
      name: cleanName(raw.name),
      device: /^[0-9a-z]{6}$/.test(raw.device) ? raw.device : newDevice(),
      space,
      role: space && ROLES.includes(raw.role) ? raw.role : "",
      n: Number.isInteger(raw.n) && raw.n > 0 ? raw.n : 0, // the newest of the pantry's keys seen here
      link: raw.link ? Vault.readLink(`#join=${raw.link.space}${raw.link.code}`) : null,
      over: raw.over === true, // Google cancelled this sign-in, or it's a month old: hide the inventory until the password is typed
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
   *   outdated()                  a promise: true if the site has another version by now than this page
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
    let wrapNow = null; // unlocks this person's key online, for a while after the password is typed
    let half = null; // a sign-in waiting for its code

    let cursor = null; // how far this page has read; saved only along with real changes
    let seen = new Set(); // changes already combined, so a look-back doesn't redraw
    let held = null; // incoming changes waiting for someone to finish an edit
    let checked = false; // membership confirmed since the page opened
    let roleAt = 0; // when this device last asked whether its person is a coordinator
    let running = null;
    let again = false;
    let life = 0; // goes up when this device joins or leaves, so old work stops
    let fails = 0;
    let asked = 0; // people waiting to be let in, for coordinators
    let shown = null; // the last check code that was worked out, because it takes a moment
    const emails = new Map(); // account → email, on coordinators' devices
    // stale: someone who left still has a copy of the pantry's current key
    const status = { state: "idle", message: "", lastChecked: 0, unreadable: 0, stale: false };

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
      team = { ...(team || { v: 2, uid: "", email: "", confirmed: false, second: false, name: "", device: newDevice(), space: "", role: "", n: 0, link: null, over: false, borrowed: false, used: 0 }), ...changes };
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
      emails.clear();
      status.unreadable = 0;
      status.lastChecked = 0;
      status.stale = false;
    }
    function forgetPerson() {
      forgetPantry();
      mine = own = wrapNow = half = shown = null;
      idToken = "";
      tokenUntil = typedAt = 0;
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
      if (mine?.uid !== c.uid) mine = await keychain.get();
      if (mine?.uid !== c.uid) mine = { uid: c.uid };
      if (mine.refreshToken !== s.refreshToken) {
        mine = { ...mine, refreshToken: s.refreshToken };
        await keychain.set(mine);
      }
      // A coordinator's device has more to check from here on.
      if (c.second && !team?.second) checked = false;
      if (["uid", "email", "confirmed", "second"].some((k) => team?.[k] !== c[k])) keep({ uid: c.uid, email: c.email, confirmed: c.confirmed, second: c.second });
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
    /** This sign-in is no good any more. The inventory stays here but isn't shown until the password is typed: see who().over. */
    function over(message, code) {
      if (on() && !team.over) {
        keep({ over: true });
        host.changed();
      }
      return new CloudError("signed-out", message, code);
    }
    async function token(fresh) {
      if (!idToken || fresh || now() >= tokenUntil) {
        if (!team?.uid) throw new CloudError("signed-out", "Please sign in again.");
        if (mine?.uid !== team.uid) mine = await keychain.get();
        if (mine?.uid !== team.uid || !mine.refreshToken) throw new CloudError("signed-out", "Please sign in again.");
        await useSession(
          await orNewer(() => auth.refresh(mine.refreshToken)).catch((e) => {
            // Google cancels every sign-in when the password changes, and when an account is deleted or switched off.
            throw e.kind === "signed-out" || e.code === "USER_DISABLED" ? over(e.message, e.code) : e;
          })
        );
      }
      if (now() - typedAt > SESSION_MS) throw over("It has been a month, so please sign in again.");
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
      if (!name) throw wrong(NO_NAME);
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
        const reset = !!half?.login;
        half = null;
        throw wrong(reset ? "That took too long, so your password wasn't changed. Ask for another link." : "That took too long. Enter your password again.");
      }
      const s = await auth.finishSignIn(half.pending, half.factor, String(code).replace(/\D/g, ""));
      const { wrap, borrowed, login } = half;
      half = null;
      if (login) await newStart(s, login, wrap, borrowed);
      else await arrive(s, wrap, { borrowed });
    }
    function dropCode() {
      half = null;
      host.changed();
    }

    const taken = () => wrong(`This device is signed in as ${team.email}. Use that email, or sign out first.`);
    /** Signed in: get this person's own key, and find out where they belong. */
    async function arrive(s, wrap, { name, borrowed } = {}) {
      const c = Auth.claims(s.idToken);
      if (inPantry() && team.uid !== c.uid) throw taken();
      const kept = await keychain.get();
      const old = kept?.uid === c.uid && kept.priv ? kept : null;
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
      try {
        await settle(await ownKeys(old, wrap, name), { newHere: !old, borrowed });
      } catch (e) {
        await halfway();
        throw e;
      }
      if (on()) await sync();
    }
    /** Signing in stopped partway. This device keeps what it had, its old key pair included, and asks for the password again. */
    async function halfway() {
      const { link } = team || {};
      const open = on();
      idToken = "";
      tokenUntil = typedAt = 0;
      wrapNow = null;
      if (mine?.priv) await keychain.set((mine = { ...mine, refreshToken: "" }));
      else await keychain.clear();
      if (!open) {
        forgetPerson();
        team = null;
        store.saveTeam(null);
        if (link) keep({ link });
      }
      host.changed();
    }
    /**
     * This person's key pair: the one saved online if this password opens it, or
     * else a new one. If the pair changed since this device was last used, and
     * this device can still open the pantry with the old one, it hands the
     * pantry's key over to the new one. Returns where the person belongs.
     */
    async function ownKeys(old, wrap, name) {
      const { uid } = team;
      const online = await cloud.person(uid);
      const saved = online && (await Vault.unwrapPerson(wrap, uid, online.box, true).catch(() => null));
      const pair = saved || (await Vault.newPerson());
      const lock = await Vault.ownLock(pair);
      let home = saved ? await readHome(lock, online.home) : {};
      let locked = saved ? online.home : null;
      let before = {};
      if (old) {
        const oldLock = await Vault.ownLock(old);
        const both = [await readHome(oldLock, online?.home), await readHome(oldLock, old.home)];
        before = both.find((h) => h.root) || both.find((h) => h.space) || both.find((h) => h.name) || {};
      }
      keep({ name: cleanName(name || home.name || before.name || team.name) });
      if (!home.root && before.root) {
        try {
          locked = await handOver(pair, wrap, { space: before.space, root: before.root, name: team.name });
          await hold(pair, locked);
          return before;
        } catch (e) {
          // No answer isn't the same as no: the old pair may still be the only thing that opens the pantry.
          if (["offline", "busy", "signed-out"].includes(e.kind)) throw e;
        }
      }
      if (!saved) {
        locked = await lock.lock("home", { name: team.name });
        await cloud.savePerson(uid, { box: await Vault.wrapPerson(wrap, uid, pair), home: locked });
        if (before.code) {
          // The request to join was for the old key.
          keep({ link: team.link || { space: before.space, code: before.code } });
          host.told("Your password changed, and your key with it. Ask to join again, so a coordinator can check the new one.", "info");
        } else if (online && !on()) {
          host.told("Your password was reset, so your old key can't be opened any more. If you were on a pantry's team, sign in on a device where the inventory is already open, or ask a coordinator for a new invite link.", "info");
        }
      }
      await hold(pair, locked);
      return home;
    }
    /** Seal the pantry's key to this person's new key pair. Only a device that still holds the old one can. */
    async function handOver(pair, wrap, home) {
      const locked = await (await Vault.ownLock(pair)).lock("home", home);
      const person = { box: await Vault.wrapPerson(wrap, team.uid, pair), home: locked };
      const r = makeRing(home.space, home.root);
      await steady(r, async () => cloud.changeKey(home.space, who(), r.n, { pub: pair.pub, sealed: await r.copyFor(team.uid, pair.pub), person, log: Vault.newId() }));
      ring = null;
      return locked;
    }
    /** Keep a key pair on this device, in a form that can be used but not copied. */
    async function hold(pair, home) {
      const settled = await Vault.settle(pair);
      mine = { ...mine, priv: settled.priv, pub: settled.pub, home };
      own = null;
      await keychain.set(mine);
    }
    /** `home` says where this person belongs, which another of their devices may have changed. Get this device to match. */
    async function settle(home, { newHere, borrowed }) {
      if (on() && !(home.root && home.space === team.space)) {
        const m = await cloud.membership(team.space, team.uid);
        if (!inTeam(m)) return outOf(m);
        if (!home.code) return ended(NO_KEY);
        keep({ role: "waiting" }); // let in again, after asking from another device
        await checkIn();
        home = await myHome();
      }
      let { link } = team;
      let role = "";
      if (home.root) {
        const m = on() ? { role: team.role } : await cloud.membership(home.space, team.uid);
        if (inTeam(m)) {
          role = m.role;
          if (link && link.space !== home.space) host.told("You're already on a pantry's team, so that invite link wasn't used. To join another pantry, leave this one first.", "info");
          link = null;
        } else {
          const gone = await isClosed(home.space);
          await dropHome(home.space);
          home = {};
          if (!link) host.told(gone ? "Sharing was turned off for your pantry." : "You're not on that pantry's team any more. To get back in, ask a coordinator for a new invite link.", "info");
        }
      } else if (home.code) {
        role = "waiting";
        if (link?.code === home.code) link = null;
      }
      const space = home.space || "";
      keep({ space, role, link, n: space === team.space ? team.n : 0, over: false, borrowed: borrowed ?? team.borrowed, used: now() });
      checked = false;
      host.changed();
      if (newHere && home.root) await cloud.note(space, team.uid, "device", Vault.newId()).catch(() => {});
      return undefined;
    }

    // ---------- where this person belongs ----------
    /*
     * { space, root } on a team, { space, code } while waiting, and nothing but a
     * name otherwise. It is saved online for their other devices, behind a lock
     * only this person can open.
     */
    const readHome = async (lock, bytes) => (bytes?.length && (await lock.unlock("home", bytes).catch(() => null))) || {};
    const myHome = async () => readHome(await myLock(), (await me()).home);
    const lockHome = async (place) => (await myLock()).lock("home", { ...place, name: team.name });
    async function holdHome(home) {
      mine = { ...(await me()), home };
      await keychain.set(mine);
    }
    async function setHome(place) {
      const home = await lockHome(place);
      await cloud.saveHome(team.uid, home);
      await holdHome(home);
    }
    /** This person has no place in that pantry any more. Another of their devices may have joined a new one since: leave that alone. */
    async function dropHome(space) {
      const { home } = (await cloud.person(team.uid)) || {};
      if ((await readHome(await myLock(), home)).space === space) await setHome({});
    }
    /** Was sharing turned off for everyone? Only someone who knows the pantry's name can ask. */
    const isClosed = (space) =>
      cloud.pantry(space).then(
        (p) => !!p?.closing,
        (e) => {
          if (e.kind === "refused") return false;
          throw e;
        }
      );

    /** Give the account a new password. If the connection is cut, there is no telling whether it happened, only what to do `next`. */
    const setLogin = (token, login, next) =>
      auth.setLogin(token, login).catch((e) => {
        if (e.kind !== "offline") throw e;
        throw new CloudError("offline", `The connection was cut, so your password may or may not have changed. ${next}`);
      });
    /** Returns "code" when two-step sign-in has to be confirmed once more: see enterCode(). The inventory stays open meanwhile. */
    async function changePassword(password) {
      needProof();
      await checkNew(password, team.email);
      const p = await Vault.fromPassword(team.email, password);
      const s = await setLogin(await token(), p.login, "Try again in a moment. If you're asked to sign in and the old one doesn't work, use the new one.");
      // From here on only the new password works. What is stored online is still behind the old one, and this device can fix that.
      try {
        const next = await auth.signIn(team.email, p.login).catch(() => s);
        await arrive(next.pending ? s : next, p.wrap);
        if (next.pending && !team.second) half = { ...next, wrap: p.wrap, borrowed: team.borrowed, until: now() + 4 * MINUTE };
      } catch (e) {
        const message = "Your password was changed, but the connection was cut before your key could follow. Sign in again here, with the new password, before you use another device.";
        if (on()) set("signed-out", message);
        throw new CloudError(e.kind || "problem", message);
      }
      host.changed();
      return half ? "code" : "";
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
    /**
     * Set a new password with a link from an email, { mode, code }, and sign in with it. Returns "code" when a code
     * from the person's authenticator app is needed first: see enterCode(). Nothing changes until that is right.
     */
    async function finishReset({ mode, code }, email, password, borrowed) {
      email = String(email).trim();
      // A link works once, so everything that can be wrong is checked before it is used.
      if (inPantry() && email.toLowerCase() !== team.email.toLowerCase()) throw taken();
      await checkNew(password, email);
      const { login, wrap } = await Vault.fromPassword(email, password);
      if (mode !== "signIn") {
        await auth.resetLogin(code, login);
        return afterReset(() => signIn({ email, password, borrowed }));
      }
      const s = await auth.openLink(email, code);
      if (s.pending) {
        half = { ...s, wrap, login, borrowed, until: now() + 4 * MINUTE };
        host.changed();
        return "code";
      }
      await newStart(s, login, wrap, borrowed);
      return "";
    }
    /** Signed in with a link instead of a password: set the new one first. */
    async function newStart(s, login, wrap, borrowed) {
      const changed = await setLogin(s.idToken, login, "Try to sign in with the new one. If that doesn't work, ask for another link.");
      await afterReset(() => arrive(changed, wrap, { borrowed }));
    }
    /** By now the link is used up and the new password works, whatever happens next. */
    const afterReset = (fn) =>
      fn().catch((e) => {
        throw Object.assign(new CloudError(e.kind || "problem", "Your new password is saved, but signing in didn't finish. Wait a moment, then sign in with it.", e.code), { saved: true });
      });

    // ---------- two-step sign-in ----------
    /*
     * Coordinators can't do without it. Someone who signed in with a password alone can only do what a volunteer
     * can, whatever their role: see isLead() in firestore.rules, which is where Google refuses the rest.
     */
    const managing = (step) => async (...args) => {
      await token();
      if (team.role === "lead" && !team.second) throw wrong(NO_SECOND);
      return step(...args);
    };
    /** What to put in an authenticator app, { key, link, session }, or null if there is nothing left to set up. */
    async function startSecond() {
      needProof();
      if (!(await checkConfirmed())) throw wrong("Confirm your email first, then try again.");
      if (team.second) return null;
      // Set up on another device. Only the sign-in here is from before that.
      if (await auth.hasSecond(idToken)) throw new CloudError("prove", "Your account already uses two-step sign-in. Type your password, and then the code from your app.", "SECOND_FACTOR_EXISTS");
      try {
        const s = await auth.startSecond(idToken);
        const label = encodeURIComponent(`Pantry Tracker:${team.email}`);
        return { ...s, link: `otpauth://totp/${label}?secret=${s.key}&issuer=${encodeURIComponent("Pantry Tracker")}` };
      } catch (e) {
        if (e.code === "OPERATION_NOT_ALLOWED") throw new CloudError("refused", "Two-step sign-in hasn't been switched on for this site yet.", e.code);
        throw e;
      }
    }
    /** False if Google's new sign-in doesn't show the second step yet. Then the person has to sign in once more. */
    async function finishSecond(session, code) {
      await useSession(await auth.finishSecond(await token(), session, String(code).replace(/\D/g, "")));
      host.changed();
      return team.second;
    }
    async function dropSecond() {
      needProof();
      const s = await auth.dropSecond(await token());
      if (s) await useSession(s);
      else await token(true); // did Google end this sign-in along with it? That shows here
      host.changed();
    }

    // ---------- the pantry's keys ----------
    const keyLabel = (space, n, uid) => `key/${space}/${n}/${uid}`;
    const welcomeLabel = (space, uid) => `welcome/${space}/${uid}`;
    const pubLabel = (uid) => `pub/${uid}`;
    const by = () => ({ by: team.uid, log: Vault.newId() });
    /**
     * One person's copy of a pantry key, in two parts: the key sealed to their
     * public key, and that public key again, locked with the pantry's key. Only
     * someone on the team can make the second part. So when the key is next
     * changed, nobody has to take the storage's word for whose public key is whose.
     */
    const copyOf = async (space, n, { key, vault }, rootKey, uid, pub) => Vault.pair(await Vault.seal(pub, rootKey, keyLabel(space, n, uid), { key }), await vault.lock(pubLabel(uid), Vault.toText(pub)));

    /** Holds the current key and finds older ones when an old change needs them. */
    function makeRing(space, rootKey) {
      const known = new Map(); // number → { key, vault, prev }
      const r = {
        root: rootKey,
        n: 0,
        async learn(n, key, prev) {
          known.set(n, { key, prev, vault: await Vault.openPantry(space, n, key) });
        },
        key: () => known.get(r.n).key,
        vault: () => known.get(r.n).vault,
        copyFor: (uid, pub) => copyOf(space, r.n, known.get(r.n), rootKey, uid, pub),
        /** Ask which key is current, and open this person's copy of it. */
        async refresh() {
          const p = await cloud.pantry(space);
          if (!p || p.closing) throw new CloudError("ended", "Sharing was turned off for this pantry.");
          // Numbers only go up. An older one would mean someone put back a key that was replaced for a reason.
          if (p.epoch < Math.max(r.n, team.n)) throw new CloudError("problem", "This pantry's key went back to an older one, which should never happen. Nothing was sent. Tell the person who runs this site.");
          if (p.epoch === r.n) return;
          const e = await cloud.epoch(space, p.epoch);
          const box = e?.boxes[team.uid];
          if (!box) throw new CloudError("no-key", NO_KEY);
          let mineNow;
          try {
            mineNow = await orNewer(async () => Vault.openSeal(await me(), rootKey, keyLabel(space, p.epoch, team.uid), Vault.unpair(box)[0]));
          } catch {
            // Sealed to a newer key pair than the one here, unless the password was typed just now.
            if (proved()) throw new CloudError("no-key", NO_KEY);
            throw over("Your password was changed on another device. Sign in again here.");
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
    /** Do something with the current key, and again if someone else changed it, or was given it, at that same moment. */
    async function steady(r, step) {
      for (let tries = 1; ; tries++) {
        await r.refresh();
        const { n } = r;
        try {
          return await step();
        } catch (e) {
          if (tries === 3 || !(e instanceof CloudError)) throw e;
          if (["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED"].includes(e.code)) continue;
          if (e.kind !== "refused") throw e;
          await r.refresh();
          if (r.n === n) throw e;
        }
      }
    }
    async function keys() {
      if (ring) return ring;
      const home = await myHome();
      if (!home.root || home.space !== team.space) throw new CloudError("signed-out", "Please sign in again.");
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

    /** Usually known from signing up. Not after a password reset on a device that never knew it. */
    function needName(typed) {
      const name = cleanName(typed ?? team.name);
      if (!name) throw wrong(NO_NAME);
      if (name !== team.name) keep({ name });
    }

    /** Has the person who runs this site approved this person's email? */
    async function mayStart() {
      if (!team.confirmed && !(await checkConfirmed())) throw wrong(NO_CONFIRM);
      return cloud.approved(team.email);
    }
    /** Share this device's inventory. This person becomes the coordinator. */
    async function start(data, name) {
      needName(name);
      if (!(await checkConfirmed())) throw wrong(NO_CONFIRM);
      if (!team.second) throw wrong("Set up two-step sign-in first. A coordinator decides who sees the inventory, so a password alone isn't enough.");
      const { pub } = await me();
      const space = Vault.newSpace();
      const r = makeRing(space, Vault.newKey());
      await r.learn(1, Vault.newKey());
      r.n = 1;
      const home = await lockHome({ space, root: r.root });
      try {
        await cloud.startPantry(space, who(), {
          pub,
          name: await lockName(r, team.name),
          sealed: await r.copyFor(team.uid, pub),
          home,
          log: Vault.newId(),
        });
      } catch (e) {
        if (e.kind !== "refused") throw e;
        throw new CloudError("refused", `${team.email} isn't approved to start sharing yet. Ask the person who gave you this tracker to approve that email, then try again.`);
      }
      await holdHome(home);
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
        await setHome({}).catch(() => {});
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
    async function ask(name) {
      const { link } = team;
      if (!link) throw wrong("Open an invite link first.");
      needName(name);
      if (!(await checkConfirmed())) throw wrong(NO_CONFIRM);
      // Another of this person's devices may have joined a team, or asked to, since this one last looked.
      const there = await readHome(await myLock(), (await cloud.person(team.uid))?.home);
      if (there.root && inTeam(await cloud.membership(there.space, team.uid))) {
        keep({ link: null });
        host.changed();
        throw wrong("You're already on a pantry's team. Sign out and in again to open it here, or leave it first if you want to join another one.");
      }
      if (there.code && there.space !== link.space) await cloud.leave(there.space, team.uid);
      const { pub } = await me();
      const home = await lockHome({ space: link.space, code: link.code });
      try {
        await cloud.askToJoin(link.space, who(), { pub, invite: await Vault.inviteId(link.code), home, log: Vault.newId() });
      } catch (e) {
        if (e.kind !== "refused") throw e;
        throw wrong("This invite has expired or was cancelled. Ask your coordinator for a new link.");
      }
      await holdHome(home);
      keep({ space: link.space, role: "waiting", n: 0, link: null });
      host.changed();
    }
    /** What to read out to the coordinator while waiting. Always the same for one request. */
    async function checkCode() {
      const { space, code } = await myHome();
      if (!code) throw new CloudError("signed-out", "Please sign in again.");
      const { pub } = await me();
      const what = [space, code, Vault.toText(pub)].join();
      if (shown?.what !== what) shown = { what, code: await Vault.checkCode(space, team.uid, code, pub) };
      return shown.code;
    }
    async function takeBack() {
      await cloud.leave(team.space, team.uid);
      await dropHome(team.space);
      keep({ space: "", role: "" });
      host.changed();
    }
    /** While waiting: true once a coordinator has let this person in. */
    async function checkIn() {
      if (team?.role !== "waiting") return inPantry();
      const { space } = team;
      const m = await cloud.membership(space, team.uid);
      if (m?.role === "waiting") return false;
      if (!inTeam(m)) {
        await dropHome(space);
        keep({ space: "", role: "" });
        host.told("Your request to join wasn't approved. If that's a mistake, ask your coordinator for a new invite link.", "info");
        host.changed();
        return false;
      }
      let home = await myHome();
      if (!home.root) {
        // Another of this person's devices may have been let in first.
        await holdHome((await cloud.person(team.uid))?.home || new Uint8Array(0));
        home = await myHome();
        if (home.space !== space) throw new CloudError("signed-out", "Please sign in again.");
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
      const out = async () => {
        await dropHome(space).catch(() => {});
        keep({ space: "", role: "" });
        host.changed();
      };
      const m = await cloud.membership(space, team.uid);
      if (m?.role === "waiting") {
        keep({ role: "waiting" });
        host.changed();
        return;
      }
      if (!inTeam(m)) {
        await out();
        throw wrong("You're not on that pantry's team any more. Ask a coordinator for a new invite link.");
      }
      let r;
      try {
        r = await keys();
      } catch (e) {
        if (e.kind === "no-key") await out();
        throw e;
      }
      const saved = await readName(r, m);
      const name = saved || team.name || "Team member";
      if (!saved || m.welcome.length) await cloud.saveName(space, team.uid, await lockName(r, name), r.n);
      const found = await fetchAll(r, "", progress);
      const made = Sync.apply(Sync.emptyDoc(), [], found.patches);
      const keepRing = ring;
      forgetPantry();
      ring = keepRing;
      cursor = found.cursor;
      seen = found.ids;
      checked = true;
      status.unreadable = found.lost.size;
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
    /**
     * What was changed since `from`: { patches, ids, lost, cursor, skew, there }. `lost` are the ids of changes
     * that nobody can use, and there() is the server's clock, or a moment less.
     */
    async function fetchAll(r, from, progress) {
      const out = { patches: [], ids: new Set(), lost: new Set(), cursor: from, skew: 0 };
      for (let more = true; more; ) {
        const asked = now();
        const got = await cloud.since(team.space, out.cursor);
        const heard = now();
        // Phones' clocks can be off, and order matters for counts, so follow the server's.
        const skew = got.time ? Math.round(got.time - (asked + heard) / 2) : 0;
        out.skew = Math.abs(skew) > 3000 ? skew : 0;
        out.there = () => got.time + now() - heard;
        for (const c of got.changes) {
          if (seen.has(c.id) || out.ids.has(c.id)) continue;
          // This number is one that the access rules check. What a change says about itself decides nothing, or an altered app could stop everyone's.
          if (c.v > Sync.PATCH_VERSION) throw new CloudError("update", "Your team uses a newer version of this app. Reload this page to update.");
          let raw;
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
          out.ids.add(c.id);
          const patch = Sync.cleanPatch(raw, c.by, c.t);
          if (patch) out.patches.push(patch);
          else out.lost.add(c.id);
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

    /**
     * This device's clock was ahead when it logged something offline. The others refuse changes from the future,
     * and here they would count as newer than anything the others do. So read the pantry again from the start,
     * and add what is waiting at the time it was logged, as far as anyone can tell now.
     */
    async function restamp(r, still) {
      seen = new Set();
      const all = await fetchAll(r, "");
      if (!still() || host.waiting()) return;
      host.reload();
      const shared = host.shared();
      const there = all.there();
      // It was logged after everything this device had seen by then.
      const heard = (Date.parse(shared.cursor.split("|")[0]) || 0) + Cloud.LOOK_BACK_MS;
      const moved = new Map(); // old stamp → new one
      const outbox = [];
      for (const o of shared.outbox) {
        if (all.ids.has(o.id) && !all.lost.has(o.id)) continue; // it had arrived, only the answer hadn't
        const { at } = o.patch;
        const t = Sync.timeOf(at);
        if (t <= there) {
          outbox.push(o);
          continue;
        }
        if (!moved.has(at)) moved.set(at, Sync.nextStamp(outbox.at(-1)?.patch.at || "", Math.min(there, Math.max(heard, t + all.skew - shared.skew)), team.device));
        outbox.push({ id: Vault.newId(), patch: { ...o.patch, at: moved.get(at) } });
      }
      const made = Sync.apply(Sync.emptyDoc(), [], [...all.patches, ...outbox.map((o) => o.patch)]);
      const next = { ...shared, doc: made.doc, outbox, cursor: all.cursor, skew: all.skew };
      if (!host.save(Sync.toData(made.doc, made.transactions, host.data().settings), next, "remote")) throw new CloudError("full", "This browser's storage is full, so new changes can't be saved here.");
      cursor = all.cursor;
      seen = all.ids;
      held = null;
      status.unreadable = all.lost.size;
    }

    async function run(mineLife) {
      const still = () => life === mineLife && on();
      host.reload();
      if (!on()) return;
      if (pending() || !status.lastChecked) set("syncing");
      if (cursor === null) cursor = host.shared().cursor;
      if (!checked || now() - roleAt >= MINUTE) {
        const m = await cloud.membership(team.space, team.uid);
        if (!still()) return;
        if (!inTeam(m)) return outOf(m);
        roleAt = now();
        if (m.role !== team.role) {
          keep({ role: m.role });
          checked = false; // a coordinator's device has more to check
        }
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
      // Reading comes before sending, because it also tells what time it is.
      const found = await fetchAll(r, cursor);
      if (!still()) return;
      const early = () => host.shared().outbox.some((o) => Sync.timeOf(o.patch.at) > found.there() + Sync.LATE);
      if (!early()) {
        cursor = found.cursor;
        status.unreadable += found.lost.size;
        for (const id of found.ids) seen.add(id);
        held = { patches: [...(held?.patches || []), ...found.patches], cursor, skew: found.skew };
        takeIn();
      } else await restamp(r, still);
      while (still() && pending() && !early()) {
        const next = host.shared().outbox[0];
        await send(r, next);
        if (!still()) return;
        seen.add(next.id);
        host.reload();
        const shared = host.shared();
        host.save(host.data(), { ...shared, outbox: shared.outbox.filter((o) => o.id !== next.id) }, "quiet");
      }
      if (!still()) return;
      fails = 0;
      status.lastChecked = now();
      set("ok");
      host.changed();
    }

    const inTeam = (m) => m?.role === "lead" || m?.role === "member";
    /** This person has no place in the pantry any more, or has to be let in again. */
    async function outOf(m) {
      if (m?.role === "waiting") return clearDevice("You asked to join again from another device, so this one was signed out. Sign in here again once you've been let in.");
      if (m) return clearDevice("You're no longer on this pantry's team, so its inventory was cleared from this device.");
      // No record of them at all: either sharing was turned off, or they left.
      if (await isClosed(team.space)) return ended();
      return clearDevice("You left this pantry's team on another device, so its inventory was cleared from this one too.");
    }

    async function failed(e, mineLife) {
      if (life !== mineLife || !on()) return;
      fails += 1;
      const kind = e instanceof CloudError ? e.kind : "problem";
      try {
        if (kind === "ended") return void (await ended());
        if (kind === "no-key") return void (await ended(NO_KEY));
        if (kind === "refused") {
          // Either this person was removed, or the site was updated while this page stayed open, or something is wrong with one change.
          const m = await cloud.membership(team.space, team.uid);
          if (life !== mineLife) return;
          if (!inTeam(m)) return void (await outOf(m));
          const old = await host.outdated();
          if (life !== mineLife) return;
          if (old) return void set("update", "There's a newer version of this app, and it's needed to send your changes. Reload this page to update.");
        }
      } catch {
        // No answer to that either. It is asked again the next time.
        if (life !== mineLife || !on()) return;
      }
      set(["offline", "busy", "signed-out", "update", "full"].includes(kind) ? kind : "problem", kind === "problem" && !(e instanceof CloudError) ? "Something went wrong while checking for changes." : e.message);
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
      const keysGone = signedOut();
      // Not after the keys are gone: that takes a moment, or forever if the browser's storage is stuck.
      host.save(empty, null, "remote");
      host.replaced(empty);
      host.told(message, "info");
      await keysGone;
    }
    /** Sharing ended, for everyone or only here. This device keeps its copy and carries on alone, unless it's a shared computer. */
    async function ended(why = "Sharing was turned off for this pantry.") {
      await dropHome(team.space).catch(() => {});
      if (team.borrowed) return clearDevice(`${why} This is a shared computer, so the inventory was cleared from it.`);
      return carryOn(`${why} This device keeps its own copy of the inventory from now on.`);
    }
    async function carryOn(message) {
      const data = { ...host.data(), transactions: Sync.withNames(host.data().transactions, host.shared().doc) };
      await signedOut();
      host.save(data, null, "remote");
      host.told(message, "info");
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
      await dropHome(team.space).catch(() => {});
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
      await dropHome(team.space).catch(() => {});
      // Even on a shared computer the copy stays here, because it could be the last one.
      await carryOn(
        team.borrowed
          ? "Sharing is off, and the online copy was deleted. This computer still has a copy of the inventory. Save a backup in Settings, then erase it here if other people use this computer."
          : "Sharing is off, and the online copy was deleted. Every device keeps the inventory it had, except shared computers."
      );
    }

    // ---------- the team ----------
    async function roster() {
      const list = await cloud.people(team.space);
      for (const m of list) emails.set(m.uid, m.email);
      return list;
    }
    async function people() {
      const r = await keys();
      await r.refresh();
      const list = await roster();
      const { boxes } = await cloud.epoch(team.space, r.n);
      const out = [];
      for (const m of list) {
        // unsure: nobody on the team has vouched for the public key in their record, so they won't be given the next key.
        const unsure = inTeam(m) && !(await vouchedFor(r, m, boxes[m.uid]));
        out.push({ uid: m.uid, role: m.role, email: m.email, since: m.since, me: m.uid === team.uid, name: await readName(r, m), unsure });
      }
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
      await token();
      if (!team.second) return 0;
      const n = (await cloud.people(team.space, "waiting")).length;
      countWaiting(n);
      return n;
    }
    /**
     * Let someone in: hand them the pantry's key, sealed so that only they can open it. `typed` is the code on
     * their screen, which they read out. It proves that the public key the storage has for them is really theirs.
     */
    async function approve(uid, typed) {
      const digits = String(typed ?? "").replace(/\D/g, "");
      if (digits.length !== 12) throw wrong("Ask them for the 12 digits on their screen, and type them here.");
      needProof();
      const { space } = team;
      const r = await keys();
      await steady(r, async () => {
        const m = (await cloud.people(space, "waiting")).find((x) => x.uid === uid);
        if (!m) throw wrong("That request was taken back.");
        const i = await openInvite(r);
        if (m.invite !== i.id) throw wrong(`${m.email} asked with an older invite. Send them the current link, and ask them to open it.`);
        // Someone may ask on the last day, so allow as long again for an answer.
        if (Math.max(now(), clock()) > i.until + INVITE_MS) throw wrong("That invite link ran out. Make a new one, and ask them to open it. If the link is new, check the date on this device.");
        if ((await Vault.checkCode(space, uid, i.code, m.pub)).replace(/ /g, "") !== digits) {
          throw wrong("That doesn't match. Check each digit with them. If it still doesn't match, don't let them in: someone may be getting in between.");
        }
        await cloud.approve(space, m, r.n, {
          welcome: await Vault.seal(m.pub, i.code, welcomeLabel(space, uid), { root: r.root }),
          sealed: await r.copyFor(uid, m.pub),
          ...by(),
        });
        emails.set(uid, m.email);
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
    /** Someone's public key, if a teammate vouched for it when it was last sealed to: see copyOf(). */
    async function vouchedFor(r, m, box) {
      if (m.uid === team.uid) return (await me()).pub;
      try {
        return (await r.vault().unlock(pubLabel(m.uid), Vault.unpair(box)[1])) === Vault.toText(m.pub) ? m.pub : null;
      } catch {
        return null;
      }
    }
    /** Make the pantry's next key, and a copy for everyone on the team who can safely be given one. */
    async function nextKey(r, without) {
      // Read in this order. Whoever is let in after this changes these copies, and then the storage refuses: see steady().
      const { boxes, at } = await cloud.epoch(team.space, r.n);
      const list = (await cloud.people(team.space)).filter((m) => inTeam(m) && m.uid !== without);
      const n = r.n + 1;
      const key = Vault.newKey();
      const next = { key, vault: await Vault.openPantry(team.space, n, key) };
      const copies = {};
      for (const m of list) {
        const pub = await vouchedFor(r, m, boxes[m.uid]);
        if (pub) copies[m.uid] = await copyOf(team.space, n, next, r.root, m.uid, pub);
      }
      return { at, prev: await next.vault.lock("prev", r.key()), boxes: copies };
    }
    /** Take someone off the team. The pantry gets a new key, which they never receive. */
    async function remove(uid) {
      needProof();
      const r = await keys();
      await steady(r, async () => cloud.remove(team.space, uid, r.n + 1, { ...(await nextKey(r, uid)), ...by() }));
      await relocked(r);
    }
    /** Give the pantry a new key, because someone who left still has the one before. */
    async function changeLock() {
      needProof();
      const r = await keys();
      await steady(r, async () => cloud.newKey(team.space, r.n + 1, { ...(await nextKey(r)), ...by() }));
      await relocked(r);
    }
    async function relocked(r) {
      await r.refresh();
      status.stale = false;
      host.changed();
    }
    async function setRole(uid, role) {
      needProof();
      await cloud.setRole(team.space, uid, role, by());
    }
    /**
     * Run by coordinators' devices when they open the app. If someone left, they still have a copy of the
     * pantry's key, so it is changed: at once if the password was typed just now, or else when it next is.
     */
    async function mend(r) {
      if (team.role !== "lead" || !team.second) return;
      const list = await roster();
      countWaiting(list.filter((m) => m.role === "waiting").length);
      const { boxes } = await cloud.epoch(team.space, r.n);
      const stale = Object.keys(boxes).some((uid) => !list.some((m) => m.uid === uid && inTeam(m)));
      if (stale !== status.stale) {
        status.stale = stale;
        host.changed();
      }
      if (stale && proved()) await changeLock();
    }
    /** The open invite, as the coordinator who made it locked it: { id, code, until }. The storage can't change when it ends. */
    async function openInvite(r) {
      const i = await cloud.invite(team.space);
      if (!i.id) return { id: "none", code: "", until: 0 };
      const { code, until } = await (await r.at(i.k)).unlock("invite", i.code);
      return { id: i.id, code, until };
    }
    /** The open invite as { link, until }, with link "" if there is none. */
    async function invite(page) {
      const { code, until } = await openInvite(await keys());
      return until > clock() ? { link: Vault.makeLink(page, team.space, code), until } : { link: "", until: 0 };
    }
    async function newInvite(page) {
      const r = await keys();
      await r.refresh();
      const code = Vault.newCode();
      const until = clock() + INVITE_MS;
      await cloud.setInvite(team.space, { id: await Vault.inviteId(code), code: await r.vault().lock("invite", { code, until }), k: r.n, until }, by());
      return { link: Vault.makeLink(page, team.space, code), until };
    }
    const cancelInvite = () => cloud.setInvite(team.space, null, by());
    /** Who was given or lost access, newest first: [{ t, act, by, who }], with names. */
    async function history() {
      const list = await people();
      const name = (uid) => {
        const p = list.find((x) => x.uid === uid);
        if (!p) return "Someone who left";
        const twin = p.name && list.some((x) => x !== p && Sync.sameName(x.name, p.name));
        return twin ? `${p.name} (${p.email})` : p.name || p.email;
      };
      return (await cloud.log(team.space)).map((e) => ({ t: e.t, act: e.act, by: name(e.by), who: name(e.who), self: e.by === e.who }));
    }
    async function rename(name) {
      name = cleanName(name);
      if (!name) throw wrong("Enter a name.");
      const others = Object.entries(host.shared().doc.people).filter(([uid]) => uid !== team.uid);
      if (others.some(([, p]) => Sync.sameName(p.v, name))) throw wrong("A teammate already uses that name. Add your last name or an initial, so the history shows who did what.");
      const r = await keys();
      await cloud.saveName(team.space, team.uid, await lockName(r, name), r.n);
      keep({ name });
      await setHome({ space: team.space, root: r.root }).catch(() => {}); // for this person's next device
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
              role: team.role, link: !!team.link, closed: inPantry() && !on(), over: on() && team.over, second: team.second,
            }
          : null,
      needsCode: () => !!half,
      nameOf: (id) => (host.shared() ? Sync.nameIn(host.shared().doc, id, emails.get(id)) : /^[A-Za-z0-9]{20,}$/.test(id) ? "" : id || ""),
      /** What the history shows besides its entries, while a team shares it: see trail() in sync.js. */
      trail: () => (host.shared() ? Sync.trail(host.shared().doc) : { undone: [], other: [] }),
      /** History with people's names in place of account ids, for files. */
      named: (transactions) => (host.shared() ? Sync.withNames(transactions, host.shared().doc) : transactions),
      holding: () => !!held?.patches.length,
      /** Another tab signed in, joined or left. */
      reread() {
        const old = team;
        load();
        if (team?.uid !== old?.uid) forgetPerson();
        else if (["confirmed", "second", "space", "role"].some((k) => team?.[k] !== old?.[k])) {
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
      /** Returns "open" or "copy", for what to do with the link in the email: see auth.js. */
      resetPassword: (email) => auth.sendReset(String(email).trim()),
      readEmailLink, useEmailLink, finishReset,
      startSecond, finishSecond, dropSecond,
      mayStart, start, openLink, dropLink, ask, checkCode, takeBack, checkIn, enter, leave: managing(leave), stopForAll: managing(stopForAll),
      record, recordUndo, sync, release: takeIn, rename, countAsked,
      ...Object.fromEntries(Object.entries({ people, approve, turnAway, remove, setRole, changeLock, invite, newInvite, cancelInvite, history }).map(([name, step]) => [name, managing(step)])),
      touch, unused,
    };
  }

  return { create, cleanTeam, cleanShared, IDLE_MS };
});
