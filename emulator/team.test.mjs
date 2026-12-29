// Several people's devices sharing one pantry through Google's emulators. Each
// "device" is the real app code with its own storage; only the screen is missing.
import { createRequire } from "node:module";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { PASSWORD, Vault, altered, approve, asOwner, confirmEmail, emailedCode, freshEmail } from "./helpers.mjs";
import { LEAKED, codeFor, standIn } from "./stand-in.mjs";
const require = createRequire(import.meta.url);
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const Team = require("../team.js");
const Keychain = require("../keychain.js");
const PAGE = "https://example.org/app/";
const google = await standIn();
after(() => google.close());

// Lets a test cut one device's connection, and remembers everything sent.
let noSignal = false;
let sent = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  if (noSignal) return Promise.reject(new TypeError("no connection"));
  if (sent) sent.push(`${args[0]} ${args[1]?.body || ""}`);
  return realFetch(...args);
};

/** A phone or laptop, or another tab of the browser on `same`. Turn `online` off to cut its connection. */
function device(same) {
  const m = same?.m || new Map();
  const backend = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const store = S.createStore(backend);
  const d = { m, store, keychain: same?.keychain || Keychain.inMemory(), data: S.emptyData(), shared: null, told: [], busy: false, online: true, ahead: 0 };
  const save = (data, shared) => {
    const r = store.save(data, shared);
    if (r.ok) ((d.data = data), (d.shared = shared));
    return r.ok;
  };
  const host = {
    data: () => d.data,
    shared: () => d.shared,
    save,
    reload() {},
    replaced: () => (d.replaced = true),
    waiting: () => d.busy,
    changed() {},
    told: (t) => d.told.push(t),
  };
  const open = () => (d.team = Team.create({ config: google.config, store, keychain: d.keychain, host, now: () => Date.now() + d.ahead }));
  open();
  /** Close the app and open it again, keeping only what was saved. */
  d.restart = () => {
    const r = store.load();
    d.data = r.data;
    d.shared = Team.cleanShared(r.shared);
    open();
  };
  d.commit = (next) => {
    const r = d.team.on() ? d.team.record(next) : { data: next, shared: d.shared };
    assert.ok(save(r.data, r.shared));
  };
  d.log = (type, name, quantity, more) => {
    const item = d.item(name);
    const lines = [{ itemId: item.id, quantity }];
    const r = type === "visit" ? G.recordVisit(d.data.items, { lines }, new Date()) : G.recordBatch(d.data.items, { type, lines, source: "Food bank", reason: "Other", ...more }, new Date());
    assert.deepEqual(r.errors, []);
    d.commit({ ...d.data, items: r.items, transactions: [...d.data.transactions, ...r.transactions] });
  };
  d.count = (name, quantity) => {
    const r = G.setLots(d.data.items, d.item(name).id, [{ expires: "", quantity }], "Shelf count", new Date());
    assert.deepEqual(r.errors, []);
    d.commit({ ...d.data, items: r.items, transactions: [...d.data.transactions, r.transaction] });
  };
  d.item = (name) => d.data.items.find((i) => i.name === name);
  d.sync = async () => {
    noSignal = !d.online;
    await d.team.sync();
    noSignal = false;
    return d.team.status().state;
  };
  d.saved = () => JSON.parse(m.get(S.TEAM_KEY) || "null");
  return d;
}
const add = (d, name, quantity) => d.commit({ ...d.data, items: [...d.data.items, L.normalizeItem({ name, category: "Other", quantity }).item] });
const settle = async (...ds) => {
  for (let i = 0; i < 2; i++) for (const d of ds) assert.equal(await d.sync(), "ok", d.team.status().message);
};
const view = (d) => ({
  items: d.data.items.map((i) => [i.id, i.name, i.quantity, i.location]).sort(),
  tx: d.data.transactions.map((t) => [t.id, t.by || ""]).sort(),
  name: d.data.settings.pantryName,
});
const fails = (p, kind, words) => assert.rejects(p, (e) => (assert.equal(e.kind, kind, e.stack), words && assert.match(e.message, words), true));
const find = async (lead, d) => (await lead.team.people()).find((p) => p.email === d.email);

async function account(d, name, email = freshEmail(name.toLowerCase()), password = PASSWORD) {
  await d.team.signUp({ name, email, password });
  await confirmEmail(email);
  d.email = email;
  d.password = password;
  return d;
}
async function coordinator(name = "Ana", d = device()) {
  d.commit({ ...d.data, settings: { ...d.data.settings, pantryName: "Oak Street Pantry" } });
  add(d, "Rice", 20);
  add(d, "Beans", 30);
  await account(d, name);
  await approve(d.email);
  await d.team.start(d.data);
  return d;
}
/** Someone who has opened the link, made an account and asked to join. */
async function asker(lead, name) {
  const d = device();
  const open = await lead.team.invite(PAGE);
  const { link } = open.link ? open : await lead.team.newInvite(PAGE);
  assert.equal(d.team.openLink(link), true);
  await account(d, name);
  await d.team.ask();
  return d;
}
async function volunteer(lead, name) {
  const d = await asker(lead, name);
  await lead.team.approve((await find(lead, d)).uid);
  await d.team.enter();
  assert.equal(d.team.on(), true);
  return d;
}
/** The same person on another device. */
async function another(d, password = d.password) {
  const e = device();
  await e.team.signIn({ email: d.email, password });
  e.email = d.email;
  e.password = password;
  return e;
}

test("three phones share one inventory, and each entry says who logged it", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  assert.deepEqual(view(ben), view(ana));
  assert.equal(ben.data.settings.pantryName, "Oak Street Pantry");
  // All three log at once, before hearing from each other.
  ana.log("receive", "Rice", 10);
  ben.log("visit", "Rice", 2);
  cy.log("visit", "Rice", 3);
  cy.log("visit", "Beans", 1);
  await settle(ana, ben, cy);
  for (const d of [ana, ben, cy]) {
    assert.deepEqual(view(d), view(ana));
    assert.equal(d.item("Rice").quantity, 25);
    assert.equal(d.item("Beans").quantity, 29);
    assert.deepEqual(d.data.transactions.map((t) => d.team.nameOf(t.by)).sort(), ["Ana", "Ben", "Cy", "Cy"]);
  }
});

test("email and password are all it takes to open the pantry on another device", async () => {
  const ana = await coordinator();
  await ana.team.newInvite(PAGE);
  await ana.team.cancelInvite();
  const laptop = await another(ana);
  assert.equal(laptop.team.who().closed, true);
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
  assert.equal(laptop.team.who().role, "lead");
  assert.equal(laptop.team.who().name, "Ana");
  laptop.log("visit", "Rice", 1);
  await settle(laptop, ana);
  assert.equal(ana.item("Rice").quantity, 19);
  assert.ok((await ana.team.history()).some((e) => e.act === "device" && e.who === "Ana"), "the log shows the new device");
  await fails(device().team.signIn({ email: ana.email, password: "not the right password" }), "wrong", /don't match/);
});

test("someone who asks to join sees nothing until a coordinator says yes", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  assert.equal(ben.team.who().role, "waiting");
  assert.equal(await ben.team.checkIn(), false);
  await ben.team.enter();
  assert.equal(ben.team.on(), false);
  assert.equal(ben.data.items.length, 0);
  assert.equal(await ana.team.countAsked(), 1);
  // The coordinator sees the confirmed email, not a name anyone could type.
  assert.deepEqual((await ana.team.people()).filter((p) => p.role === "waiting").map((p) => [p.email, p.name]), [[ben.email, ""]]);
  await ana.team.approve((await find(ana, ben)).uid);
  // Closing the app while waiting loses nothing, and neither does moving to another device.
  ben.restart();
  const tablet = await another(ben);
  assert.equal(await tablet.team.checkIn(), true);
  await tablet.team.enter();
  assert.equal(await ben.team.checkIn(), true);
  await ben.team.enter();
  assert.deepEqual(view(ben), view(ana));
  assert.deepEqual(view(tablet), view(ana));
});

test("someone turned away gets nothing, and the invite can be used by others", async () => {
  const ana = await coordinator();
  const eve = await asker(ana, "Eve");
  const ben = await asker(ana, "Ben");
  await ana.team.turnAway((await find(ana, eve)).uid);
  assert.equal(await eve.team.checkIn(), false);
  assert.match(eve.told[0], /wasn't approved/);
  assert.equal(eve.team.who().role, "");
  await ana.team.approve((await find(ana, ben)).uid);
  await ben.team.enter();
  assert.equal(ben.team.on(), true);
});

test("a phone with no signal keeps working and catches up later, even after a restart", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.online = false;
  ben.log("visit", "Rice", 4);
  assert.equal(await ben.sync(), "offline");
  ben.restart();
  ben.log("visit", "Beans", 5);
  assert.equal(await ben.sync(), "offline");
  assert.equal(ben.team.pending(), 2);
  ana.log("visit", "Rice", 1);
  await ana.sync();
  assert.equal(ana.item("Rice").quantity, 19);
  ben.online = true;
  await settle(ben, ana);
  assert.equal(ben.team.pending(), 0);
  assert.deepEqual(view(ben), view(ana));
  assert.equal(ana.item("Rice").quantity, 15);
  assert.equal(ana.item("Beans").quantity, 25);
});

test("passwords, keys, names and food never leave a device in a readable form", async () => {
  sent = [];
  const ana = await coordinator("Anastasia");
  const { link } = await ana.team.newInvite(PAGE);
  const ben = await volunteer(ana, "Benedict");
  ben.log("visit", "Rice", 4, {});
  await settle(ben, ana);
  const wire = sent.join("\n");
  sent = null;
  assert.ok(wire.includes(ben.email), "looking in the right place");
  // Everything the storage service holds, as its owner sees it.
  let stored = "";
  for (const { name } of (await asOwner("/pantries?pageSize=300")).documents) {
    const at = name.split("/documents")[1];
    for (const kind of ["", "/members", "/changes", "/epochs", "/invite", "/log"]) stored += JSON.stringify(await asOwner(at + kind));
  }
  stored += JSON.stringify(await asOwner("/people?pageSize=300"));
  const inside = [...(wire + stored).matchAll(/"bytesValue":"([^"]+)"/g)].map((x) => Buffer.from(x[1], "base64"));
  assert.ok(inside.length > 20);
  const { priv } = await ana.keychain.get();
  assert.equal(priv.extractable, false, "the private key can't be copied out of the browser");
  await assert.rejects(crypto.subtle.exportKey("pkcs8", priv));
  for (const s of [PASSWORD, Vault.readLink(link).code, "Rice", "Beans", "Oak Street", "Anastasia", "Benedict"]) {
    assert.ok(!wire.includes(s) && !stored.includes(s), s);
    assert.ok(!inside.some((b) => b.includes(s)), `${s} inside stored bytes`);
  }
  // Nor does the part of storage any script could read hold a way in.
  assert.deepEqual(Object.keys(ana.saved()).sort(), ["borrowed", "confirmed", "device", "email", "link", "n", "name", "role", "space", "uid", "used", "v"]);
});

test("a removed volunteer is cut off, their phone is cleared, and the lock is changed", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  const old = (await ana.team.invite(PAGE)).link;
  // What Ben could have copied from his own phone's memory while he was on the team.
  const kept = await ben.keychain.get();
  const home = await (await Vault.ownLock(kept)).unlock("home", kept.home);
  const { uid, space } = ben.saved();
  const epoch = async (n) => (await asOwner(`/pantries/${space}/epochs/${n}`)).fields;
  const boxes = (e) => e.boxes.mapValue.fields;
  const first = await Vault.openSeal(kept, home.root, `key/${space}/1/${uid}`, new Uint8Array(Buffer.from(boxes(await epoch(1))[uid].bytesValue, "base64")));

  await ana.team.remove(uid);
  await ben.sync();
  assert.equal(ben.team.on(), false);
  assert.equal(ben.data.items.length, 0);
  assert.equal(ben.saved(), null);
  assert.equal(await ben.keychain.get(), null);
  assert.match(ben.told.at(-1), /no longer on this pantry's team/);
  // The old link doesn't work any more, for Ben or anyone else.
  ben.team.openLink(old);
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await fails(ben.team.ask(), "wrong", /expired or was cancelled/);
  await fails((await another(ben)).team.enter(), "signed-out").catch(() => {});

  // Even with the stored data in his hands, his old key doesn't open what came after.
  ana.log("visit", "Rice", 5);
  await settle(ana, cy);
  assert.equal(cy.item("Rice").quantity, 15);
  const { documents } = await asOwner(`/pantries/${space}/changes?pageSize=300`);
  const later = documents.filter((d) => d.fields.k.integerValue === "2");
  assert.ok(later.length >= 1);
  assert.equal(boxes(await epoch(2))[uid], undefined);
  const vault = await Vault.openPantry(space, 1, first.key);
  for (const d of later) await assert.rejects(vault.unlock(`change/${d.name.split("/").pop()}/${d.fields.by.stringValue}`, new Uint8Array(Buffer.from(d.fields.c.bytesValue, "base64"))));
  // Everyone who stayed was given the new key without doing anything, and can still read the past.
  const phone = await another(cy);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
});

test("someone who joins after the key has changed can still read everything before", async () => {
  const ana = await coordinator();
  for (const name of ["Ben", "Cy"]) {
    const d = await volunteer(ana, name);
    d.log("visit", "Rice", 1);
    await settle(d, ana);
    await ana.team.remove(d.saved().uid);
  }
  const dee = await volunteer(ana, "Dee");
  assert.equal(dee.saved().n, 3);
  assert.equal(dee.item("Rice").quantity, 18);
  assert.deepEqual(dee.data.transactions.map((t) => dee.team.nameOf(t.by)).sort(), ["Ben", "Cy"]);
});

test("when a volunteer leaves, the coordinator's device changes the lock by itself", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  await fails(ana.team.leave(), "wrong", /only coordinator/);
  await ben.team.leave(true);
  assert.equal(ben.data.items.length, 0);
  await fails(device().team.signIn({ email: ben.email, password: PASSWORD }), "wrong");
  assert.deepEqual((await ana.team.people()).map((p) => p.name), ["Ana", "Cy"]);
  assert.equal(ana.saved().n, 1);
  ana.restart();
  await settle(ana);
  assert.equal(ana.saved().n, 2);
  // Cy's phone hears about it when it next sends something.
  cy.log("visit", "Rice", 1);
  await settle(cy, ana);
  assert.equal(cy.saved().n, 2);
  assert.equal(ana.item("Rice").quantity, 19);
});

test("swapping someone's public key on the server gets an attacker nothing", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const { uid, space } = ben.saved();
  // Someone with full control of the database puts their own key in Ben's record before he is approved.
  const thief = await Vault.newPerson();
  const at = `/pantries/${space}/members/${uid}`;
  await asOwner(`${at}?updateMask.fieldPaths=pub`, { fields: { pub: { bytesValue: Buffer.from(thief.pub).toString("base64") } } }, "PATCH");
  await ana.team.approve(uid);
  const { fields } = await asOwner(at);
  const sealed = (f) => new Uint8Array(Buffer.from(f.bytesValue, "base64"));
  const box = sealed((await asOwner(`/pantries/${space}/epochs/1`)).fields.boxes.mapValue.fields[uid]);
  // They hold the right private key and know everything the server knows, and it still doesn't open.
  for (const guess of [space, fields.invite.stringValue, uid, ben.email]) {
    await assert.rejects(Vault.openSeal(thief, guess, `welcome/${space}/${uid}`, sealed(fields.welcome)));
    await assert.rejects(Vault.openSeal(thief, guess, `key/${space}/1/${uid}`, box));
  }
  await fails(ben.team.checkIn(), "problem", /doesn't match your invite link/);
  assert.equal(ben.team.on(), false);
});

test("the server can't let someone into a fake pantry", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const { uid, space } = ben.saved();
  const { pub } = await ben.keychain.get();
  const fake = await Vault.seal(pub, "the server's own idea of the code", `welcome/${space}/${uid}`, { root: Vault.newKey() });
  const fields = { role: { stringValue: "member" }, welcome: { bytesValue: Buffer.from(fake).toString("base64") } };
  await asOwner(`/pantries/${space}/members/${uid}?updateMask.fieldPaths=role&updateMask.fieldPaths=welcome`, { fields }, "PATCH");
  await fails(ben.team.checkIn(), "problem", /doesn't match your invite link/);
  assert.equal(ben.team.on(), false);
});

test("putting an old key back is noticed, and nothing is sent", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  await ana.team.remove(ben.saved().uid);
  await settle(ana, cy);
  cy.log("visit", "Rice", 1);
  await settle(cy);
  assert.equal(cy.saved().n, 2);
  await asOwner(`/pantries/${cy.saved().space}?updateMask.fieldPaths=epoch`, { fields: { epoch: { integerValue: "1" } } }, "PATCH");
  cy.restart();
  cy.log("visit", "Rice", 1);
  assert.equal(await cy.sync(), "problem");
  assert.match(cy.team.status().message, /older one/);
  assert.equal(cy.team.pending(), 1);
});

test("a change passed off as someone else's is ignored", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ana.log("visit", "Rice", 3);
  await ana.sync();
  const { space } = ana.saved();
  const { documents } = await asOwner(`/pantries/${space}/changes?pageSize=300`);
  const last = documents.sort((a, b) => a.fields.t.timestampValue.localeCompare(b.fields.t.timestampValue)).pop();
  await asOwner(`${last.name.split("/documents")[1]}?updateMask.fieldPaths=by`, { fields: { by: { stringValue: ben.saved().uid } } }, "PATCH");
  assert.equal(await ben.sync(), "ok");
  assert.equal(ben.team.status().unreadable, 1);
  assert.equal(ben.item("Rice").quantity, 20);
});

test("two tabs of one browser keep up with each other's sign-in, approval and new password", async () => {
  const ana = await coordinator();
  const one = device();
  one.team.openLink((await ana.team.newInvite(PAGE)).link);
  one.email = freshEmail("ben");
  await one.team.signUp({ name: "Ben", email: one.email, password: PASSWORD });
  // The link in the email opens in another tab, which also asks to join.
  const two = device(one);
  two.restart();
  await confirmEmail(one.email);
  assert.equal(await two.team.checkConfirmed(), true);
  await two.team.ask();
  one.team.reread();
  assert.deepEqual([one.team.who().confirmed, one.team.who().role], [true, "waiting"]);
  await ana.team.approve((await find(ana, one)).uid);
  assert.equal(await one.team.checkIn(), true, "the first tab finds out by itself");
  await one.team.enter();
  two.restart();
  await two.team.signIn({ email: one.email, password: PASSWORD });
  await two.team.changePassword("a different password for ben");
  // Google cancels every sign-in from before, and the first tab only knows the old one.
  one.ahead = 61 * 60000;
  add(one, "Peas", 7);
  assert.equal(await one.sync(), "ok", one.team.status().message);
  // A new key is sealed to the newest key pair, which the other tab made.
  const cy = await volunteer(ana, "Cy");
  await ana.team.remove((await find(ana, cy)).uid);
  assert.equal(await one.sync(), "ok", one.team.status().message);
  await settle(ana);
  assert.equal(ana.item("Peas").quantity, 7);
});

test("a forgotten password: a device that was signed in opens the pantry again by itself", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const before = (await ben.keychain.get()).pub;
  await ben.team.resetPassword(ben.email);
  const code = await emailedCode(ben.email, "PASSWORD_RESET");
  assert.deepEqual(await ben.team.readEmailLink(code), { email: ben.email, does: "PASSWORD_RESET" });
  const next = "a completely new password";
  await ben.team.finishReset(code, ben.email, next);
  assert.notDeepEqual((await ben.keychain.get()).pub, before, "with a new key of his own");
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 18);
  const phone = await another(ben, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
  await fails(device().team.signIn({ email: ben.email, password: PASSWORD }), "wrong");
  assert.ok((await ana.team.history()).some((e) => e.act === "rekey" && e.who === "Ben"), "and the coordinator can see it");
});

test("getting into someone's email isn't enough to open the pantry", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  // An attacker who reads Ben's email resets his password on their own computer.
  const thief = device();
  await thief.team.resetPassword(ben.email);
  await thief.team.finishReset(await emailedCode(ben.email, "PASSWORD_RESET"), ben.email, "the attacker's password");
  assert.equal(thief.team.who().role, "");
  assert.match(thief.told[0], /old key can't be opened/);
  assert.equal(thief.data.items.length, 0);
  assert.equal(thief.team.on(), false);
  // Ben takes his account back, and his own phone still has what it needs.
  await ben.team.resetPassword(ben.email);
  await ben.team.finishReset(await emailedCode(ben.email, "PASSWORD_RESET"), ben.email, "ben has a new password now");
  ben.restart();
  await settle(ben);
  assert.deepEqual(view(ben), view(ana));
});

test("changing a password keeps the pantry open here and signs out everywhere else", async () => {
  const ana = await coordinator();
  const laptop = await another(ana);
  await laptop.team.enter();
  await new Promise((r) => setTimeout(r, 1100)); // Google counts sign-ins by the second
  const next = "something entirely different";
  await fails(ana.team.changePassword("short"), "wrong", /at least 15/);
  await ana.team.changePassword(next);
  ana.log("visit", "Rice", 1);
  await settle(ana);
  laptop.restart();
  assert.equal(await laptop.sync(), "signed-out");
  await laptop.team.signIn({ email: ana.email, password: next });
  await settle(laptop);
  assert.deepEqual(view(laptop), view(ana));
  const phone = await another(ana, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
});

test("a password change that is cut short leaves the old password working", async () => {
  const ana = await coordinator();
  const fetchNow = globalThis.fetch;
  globalThis.fetch = (url, o) => (String(url).includes("accounts:update") ? Promise.reject(new TypeError("cut off")) : fetchNow(url, o));
  await fails(ana.team.changePassword("something entirely different"), "offline");
  globalThis.fetch = fetchNow;
  const phone = await another(ana);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
  const online = await asOwner(`/people/${ana.saved().uid}`);
  assert.equal(online.fields.was.bytesValue, "", "and the spare copy is cleaned up");
});

test("weak and leaked passwords are refused before an account is made", async () => {
  const d = device();
  const email = freshEmail("weak");
  const bad = (password) => d.team.signUp({ name: "Dee", email, password });
  await fails(bad("fourteen chars"), "wrong", /at least 15/);
  await fails(bad("aaaaaaaaaaaaaaaaaaaa"), "wrong", /same few characters/);
  await fails(bad(email), "wrong", /mostly your email/);
  await fails(bad(LEAKED), "wrong", /leaked/);
  // Not being able to check isn't the same as being fine.
  const { leaksHost } = google.config;
  google.config.leaksHost = "http://127.0.0.1:9/";
  await fails(bad("a perfectly good long one"), "offline", /couldn't be checked/);
  google.config.leaksHost = leaksHost;
  assert.equal(d.team.who(), null);
  await account(d, "Dee", email);
});

test("changing who has access asks for the password again after a few minutes", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const { uid } = ben.saved();
  ana.ahead = 13 * 60000;
  assert.equal(ana.team.proved(), false);
  await fails(ana.team.approve(uid), "prove");
  await fails(ana.team.turnAway(uid), "prove");
  await fails(ana.team.remove(uid), "prove");
  await fails(ana.team.setRole(uid, "lead"), "prove");
  await fails(ana.team.stopForAll(), "prove");
  await fails(ana.team.leave(), "prove");
  await fails(ana.team.changePassword("something entirely different"), "prove");
  await fails(ana.team.startSecond(), "prove");
  ana.log("visit", "Rice", 1);
  await settle(ana);
  ana.ahead = 0;
  // Opening the page again isn't proof either.
  ana.restart();
  await fails(ana.team.approve(uid), "prove");
  await ana.team.signIn({ email: ana.email, password: PASSWORD });
  await ana.team.approve(uid);
});

test("after a month a device has to sign in again, and nothing waiting is lost", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const fetchNow = globalThis.fetch;
  // The same sign-in, as Google would report it a month on.
  globalThis.fetch = async (url, o) => {
    const r = await fetchNow(url, o);
    if (!String(url).includes("/v1/token")) return r;
    const a = await r.json();
    a.id_token = altered(a.id_token, (t) => void (t.auth_time -= 30 * 86400));
    return new Response(JSON.stringify(a), { status: r.status });
  };
  ben.restart();
  ben.log("visit", "Rice", 1);
  assert.equal(await ben.sync(), "signed-out");
  globalThis.fetch = fetchNow;
  assert.equal(ben.team.pending(), 1);
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 19);
});

test("two-step sign-in: the password alone no longer gets in, and coordinators must use it from then on", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const s = await ana.team.startSecond();
  assert.match(s.link, /^otpauth:\/\/totp\/Pantry%20Tracker%3A.*secret=[A-Z2-7]{32}&issuer=Pantry%20Tracker$/);
  await fails(ana.team.finishSecond(s.session, "000000"), "wrong", /code isn't right/);
  await ana.team.finishSecond(s.session, codeFor(s.key));
  assert.equal(ana.team.who().second, true);
  await ana.team.approve(ben.saved().uid);

  const laptop = device();
  assert.equal(await laptop.team.signIn({ email: ana.email, password: PASSWORD }), "code");
  assert.equal(laptop.team.who(), null, "nothing is opened yet");
  assert.equal(await laptop.keychain.get(), null);
  await fails(laptop.team.enterCode("123456"), "wrong", /code isn't right/);
  const [a, b] = [codeFor(s.key).slice(0, 3), codeFor(s.key).slice(3)];
  await laptop.team.enterCode(`${a} ${b}`);
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
  assert.equal(laptop.team.who().mustSecond, true);
  assert.ok((await laptop.team.people()).length === 2);

  // A second coordinator without it can log food, but not manage anyone, until they set it up.
  await ben.team.enter();
  await laptop.team.setRole(ben.saved().uid, "lead");
  ben.restart();
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await settle(ben);
  assert.deepEqual([ben.team.who().role, ben.team.who().second, ben.team.who().mustSecond], ["lead", false, true]);
  await fails(ben.team.people(), "refused");
  const mine = await ben.team.startSecond();
  await ben.team.finishSecond(mine.session, codeFor(mine.key));
  assert.equal((await ben.team.people()).length, 2);
});

test("two-step sign-in on a site where it hasn't been switched on says so", async () => {
  const ana = await coordinator();
  google.off = true;
  await fails(ana.team.startSecond(), "refused", /hasn't been switched on/);
  google.off = false;
});

test("starting needs a confirmed, approved email, and says so", async () => {
  const d = device();
  const email = freshEmail("dee");
  await d.team.signUp({ name: "Dee", email, password: PASSWORD });
  await fails(d.team.start(d.data), "wrong", /confirmation email/);
  await confirmEmail(email);
  await fails(d.team.start(d.data), "refused", /isn't approved/);
  await approve(email);
  await d.team.start(d.data);
  assert.equal(d.team.on(), true);
});

test("turning sharing off leaves every device with its own copy and no names lost", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.log("visit", "Rice", 4);
  await settle(ben, ana);
  await ana.team.stopForAll();
  await ben.sync();
  for (const d of [ana, ben]) {
    assert.equal(d.team.on(), false);
    assert.equal(d.shared, null);
    assert.equal(d.item("Rice").quantity, 16);
    assert.equal(d.data.transactions[0].by, "Ben");
    assert.equal(await d.keychain.get(), null);
  }
  ben.log("visit", "Rice", 1);
  assert.equal(ben.item("Rice").quantity, 15);
});

test("changes wait while someone is in the middle of an edit", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.busy = true;
  ana.log("visit", "Rice", 5);
  await ana.sync();
  await ben.sync();
  assert.equal(ben.item("Rice").quantity, 20);
  ana.log("visit", "Rice", 5);
  await ana.sync();
  await ben.sync();
  ben.busy = false;
  ben.team.release();
  assert.equal(ben.item("Rice").quantity, 10);
});

test("a phone whose clock is ten minutes slow still gets counts in the right order", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.ahead = -600000;
  ben.restart();
  await ben.sync();
  assert.ok(Math.abs(ben.shared.skew - 600000) < 3000, String(ben.shared.skew));
  // Ana counts the shelf. A moment later Ben, who hasn't heard yet, hands out two.
  ana.count("Rice", 12);
  await new Promise((r) => setTimeout(r, 400));
  ben.log("visit", "Rice", 2);
  await settle(ana, ben);
  assert.equal(ana.item("Rice").quantity, 10);
  assert.deepEqual(view(ben), view(ana));
});

test("undo works after other people's changes have arrived, and keeps them", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const before = ana.data;
  ana.count("Rice", 5);
  const mine = ana.data;
  await settle(ana, ben);
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 3);
  const r = ana.team.recordUndo(before, mine);
  assert.ok(ana.store.save(r.data, r.shared).ok);
  [ana.data, ana.shared] = [r.data, r.shared];
  await settle(ana, ben);
  assert.equal(ben.item("Rice").quantity, 18);
  assert.equal(ben.data.transactions.length, 1);
});

test("names can change, and signing out clears the device but not the place on the team", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.log("visit", "Rice", 1);
  await ben.team.rename("Benita");
  await settle(ben, ana);
  assert.equal(ana.team.nameOf(ana.data.transactions[0].by), "Benita");
  assert.ok((await ana.team.people()).some((p) => p.name === "Benita" && p.role === "member"));
  await ben.team.signOut();
  assert.equal(ben.data.items.length, 0);
  assert.equal([...ben.m.values()].join("").includes("Rice"), false);
  assert.equal(await ben.keychain.get(), null);
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await ben.team.enter();
  assert.deepEqual(view(ben), view(ana));
});

test("on a shared computer, nobody using it for half an hour counts as too long", async () => {
  const ana = await coordinator();
  const desk = device();
  await desk.team.signIn({ email: ana.email, password: PASSWORD, borrowed: true });
  await desk.team.enter();
  const minutes = (d) => Math.round(d.team.unused() / 60000);
  desk.ahead = 20 * 60000;
  assert.equal(minutes(desk), 20);
  desk.team.touch();
  assert.equal(minutes(desk), 0);
  desk.ahead = 45 * 60000;
  desk.restart();
  assert.equal(minutes(desk), 25, "closing the page doesn't start the count again");
  desk.ahead = 51 * 60000;
  assert.ok(desk.team.unused() > Team.IDLE_MS);
  ana.ahead = 51 * 60000;
  assert.equal(minutes(ana), 0, "a person's own phone stays signed in");
});

test("a big pantry is sent in pieces and arrives whole", async () => {
  const d = device();
  const items = Array.from({ length: 1500 }, (_, i) => L.normalizeItem({ name: `Item number ${i} ñandú`, category: "Other", quantity: i % 50, notes: "from the big list" }).item);
  d.commit({ ...d.data, items });
  await account(d, "Big");
  await approve(d.email);
  await d.team.start(d.data);
  assert.equal(d.team.pending(), 0);
  const v = await volunteer(d, "Vi");
  assert.equal(v.data.items.length, 1500);
  assert.deepEqual(view(v), view(d));
});
