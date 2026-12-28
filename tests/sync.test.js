const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const Y = require("../sync.js");
const sampleData = require("../sample-data.js");

const NOW = new Date(2026, 11, 23, 9, 0);
const T0 = NOW.getTime();

/** One phone: its own copy of the data, plus the patches it has made. */
function phone(name, clock) {
  const me = { doc: Y.emptyDoc(), data: S.emptyData(), sent: [], clock };
  me.save = (after) => {
    const p = Y.diff(me.data, after, me.doc);
    if (!p) return null;
    p.at = Y.nextStamp(me.doc.last, me.clock(), name);
    const wire = Y.cleanPatch(JSON.parse(JSON.stringify(p)));
    me.sent.push(wire);
    me.get([wire]);
    return wire;
  };
  me.get = (patches) => {
    const r = Y.apply(me.doc, me.data.transactions, patches);
    me.doc = r.doc;
    me.data = Y.toData(r.doc, r.transactions, me.data.settings);
  };
  me.batch = (type, lines, more) => {
    const r = G.recordBatch(me.data.items, { type, lines, source: "Food bank", reason: "Other", ...more }, NOW);
    assert.deepEqual(r.errors, []);
    return me.save({ ...me.data, items: r.items, transactions: [...me.data.transactions, ...r.transactions] });
  };
  me.visit = (lines) => {
    const r = G.recordVisit(me.data.items, { lines }, NOW);
    assert.deepEqual(r.errors, []);
    return me.save({ ...me.data, items: r.items, transactions: [...me.data.transactions, ...r.transactions] });
  };
  me.undo = (id) => {
    const r = G.undoTransaction(me.data.items, me.data.transactions, id);
    if (!r.errors.length) me.save({ ...me.data, items: r.items, transactions: r.transactions });
    return r.errors;
  };
  me.item = (n) => me.data.items.find((i) => i.name === n);
  return me;
}
const view = (d) => ({
  items: d.items.map((i) => ({ ...i })).sort((a, b) => a.id.localeCompare(b.id)),
  tx: d.transactions.map((t) => t.id).sort(),
  bags: d.bags,
  settings: { ...d.settings, lastBackupAt: "" },
});
/** Two phones that both start with the same rice and corn. */
function pair() {
  let ms = T0;
  const clock = () => (ms += 1000);
  const a = phone("aaaaaa", clock);
  const b = phone("bbbbbb", clock);
  const mk = (o) => L.normalizeItem(o).item;
  a.save({ ...a.data, items: [mk({ id: "rice", name: "Rice", lots: [{ expires: "2027-01-10", quantity: 7 }, { expires: "2027-06-01", quantity: 5 }] }), mk({ id: "corn", name: "Corn", quantity: 10 })] });
  b.get(a.sent);
  assert.deepEqual(view(b.data), view(a.data));
  const swap = () => {
    const [x, y] = [[...a.sent], [...b.sent]];
    a.get(y);
    b.get(x);
    assert.deepEqual(view(a.data), view(b.data), "both phones agree");
  };
  return { a, b, swap, wait: (n) => (ms += n) };
}

test("two visits logged at the same moment both count", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 2 }]);
  b.visit([{ itemId: "corn", quantity: 3 }]);
  swap();
  assert.equal(a.item("Corn").quantity, 5);
  assert.equal(a.data.transactions.length, 2);
});

test("handing out the same cans twice takes the rest from the next date, and never goes below zero", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "rice", quantity: 5 }]);
  b.visit([{ itemId: "rice", quantity: 5 }]);
  swap();
  assert.deepEqual(a.item("Rice").lots, [{ expires: "2027-06-01", quantity: 2 }]);
  a.visit([{ itemId: "rice", quantity: 2 }]);
  b.visit([{ itemId: "rice", quantity: 1 }]);
  swap();
  assert.equal(a.item("Rice").quantity, 0);
  // Ten bags arrive: the shelf holds ten, not ten minus an old mix-up.
  a.batch("receive", [{ itemId: "rice", quantity: 10, expires: "2028-01-01" }]);
  swap();
  assert.equal(b.item("Rice").quantity, 10);
});

test("a shelf count wins over hand-outs saved before it, and later ones still apply", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 3 }]); // this phone is offline
  b.batch("adjust", [{ itemId: "corn", quantity: 7 }]); // someone counts what's really there
  a.visit([{ itemId: "corn", quantity: 1 }]);
  swap();
  assert.equal(a.item("Corn").quantity, 6);
});

test("two people counting the same shelf don't subtract twice", () => {
  const { a, b, swap } = pair();
  a.batch("adjust", [{ itemId: "corn", quantity: 8 }]);
  b.batch("adjust", [{ itemId: "corn", quantity: 8 }]);
  swap();
  assert.equal(a.item("Corn").quantity, 8);
  // Counting and finding the record right still settles it.
  a.batch("adjust", [{ itemId: "corn", quantity: 8 }]);
  swap();
  assert.equal(b.item("Corn").quantity, 8);
});

test("edits to different details of an item are both kept; the latest wins on the same one", () => {
  const { a, b, swap } = pair();
  const edit = (p, o) => p.save({ ...p.data, items: p.data.items.map((i) => (i.id === "corn" ? { ...i, ...o } : i)), settings: { ...p.data.settings, pantryName: o.location || "B" } });
  edit(a, { location: "Shelf A", par: 5 });
  edit(b, { par: 9 });
  b.visit([{ itemId: "corn", quantity: 1 }]);
  swap();
  assert.deepEqual([a.item("Corn").location, a.item("Corn").par, a.item("Corn").quantity], ["Shelf A", 9, 9]);
  assert.equal(a.data.settings.pantryName, "B");
});

test("undo reaches every phone, and an entry can't come back", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 4 }]);
  swap();
  const old = [...a.sent];
  assert.deepEqual(b.undo(b.data.transactions[0].id), []);
  swap();
  a.get(old);
  assert.equal(a.item("Corn").quantity, 10);
  assert.equal(a.data.transactions.length, 0);
});

test("undoing an undo brings the entry back everywhere", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 4 }]);
  swap();
  const before = b.data;
  b.undo(b.data.transactions[0].id);
  b.save({ ...b.data, items: before.items, transactions: before.transactions });
  assert.equal(b.data.transactions.length, 1);
  a.get([...b.sent].reverse()); // even when they arrive backwards
  swap();
  assert.deepEqual([a.item("Corn").quantity, a.data.transactions.length], [6, 1]);
});

test("label numbers and the weeks to plan for reach every phone, and can be taken off again", () => {
  const a = phone("aaaaaa", () => T0);
  const b = phone("bbbbbb", () => T0 + 1000);
  const label = { kind: "", satFat: 0, sodium: 10, sugar: 1, sugarIs: "added", whole: false };
  const rice = { ...L.normalizeItem({ id: "r", name: "Rice", quantity: 5 }).item, nutrition: label };
  b.get([a.save({ ...a.data, items: [rice], settings: { ...a.data.settings, coverWeeks: 6 } })]);
  assert.deepEqual(b.data.items[0].nutrition, label);
  assert.equal(b.data.settings.coverWeeks, 6);
  const { nutrition, ...plain } = b.data.items[0];
  assert.ok(nutrition);
  a.get([b.save({ ...b.data, items: [plain] })]);
  assert.equal(a.data.items[0].nutrition, undefined);
  assert.equal(a.data.items[0].quantity, 5);
});

test("a removed item stays removed, unless the removal is undone", () => {
  const { a, b, swap } = pair();
  const before = a.data;
  a.save({ ...a.data, items: a.data.items.filter((i) => i.id !== "corn") });
  b.visit([{ itemId: "corn", quantity: 1 }]);
  swap();
  assert.equal(b.item("Corn"), undefined);
  assert.equal(b.data.transactions.length, 1, "its history stays");
  a.save({ ...a.data, items: before.items });
  swap();
  assert.equal(b.item("Corn").quantity, 10);
});

test("a phone with a slow clock can still make changes that stick", () => {
  let fast = T0 + 3600e3;
  const a = phone("aaaaaa", () => (fast += 10));
  const b = phone("bbbbbb", () => T0);
  a.save({ ...a.data, items: [L.normalizeItem({ id: "x", name: "Rice", quantity: 3 }).item] });
  b.get(a.sent);
  b.save({ ...b.data, items: b.data.items.map((i) => ({ ...i, name: "Brown rice" })) });
  a.get(b.sent);
  assert.equal(a.data.items[0].name, "Brown rice");
});

test("a whole inventory survives being shared in pieces", () => {
  const s = sampleData(NOW);
  const data = { ...S.emptyData(), ...s, settings: S.normalizeSettings({ pantryName: "Hope" }) };
  const p = { ...Y.diff(S.emptyData(), data), at: Y.nextStamp("", T0, "aaaaaa") };
  const parts = Y.split(p, 20000);
  assert.ok(parts.length > 3);
  assert.ok(parts.every((x) => JSON.stringify(x).length < 24000));
  assert.equal(parts[0].settings.pantryName, "Hope");
  const b = phone("bbbbbb", () => T0);
  b.get(parts.map((x) => Y.cleanPatch(JSON.parse(JSON.stringify(x)))).reverse());
  assert.deepEqual(view(b.data), view(S.normalizeData(data).data));
  assert.deepEqual(G.buildActivityReport(b.data.transactions, {}), G.buildActivityReport([...data.transactions].sort((x, y) => (x.recordedAt < y.recordedAt ? -1 : x.recordedAt > y.recordedAt ? 1 : x.id < y.id ? -1 : 1)), {}));
  // What's saved on the phone reads back the same.
  assert.deepEqual(Y.toData(Y.cleanDoc(JSON.parse(JSON.stringify(b.doc))), b.data.transactions, {}).items, b.data.items);
});

test("hundreds of random changes on three phones, delivered late, twice and out of order, end up the same", () => {
  let seed = 7;
  const rand = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  for (let round = 0; round < 25; round++) {
    let ms = T0;
    const phones = ["aaaaaa", "bbbbbb", "cccccc"].map((n) => phone(n, () => (ms += rand(3) * 500)));
    for (let step = 0; step < 60; step++) {
      const p = phones[rand(3)];
      const item = p.data.items[rand(Math.max(1, p.data.items.length))];
      const before = p.data;
      const kind = rand(9);
      if (!item || kind === 0) p.save({ ...before, items: [...before.items, L.normalizeItem({ name: `Food ${step}`, quantity: rand(20) }).item] });
      else if (kind === 1) p.batch("receive", [{ itemId: item.id, quantity: 1 + rand(9), expires: ["", "2027-02-01", "2027-08-01"][rand(3)] }]);
      else if (kind <= 3 && item.quantity > 0) p.visit([{ itemId: item.id, quantity: 1 + rand(item.quantity) }]);
      else if (kind === 4) p.batch("adjust", [{ itemId: item.id, quantity: rand(15) }]);
      else if (kind === 5) p.save({ ...before, items: before.items.map((i) => (i.id === item.id ? { ...i, par: rand(50) } : i)) });
      else if (kind === 6 && before.transactions.length) {
        const ok = !p.undo(before.transactions[rand(before.transactions.length)].id).length;
        if (ok && rand(3) === 0) p.save({ ...p.data, items: before.items, transactions: before.transactions });
      }
      else if (kind === 7 && rand(4) === 0) p.save({ ...before, items: before.items.filter((i) => i.id !== item.id) });
      else if (kind === 8) p.save({ ...before, bags: [{ id: `b${rand(3)}`, name: `Bag ${step}`, lines: [{ itemId: item.id, quantity: 1 }] }] });
      if (rand(4) === 0) p.get(phones[rand(3)].sent.slice(-rand(8)));
    }
    const all = phones.flatMap((p) => p.sent);
    for (const p of phones) {
      const mix = [...all, ...all.slice(0, 20)].map((x) => [rand(1e6), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
      p.get(mix);
    }
    assert.deepEqual(view(phones[1].data), view(phones[0].data));
    assert.deepEqual(view(phones[2].data), view(phones[0].data));
    assert.ok(phones[0].data.items.every((i) => i.quantity >= 0));
  }
});

test("saving on one phone shows exactly what the app worked out", () => {
  const s = sampleData(NOW);
  const a = phone("aaaaaa", () => T0);
  a.save({ ...a.data, ...s });
  const r = G.recordVisit(a.data.items, { lines: [{ itemId: "s1", quantity: 3 }, { itemId: "s10", quantity: 60 }] }, NOW);
  a.save({ ...a.data, items: r.items, transactions: [...a.data.transactions, ...r.transactions] });
  assert.deepEqual(view(a.data).items, view({ ...a.data, items: r.items }).items);
});

test("malformed patches are refused or cleaned", () => {
  for (const bad of [null, 1, {}, { v: 3, at: "x" }, { v: 1, at: "nope" }]) assert.equal(Y.cleanPatch(bad), null);
  const at = Y.nextStamp("", T0, "aaaaaa");
  const p = Y.cleanPatch({ v: 1, at, items: { x: { add: 1, set: { name: "Rice", evil: 1, quantity: 99 }, count: [["2027-01-01", 5], ["bad", 2], ["", -4], "x"], delta: "no" }, y: 5 }, tx: [{ type: "receive" }, { id: "t1", type: "receive", date: "2026-12-01", delta: -5 }], txDel: [1, "t9"], bags: { b: 7 }, settings: { pantryName: "Hope", lastBackupAt: "x" } });
  assert.deepEqual(p.items.x, { add: 1, set: { name: "Rice" }, count: [["2027-01-01", 5]], delta: [] });
  assert.deepEqual([p.tx, p.txDel, p.bags, p.settings, p.items.y], [[], ["t9"], { b: null }, { pantryName: "Hope" }, undefined]);
  const r = Y.apply(Y.emptyDoc(), [], [p]);
  assert.equal(Y.toData(r.doc, r.transactions, {}).items[0].quantity, 5);
});

test("undo puts stock back as a difference, so what others logged meanwhile stays", () => {
  const { a, b, swap } = pair();
  const before = a.data;
  const r = G.setLots(before.items, "corn", [{ expires: "", quantity: 6 }], "Shelf count", NOW);
  a.save({ ...before, items: r.items, transactions: [...before.transactions, r.transaction] });
  const after = a.data;
  swap();
  b.visit([{ itemId: "corn", quantity: 3 }]);
  swap();
  assert.equal(a.item("Corn").quantity, 3);
  const undo = { ...Y.inverse(before, after, a.doc), at: Y.nextStamp(a.doc.last, a.clock(), "aaaaaa") };
  const wire = Y.cleanPatch(undo);
  a.sent.push(wire);
  a.get([wire]);
  swap();
  assert.equal(b.item("Corn").quantity, 7, "10 before the count, less the 3 handed out");
  assert.deepEqual(b.data.transactions.map((t) => t.type), ["distribute"]);
});

test("who logged something comes from the storage service, not from the patch", () => {
  const tx = { id: "t1", date: "2027-01-05", recordedAt: "2027-01-05T10:00:00.000Z", type: "receive", itemId: "x", itemName: "Rice", delta: 5, by: "someone-else" };
  const raw = { v: 1, at: Y.nextStamp("", Date.UTC(2027, 0, 5), "aaaaaa"), items: {}, tx: [tx], who: " Maria ", by: "someone-else" };
  const r = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch(raw, "uid-maria")]);
  assert.equal(r.transactions[0].by, "uid-maria");
  assert.equal(r.doc.people["uid-maria"].v, "Maria");
  assert.equal(Y.withNames(r.transactions, r.doc)[0].by, "Maria");
  // History brought in when sharing started has no name on it, whatever it says.
  const old = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ ...raw, start: 1 }, "uid-maria")]);
  assert.equal(old.transactions[0].by, undefined);
});

test("a stamp from a broken clock is refused everywhere, and never made here", () => {
  assert.equal(Y.cleanPatch({ v: 1, at: "zzzzzzzzz-000-aaaaaa", items: {} }), null);
  const at = Y.nextStamp("", Date.UTC(2999, 0, 1), "aaaaaa");
  assert.ok(Y.cleanPatch({ v: 1, at, items: {} }));
  assert.equal(Y.isNewer({ v: Y.PATCH_VERSION + 1 }), true);
  assert.equal(Y.isNewer({ v: Y.PATCH_VERSION }), false);
});

test("a phone on the last version is told to update instead of losing what it doesn't know", () => {
  const a = phone("aaaaaa", () => T0);
  const wire = a.save({ ...a.data, settings: { ...a.data.settings, coverWeeks: 6 } });
  assert.equal(wire.v, 2); // 2.2.0 reads version 1 and asks for a reload on anything higher
  assert.equal(Y.isNewer(wire), false);
  assert.equal(Y.isNewer({ ...wire, v: 3 }), true);
  assert.equal(Y.cleanPatch({ ...wire, v: 1 }).settings.coverWeeks, 6, "changes saved by 2.2.0 still count");
  assert.equal(Y.cleanPatch({ ...wire, v: 3 }), null);
  assert.equal(Y.cleanPatch({ ...wire, v: 0 }), null);
});

