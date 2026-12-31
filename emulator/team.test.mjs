// Several people's devices sharing one pantry through Google's emulators. Each
// "device" is the real app code with its own storage; only the screen is missing.
import { createRequire } from "node:module";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Auth, Cloud, PASSWORD, Vault, altered, approve, asOwner, auth, confirmEmail, emailed, freshEmail, resetTwoStep } from "./helpers.mjs";
import { LEAKED, codeFor, standIn } from "./stand-in.mjs";
const require = createRequire(import.meta.url);
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const Sync = require("../sync.js");
const Team = require("../team.js");
const Keychain = require("../keychain.js");
const PAGE = "https://example.org/app/";
const DAY = 86400000;
const google = await standIn();
after(() => google.close());

// Lets a test cut one device's connection, and remembers everything sent.
let noSignal = false;
let sent = null;
let older = false; // sends changes marked the way the version before this one did
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  if (noSignal) return Promise.reject(new TypeError("no connection"));
  if (older && args[1]?.body) args[1] = { ...args[1], body: args[1].body.replace(`"v":{"integerValue":"${Cloud.VERSION}"}`, `"v":{"integerValue":"${Cloud.VERSION - 1}"}`) };
  if (sent) sent.push(`${args[0]} ${args[1]?.body || ""}`);
  return realFetch(...args);
};

/** A phone or laptop, or another tab of the browser on `same`. Turn `online` off to cut its connection. */
function device(same) {
  const m = same?.m || new Map();
  const backend = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const store = S.createStore(backend);
  const d = { m, store, keychain: same?.keychain || Keychain.inMemory(), data: S.emptyData(), shared: null, told: [], busy: false, online: true, ahead: 0, outdated: false };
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
    outdated: async () => d.outdated,
    changed() {},
    told: (t) => d.told.push(t),
  };
  const now = () => Date.now() + d.ahead;
  const open = () => (d.team = Team.create({ config: google.config, store, keychain: d.keychain, host, now }));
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
    const r = type === "visit" ? G.recordVisit(d.data.items, { lines }, new Date(now())) : G.recordBatch(d.data.items, { type, lines, source: "Food bank", reason: "Other", ...more }, new Date(now()));
    assert.deepEqual(r.errors, []);
    d.commit({ ...d.data, items: r.items, transactions: [...d.data.transactions, ...r.transactions] });
  };
  d.count = (name, quantity) => {
    const r = G.setLots(d.data.items, d.item(name).id, [{ expires: "", quantity }], "Shelf count", new Date(now()));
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
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** What the link in the newest email about a forgotten password holds. */
const resetLink = async (email) => ({ mode: "signIn", code: (await emailed(email, "EMAIL_SIGNIN")).code });
/** Every change stored for a pantry, oldest first: [{ id, by }]. */
async function changesOf(space) {
  const { documents } = await asOwner(`/pantries/${space}/changes?pageSize=300`);
  return documents.map((d) => ({ id: d.name.split("/").pop(), by: d.fields.by.stringValue, t: d.fields.t.timestampValue })).sort((a, b) => (a.t < b.t ? -1 : 1));
}
/** What an altered copy of the app could send from this person's device, with the keys they really have. */
async function forge(d, patch, id = Vault.newId()) {
  const kept = await d.keychain.get();
  const { space, root } = await (await Vault.ownLock(kept)).unlock("home", kept.home);
  const { n } = d.saved();
  const [mine] = Vault.unpair((await boxesOf(space, n))[kept.uid]);
  const vault = await Vault.openPantry(space, n, (await Vault.openSeal(kept, root, `key/${space}/${n}/${kept.uid}`, mine)).key);
  const { idToken } = await auth.refresh(kept.refreshToken);
  const nothing = { v: Sync.PATCH_VERSION, at: Sync.nextStamp("", Date.now(), "aaaaaa"), items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} };
  await Cloud.connect(google.config, async () => idToken).add(space, id, n, await vault.lock(`change/${id}/${kept.uid}`, patch && { ...nothing, ...patch }), kept.uid);
}
const fails = (p, kind, words) => assert.rejects(p, (e) => (assert.equal(e.kind, kind, e.stack), words && assert.match(e.message, words), true));
const find = async (lead, d) => (await lead.team.people()).find((p) => p.email === d.email);

async function account(d, name, email = freshEmail(name.toLowerCase()), password = PASSWORD) {
  await d.team.signUp({ name, email, password });
  await confirmEmail(email);
  d.email = email;
  d.password = password;
  return d;
}
/** Set up two-step sign-in. From then on this person's authenticator app is `secret`. */
async function secondStep(d) {
  const s = await d.team.startSecond();
  assert.equal(await d.team.finishSecond(s.session, codeFor(s.key)), true);
  d.secret = s.key;
}
async function coordinator(name = "Ana", d = device()) {
  d.commit({ ...d.data, settings: { ...d.data.settings, pantryName: "Oak Street Pantry" } });
  add(d, "Rice", 20);
  add(d, "Beans", 30);
  await account(d, name);
  await approve(d.email);
  await secondStep(d);
  await d.team.start(d.data);
  return d;
}
/** Type someone's email and password, and then the code from their app if they use one. */
async function signIn(d, who = d, { password = who.password, borrowed } = {}) {
  const next = await d.team.signIn({ email: who.email, password, borrowed });
  assert.equal(next, who.secret ? "code" : "");
  if (next) await d.team.enterCode(codeFor(who.secret));
  return Object.assign(d, { email: who.email, password, secret: who.secret });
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
/** The newcomer reads the code on their screen out, and the coordinator types it. */
const letIn = async (lead, d) => lead.team.approve(d.saved().uid, await d.team.checkCode());
async function volunteer(lead, name) {
  const d = await asker(lead, name);
  await letIn(lead, d);
  await d.team.enter();
  assert.equal(d.team.on(), true);
  return d;
}
/** The same person on another device. */
const another = (d, password = d.password) => signIn(device(), d, { password });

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
  await letIn(ana, ben);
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
  await letIn(ana, ben);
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
    // In readable text a name follows a quote. Without that, scrambled text has a short word in it now and then, by pure chance.
    const readable = s.length < 6 ? `"${s}` : s;
    assert.ok(!wire.includes(readable) && !stored.includes(readable), s);
    assert.ok(!inside.some((b) => b.includes(s)), `${s} inside stored bytes`);
  }
  // Nor does the part of storage any script could read hold a way in.
  assert.deepEqual(Object.keys(ana.saved()).sort(), ["borrowed", "confirmed", "device", "email", "link", "n", "name", "over", "role", "second", "space", "uid", "used", "v"]);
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
  const first = await Vault.openSeal(kept, home.root, `key/${space}/1/${uid}`, Vault.unpair(new Uint8Array(Buffer.from(boxes(await epoch(1))[uid].bytesValue, "base64")))[0]);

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

test("when a volunteer leaves, the lock is changed as soon as a coordinator confirms who they are", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  await fails(ana.team.leave(), "wrong", /only coordinator/);
  await ben.team.leave(true);
  assert.equal(ben.data.items.length, 0);
  await fails(device().team.signIn({ email: ben.email, password: PASSWORD }), "wrong");
  assert.deepEqual((await ana.team.people()).map((p) => p.name), ["Ana", "Cy"]);
  ana.restart();
  await settle(ana);
  // A sign-in from days ago isn't enough to change the lock, but she is told.
  assert.equal(ana.saved().n, 1);
  assert.equal(ana.team.status().stale, true);
  await fails(ana.team.changeLock(), "prove");
  await signIn(ana);
  assert.equal(ana.saved().n, 2);
  assert.equal(ana.team.status().stale, false);
  // Cy's phone hears about it when it next sends something.
  cy.log("visit", "Rice", 1);
  await settle(cy, ana);
  assert.equal(cy.saved().n, 2);
  assert.equal(ana.item("Rice").quantity, 19);
});

/** Someone with full control of the database puts their own public key in a person's record. */
const swapKey = (space, uid, pub) => asOwner(`/pantries/${space}/members/${uid}?updateMask.fieldPaths=pub`, { fields: { pub: { bytesValue: Buffer.from(pub).toString("base64") } } }, "PATCH");
const boxesOf = async (space, n) => Object.fromEntries(Object.entries((await asOwner(`/pantries/${space}/epochs/${n}`)).fields.boxes.mapValue.fields || {}).map(([uid, f]) => [uid, new Uint8Array(Buffer.from(f.bytesValue, "base64"))]));

test("a coordinator types the code a newcomer reads out, so a key swapped on the server is caught", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const { uid, space } = ben.saved();
  const code = await ben.team.checkCode();
  assert.match(code, /^\d{4} \d{4} \d{4}$/);
  assert.equal(await (await another(ben)).team.checkCode(), code, "the same on his other devices");
  await fails(ana.team.approve(uid, ""), "wrong", /12 digits/);
  await fails(ana.team.approve(uid, code.replace(/\d$/, (d) => (Number(d) + 1) % 10)), "wrong", /doesn't match/);
  const { pub } = await ben.keychain.get();
  await swapKey(space, uid, (await Vault.newPerson()).pub);
  await fails(ana.team.approve(uid, code), "wrong", /doesn't match/);
  assert.equal((await find(ana, ben)).role, "waiting");
  assert.deepEqual(Object.keys(await boxesOf(space, 1)), [ana.saved().uid], "and the key was given to nobody");
  await swapKey(space, uid, pub);
  await ana.team.approve(uid, code.replace(/ /g, ""));
  await ben.team.enter();
  assert.deepEqual(view(ben), view(ana));
});

test("an old invite brought back by the server gets nobody in", async () => {
  const ana = await coordinator();
  ana.ahead = -20 * DAY;
  const old = Vault.readLink((await ana.team.newInvite(PAGE)).link).code;
  ana.ahead = 0;
  const { space } = ana.saved();
  const { fields } = await asOwner(`/pantries/${space}/invite/now`);
  await ana.team.newInvite(PAGE);
  // Someone who holds the old link and controls the database makes the old invite look open, and asks with it.
  await asOwner(`/pantries/${space}/invite/now`, { fields: { ...fields, until: { timestampValue: new Date(Date.now() + DAY).toISOString() } } }, "PATCH");
  const spy = await Vault.newPerson();
  const uid = "madeUpAccount00000000000000001";
  const text = (stringValue) => ({ stringValue });
  await asOwner(`/pantries/${space}/members/${uid}`, { fields: { role: text("waiting"), email: text("new.volunteer@example.org"), pub: { bytesValue: Buffer.from(spy.pub).toString("base64") }, invite: fields.id, name: { bytesValue: "" }, k: { integerValue: "0" }, welcome: { bytesValue: "" }, log: text("") } }, "PATCH");
  await fails(ana.team.approve(uid, await Vault.checkCode(space, uid, old, spy.pub)), "wrong", /ran out/);
  assert.deepEqual(Object.keys(await boxesOf(space, 1)), [ana.saved().uid]);
  assert.equal((await ana.team.invite(PAGE)).link, "", "and the coordinator isn't shown it as open");
});

test("someone who was removed can't get back in through a teammate's email", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  const { space } = ana.saved();
  // Everything Ben could copy out of his own browser while he was on the team.
  const kept = await ben.keychain.get();
  const { root } = await (await Vault.ownLock(kept)).unlock("home", kept.home);
  const [mine] = Vault.unpair((await boxesOf(space, 1))[kept.uid]);
  const first = await Vault.openPantry(space, 1, (await Vault.openSeal(kept, root, `key/${space}/1/${kept.uid}`, mine)).key);
  await ana.team.remove(kept.uid);
  // Then he gets into Cy's email, signs in with a link from there, and puts his own key in Cy's record.
  await auth.sendReset(cy.email);
  const { idToken } = await auth.openLink(cy.email, (await resetLink(cy.email)).code);
  const { uid } = Auth.claims(idToken);
  const asCy = Cloud.connect(google.config, async () => idToken);
  const thief = await Vault.newPerson();
  const label = `pub/${uid}`;
  const bad = Vault.pair(await Vault.seal(thief.pub, root, `key/${space}/2/${uid}`, { key: Vault.newKey() }), await first.lock(label, Vault.toText(thief.pub)));
  await asCy.changeKey(space, { uid }, 2, { pub: thief.pub, sealed: bad, person: { box: new Uint8Array(1), home: new Uint8Array(0) }, log: Vault.newId() });
  // The coordinator opens the app, types the password, and later removes someone else.
  ana.restart();
  await signIn(ana);
  assert.equal((await find(ana, cy)).unsure, true, "the coordinator is told that something is off");
  assert.equal((await find(ana, ana)).unsure, false);
  const dee = await volunteer(ana, "Dee");
  await ana.team.remove(dee.saved().uid);
  assert.equal(ana.saved().n, 3);
  const { boxes } = await asCy.epoch(space, 3);
  assert.deepEqual(Object.keys(boxes), [ana.saved().uid], "nobody seals the new key to a public key that nobody on the team has vouched for");
  // Cy is let back in like anyone else, and Ben's key is out for good.
  await ana.team.remove(uid);
  await cy.team.resetPassword(cy.email);
  await cy.team.finishReset(await resetLink(cy.email), cy.email, "cy has a new password now");
  assert.deepEqual([cy.team.on(), cy.data.items.length], [false, 0], "his phone is cleared, since he was removed");
  cy.team.openLink((await ana.team.newInvite(PAGE)).link);
  await cy.team.signIn({ email: cy.email, password: "cy has a new password now" });
  await cy.team.ask();
  await letIn(ana, cy);
  await cy.team.enter();
  assert.deepEqual(view(cy), view(ana));
  assert.equal((await find(ana, cy)).unsure, false);
});

test("someone whose public key was swapped on the server keeps their inventory and can be let in again", async () => {
  const ana = await coordinator();
  const cy = await volunteer(ana, "Cy");
  const { uid, space } = cy.saved();
  await swapKey(space, uid, (await Vault.newPerson()).pub);
  const dee = await volunteer(ana, "Dee");
  await ana.team.remove(dee.saved().uid);
  assert.deepEqual(Object.keys(await boxesOf(space, 2)), [ana.saved().uid]);
  cy.restart();
  await cy.sync();
  assert.equal(cy.team.on(), false);
  assert.match(cy.told.at(-1), /new invite link/);
  assert.equal(cy.item("Rice").quantity, 20, "nothing is lost");
  await cy.team.signIn({ email: cy.email, password: PASSWORD });
  cy.team.openLink((await ana.team.newInvite(PAGE)).link);
  await cy.team.ask();
  await letIn(ana, cy);
  await cy.team.enter();
  cy.log("visit", "Rice", 1);
  await settle(cy, ana);
  assert.equal(ana.item("Rice").quantity, 19);
});

test("two coordinators changing who has access at the same moment leave nobody out", async () => {
  const ana = await coordinator();
  const bo = await volunteer(ana, "Bo");
  await ana.team.setRole(bo.saved().uid, "lead");
  bo.restart();
  await signIn(bo);
  await secondStep(bo);
  const [cy, dee, eve] = [await volunteer(ana, "Cy"), await asker(ana, "Dee"), await asker(ana, "Eve")];
  const fetchNow = globalThis.fetch;
  /** Just before the first request that `is` true for, let something else happen. */
  const meanwhile = async (is, other, main) => {
    let armed = true;
    globalThis.fetch = async (url, o) => {
      if (armed && is(String(url), String(o?.body))) {
        armed = false;
        await other();
      }
      return fetchNow(url, o);
    };
    await main();
    globalThis.fetch = fetchNow;
    assert.equal(armed, false, "they really crossed");
  };
  const commits = (url, body, what) => url.includes(":commit") && body.includes(what);
  // Ana has already sealed a new key to everyone when Bo lets Dee in.
  await meanwhile((u, b) => commits(u, b, "epochs/2"), () => letIn(bo, dee), () => ana.team.remove(cy.saved().uid));
  await dee.team.enter();
  assert.equal(dee.saved().n, 2);
  // Bo has already sealed the key to Eve when Ana changes it.
  await ana.team.newInvite(PAGE);
  const link = (await ana.team.invite(PAGE)).link;
  await eve.team.takeBack();
  eve.team.openLink(link);
  await eve.team.ask();
  await meanwhile((u, b) => commits(u, b, "epochs/2") && b.includes("approve"), () => ana.team.changeLock(), () => letIn(bo, eve));
  await eve.team.enter();
  assert.equal(eve.saved().n, 3);
  for (const d of [dee, eve]) d.log("visit", "Rice", 1);
  await settle(ana, bo, dee, eve);
  assert.equal(bo.item("Rice").quantity, 18);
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
  await letIn(ana, one);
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
  assert.equal(await ben.team.resetPassword(` ${ben.email} `), "open");
  const link = await resetLink(ben.email);
  assert.equal((await ben.team.readEmailLink(link.code)).does, "EMAIL_SIGNIN");
  const next = "a completely new password";
  // Neither of these uses the link up.
  await fails(ben.team.finishReset(link, ben.email, "too short"), "wrong", /at least 15/);
  await fails(ben.team.finishReset(link, ana.email, next), "wrong", /This device is signed in as ben/);
  assert.equal(await ben.team.finishReset(link, ` ${ben.email} `, next), "");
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
  const link = await resetLink(ben.email);
  await fails(thief.team.finishReset(link, ana.email, "the attacker's password"), "wrong", /sent to a different email address/);
  await thief.team.finishReset(link, ben.email, "the attacker's password");
  assert.equal(thief.team.who().role, "");
  assert.match(thief.told[0], /old key can't be opened/);
  assert.equal(thief.data.items.length, 0);
  assert.equal(thief.team.on(), false);
  // Ben takes his account back, and his own phone still has what it needs.
  await ben.team.resetPassword(ben.email);
  await ben.team.finishReset(await resetLink(ben.email), ben.email, "ben has a new password now");
  ben.restart();
  await settle(ben);
  assert.deepEqual(view(ben), view(ana));
});

test("a forgotten password and no signed-in device left: a coordinator lets the person in again", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  // Ben's phone is gone, and with it the only place where his old key was open.
  const laptop = device();
  await laptop.team.resetPassword(ben.email);
  await laptop.team.finishReset(await resetLink(ben.email), ben.email, "a completely new password");
  assert.deepEqual([laptop.team.on(), laptop.data.items.length], [false, 0]);
  assert.equal(laptop.team.openLink((await ana.team.newInvite(PAGE)).link), true);
  await laptop.team.ask("Ben");
  await letIn(ana, laptop);
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
  laptop.log("visit", "Rice", 1);
  await settle(laptop, ana);
  assert.equal(ana.item("Rice").quantity, 17);
  assert.equal((await ana.team.people()).filter((p) => p.uid === laptop.saved().uid).length, 1, "still one person, not two");
});

test("changing a password keeps the pantry open here and signs out everywhere else", async () => {
  const ana = await coordinator();
  const laptop = await another(ana);
  await laptop.team.enter();
  await new Promise((r) => setTimeout(r, 1100)); // Google counts sign-ins by the second
  const next = "something entirely different";
  await fails(ana.team.changePassword("short"), "wrong", /at least 15/);
  assert.equal(await ana.team.changePassword(next), "code");
  // The inventory stays open meanwhile. Only managing the team waits for the code.
  ana.log("visit", "Rice", 1);
  await settle(ana);
  await fails(ana.team.people(), "wrong", /two-step sign-in/);
  await ana.team.enterCode(codeFor(ana.secret));
  assert.equal((await ana.team.people()).length, 1);
  laptop.restart();
  assert.equal(await laptop.sync(), "signed-out");
  await signIn(laptop, ana, { password: next });
  await settle(laptop);
  assert.deepEqual(view(laptop), view(ana));
  const phone = await another(ana, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
});

test("a new password asks for no code when Google's new sign-in still counts as two-step", async () => {
  const ana = await coordinator();
  google.keeps = true;
  assert.equal(await ana.team.changePassword("something entirely different"), "");
  google.keeps = false;
  assert.equal(ana.team.needsCode(), false);
  assert.equal((await ana.team.people()).length, 1);
});

/** Google's answers to requests that `is` true for, until the returned function is called. */
function instead(is, answer) {
  const fetchNow = globalThis.fetch;
  globalThis.fetch = (url, o) => (is(String(url), String(o?.body)) ? answer() : fetchNow(url, o));
  return () => (globalThis.fetch = fetchNow);
}
const cutOff = () => Promise.reject(new TypeError("cut off"));
const busy = async () => new Response(JSON.stringify({ error: { status: "UNAVAILABLE" } }), { status: 503 });

test("a password change that is cut short can always be finished", async () => {
  const ana = await coordinator();
  // Before Google heard about it, nothing has changed.
  let back = instead((url) => url.includes("accounts:update"), cutOff);
  await fails(ana.team.changePassword("something entirely different"), "offline");
  back();
  const phone = await another(ana);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
  // After that only the new password works, and this device still holds what opens the pantry.
  back = instead((url, body) => url.includes(":commit") && body.includes("rekey"), cutOff);
  await fails(ana.team.changePassword("something entirely different"), "offline", /Sign in again here/);
  back();
  ana.restart();
  ana.log("visit", "Rice", 1);
  assert.equal(await ana.sync(), "signed-out");
  assert.equal(ana.item("Rice").quantity, 19, "nothing is lost meanwhile");
  await fails(device().team.signIn({ email: ana.email, password: PASSWORD }), "wrong");
  await signIn(ana, ana, { password: "something entirely different" });
  await settle(ana);
  const laptop = await another(ana, "something entirely different");
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
});

test("after a password change, the old password opens nothing that was stored", async () => {
  const ana = await coordinator();
  const { uid } = ana.saved();
  const boxNow = async () => new Uint8Array(Buffer.from((await asOwner(`/people/${uid}`)).fields.box.bytesValue, "base64"));
  const stored = [];
  const fetchNow = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    const r = await fetchNow(url, o);
    if (String(url).includes(":commit") && String(o?.body).includes(`/people/${uid}`)) stored.push(await asOwner(`/people/${uid}`));
    return r;
  };
  await ana.team.changePassword("something entirely different");
  globalThis.fetch = fetchNow;
  const { wrap } = await Vault.fromPassword(ana.email, PASSWORD);
  const { pub } = await ana.keychain.get();
  assert.ok(stored.length);
  for (const { fields } of stored) {
    for (const [name, f] of Object.entries(fields)) {
      const got = await Vault.unwrapPerson(wrap, uid, new Uint8Array(Buffer.from(f.bytesValue, "base64"))).catch(() => null);
      assert.ok(!got || Vault.toText(got.pub) !== Vault.toText(pub), `${name} holds the new key under the old password`);
    }
  }
  await assert.rejects(Vault.unwrapPerson(wrap, uid, await boxNow()));
});

test("a password reset on a new computer first: the phone that holds the key hands it over when it signs in", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const next = "a completely new password";
  const laptop = device();
  await laptop.team.resetPassword(ben.email);
  await laptop.team.finishReset(await resetLink(ben.email), ben.email, next, true);
  assert.deepEqual([laptop.team.who().role, laptop.team.who().borrowed], ["", true]);
  await ben.team.signIn({ email: ben.email, password: next });
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 18);
  // From then on his other devices open it too, the laptop included.
  await laptop.team.signIn({ email: ben.email, password: next });
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
  assert.equal((await find(ana, ben)).unsure, false);
});

test("a busy moment while the key is handed over doesn't throw the key away", async () => {
  const ana = await coordinator();
  const next = "a completely new password";
  await ana.team.resetPassword(ana.email);
  const back = instead((url, body) => url.includes(":commit") && body.includes("rekey"), busy);
  assert.equal(await ana.team.finishReset(await resetLink(ana.email), ana.email, next), "code");
  await assert.rejects(ana.team.enterCode(codeFor(ana.secret)), (e) => e.saved === true && /new password is saved.*sign in with it/.test(e.message));
  back();
  await signIn(ana, ana, { password: next });
  await settle(ana);
  const phone = await another(ana, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
});

test("a reset that is cut off while the new password is sent says that it may or may not have worked", async () => {
  const ana = await coordinator();
  await ana.team.resetPassword(ana.email);
  const back = instead((url) => url.includes("accounts:update"), cutOff);
  assert.equal(await ana.team.finishReset(await resetLink(ana.email), ana.email, "a completely new password"), "code");
  await fails(ana.team.enterCode(codeFor(ana.secret)), "offline", /may or may not have changed.*ask for another link/);
  back();
  await settle(ana);
});

test("when Google has no links left for the day, one that is copied and pasted sets the password", async () => {
  const ana = await coordinator();
  google.spent.add(ana.email);
  assert.equal(await ana.team.resetPassword(ana.email), "copy");
  const { code } = await emailed(ana.email, "PASSWORD_RESET");
  assert.deepEqual(await ana.team.readEmailLink(code), { email: ana.email, does: "PASSWORD_RESET" });
  const next = "a completely new password";
  assert.equal(await ana.team.finishReset({ mode: "resetPassword", code }, ana.email, next), "code");
  await ana.team.enterCode(codeFor(ana.secret));
  await settle(ana);
  const phone = await another(ana, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
});

test("changing a password while waiting to be let in means asking again with the new key", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Ben");
  const code = await ben.team.checkCode();
  await ben.team.changePassword("something entirely different");
  assert.equal(ben.team.who().link, true);
  await ben.team.ask();
  assert.notEqual(await ben.team.checkCode(), code);
  await fails(ana.team.approve(ben.saved().uid, code), "wrong", /doesn't match/);
  await letIn(ana, ben);
  await ben.team.enter();
  assert.deepEqual(view(ben), view(ana));
});

test("when Google has cancelled a sign-in, the inventory is hidden until the password is typed", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const lost = await another(ben);
  await lost.team.enter();
  assert.equal(lost.team.who().over, false);
  await new Promise((r) => setTimeout(r, 1100)); // Google counts sign-ins by the second
  await ben.team.changePassword("something entirely different");
  lost.restart();
  assert.equal(await lost.sync(), "signed-out");
  assert.equal(lost.team.who().over, true);
  lost.restart();
  assert.equal(lost.team.who().over, true, "opening the app again doesn't bring it back");
  // The same goes for a sign-in that Google itself refuses, as when an account is switched off.
  const tablet = await another(ben, "something entirely different");
  await tablet.team.enter();
  tablet.restart();
  const back = instead((url) => url.includes("/v1/token"), async () => new Response(JSON.stringify({ error: { message: "USER_DISABLED" } }), { status: 400 }));
  assert.equal(await tablet.sync(), "signed-out");
  back();
  assert.equal(tablet.team.who().over, true);
  // No connection isn't the same thing: work goes on.
  ben.online = false;
  ben.restart();
  assert.equal(await ben.sync(), "offline");
  assert.equal(ben.team.who().over, false);
  // Nothing was deleted, so nobody loses the only copy, or a change that hadn't been sent.
  assert.equal(lost.item("Rice").quantity, 20);
  await lost.team.signIn({ email: ben.email, password: "something entirely different" });
  assert.equal(lost.team.who().over, false);
  assert.equal(await lost.sync(), "ok");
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
  await fails(ana.team.approve(uid, "0".repeat(12)), "prove");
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
  await fails(ana.team.approve(uid, "0".repeat(12)), "prove");
  await signIn(ana);
  await letIn(ana, ben);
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
  assert.equal(ben.team.who().over, true, "and the inventory is hidden until then");
  assert.equal(ben.team.pending(), 1);
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 19);
});

test("nobody can start sharing without two-step sign-in, and after that the password alone gets nobody in", async () => {
  const ana = device();
  add(ana, "Rice", 20);
  await account(ana, "Ana");
  await approve(ana.email);
  await fails(ana.team.start(ana.data), "wrong", /two-step sign-in first/);
  assert.equal(ana.team.on(), false);
  const s = await ana.team.startSecond();
  assert.match(s.link, /^otpauth:\/\/totp\/Pantry%20Tracker%3A.*secret=[A-Z2-7]{32}&issuer=Pantry%20Tracker$/);
  await fails(ana.team.finishSecond(s.session, "000000"), "wrong", /code isn't right/);
  assert.equal(await ana.team.finishSecond(s.session, codeFor(s.key)), true);
  assert.equal(ana.team.who().second, true);
  assert.equal(await ana.team.startSecond(), null, "nothing left to set up");
  await ana.team.start(ana.data);
  assert.equal((await ana.team.people()).length, 1);

  const laptop = device();
  assert.equal(await laptop.team.signIn({ email: ana.email, password: PASSWORD }), "code");
  assert.equal(laptop.team.who(), null, "nothing is opened yet");
  assert.equal(await laptop.keychain.get(), null);
  await fails(laptop.team.enterCode("123456"), "wrong", /code isn't right/);
  const [a, b] = [codeFor(s.key).slice(0, 3), codeFor(s.key).slice(3)];
  await laptop.team.enterCode(`${a} ${b}`);
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(ana));
  assert.equal((await laptop.team.people()).length, 1);
  // Closing the app and opening it again keeps the second step.
  laptop.restart();
  assert.equal(laptop.team.who().second, true);
  assert.equal((await laptop.team.people()).length, 1);
});

test("someone made a coordinator logs food as before, and manages people once two-step sign-in is on", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await asker(ana, "Cy");
  await ana.team.setRole(ben.saved().uid, "lead");
  ben.restart();
  await signIn(ben);
  ben.log("visit", "Rice", 1);
  await settle(ben, ana);
  assert.deepEqual([ben.team.who().role, ben.team.who().second, ana.item("Rice").quantity], ["lead", false, 19]);
  const { uid } = ana.saved();
  const t = ben.team;
  for (const [what, step] of Object.entries({
    people: () => t.people(),
    history: () => t.history(),
    invite: () => t.invite(PAGE),
    newInvite: () => t.newInvite(PAGE),
    cancelInvite: () => t.cancelInvite(),
    approve: () => t.approve(cy.saved().uid, "0".repeat(12)),
    turnAway: () => t.turnAway(cy.saved().uid),
    remove: () => t.remove(uid),
    setRole: () => t.setRole(uid, "member"),
    changeLock: () => t.changeLock(),
    leave: () => t.leave(),
    stopForAll: () => t.stopForAll(),
  })) {
    await fails(step(), "wrong", /two-step sign-in/).catch((e) => assert.fail(`${what}: ${e.message}`));
  }
  assert.deepEqual([await t.countAsked(), t.on(), (await ana.team.people()).length], [0, true, 3]);
  await secondStep(ben);
  assert.equal((await t.people()).length, 3);
  assert.equal(await t.countAsked(), 1);
  await letIn(ben, cy);
});

test("a device hears within a minute that its person became a coordinator, or stopped being one", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  await secondStep(ben);
  await settle(ben);
  const { uid } = ben.saved();
  const later = async () => {
    ben.ahead += 60000;
    await settle(ben);
    return ben.team.who().role;
  };
  await ana.team.setRole(uid, "lead");
  assert.equal(await later(), "lead");
  assert.equal((await ben.team.people()).length, 2, "and he can manage the team, without opening the app again");
  await ana.team.setRole(uid, "member");
  assert.equal(await later(), "member");
});

test("a device that signed in before two-step sign-in was set up needs the password and a code, not a second app entry", async () => {
  const ana = await account(device(), "Ana");
  const phone = await another(ana);
  await approve(ana.email);
  await secondStep(ana);
  // Her phone hasn't heard, and she presses the button to set it up there too.
  assert.equal(phone.team.who().second, false);
  await fails(phone.team.startSecond(), "prove", /already uses two-step sign-in/);
  await signIn(phone, ana);
  assert.equal(await phone.team.startSecond(), null);
  await phone.team.start(phone.data);
  assert.equal(phone.team.on(), true);
});

test("another tab hears that two-step sign-in was set up", async () => {
  const ana = await account(device(), "Ana");
  const tab = device(ana);
  await approve(ana.email);
  assert.equal(await tab.team.mayStart(), true);
  await secondStep(ana);
  tab.team.reread();
  assert.equal(tab.team.who().second, true);
  await tab.team.start(tab.data);
  assert.equal(tab.team.on(), true);
});

test("when Google's answer doesn't say that a code was used, signing in once more settles it", async () => {
  const ana = await account(device(), "Ana");
  await approve(ana.email);
  google.terse = true;
  const s = await ana.team.startSecond();
  assert.equal(await ana.team.finishSecond(s.session, codeFor(s.key)), false);
  google.terse = false;
  ana.secret = s.key;
  assert.equal(ana.team.who().second, false);
  await fails(ana.team.start(ana.data), "wrong", /two-step sign-in first/);
  await signIn(ana);
  assert.equal(ana.team.who().second, true);
  await ana.team.start(ana.data);
});

test("turning two-step sign-in off takes away what only a coordinator can do", async () => {
  const ana = await coordinator();
  await ana.team.dropSecond();
  assert.equal(ana.team.who().second, false);
  await fails(ana.team.newInvite(PAGE), "wrong", /two-step sign-in/);
  ana.log("visit", "Rice", 1);
  await settle(ana);
  await secondStep(ana);
  assert.ok((await ana.team.newInvite(PAGE)).link);
});

test("a coordinator loses the phone with their codes: the owner of the site turns them off, and only the password is needed to start again", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.log("visit", "Rice", 2);
  await settle(ben);
  const { email, password } = ana;
  const next = device();
  assert.equal(await next.team.signIn({ email, password }), "code");

  await resetTwoStep(email, google.address);
  // Whoever has the lost phone doesn't see the inventory any more.
  ana.ahead = 3600000;
  assert.equal(await ana.sync(), "signed-out");
  assert.equal(ana.team.who().over, true);
  // On the new phone everything is there again, but nobody can be let in or removed with only a password.
  await signIn(next, { email, password });
  await next.team.enter();
  assert.deepEqual(view(next), view(ben));
  await fails(next.team.people(), "wrong", /two-step sign-in/);
  await secondStep(next);
  assert.equal((await next.team.people()).length, 2);
  assert.equal(await device().team.signIn({ email, password }), "code");
});

test("if Google ends the sign-in when two-step sign-in is turned off, the password opens everything again", async () => {
  const ana = await coordinator();
  google.terse = true;
  await fails(ana.team.dropSecond(), "signed-out");
  google.terse = false;
  ana.secret = undefined;
  assert.equal(ana.team.who().over, true, "the inventory is hidden until then");
  await signIn(ana);
  assert.deepEqual([ana.team.who().over, ana.team.who().second, ana.item("Rice").quantity], [false, false, 20]);
  await settle(ana);
  await ana.team.dropSecond(); // there is nothing left to turn off, and that is fine
});

test("with two-step sign-in, a link from someone's email isn't enough to set a new password", async () => {
  const ana = await coordinator();
  // Someone reads her email.
  const thief = device();
  await thief.team.resetPassword(ana.email);
  assert.equal(await thief.team.finishReset(await resetLink(ana.email), ana.email, "the thief's own password"), "code");
  await fails(thief.team.enterCode("123456"), "wrong", /code isn't right/);
  assert.deepEqual([thief.team.who(), await thief.keychain.get()], [null, null]);
  thief.ahead = 5 * 60000;
  await fails(thief.team.enterCode(codeFor(ana.secret)), "wrong", /your password wasn't changed/);
  assert.equal(await device().team.signIn({ email: ana.email, password: PASSWORD }), "code", "the old password still works");
  // She has the code, so she can.
  const next = "a completely new password";
  await ana.team.resetPassword(ana.email);
  assert.equal(await ana.team.finishReset(await resetLink(ana.email), ana.email, next), "code");
  await ana.team.enterCode(codeFor(ana.secret));
  ana.log("visit", "Rice", 1);
  await settle(ana);
  await fails(device().team.signIn({ email: ana.email, password: PASSWORD }), "wrong");
  const phone = await another(ana, next);
  await phone.team.enter();
  assert.deepEqual(view(phone), view(ana));
  assert.equal((await phone.team.people()).length, 1);
  // On a shared computer it signs itself out, however someone signed in.
  const desk = device();
  await desk.team.resetPassword(ana.email);
  await desk.team.finishReset(await resetLink(ana.email), ana.email, "yet another password", true);
  await desk.team.enterCode(codeFor(ana.secret));
  assert.equal(desk.team.who().borrowed, true);
});

test("two-step sign-in on a site where it hasn't been switched on says so", async () => {
  const ana = await account(device(), "Ana");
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
  assert.equal(await d.team.mayStart(), false);
  await secondStep(d);
  await fails(d.team.start(d.data), "refused", /isn't approved/);
  await approve(email);
  assert.equal(await d.team.mayStart(), true);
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

test("leaving on one device clears the others", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const tablet = await another(ben);
  await tablet.team.enter();
  await ben.team.leave();
  await tablet.sync();
  assert.deepEqual([tablet.team.on(), tablet.data.items.length, tablet.saved()], [false, 0, null]);
  assert.match(tablet.told.at(-1), /left/);
});

test("a device that hears late that sharing ended doesn't undo a move to another pantry", async () => {
  const ana = await coordinator();
  const dan = await coordinator("Dan");
  const ben = await volunteer(ana, "Ben");
  const tablet = await another(ben);
  await tablet.team.enter();
  await ana.team.stopForAll();
  await ben.sync();
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  ben.team.openLink((await dan.team.newInvite(PAGE)).link);
  await ben.team.ask();
  await letIn(dan, ben);
  await ben.team.enter();
  await tablet.sync();
  assert.deepEqual([tablet.team.on(), tablet.item("Rice").quantity], [false, 20]);
  const laptop = await another(ben);
  assert.equal(laptop.team.who().role, "member");
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(dan));
});

test("turning sharing off from a shared computer keeps the copy, because it could be the last one", async () => {
  const desk = device();
  await coordinator("Ana", desk);
  desk.team.touch();
  await signIn(desk, desk, { borrowed: true });
  await desk.team.stopForAll();
  assert.deepEqual([desk.team.on(), desk.item("Rice").quantity], [false, 20]);
  assert.match(desk.told.at(-1), /still has a copy/);
});

test("when sharing is turned off, a shared computer keeps nothing", async () => {
  const ana = await coordinator();
  const desk = device();
  await signIn(desk, ana, { borrowed: true });
  await desk.team.enter();
  await ana.team.stopForAll();
  await desk.sync();
  assert.deepEqual([desk.team.on(), desk.data.items.length, await desk.keychain.get()], [false, 0, null]);
  assert.equal(ana.item("Rice").quantity, 20);
});

test("a link to another pantry doesn't move someone who is already on a team", async () => {
  const dan = await coordinator("Dan");
  const mal = await coordinator("Mal");
  const { link } = await mal.team.newInvite(PAGE);
  // Opened before signing in.
  const laptop = device();
  laptop.team.openLink(link);
  await signIn(laptop, dan);
  assert.match(laptop.told.at(-1), /already on a pantry's team/);
  assert.equal(laptop.team.who().link, false);
  await laptop.team.enter();
  assert.deepEqual(view(laptop), view(dan));
  // Or on a device that hasn't heard yet that he joined a team somewhere else.
  const eli = device();
  await account(eli, "Eli");
  const phone = await another(eli);
  eli.team.openLink((await dan.team.newInvite(PAGE)).link);
  await eli.team.ask();
  await letIn(dan, eli);
  await eli.team.enter();
  phone.team.openLink(link);
  await fails(phone.team.ask(), "wrong", /already on a pantry's team/);
  assert.equal(await eli.sync(), "ok");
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
  await pause(400);
  ben.log("visit", "Rice", 2);
  await settle(ana, ben);
  assert.equal(ana.item("Rice").quantity, 10);
  assert.deepEqual(view(ben), view(ana));
});

test("what a phone logged offline with its clock days ahead ends up at the right time, the same for everyone", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ana.log("visit", "Beans", 5);
  await settle(ana, ben);
  ben.online = false;
  ben.ahead = 3 * DAY;
  ben.count("Rice", 12);
  ben.log("visit", "Beans", 1);
  assert.equal(await ben.sync(), "offline");
  await pause(20);
  // Meanwhile Ana hands out two of the bags that Ben counted.
  ana.log("visit", "Rice", 2);
  await ana.sync();
  ben.online = true;
  ben.restart();
  await settle(ben, ana);
  assert.deepEqual([ana.item("Rice").quantity, ana.item("Beans").quantity], [10, 24]);
  assert.equal(ana.team.status().unreadable, 0);
  assert.deepEqual(ben.data.transactions, ana.data.transactions);
  assert.deepEqual(view(ben), view(ana));
  assert.ok(ana.data.transactions.every((t) => Date.parse(t.recordedAt) <= Date.now()), "nothing in the history is from the future");
  assert.equal(ben.team.pending(), 0);

  // If the clock goes further wrong afterwards, a count still comes after everything Ben had seen when he made it.
  ana.log("visit", "Rice", 3);
  await settle(ana, ben);
  ben.online = false;
  ben.ahead = 4 * DAY;
  ben.count("Rice", 5);
  ben.ahead = 9 * DAY;
  await ben.sync();
  ben.online = true;
  await settle(ben, ana);
  assert.deepEqual([ana.item("Rice").quantity, ben.item("Rice").quantity], [5, 5]);
});

test("a change that arrived although its answer got lost isn't counted twice when a wrong clock is put right", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.ahead = 5 * 60000;
  ben.log("visit", "Rice", 1);
  const [waiting] = ben.shared.outbox;
  await ben.sync();
  // As if the answer never came, and the clock went further wrong after that.
  ben.shared = { ...ben.shared, outbox: [waiting] };
  ben.ahead = 3 * DAY;
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  assert.deepEqual([ben.item("Rice").quantity, ana.item("Rice").quantity], [17, 17]);
  assert.equal((await changesOf(ana.saved().space)).filter((c) => c.by === ben.saved().uid).length, 2, "one for each visit");
});

test("a change that was stored with a time nobody accepts is sent again with the right one", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.ahead = 3 * DAY;
  ben.log("visit", "Rice", 1);
  const [{ id, patch }] = ben.shared.outbox;
  await forge(ben, patch, id);
  await settle(ben, ana);
  assert.deepEqual([ben.item("Rice").quantity, ana.item("Rice").quantity], [19, 19]);
  assert.deepEqual([ben.team.status().unreadable, ana.team.status().unreadable], [1, 1]);
});

test("only what a phone logged while its clock was wrong is moved", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ana.log("visit", "Rice", 2);
  await ana.sync();
  await pause(20);
  // Ben hasn't heard about that visit yet, but he counts after it, so his count already includes it.
  ben.count("Rice", 12);
  ben.ahead = 3 * DAY;
  ben.log("visit", "Beans", 1);
  await settle(ben, ana);
  for (const d of [ana, ben]) assert.deepEqual([d.item("Rice").quantity, d.item("Beans").quantity, d.team.pending()], [12, 29, 0]);

  // If the clock is right again by the time the phone is back online, all anyone knows is that it isn't the future.
  ben.ahead = 3 * DAY;
  ben.count("Beans", 5);
  ben.ahead = 0;
  await settle(ben, ana);
  for (const d of [ana, ben]) assert.deepEqual([d.item("Beans").quantity, d.team.pending()], [5, 0]);
});

test("putting a wrong clock right waits until nobody is in the middle of an edit", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.ahead = 3 * DAY;
  ben.log("visit", "Rice", 1);
  ben.busy = true;
  await ben.sync();
  assert.equal(ben.team.pending(), 1);
  await ana.sync();
  assert.equal(ana.item("Rice").quantity, 20);
  ben.busy = false;
  await settle(ben, ana);
  assert.deepEqual([ben.team.pending(), ana.item("Rice").quantity], [0, 19]);
});

test("sharing can start on a computer whose clock is days off", async () => {
  for (const ahead of [3 * DAY, -3 * DAY]) {
    const d = device();
    d.ahead = ahead;
    const ana = await coordinator("Ana", d);
    ana.log("visit", "Rice", 1);
    const ben = await volunteer(ana, "Ben");
    await settle(ana, ben);
    assert.deepEqual([ben.item("Rice").quantity, ben.team.status().unreadable], [19, 0]);
    assert.deepEqual(view(ben), view(ana));
    ben.count("Rice", 7);
    await settle(ben, ana);
    assert.equal(ana.item("Rice").quantity, 7);
  }
});

test("a change that claims to be from the future is refused, so it can't drown out what others do", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const { id } = ana.item("Rice");
  await forge(ben, { at: Sync.nextStamp("", Date.now() + 365 * DAY, "aaaaaa"), items: { [id]: { set: { name: "Nothing" }, count: [["", 999]] } }, settings: { pantryName: "Ben's Pantry" } });
  await settle(ana, ben);
  assert.deepEqual([ana.item("Rice").quantity, ana.data.settings.pantryName], [20, "Oak Street Pantry"]);
  assert.equal(ana.team.status().unreadable, 1, "and the coordinator can see that something was off");
  ana.count("Rice", 12);
  await settle(ana, ben);
  assert.equal(ben.item("Rice").quantity, 12);
});

test("nothing that an altered app sends stops anyone else's app", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const { id } = ana.item("Rice");
  const odd = { toString: null };
  await forge(ben, { v: 99 });
  await forge(ben, null);
  await forge(ben, { items: { [id]: { set: { name: odd, category: odd, notes: [odd], barcodes: odd, nutrition: 3 }, count: odd, delta: [[odd, odd]] }, constructor: { add: 1, set: odd } }, tx: [odd, { id: "x", itemId: odd }], txDel: odd, bags: { a: odd, b: { name: odd, lines: [odd] } }, settings: { pantryName: odd } });
  ana.log("visit", "Rice", 1);
  await settle(ana, ben);
  for (const d of [ana, ben]) assert.deepEqual([d.item("Rice").quantity, d.team.status().state], [19, "ok"]);
  assert.equal(ana.team.status().unreadable, 2);
  const cy = await volunteer(ana, "Cy");
  assert.deepEqual(view(cy), view(ana), "not even for someone new");
});

test("whatever an altered app does to the shared history shows under the account that did it", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const cy = await volunteer(ana, "Cy");
  ana.log("visit", "Rice", 5);
  await settle(ana, cy);
  const [visit] = ana.data.transactions;
  const { id } = ana.item("Rice");
  const me = ben.saved().uid;
  // Takes food without an entry, makes a visit disappear, and passes something off as being from before sharing began.
  await forge(ben, { items: { [id]: { delta: [["", -3]] } } });
  await forge(ben, { txDel: [visit.id] });
  await forge(ben, { start: 1, tx: [{ ...visit, id: "t-made-up", by: ana.saved().uid, delta: -4 }], items: { [id]: { delta: [["", -4]] } } });
  await settle(ana, cy);
  for (const d of [ana, cy]) {
    const { undone, other } = d.team.trail();
    assert.deepEqual(undone.map((u) => [u.entry.id, u.entry.by, u.by]), [[visit.id, ana.saved().uid, me]]);
    assert.deepEqual(other.map((o) => [o.by, o.start, o.items.map((i) => [i.name, i.kind, i.quantity])]), [
      [me, false, [["Rice", "change", -5]]],
      [me, false, [["Rice", "change", -3]]],
      [ana.saved().uid, true, [["Beans", "add", 30], ["Rice", "add", 20]].sort((a, b) => (d.item(a[0]).id < d.item(b[0]).id ? -1 : 1))],
    ]);
    const [t] = d.data.transactions;
    assert.deepEqual([t.id, t.by, t.before], ["t-made-up", me, 1]);
  }
  // His app leaves his name out as well. The coordinator sees his email, which Google has checked, and nobody sees nothing.
  assert.equal(ana.team.nameOf(me), ben.email);
  assert.equal(cy.team.nameOf(me), `Someone without a name (${me.slice(0, 4)})`);
  ana.restart();
  await ana.sync();
  assert.equal(ana.team.nameOf(me), ben.email);
  // On a single device there is nothing to look back on but the history.
  assert.deepEqual(device().team.trail(), { undone: [], other: [] });
});

test("only the access rules decide when everyone needs a newer version of the app", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.log("visit", "Rice", 1);
  await ben.sync();
  const { space } = ana.saved();
  const last = (await changesOf(space)).at(-1);
  await asOwner(`/pantries/${space}/changes/${last.id}?updateMask.fieldPaths=v`, { fields: { v: { integerValue: String(Cloud.VERSION + 1) } } }, "PATCH");
  assert.equal(await ana.sync(), "update");
  assert.match(ana.team.status().message, /newer version/);
  assert.equal(ana.item("Rice").quantity, 20);
});

test("a page that stayed open through an update asks for a reload, and what was logged on it arrives after that", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  older = true;
  try {
    ben.log("visit", "Rice", 1);
    assert.equal(await ben.sync(), "problem", "this is the newest version, so a reload wouldn't help");
    ben.outdated = true;
    assert.equal(await ben.sync(), "update");
    assert.match(ben.team.status().message, /newer version of this app.*Reload/);
    assert.equal(ben.team.status().pending, 1);
  } finally {
    older = false;
  }
  ben.outdated = false;
  ben.restart();
  await settle(ben, ana);
  assert.deepEqual([ana.item("Rice").quantity, ben.item("Rice").quantity], [19, 19]);

  // Someone who was removed is told that, and not to reload.
  ben.outdated = true;
  await ana.team.remove(ben.saved().uid);
  ben.log("visit", "Rice", 1);
  await ben.sync();
  assert.equal(ben.team.on(), false);
  assert.match(ben.told.at(-1), /no longer on this pantry's team/);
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

test("signing out clears the inventory in the same moment, even if the browser won't forget the keys", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  ben.keychain.clear = () => new Promise(() => {}); // a browser whose storage never answers
  ben.team.signOut();
  while (ben.team.who()) await pause(1);
  assert.deepEqual([ben.data.items.length, ben.shared, [...ben.m.values()].join("").includes("Rice")], [0, null, false]);
  assert.match(ben.told.at(-1), /signed out, and the inventory was cleared/);
});

test("a name typed on one device follows its owner to the next, and never comes from an email address", async () => {
  const ana = await coordinator();
  const ben = await asker(ana, "Benedict");
  await letIn(ana, ben);
  // The first device to open the pantry is one where no name was ever typed.
  const tablet = await another(ben);
  assert.equal(tablet.team.who().name, "Benedict");
  await tablet.team.checkIn();
  await tablet.team.enter();
  tablet.log("visit", "Rice", 1);
  await settle(tablet, ana);
  assert.equal(ana.team.nameOf(ana.data.transactions[0].by), "Benedict");
  // After a reset with no device left that knows it, it has to be typed again.
  const cy = device();
  await account(cy, "Cy");
  const other = device();
  await other.team.resetPassword(cy.email);
  await other.team.finishReset(await resetLink(cy.email), cy.email, "cy has a new password now");
  assert.equal(other.team.who().name, "");
  other.team.openLink((await ana.team.newInvite(PAGE)).link);
  await fails(other.team.ask(), "wrong", /your name/);
  await other.team.ask("Cy");
  assert.equal(other.team.who().role, "waiting");
});

test("nobody can log things under a teammate's name", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  for (const name of ["Ana", " ana ", "A\u200bna", "ＡＮＡ"]) await fails(ben.team.rename(name), "wrong", /already uses that name/);
  assert.equal(ben.team.who().name, "Ben");
  // Two people can really have the same name. Then each is shown with a piece of their account number.
  const second = await volunteer(ana, "Ana");
  ana.log("visit", "Rice", 1);
  second.log("visit", "Rice", 1);
  await settle(ana, second, ben);
  const names = ben.data.transactions.map((t) => ben.team.nameOf(t.by)).sort();
  assert.equal(new Set(names).size, 2);
  for (const n of names) assert.match(n, /^Ana \([A-Za-z0-9]{4}\)$/);
  assert.deepEqual(names, ana.data.transactions.map((t) => ana.team.nameOf(t.by)).sort(), "the same on every device");
});

test("on a shared computer, nobody using it for half an hour counts as too long", async () => {
  const ana = await coordinator();
  const desk = device();
  await signIn(desk, ana, { borrowed: true });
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

test("a big pantry is sent in pieces and arrives whole, even from a computer with a wrong clock", async () => {
  const d = device();
  d.ahead = 3 * DAY;
  const items = Array.from({ length: 1500 }, (_, i) => L.normalizeItem({ name: `Item number ${i} ñandú`, category: "Other", quantity: i % 50, notes: "from the big list" }).item);
  d.commit({ ...d.data, items });
  await account(d, "Big");
  await approve(d.email);
  await secondStep(d);
  await d.team.start(d.data);
  assert.equal(d.team.pending(), 0);
  const v = await volunteer(d, "Vi");
  assert.equal(v.data.items.length, 1500);
  assert.deepEqual(view(v), view(d));
  assert.deepEqual(Sync.trail(v.shared.doc).other.map((o) => [o.start, o.items.length]), [[true, 1500]], "and counts as one thing in the history");
});
