const { readFileSync } = require("node:fs");
const { join } = require("node:path");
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
  const me = { doc: Y.emptyDoc(), data: S.emptyData(), sent: [], clock, uid: `account-${name}` };
  /** Send exactly this, as an altered copy of the app could. */
  me.send = (p) => {
    const wire = Y.cleanPatch(JSON.parse(JSON.stringify({ v: Y.PATCH_VERSION, at: Y.nextStamp(me.doc.last, me.clock(), name), ...p })), me.uid);
    me.sent.push(wire);
    me.get([wire]);
    return wire;
  };
  me.save = (after, more) => {
    const p = Y.diff(me.data, after, me.doc);
    return p && me.send({ ...p, ...more });
  };
  /** Stock changes that no entry in the history explains, in words, newest first. */
  me.other = () => Y.trail(me.doc).other.filter((o) => !o.start).map((o) => `${o.by.slice(8)}: ${o.items.map((i) => [i.name, i.kind, i.quantity].filter((x) => x !== undefined).join(" ")).join(", ")}`);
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
  const holds = (work) => (name, dates, more) => {
    const r = G[work](me.data.items, { itemId: me.item(name).id, dates, why: "Recalled", ...more }, NOW);
    assert.deepEqual(r.errors, []);
    return me.save({ ...me.data, items: r.items, transactions: [...me.data.transactions, ...r.transactions] });
  };
  me.hold = holds("setHold");
  me.free = holds("endHold");
  /** What the Undo button does right after a save. */
  me.take = (before) => me.send(Y.inverse(before, me.data, me.doc));
  return me;
}
const view = (d) => ({
  items: d.items.map((i) => ({ ...i })).sort((a, b) => a.id.localeCompare(b.id)),
  tx: d.transactions.map((t) => ({ ...t, to: undefined })).sort((a, b) => a.id.localeCompare(b.id)),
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
  a.save({ ...a.data, items: [mk({ id: "rice", name: "Rice", lots: [{ expires: "2027-01-10", quantity: 7 }, { expires: "2027-06-01", quantity: 5 }] }), mk({ id: "corn", name: "Corn", quantity: 10 })] }, { start: 1 });
  b.get(a.sent);
  assert.deepEqual(view(b.data), view(a.data));
  const swap = () => {
    const [x, y] = [[...a.sent], [...b.sent]];
    a.get(y);
    b.get(x);
    assert.deepEqual(view(a.data), view(b.data), "both phones agree");
    assert.deepEqual(Y.trail(a.doc), Y.trail(b.doc), "also on who did what");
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

test("undoing an entry doesn't hide it: who wrote it and who undid it stay on record", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 4 }]);
  swap();
  b.undo(b.data.transactions[0].id);
  swap();
  const [u, ...more] = Y.trail(a.doc).undone;
  assert.equal(more.length, 0);
  assert.deepEqual([u.entry.itemName, u.entry.delta, u.entry.by, u.by], ["Corn", -4, a.uid, b.uid]);
  assert.ok(u.at > T0 && u.at < T0 + 3600e3, "and when");
  assert.deepEqual(a.other(), [], "the entry explains why the stock came back");
  // A phone that hears of the undo first ends up with the same record, and so does one that was closed in between.
  const c = phone("cccccc", () => T0);
  for (const x of [...a.sent, ...b.sent].reverse()) {
    c.get([x]);
    c.doc = Y.cleanDoc(JSON.parse(JSON.stringify(c.doc)));
  }
  assert.deepEqual(Y.trail(c.doc), Y.trail(a.doc));
  assert.deepEqual(view(c.data), view(a.data));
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
  assert.deepEqual([a.data.transactions[0].by, b.data.transactions[0].by], [a.uid, a.uid], "still under the name of whoever logged it");
  assert.deepEqual([Y.trail(a.doc).undone, a.other()], [[], []]);
  // Whoever brings an entry back can't change what it says.
  const [t] = b.data.transactions;
  b.undo(t.id);
  b.send({ items: { corn: { delta: [["", -4]] } }, tx: [{ ...t, delta: -1, itemName: "Nothing much" }], txBack: [t.id] });
  const c = phone("cccccc", () => T0);
  c.get([...b.sent, ...a.sent]);
  swap();
  for (const p of [a, b, c]) assert.deepEqual(p.data.transactions, [t]);
  assert.deepEqual(a.other(), [], "and the stock matches the real entry");
  // Not even for a phone that sees the copy first and is closed before the real one arrives.
  const d = phone("dddddd", () => T0);
  for (const x of [...a.sent, ...b.sent].reverse()) {
    d.get([x]);
    d.doc = Y.cleanDoc(JSON.parse(JSON.stringify(d.doc)));
  }
  assert.deepEqual(d.data.transactions, [t]);
});

test("stock that changes without an entry is shown, with who did it", () => {
  const { a, b, swap } = pair();
  const entry = { id: "t-small", date: "2026-12-23", recordedAt: NOW.toISOString(), type: "receive", itemId: "corn", itemName: "Corn", category: "Other", unit: "cans", delta: 1 };
  b.send({ items: { corn: { delta: [["", -3]] } } });
  b.send({ items: { corn: { count: [["", 2]] } } });
  b.send({ items: { soup: { add: 1, set: { name: "Soup" }, count: [["", 9]] } } });
  b.send({ items: { corn: { delta: [["", 50]] } }, tx: [entry] }); // a small entry doesn't cover for a big change
  b.send({ items: { rice: { del: 1 } } });
  swap();
  assert.deepEqual(a.other(), ["bbbbbb: Rice remove", "bbbbbb: Corn change 49", "bbbbbb: Soup add 9", "bbbbbb: Corn count 2", "bbbbbb: Corn change -3"]);
  // So does an entry without the stock to go with it, and taking one out without putting its food back.
  b.send({ tx: [{ ...entry, id: "t-air", delta: 7 }] });
  b.send({ txDel: ["t-small"] });
  b.send({ txDel: ["t-air"], items: { corn: { set: { notes: "nothing to see" } } } });
  swap();
  assert.deepEqual(Y.trail(a.doc).undone.map((u) => [u.entry.id, u.by]), [["t-air", b.uid], ["t-small", b.uid]]);
  assert.deepEqual(a.other().slice(0, 3), ["bbbbbb: Corn change 7", "bbbbbb: Corn change 1", "bbbbbb: Corn change -7"]);
  const late = phone("cccccc", () => T0);
  late.get([...a.sent, ...b.sent].reverse());
  assert.deepEqual(Y.trail(late.doc), Y.trail(a.doc), "in whatever order it arrives");
  // Nor can a change pretend to be older history to lose its name.
  b.send({ start: 1, items: { corn: { delta: [["", -20]] } }, tx: [{ ...entry, id: "t-old", date: "2026-01-05" }] });
  swap();
  const old = a.data.transactions.find((t) => t.id === "t-old");
  assert.deepEqual([old.by, old.before], [b.uid, 1]);
  assert.deepEqual(Y.trail(a.doc).other[0].items.map((i) => [i.name, i.kind, i.quantity]), [["Corn", "change", -21]]);
  assert.equal(Y.trail(a.doc).other[0].by, b.uid);
});

test("taking back an old entry of an item that has been removed is nothing special", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 4 }]);
  swap();
  a.save({ ...a.data, items: a.data.items.filter((i) => i.id !== "corn") });
  swap();
  b.undo(b.data.transactions[0].id);
  swap();
  assert.deepEqual(a.other(), ["aaaaaa: Corn remove"]);
  // Bringing the item back without saying how much there is doesn't bring the old stock back.
  b.send({ items: { corn: { add: 1 } } });
  swap();
  assert.equal(a.item("Corn").quantity, 0);
  b.send({ items: { corn: { delta: [["", 5]] } } });
  swap();
  assert.deepEqual(a.other(), ["bbbbbb: Corn change 5", "aaaaaa: Corn remove"]);
});

test("a count that comes with an undo is judged the same in whatever order things arrive", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 4 }]);
  swap();
  const [t] = b.data.transactions;
  b.send({ txDel: [t.id], items: { corn: { count: [["", 3]] } }, tx: [{ ...t, id: "t-count", type: "adjust", delta: -3 }] });
  swap();
  assert.deepEqual(a.other(), []);
  const late = phone("cccccc", () => T0);
  late.get(b.sent);
  assert.deepEqual(late.other(), []);
  late.get(a.sent);
  assert.deepEqual(Y.trail(late.doc), Y.trail(a.doc));
});

test("only the newest five hundred undone entries and unexplained changes are kept, the same ones everywhere", () => {
  const a = phone("aaaaaa", () => T0);
  const tx = (i) => ({ id: `t${i}`, date: "2026-12-23", recordedAt: NOW.toISOString(), type: "receive", itemId: "x", itemName: "Rice", delta: 1 });
  a.send({ items: { x: { add: 1, set: { name: "Rice" }, count: [] } } });
  for (let i = 0; i < 520; i++) {
    a.send({ tx: [tx(i)], items: { x: { delta: [["", 1]] } } });
    a.send({ txDel: [`t${i}`], items: { x: { delta: [["", -1]] } } });
    a.send({ items: { x: { delta: [["", 2]] } } });
  }
  const { undone, other } = Y.trail(a.doc);
  assert.deepEqual([undone.length, undone[0].entry.id, undone.at(-1).entry.id], [500, "t519", "t20"]);
  assert.equal(other.length, 500);
  const b = phone("bbbbbb", () => T0);
  b.get([...a.sent].reverse());
  assert.deepEqual(Y.trail(b.doc), { undone, other });
  assert.equal(b.item("Rice").quantity, 1040);
});

test("everyday work leaves nothing unexplained", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 2 }, { itemId: "rice", quantity: 8 }]);
  a.batch("receive", [{ itemId: "corn", quantity: 30, expires: "2028-01-01" }]);
  b.batch("adjust", [{ itemId: "rice", quantity: 11 }]);
  b.batch("discard", [{ itemId: "rice", quantity: 1 }]);
  swap();
  // A new item with a starting count, the way the form saves it, and one that nobody has counted yet.
  const added = [...a.data.items, L.normalizeItem({ id: "soup", name: "Soup" }).item, L.normalizeItem({ id: "tea", name: "Tea", uncounted: true }).item];
  const r = G.setLots(added, "soup", [{ expires: "", quantity: 6 }], "Starting count", NOW);
  a.save({ ...a.data, items: r.items, transactions: [...a.data.transactions, r.transaction] });
  // Undo, from the history and from the message after saving.
  a.undo(a.data.transactions.find((t) => t.type === "receive").id);
  const before = b.data;
  b.visit([{ itemId: "rice", quantity: 1 }]);
  b.send(Y.inverse(before, b.data, b.doc));
  a.save({ ...a.data, items: a.data.items.map((i) => (i.id === "corn" ? { ...i, par: 9 } : i)) });
  swap();
  assert.deepEqual(a.other(), []);
  // A shelf count says what was found, even where it matched.
  b.batch("adjust", [{ itemId: "corn", quantity: b.item("Corn").quantity }, { itemId: "soup", quantity: 5 }]);
  swap();
  assert.deepEqual(a.other(), [`bbbbbb: Corn count ${a.item("Corn").quantity}`]);
  const count = a.data.transactions.find((t) => t.itemId === "soup" && t.delta === -1);
  assert.equal(count.to, 5, "a correction also says what the count was, taken from the stock itself");
});

test("two people handing out the same last cans shows up as a difference once the shelf is refilled", () => {
  const { a, b, swap } = pair();
  a.visit([{ itemId: "corn", quantity: 9 }]);
  b.visit([{ itemId: "corn", quantity: 3 }]);
  swap();
  a.batch("receive", [{ itemId: "corn", quantity: 10 }]);
  swap();
  assert.equal(b.item("Corn").quantity, 10);
  assert.deepEqual(b.other(), ["aaaaaa: Corn change 2"]);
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

const JAN = "2027-01-10";
const JUN = "2027-06-01";
const usable = (p, name) => L.usableQuantity(p.item(name), NOW);
const heldDates = (p, name) => (p.item(name).holds || []).map((h) => h.expires);

test("food put on hold on one phone can't be handed out on any other, and everyone sees who did it", () => {
  const { a, b, swap } = pair();
  a.hold("Rice", [JAN], { note: "FDA notice" });
  swap();
  assert.equal(usable(b, "Rice"), 5);
  assert.deepEqual(b.item("Rice").holds, [{ expires: JAN, why: "Recalled", note: "FDA notice", since: "2026-12-23" }]);
  const t = b.data.transactions.at(-1);
  assert.deepEqual([t.type, t.held, t.by, t.lots], ["hold", 7, "account-aaaaaa", [{ expires: JAN, delta: 0 }]]);
  b.free("Rice", [JAN], { note: "Other lot number" });
  swap();
  assert.equal(usable(a, "Rice"), 12);
  // These phones write everything down at the same moment, so the order of the two is up to chance.
  assert.deepEqual(a.data.transactions.map((x) => [x.type, x.by]).sort(), [["hold", "account-aaaaaa"], ["release", "account-bbbbbb"]]);
  assert.deepEqual([a.other(), b.other()], [[], []]);
});

test("two people putting different dates on hold at the same moment both get their way", () => {
  const { a, b, swap } = pair();
  a.hold("Rice", [JAN]);
  b.hold("Rice", [JUN], { why: "Other" });
  swap();
  assert.deepEqual(heldDates(a, "Rice"), [JAN, JUN]);
  assert.equal(usable(a, "Rice"), 0);
});

test("a change from a phone that doesn't know about a hold yet can't lift it", () => {
  const { a, b, swap } = pair();
  a.hold("Rice", [JAN]);
  b.save({ ...b.data, items: b.data.items.map((i) => (i.id === "rice" ? { ...i, name: "Brown rice", par: 40 } : i)) });
  b.visit([{ itemId: "rice", quantity: 3 }]);
  b.batch("receive", [{ itemId: "rice", quantity: 6, expires: JAN }]);
  b.batch("adjust", [{ itemId: "corn", quantity: 4 }]);
  swap();
  assert.deepEqual(heldDates(b, "Brown rice"), [JAN]);
  assert.equal(b.item("Brown rice").quantity, 15);
  assert.equal(usable(b, "Brown rice"), 5, "what came in with that date is on hold as well");
});

test("taking back a hold right away, or taking food off hold, reaches every phone and is explained", () => {
  const { a, b, swap } = pair();
  const before = a.data;
  a.hold("Rice", [JAN, JUN]);
  swap();
  a.take(before);
  swap();
  assert.deepEqual(heldDates(b, "Rice"), []);
  assert.deepEqual(b.data.transactions, []);
  assert.deepEqual(Y.trail(b.doc).undone.map((u) => [u.entry.type, u.by]), [["hold", "account-aaaaaa"], ["hold", "account-aaaaaa"]]);
  a.hold("Rice", [JAN]);
  const on = a.data;
  a.free("Rice", [JAN]);
  a.take(on);
  swap();
  assert.deepEqual(heldDates(b, "Rice"), [JAN]);
  assert.deepEqual([a.other(), b.other()], [[], []]);
});

test("an altered copy of the app that takes food off hold without an entry is named for it", () => {
  const { a, b, swap } = pair();
  a.hold("Rice", [JAN, JUN]);
  swap();
  b.send({ items: { rice: { hold: { [JAN]: null } } } });
  swap();
  assert.deepEqual(a.other(), ["bbbbbb: Rice release"]);
  assert.deepEqual(Y.trail(a.doc).other[0].items, [{ id: "rice", name: "Rice", unit: "units", kind: "release", quantity: undefined, dates: [JAN] }]);
  // An entry about another item, or another date, doesn't cover for it.
  b.free("Rice", [JUN]);
  b.hold("Rice", [JAN, JUN]);
  const r = G.endHold(b.data.items, { itemId: "rice", dates: [JUN] }, NOW);
  b.send({ items: { rice: { hold: { [JAN]: null, [JUN]: null } } }, tx: r.transactions });
  swap();
  assert.deepEqual(Y.trail(a.doc).other[0].items.map((i) => i.dates), [[JAN]]);
});

test("cans handed out twice are never taken from what is on hold", () => {
  const { a, b, swap } = pair();
  a.hold("Rice", [JAN]);
  swap();
  a.visit([{ itemId: "rice", quantity: 4 }]);
  b.visit([{ itemId: "rice", quantity: 4 }]);
  swap();
  assert.deepEqual(a.item("Rice").lots, [{ expires: JAN, quantity: 7 }]);
  a.batch("receive", [{ itemId: "rice", quantity: 10, expires: "2027-09-01" }]);
  swap();
  assert.equal(usable(b, "Rice"), 10, "what was counted in the new delivery is what is there");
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

test("an entry sent long after it says it was written shows when it was sent", () => {
  const tx = (id, days) => ({ id, date: "2026-12-01", recordedAt: new Date(T0 - days * 86400e3).toISOString(), type: "receive", itemId: "x", itemName: "Rice", delta: 5 });
  const at = Y.nextStamp("", T0, "aaaaaa");
  const r = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ v: 2, at, items: {}, tx: [tx("old", 30), tx("new", 0.5)] }, "ben", T0)]);
  assert.deepEqual(r.transactions.map((t) => [t.id, t.sent]), [["old", T0], ["new", undefined]]);
  // Nothing in the patch itself is believed about that, or about the future.
  const ahead = { ...tx("ahead", -400), date: "2031-01-01", sent: 5, before: 1, to: 7, by: "ana" };
  const [t] = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ v: 2, at, items: {}, tx: [ahead] }, "ben", T0)]).transactions;
  assert.deepEqual([t.sent, t.before, t.to, t.by], [undefined, undefined, undefined, "ben"]);
  assert.deepEqual([t.date, t.recordedAt], [new Date(T0).toISOString().slice(0, 10), new Date(T0).toISOString()]);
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
  // Each item travels with its own entries, so that a change and its reason aren't taken for a mismatch.
  const big = Y.split(p, 90000);
  assert.ok(big.length > 1 && big.every((x) => x.tx.every((t) => x.items[t.itemId])));
  const busy = data.transactions.slice(0, 200).map((t) => ({ ...t, itemId: "s1" }));
  assert.ok(Y.split({ ...p, items: { s1: p.items.s1 }, tx: busy }, 5000).every((x) => JSON.stringify(x).length < 7000), "unless they are too many to go together");
  // What's saved on the phone reads back the same.
  assert.deepEqual(Y.toData(Y.cleanDoc(JSON.parse(JSON.stringify(b.doc))), b.data.transactions, {}).items, b.data.items);
});

test("hundreds of random changes on three phones, delivered late, twice and out of order, end up the same", () => {
  let seed = 7;
  const rand = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  let heldOnes = 0;
  for (let round = 0; round < 25; round++) {
    let ms = T0;
    const phones = ["aaaaaa", "bbbbbb", "cccccc"].map((n) => phone(n, () => (ms += rand(3) * 500)));
    for (let step = 0; step < 60; step++) {
      const p = phones[rand(3)];
      const item = p.data.items[rand(Math.max(1, p.data.items.length))];
      const before = p.data;
      const kind = rand(11);
      if (!item || kind === 0) p.save({ ...before, items: [...before.items, L.normalizeItem({ name: `Food ${step}`, quantity: rand(20) }).item] });
      else if (kind === 1) p.batch("receive", [{ itemId: item.id, quantity: 1 + rand(9), expires: ["", "2027-02-01", "2027-08-01"][rand(3)] }]);
      else if (kind <= 3 && L.usableQuantity(item, NOW) > 0) p.visit([{ itemId: item.id, quantity: 1 + rand(L.usableQuantity(item, NOW)) }]);
      else if (kind === 4) p.batch("adjust", [{ itemId: item.id, quantity: rand(15) }]);
      else if (kind === 5) p.save({ ...before, items: before.items.map((i) => (i.id === item.id ? { ...i, par: rand(50) } : i)) });
      else if (kind === 6 && before.transactions.length) {
        const ok = !p.undo(before.transactions[rand(before.transactions.length)].id).length;
        if (ok && rand(3) === 0) p.save({ ...p.data, items: before.items, transactions: before.transactions });
      }
      else if (kind === 7 && rand(4) === 0) p.save({ ...before, items: before.items.filter((i) => i.id !== item.id) });
      else if (kind === 8) p.save({ ...before, bags: [{ id: `b${rand(3)}`, name: `Bag ${step}`, lines: [{ itemId: item.id, quantity: 1 }] }] });
      else if (kind === 9 && item.lots.length) {
        const free = item.lots.map((l) => l.expires).filter((d) => !L.holdOf(item, d));
        if (free.length) p.hold(item.name, free.slice(0, 1 + rand(2)));
        if (free.length && rand(4) === 0) p.take(before);
      } else if (kind === 10 && item.holds) p.free(item.name, [item.holds[rand(item.holds.length)].expires]);
      if (rand(4) === 0) p.get(phones[rand(3)].sent.slice(-rand(8)));
    }
    const all = phones.flatMap((p) => p.sent);
    for (const p of phones) {
      const mix = [...all, ...all.slice(0, 20)].map((x) => [rand(1e6), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
      p.get(mix);
    }
    assert.deepEqual(view(phones[1].data), view(phones[0].data));
    assert.deepEqual(view(phones[2].data), view(phones[0].data));
    assert.deepEqual(Y.trail(phones[1].doc), Y.trail(phones[0].doc));
    assert.deepEqual(Y.trail(phones[2].doc), Y.trail(phones[0].doc));
    assert.ok(phones[0].data.items.every((i) => i.quantity >= 0));
    heldOnes += phones[0].data.items.filter((i) => i.holds).length;
  }
  assert.ok(heldOnes > 10, "holds were part of it");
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
  for (const bad of [null, 1, {}, { v: Y.PATCH_VERSION + 1, at: "x" }, { v: 1, at: "nope" }]) assert.equal(Y.cleanPatch(bad), null);
  const at = Y.nextStamp("", T0, "aaaaaa");
  const p = Y.cleanPatch({ v: 1, at, items: { x: { add: 1, set: { name: "Rice", evil: 1, quantity: 99 }, count: [["2027-01-01", 5], ["bad", 2], ["", -4], "x"], delta: "no" }, y: 5 }, tx: [{ type: "receive" }, { id: "t1", type: "receive", date: "2026-12-01", delta: -5 }], txDel: [1, "t9"], bags: { b: 7 }, settings: { pantryName: "Hope", lastBackupAt: "x" } });
  assert.deepEqual(p.items.x, { add: 1, set: { name: "Rice" }, count: [["2027-01-01", 5]], delta: [] });
  assert.deepEqual([p.tx, p.txDel, p.bags, p.settings, p.items.y], [[], ["t9"], { b: null }, { pantryName: "Hope" }, undefined]);
  const r = Y.apply(Y.emptyDoc(), [], [p]);
  assert.equal(Y.toData(r.doc, r.transactions, {}).items[0].quantity, 5);
  // One bad field doesn't take the good ones with it.
  const mixed = Y.cleanPatch({ v: 2, at, items: { x: { set: { name: "Rice", notes: { a: 1 }, nutrition: { sodium: 5, sugar: {} }, barcodes: ["12", {}] } } }, bags: { b: { name: {}, lines: [{ itemId: "x", quantity: 2, more: {} }, 7] } }, settings: { pantryName: "Hope", contactName: {} } });
  assert.deepEqual([mixed.items.x.set, mixed.bags.b, mixed.settings], [{ name: "Rice", nutrition: { sodium: 5 }, barcodes: ["12"] }, { name: "", lines: [{ itemId: "x", quantity: 2 }] }, { pantryName: "Hope" }]);
  // Names that every JavaScript object already has can't be ids. Looking one up would find something else.
  const [corn, hold] = [{ add: 1, set: { name: "Corn" } }, { type: "hold", date: "2026-12-01", delta: 0, held: 1, lots: [{ expires: "", delta: 0 }] }];
  const taken = Y.cleanPatch(JSON.parse(`{"v":3,"at":"${at}","items":{"__proto__":${JSON.stringify(corn)},"constructor":${JSON.stringify(corn)}},"bags":{"toString":{"name":"Bag"}},"txDel":["valueOf","t9"],"txBack":["__proto__"],"tx":${JSON.stringify([{ ...hold, id: "constructor", itemId: "x" }, { ...hold, id: "t1", itemId: "constructor" }, { ...hold, id: "t2", itemId: "x" }])}}`));
  assert.deepEqual([Object.keys(taken.items), taken.bags, taken.txDel, taken.txBack, taken.tx.map((t) => t.id)], [[], {}, ["t9"], [], ["t2"]]);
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
  assert.deepEqual(Y.trail(b.doc).undone.map((u) => [u.entry.type, u.entry.to]), [["adjust", 6]]);
});

test("who logged something comes from the storage service, not from the patch", () => {
  const tx = { id: "t1", date: "2027-01-05", recordedAt: "2027-01-05T10:00:00.000Z", type: "receive", itemId: "x", itemName: "Rice", delta: 5, by: "someone-else" };
  const raw = { v: 1, at: Y.nextStamp("", Date.UTC(2027, 0, 5), "aaaaaa"), items: {}, tx: [tx], who: " Maria ", by: "someone-else" };
  const r = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch(raw, "uid-maria")]);
  assert.equal(r.transactions[0].by, "uid-maria");
  assert.equal(r.doc.people["uid-maria"].v, "Maria");
  assert.equal(Y.withNames(r.transactions, r.doc)[0].by, "Maria");
  // History brought in when sharing started says who brought it, because nobody can check who wrote it.
  const old = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ ...raw, start: 1 }, "uid-maria")]);
  assert.deepEqual([old.transactions[0].by, old.transactions[0].before], ["uid-maria", 1]);
  assert.deepEqual(S.normalizeData({ ...S.emptyData(), transactions: old.transactions }).data.transactions, old.transactions, "and still does after a restart");
  // Today's stock isn't what an old count came to.
  const count = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ ...raw, start: 1, items: { x: { add: 1, set: { name: "Rice" }, count: [["", 40]] } }, tx: [{ ...tx, type: "adjust" }] }, "uid-maria")]);
  assert.equal(count.transactions[0].to, undefined);
  // Old entries of food that isn't in the inventory any more are only that.
  const past = Y.apply(Y.emptyDoc(), [], [Y.cleanPatch({ ...raw, start: 1, items: { y: { add: 1, set: { name: "Beans" }, count: [["", 4]] } } }, "uid-maria")]);
  assert.deepEqual(Y.trail(past.doc).other.map((o) => [o.by, o.start, o.items.map((i) => i.name)]), [["uid-maria", true, ["Beans"]]]);
});

test("only real holds come in from outside", () => {
  const at = Y.nextStamp("", T0, "aaaaaa");
  const hold = { [JAN]: { why: "<img>", note: { a: 1 }, since: "soon", evil: 1 }, "2027-02-31": { why: "Recalled" }, "": { why: "Recalled", note: "y".repeat(900), since: JAN }, [JUN]: null, "2027-07-01": true, "2027-08-01": [1] };
  const p = Y.cleanPatch({ v: Y.PATCH_VERSION, at, items: { x: { add: 1, set: { name: "Rice" }, count: [[JAN, 5]], hold } } });
  assert.deepEqual(p.items.x.hold, { [JAN]: { why: "Other", note: "", since: "" }, "": { why: "Recalled", note: "y".repeat(200), since: JAN }, [JUN]: null });
  const r = Y.apply(Y.emptyDoc(), [], [p]);
  const doc = Y.cleanDoc(JSON.parse(JSON.stringify(r.doc)));
  assert.deepEqual(JSON.parse(JSON.stringify(doc)), JSON.parse(JSON.stringify(r.doc)), "a saved record can be read back");
  assert.deepEqual(Y.toData(doc, [], {}).items[0].holds.map((h) => h.expires), [JAN, ""]);
  const broken = Y.cleanDoc({ items: { x: { add: at, h: { nope: { at, v: {} }, [JAN]: { at: "x", v: {} }, [JUN]: { at, v: "yes" } } } }, odd: { [at]: { by: "b", items: {}, freed: { x: "all", y: [JAN, 7, "soon"] } } } });
  assert.deepEqual(broken.items.x.h, {});
  assert.deepEqual(broken.odd[at].freed, { y: [JAN] });
});

test("no patch, however broken, can stop the app", () => {
  const evil = { toString: null, valueOf: null };
  const deep = JSON.parse(`${"[".repeat(3000)}${"]".repeat(3000)}`);
  const at = Y.nextStamp("", T0, "aaaaaa");
  const good = { v: 2, at: Y.nextStamp(at, T0, "aaaaaa"), items: { rice: { add: 1, set: { name: "Rice" }, count: [["", 5]] } } };
  const bads = [evil, deep, [], "x", 0, null, { a: 1 }, { length: 5 }, -1, 1e300, "9".repeat(500), true];
  const wires = [];
  for (const x of bads) {
    const set = Object.fromEntries(["name", "category", "unit", "par", "dateType", "location", "notes", "lbsPerUnit", "barcodes", "countedAt", "uncounted", "nutrition"].map((k) => [k, x]));
    const t = Object.fromEntries(["id", "date", "recordedAt", "itemId", "itemName", "category", "unit", "delta", "lbs", "source", "reason", "lots", "visitId", "groupId", "householdSize", "note", "by"].map((k) => [k, x]));
    wires.push({ v: 2, at, items: { a: x, b: { add: x, set, count: x, delta: x }, c: { add: 1, set: { ...set, name: "Corn" }, count: [x, [x, x], ["", 1]], hold: x }, d: { add: 1, set: { name: "Peas" }, hold: { "": x, [JAN]: { why: x, note: x, since: x } } } }, who: x, start: x });
    wires.push({ v: 2, at, tx: [x, { ...t, type: "receive" }, { ...t, type: x }, { ...t, type: "receive", id: "k", date: "2026-12-01", delta: 1 }, { ...t, type: "hold", id: "h", date: "2026-12-01", delta: 0, held: x, lots: [{ expires: "", delta: 0 }] }], txDel: x, txBack: [x], bags: { b: x, c: { name: x, lines: x }, d: { name: "Bag", lines: [x, { itemId: x, quantity: x }] } } });
    wires.push({ v: 2, at, settings: Object.fromEntries(["pantryName", "contactName", "contactInfo", "soonDays", "watchDays", "lowStockRatio", "coverWeeks", "__proto__"].map((k) => [k, x])) });
    wires.push({ v: x, at }, { v: 2, at: x }, x);
  }
  for (const w of [...wires, good]) {
    let out = { doc: Y.emptyDoc(), transactions: [] };
    for (const one of [w, good]) {
      const p = Y.cleanPatch(one, "ben", T0);
      if (p) out = Y.apply(out.doc, out.transactions, [p]);
    }
    const data = Y.toData(Y.cleanDoc(JSON.parse(JSON.stringify(out.doc))), out.transactions, S.emptyData().settings);
    assert.equal(data.items.find((i) => i.id === "rice").quantity, 5);
    assert.deepEqual(S.normalizeData(JSON.parse(JSON.stringify(data))).data.items, data.items, "what is saved can be read back");
    Y.trail(out.doc);
    G.transactionsToCSV(data.transactions);
    G.buildActivityReport(data.transactions, {});
  }
});

test("no run of odd changes can stop the app either, or make two phones disagree", () => {
  // Each is fine alone, so this is about what they do together. Some use names that every JavaScript object already has.
  const items = ["corn", "__proto__", "rice", "constructor", "corn", "toString"];
  const dates = ["", JAN, JUN];
  let seed = 11; // the same "random" changes every time
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const some = (counts, make) => Array.from({ length: pick(counts) }, make);
  const keyed = (names, make) => Object.fromEntries([[pick(names), make()]]);
  for (let run = 0; run < 1500; run++) {
    const unused = ["t1", "t2", "__proto__", "t3", "constructor", "t4", "t5", "t6"];
    const ids = [...unused];
    const entry = () => {
      const type = pick(["receive", "distribute", "hold", "release"]);
      const delta = { receive: 3, distribute: -2 }[type] || 0;
      return { id: unused.pop(), type, date: "2026-12-20", itemId: pick(items), itemName: "Corn", delta, held: 1, lots: [{ expires: pick(dates), delta }] };
    };
    let at = "";
    const patches = some([2, 3, 4], () => {
      at = Y.nextStamp(at, T0, pick(["aaaaaa", "bbbbbb"]));
      const item = () => ({ add: pick([0, 1]), del: pick([0, 0, 1]), set: { name: "Corn" }, ...pick([{}, { count: [[pick(dates), 4]] }, { delta: [[pick(dates), pick([-2, 3])]] }]), hold: keyed(dates, () => pick([null, { why: "Recalled" }])) });
      const raw = { v: Y.PATCH_VERSION, at, items: pick([{}, keyed(items, item)]), tx: some([0, 1, 2], entry), txDel: some([0, 1], () => pick(ids)), txBack: some([0, 0, 1], () => pick(ids)), bags: keyed(items, () => pick([null, { name: "Bag", lines: [{ itemId: pick(items), quantity: 1 }] }])) };
      return Y.cleanPatch(JSON.parse(JSON.stringify(raw)), "ben", T0);
    });
    const play = (batches) => {
      let out = { doc: Y.emptyDoc(), transactions: [] };
      for (const b of batches) out = Y.apply(out.doc, out.transactions, b);
      const doc = Y.cleanDoc(JSON.parse(JSON.stringify(out.doc)));
      assert.deepEqual(Y.trail(doc), Y.trail(out.doc), "a saved record says the same");
      return Y.toData(doc, out.transactions, S.emptyData().settings);
    };
    const data = play(patches.map((p) => [p]));
    assert.deepEqual(play([patches]), data, "all at once");
    assert.deepEqual(play(patches.map((p) => [p]).reverse()), data, "in another order");
    assert.deepEqual(S.normalizeData(JSON.parse(JSON.stringify(data))).data.items, data.items, "what is saved can be read back");
  }
});

test("a record saved by 4.0.1, which still took such names as ids, can't stop the app", () => {
  const at = Y.nextStamp("", T0, "aaaaaa");
  const doc = Y.cleanDoc(JSON.parse(`{"items":{"constructor":{"add":"${at}"},"corn":{"add":"${at}"}},"bags":{"toString":{"at":"${at}","v":null}},"gone":{"valueOf":{"del":"${at}"}},"odd":{"${at}":{"by":"ben","items":{"toString":{"count":4}},"freed":{"constructor":["${JAN}"]}}}}`));
  assert.deepEqual(Y.trail(doc), { undone: [], other: [] });
  assert.deepEqual([doc.items, doc.bags, doc.gone].map((o) => Object.keys(o)), [["corn"], [], []]);
});

test("a stamp from a broken clock is refused everywhere, and never made here", () => {
  assert.equal(Y.cleanPatch({ v: 1, at: "zzzzzzzzz-000-aaaaaa", items: {} }), null);
  // Clocks differ a little. More than that is refused, and so is a change that nobody knows the arrival time of.
  const stamped = (ms) => ({ v: 2, at: Y.nextStamp("", T0 + ms, "aaaaaa"), items: {} });
  assert.ok(Y.cleanPatch(stamped(Y.LATE), "ben", T0));
  assert.equal(Y.cleanPatch(stamped(Y.LATE + 1), "ben", T0), null);
  assert.equal(Y.cleanPatch(stamped(0), "ben", 0), null);
  assert.ok(Y.cleanPatch(stamped(Y.LATE + 1), "ben"), "what this device made itself waits here until the clock has been checked");
  const at = Y.nextStamp("", Date.UTC(2999, 0, 1), "aaaaaa");
  assert.ok(Y.cleanPatch({ v: 1, at, items: {} }));
});

test("changes from the last version of the app still count, and from the next one they are left alone", () => {
  const a = phone("aaaaaa", () => T0);
  const wire = a.save({ ...a.data, settings: { ...a.data.settings, coverWeeks: 6 } });
  assert.equal(wire.v, 3);
  assert.equal(Y.cleanPatch({ ...wire, v: 1 }).settings.coverWeeks, 6, "changes saved by 2.2.0 still count");
  assert.equal(Y.cleanPatch({ ...wire, v: 2 }).settings.coverWeeks, 6, "and those saved by 4.0.1");
  assert.equal(Y.cleanPatch({ ...wire, v: 4 }), null);
  assert.equal(Y.cleanPatch({ ...wire, v: 0 }), null);
  // Everyone is asked to update when the number on the outside of a change goes up, so only the access rules may do that.
  const rules = readFileSync(join(__dirname, "../firestore.rules"), "utf8");
  assert.deepEqual([...rules.matchAll(/after\(\)\.v == (\d+)/g)].map((m) => Number(m[1])), [Y.PATCH_VERSION]);
  assert.equal(require("../cloud.js").VERSION, Y.PATCH_VERSION);
});

test("a name can't be made to look like someone else's, and whoever leaves it out is still told apart", () => {
  assert.equal(Y.cleanName("  Ana \u200b\n Lopez\u202e "), "Ana Lopez");
  assert.equal(Y.cleanName("x".repeat(60)).length, 40);
  assert.deepEqual([null, undefined, "\u200b"].map(Y.cleanName), ["", "", ""]);
  assert.ok(Y.sameName("ANA", " ａｎａ\u2060"));
  for (const gap of ["\u200b", "\u3164", "\u2800", "\ufe0f", "\u00a0", "\t"]) assert.ok(Y.sameName("Ana Lopez", `Ana ${gap} Lopez${gap}`), "blank characters make no difference");
  assert.equal(Y.sameName("Ana", "Anna"), false);
  const at = Y.nextStamp("", T0, "aaaaaa");
  const long = "Maximiliana Konstantinopolou-Featherston";
  const people = Object.fromEntries(Object.entries({ aaaa1111: "Ana", bbbb2222: "ana", cccc3333: "Cy", eeee5555: long, ffff6666: long }).map(([id, v]) => [id, { at, v }]));
  const doc = { ...Y.emptyDoc(), people };
  assert.deepEqual(["aaaa1111", "bbbb2222", "cccc3333", ""].map((id) => Y.nameIn(doc, id)), ["Ana (aaaa)", "ana (bbbb)", "Cy", ""]);
  // An altered app can leave its owner's name out, but not the account.
  assert.equal(Y.nameIn(doc, "dddd4444"), "Someone without a name (dddd)");
  assert.equal(Y.nameIn(doc, "dddd4444", "dee@example.org"), "dee@example.org");
  assert.equal(Y.nameIn(doc, "cccc3333", "cy@example.org"), "Cy");
  const tx = { type: "receive", date: "2026-12-01", delta: 1 };
  const named = Y.withNames(["cccc3333", "dddd4444", "eeee5555", undefined].map((by) => ({ ...tx, by })), doc).map((t) => G.normalizeTransaction(t).by);
  assert.deepEqual(named, ["Cy", "Someone without a name (dddd)", `${long} (eeee)`, undefined], "also in files, and after sharing ends");
});
