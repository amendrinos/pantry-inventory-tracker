// Several people's devices sharing one pantry through Google's emulators. Each
// "device" is the real app code with its own storage; only the screen is missing.
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, PASSWORD, approve, auth, confirmEmail, freshEmail } from "./helpers.mjs";
const require = createRequire(import.meta.url);
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const Team = require("../team.js");
const PAGE = "https://example.org/app/";

// Lets a test cut one device's connection.
let noSignal = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => (noSignal ? Promise.reject(new TypeError("no connection")) : realFetch(...args));

/** A phone or laptop. Turn `online` off to cut its connection. */
function device() {
  const m = new Map();
  const backend = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const store = S.createStore(backend);
  const d = { m, store, data: S.emptyData(), shared: null, told: [], busy: false, online: true, ahead: 0 };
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
  const open = () => (d.team = Team.create({ config: CONFIG, store, host, now: () => Date.now() + d.ahead }));
  open();
  /** Close the app and open it again, keeping only what was saved. */
  d.restart = () => {
    const r = store.load();
    d.data = r.data;
    d.shared = Team.cleanShared(r.shared);
    open();
  };
  d.commit = (after) => {
    const r = d.team.on() ? d.team.record(after) : { data: after, shared: d.shared };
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
  return d;
}
const add = (d, name, quantity) => d.commit({ ...d.data, items: [...d.data.items, L.normalizeItem({ name, category: "Other", quantity }).item] });
const settle = async (...ds) => {
  for (let i = 0; i < 2; i++) for (const d of ds) assert.equal(await d.sync(), "ok");
};
const view = (d) => ({
  items: d.data.items.map((i) => [i.id, i.name, i.quantity, i.location]).sort(),
  tx: d.data.transactions.map((t) => [t.id, t.by || ""]).sort(),
  name: d.data.settings.pantryName,
});
const fails = (p, kind, words) => assert.rejects(p, (e) => (assert.equal(e.kind, kind, e.message), words && assert.match(e.message, words), true));

async function coordinator(name = "Ana") {
  const d = device();
  const email = freshEmail(name.toLowerCase());
  d.commit({ ...d.data, settings: { ...d.data.settings, pantryName: "Oak Street Pantry" } });
  add(d, "Rice", 20);
  add(d, "Beans", 30);
  await d.team.signUp({ name, email, password: PASSWORD });
  await confirmEmail(email);
  await approve(email);
  await d.team.start(d.data);
  d.email = email;
  return d;
}
async function volunteer(lead, name, email = freshEmail(name.toLowerCase())) {
  const d = device();
  const { link } = await lead.team.newInvite(PAGE);
  assert.equal(d.team.openLink(link), true);
  await d.team.signUp({ name, email, password: PASSWORD });
  await d.team.join();
  d.email = email;
  return d;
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

test("nothing readable reaches the storage service, except emails and times", async () => {
  const ana = await coordinator("Anastasia");
  const ben = await volunteer(ana, "Benedict");
  ben.log("visit", "Rice", 4, {});
  await settle(ben, ana);
  const root = `${CONFIG.storageHost}/v1/projects/${CONFIG.projectId}/databases/(default)/documents`;
  const owner = { headers: { authorization: "Bearer owner" } };
  const { documents } = await (await fetch(`${root}/pantries?pageSize=300`, owner)).json();
  let everything = JSON.stringify(documents);
  for (const p of documents) for (const kind of ["members", "changes"]) everything += JSON.stringify(await (await fetch(`${CONFIG.storageHost}/v1/${p.name}/${kind}?pageSize=300`, owner)).json());
  assert.ok(everything.includes(ben.email), "looking in the right place");
  const secrets = [JSON.parse(ana.m.get(S.TEAM_KEY)).secret, "Rice", "Beans", "Oak Street", "Anastasia", "Benedict"];
  const stored = [...everything.matchAll(/"bytesValue":"([^"]+)"/g)].map((m) => Buffer.from(m[1], "base64"));
  assert.ok(stored.length >= 4);
  for (const s of secrets) {
    assert.ok(!everything.includes(s), s);
    assert.ok(!stored.some((b) => b.includes(s)), `${s} inside stored bytes`);
  }
});

test("a removed volunteer is cut off, and the inventory is cleared from their phone", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const old = (await ana.team.invite(PAGE)).link;
  await ana.team.setRole((await ana.team.people()).find((p) => p.name === "Ben").uid, "removed");
  await ben.sync();
  assert.equal(ben.team.on(), false);
  assert.equal(ben.data.items.length, 0);
  assert.equal(ben.m.has(S.TEAM_KEY), false);
  assert.match(ben.told[0], /no longer on this pantry's team/);
  // The old link doesn't work any more, for Ben or anyone else.
  ben.team.openLink(old);
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await fails(ben.team.join(), "wrong", /expired or was cancelled/);
  assert.equal(ana.item("Rice").quantity, 20);
});

test("the coordinator can use a second device without a new invite", async () => {
  const ana = await coordinator();
  await ana.team.cancelInvite();
  const laptop = device();
  laptop.team.openLink(ana.team.deviceLink(PAGE));
  await laptop.team.signIn({ email: ana.email, password: PASSWORD });
  await laptop.team.join();
  assert.deepEqual(view(laptop), view(ana));
  assert.equal(laptop.team.who().role, "lead");
  assert.equal(laptop.team.who().name, "Ana");
  // For anyone else, the same link leads nowhere.
  const stranger = device();
  stranger.team.openLink(ana.team.deviceLink(PAGE));
  await stranger.team.signUp({ name: "Eve", email: freshEmail("eve"), password: PASSWORD });
  await fails(stranger.team.join(), "wrong", /already on the team/);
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
  }
  ben.log("visit", "Rice", 1);
  assert.equal(ben.item("Rice").quantity, 15);
});

test("leaving: a volunteer can, the only coordinator can't", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  await fails(ana.team.leave(), "wrong", /only coordinator/);
  await ben.team.leave(true);
  assert.equal(ben.data.items.length, 0);
  await fails(auth.signIn(ben.email, PASSWORD), "wrong");
  assert.deepEqual((await ana.team.people()).map((p) => p.name), ["Ana"]);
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
  const after = ana.data;
  await settle(ana, ben);
  ben.log("visit", "Rice", 2);
  await settle(ben, ana);
  assert.equal(ana.item("Rice").quantity, 3);
  const r = ana.team.recordUndo(before, after);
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
  ben.team.openLink(ana.team.deviceLink(PAGE));
  await ben.team.signIn({ email: ben.email, password: PASSWORD });
  await ben.team.join();
  assert.deepEqual(view(ben), view(ana));
});

test("the coordinator sees when someone confirms their email later", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana, "Ben");
  const confirmed = async () => (await ana.team.people()).find((p) => p.name === "Ben").confirmed;
  assert.equal(await confirmed(), false);
  await confirmEmail(ben.email);
  ben.restart(); // the next time Ben opens the app
  assert.equal(await ben.sync(), "ok");
  assert.equal(await confirmed(), true);
});

test("a big pantry is sent in pieces and arrives whole", async () => {
  const d = device();
  const items = Array.from({ length: 1500 }, (_, i) => L.normalizeItem({ name: `Item number ${i} ñandú`, category: "Other", quantity: i % 50, notes: "from the big list" }).item);
  d.commit({ ...d.data, items });
  const email = freshEmail("big");
  await d.team.signUp({ name: "Big", email, password: PASSWORD });
  await confirmEmail(email);
  await approve(email);
  await d.team.start(d.data);
  assert.equal(d.team.pending(), 0);
  const v = await volunteer(d, "Vi");
  assert.equal(v.data.items.length, 1500);
  assert.deepEqual(view(v), view(d));
});
