// Several package dates for one item ("lots"), and saving many lines as one event.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");

const NOW = new Date(2027, 0, 10, 12, 0, 0);
const make = (o) => L.normalizeItem({ name: "Milk", unit: "cartons", category: "Dairy & eggs", dateType: "use-by", id: "milk", ...o }).item;
const milk = () => make({ lots: [{ expires: "2027-01-05", quantity: 4 }, { expires: "2027-01-14", quantity: 6 }, { expires: "2027-06-01", quantity: 10 }] });
const rice = () => make({ id: "rice", name: "Rice", unit: "bags", dateType: "best-by", quantity: 10, expires: "" });
const lots = (items, id) => items.find((i) => i.id === (id || "milk")).lots.map((l) => `${l.quantity}@${l.expires || "none"}`);
/** Whatever happens, the total and the earliest date must match the lots. */
function check(items) {
  for (const i of items) {
    assert.equal(i.quantity, L.round2(i.lots.reduce((n, l) => n + l.quantity, 0)), i.name);
    assert.equal(i.expires, i.lots[0]?.expires ?? "", i.name);
    assert.ok(i.lots.every((l) => l.quantity > 0));
  }
}

test("old items with one date become one lot; bad lots are cleaned", () => {
  assert.deepEqual(make({ quantity: 3, expires: "2027-02-01" }).lots, [{ expires: "2027-02-01", quantity: 3 }]);
  assert.deepEqual(make({ quantity: 0, expires: "2027-02-01" }).lots, []);
  const i = make({ quantity: 999, lots: [{ expires: "2027-03-01", quantity: 2 }, { expires: "2027-02-01", quantity: 1 }, { expires: "2027-03-01", quantity: 3 }, { expires: "nope", quantity: 1 }, { quantity: -4 }, null] });
  assert.deepEqual(lots([i]), ["1@2027-02-01", "5@2027-03-01", "1@none"]);
  check([i]);
});

test("more dates than one item can hold are merged, never dropped", () => {
  const many = Array.from({ length: 90 }, (_, n) => ({ expires: L.formatDate(new Date(2028, 0, 1 + n)), quantity: 2 }));
  const i = make({ lots: many });
  assert.equal(i.quantity, 180);
  assert.equal(i.lots.length, 60);
  check([i]);
});

test("alerts look at every date, not just the first", () => {
  const a = L.dateAlerts([milk()], NOW, { soonDays: 7, watchDays: 30 });
  assert.deepEqual(a.map((x) => [x.status, x.lot.quantity]), [["expired", 4], ["soon", 6]]);
  const r = L.buildReport([milk()], NOW);
  assert.equal(r.expired.length, 1);
  assert.equal(r.soon.length, 1);
  assert.equal(L.usableQuantity(milk(), NOW), 16);
});

test("receiving adds a lot and undo removes only that lot", () => {
  const r = G.recordMovement([milk()], { type: "receive", itemId: "milk", quantity: 5, expires: "2027-03-01" }, NOW);
  assert.deepEqual(lots(r.items), ["4@2027-01-05", "6@2027-01-14", "5@2027-03-01", "10@2027-06-01"]);
  check(r.items);
  assert.deepEqual(lots(G.undoTransaction(r.items, [r.transaction], r.transaction.id).items), lots([milk()]));
  assert.match(G.recordMovement([milk()], { type: "receive", itemId: "milk", quantity: 5, expires: "2027-02-31" }, NOW).errors[0], /real date/);
});

test("hand-outs use the oldest food still in date and never expired lots", () => {
  const r = G.recordVisit([milk()], { lines: [{ itemId: "milk", quantity: 8 }] }, NOW);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(lots(r.items), ["4@2027-01-05", "8@2027-06-01"]);
  check(r.items);
  assert.match(G.recordVisit([milk()], { lines: [{ itemId: "milk", quantity: 17 }] }, NOW).errors[0], /only 16 cartons can be handed out\. 4 more are past their use-by date\./);
  const back = G.undoVisit(r.items, r.transactions, r.transactions[0].visitId);
  assert.deepEqual(lots(back.items), lots([milk()]), "undo returns each carton to its own date");
});

test("an item with an expired lot and a good one can still be handed out", () => {
  assert.deepEqual(G.pickList([milk()], NOW).map((i) => i.id), ["milk"]);
  const allOld = make({ lots: [{ expires: "2027-01-05", quantity: 4 }] });
  assert.deepEqual(G.pickList([allOld], NOW), []);
});

test("throwing out one date leaves the others alone", () => {
  const r = G.recordMovement([milk()], { type: "discard", itemId: "milk", quantity: 4, expires: "2027-01-05" }, NOW);
  assert.deepEqual(lots(r.items), ["6@2027-01-14", "10@2027-06-01"]);
  assert.match(G.recordMovement([milk()], { type: "discard", itemId: "milk", quantity: 5, expires: "2027-01-05" }, NOW).errors[0], /only 4 cartons/);
  const undated = G.recordMovement([rice()], { type: "discard", itemId: "rice", quantity: 2, expires: "" }, NOW);
  assert.deepEqual(lots(undated.items, "rice"), ["8@none"]);
});

test("a lower count comes off the oldest food; a higher one goes to food still in date", () => {
  const low = G.recordMovement([milk()], { type: "adjust", itemId: "milk", quantity: 15 }, NOW);
  assert.deepEqual(lots(low.items), ["5@2027-01-14", "10@2027-06-01"]);
  const high = G.recordMovement([milk()], { type: "adjust", itemId: "milk", quantity: 23 }, NOW);
  assert.deepEqual(lots(high.items), ["4@2027-01-05", "9@2027-01-14", "10@2027-06-01"]);
  check(low.items);
  check(high.items);
  for (const r of [low, high]) assert.deepEqual(lots(G.undoTransaction(r.items, [r.transaction], r.transaction.id).items), lots([milk()]));
});

test("recordBatch saves a delivery as one event, all or nothing", () => {
  const lines = [{ itemId: "milk", quantity: 5, expires: "2027-03-01" }, { itemId: "milk", quantity: 2, expires: "2027-04-01" }, { itemId: "rice", quantity: 3, lbs: 7 }];
  const r = G.recordBatch([milk(), rice()], { type: "receive", source: "Food bank", lines }, NOW);
  assert.deepEqual(r.errors, []);
  assert.equal(r.transactions.length, 3);
  assert.equal(new Set(r.transactions.map((t) => t.groupId)).size, 1);
  assert.equal(r.transactions[2].lbs, 7);
  check(r.items);
  const events = G.groupHistory(r.transactions);
  assert.equal(events.length, 1);
  assert.equal(events[0].quantity, 10);

  const u = G.undoTransaction(r.items, r.transactions, r.transactions[1].id);
  assert.deepEqual(u.transactions, [], "undo takes the whole delivery back");
  assert.deepEqual([lots(u.items), lots(u.items, "rice")], [lots([milk()]), ["10@none"]]);

  const start = [milk(), rice()];
  const bad = G.recordBatch(start, { type: "discard", lines: [{ itemId: "rice", quantity: 1 }, { itemId: "milk", quantity: 99 }] }, NOW);
  assert.match(bad.errors[0], /Milk: only 20/);
  assert.equal(bad.items, start, "nothing changed");
  assert.match(G.recordBatch(start, { type: "receive", lines: [] }, NOW).errors[0], /nothing entered/);
});

test("undoing a delivery fails cleanly if some of it is gone", () => {
  const r = G.recordBatch([make({ quantity: 0 }), rice()], { type: "receive", lines: [{ itemId: "milk", quantity: 5 }, { itemId: "rice", quantity: 1 }] }, NOW);
  const v = G.recordVisit(r.items, { lines: [{ itemId: "milk", quantity: 2 }] }, NOW);
  const all = [...r.transactions, ...v.transactions];
  const u = G.undoTransaction(v.items, all, r.transactions[0].id);
  assert.match(u.errors[0], /can't undo: only 3 cartons of Milk left/);
  assert.equal(u.items, v.items);
  assert.equal(u.transactions, all);
});

test("a shelf count marks items as counted and records only the differences", () => {
  const fresh = make({ id: "new", name: "Soup", quantity: 0, uncounted: true });
  assert.equal(L.stockStatus(fresh), "uncounted");
  const r = G.recordBatch([milk(), rice(), fresh], { type: "adjust", lines: [{ itemId: "milk", quantity: 20 }, { itemId: "rice", quantity: 9 }, { itemId: "new", quantity: 0 }] }, NOW);
  assert.equal(r.transactions.length, 1);
  assert.equal(r.unchanged, 2);
  assert.ok(r.items.every((i) => i.countedAt === "2027-01-10"));
  assert.equal(L.stockStatus(r.items[2]), "out", "counted at zero is really out");
});

test("setLots corrects dates without inventing stock movements", () => {
  const moved = G.setLots([milk()], "milk", [{ expires: "2027-02-01", quantity: 20 }], "Edited", NOW);
  assert.equal(moved.transaction, null);
  assert.deepEqual(lots(moved.items), ["20@2027-02-01"]);
  const more = G.setLots([milk()], "milk", [{ expires: "2027-01-05", quantity: 1 }, { expires: "2027-06-01", quantity: 25 }], "Edited", NOW);
  assert.equal(more.transaction.delta, 6);
  const saved = G.normalizeTransaction(JSON.parse(JSON.stringify(more.transaction)));
  assert.deepEqual(saved.lots, more.transaction.lots);
  assert.deepEqual(lots(G.undoTransaction(more.items, [saved], saved.id).items), lots([milk()]));
});

test("entries from before package dates were tracked can still be undone", () => {
  const old = { id: "t1", type: "distribute", date: "2027-01-02", delta: -2, itemId: "milk", itemName: "Milk", visitId: "v1" };
  const t = G.normalizeTransaction(old);
  assert.deepEqual(t.lots, []);
  assert.equal(G.undoVisit([milk()], [t], "v1").items[0].quantity, 22);
  const got = G.normalizeTransaction({ id: "t2", type: "receive", date: "2027-01-02", delta: 12, itemId: "milk", source: "Food bank" });
  const u = G.undoTransaction([milk()], [got], "t2");
  assert.equal(u.items[0].quantity, 8);
  check(u.items);
});

test("history entries whose dates don't add up lose the dates, not the entry", () => {
  const t = G.normalizeTransaction({ type: "receive", date: "2027-01-01", delta: 5, lots: [{ expires: "2027-02-01", delta: 900 }] });
  assert.equal(t.delta, 5);
  assert.deepEqual(t.lots, []);
});

test("random activity never breaks the totals, and undoing it all gets back to the start", () => {
  let s = 7;
  const rand = (n) => ((s = (s * 1103515245 + 12345) % 2147483648), s % n);
  const dates = ["", "2027-01-05", "2027-01-12", "2027-02-01", "2027-08-01"];
  const start = [milk(), rice(), make({ id: "c", name: "Corn", dateType: "best-by", quantity: 7, expires: "2027-01-05" })];
  let items = start;
  let txs = [];
  const order = [];
  for (let k = 0; k < 400; k++) {
    const itemId = ["milk", "rice", "c"][rand(3)];
    const quantity = rand(9) + (rand(2) ? 0.25 : 0);
    const kind = rand(4);
    const r =
      kind === 0 ? G.recordBatch(items, { type: "receive", lines: [{ itemId, quantity, expires: dates[rand(5)] }] }, NOW)
      : kind === 1 ? G.recordVisit(items, { lines: [{ itemId, quantity }] }, NOW)
      : kind === 2 ? G.recordBatch(items, { type: "discard", lines: [{ itemId, quantity }] }, NOW)
      : G.recordBatch(items, { type: "adjust", lines: [{ itemId, quantity }] }, NOW);
    check(r.items);
    if (r.errors.length) assert.equal(r.items, items);
    else if (r.transactions.length) order.push(r.transactions[0].id);
    items = r.items;
    txs = [...txs, ...r.transactions];
  }
  assert.ok(order.length > 150, `enough happened (${order.length})`);
  for (const id of order.reverse()) {
    const u = G.undoTransaction(items, txs, id);
    assert.deepEqual(u.errors, []);
    check(u.items);
    items = u.items;
    txs = u.transactions;
  }
  assert.deepEqual(items.map((i) => i.lots), start.map((i) => i.lots));
  assert.deepEqual(txs, []);
});

test("CSV keeps every package date and barcode", () => {
  const item = { ...milk(), barcodes: ["41220000001", "4006381333931"] };
  const csv = L.toCSV([item, rice()]);
  assert.equal(csv.trim().split("\r\n").length, 1 + 3 + 1);
  const { items, errors } = L.itemsFromCSV(csv);
  assert.deepEqual(errors, []);
  assert.deepEqual(items.map((i) => i.lots), [item.lots, rice().lots]);
  assert.deepEqual(items[0].barcodes, item.barcodes);
  const named = L.itemsFromCSV("name,quantity,unit,expires\nCorn,5,cans,2027-05-01\ncorn,3,cans,2028-05-01\nCorn,2,cases,\n").items;
  assert.deepEqual(named.map((i) => [i.quantity, i.noId]), [[8, true], [2, true]], "same name and unit is one item");
});

test("barcodes: one spelling, digits only", () => {
  assert.equal(L.cleanBarcode("0041220000001"), L.cleanBarcode("041220000001"));
  assert.equal(L.cleanBarcode("12ab"), "");
  assert.deepEqual(L.cleanBarcodes("036000291452, 36000291452 abc"), ["36000291452"]);
});

test("version 2 data is upgraded with nothing lost", () => {
  const v2 = {
    schemaVersion: 2,
    items: [{ id: "a", name: "Corn", category: "Canned vegetables", quantity: 20, unit: "cans", par: 80, expires: "2027-02-01", dateType: "best-by", location: "A1", notes: "n", lbsPerUnit: 0.9 }],
    transactions: [{ id: "t1", type: "receive", date: "2027-01-01", recordedAt: "2027-01-01T10:00:00.000Z", itemId: "a", itemName: "Corn", category: "Canned vegetables", unit: "cans", delta: 20, lbs: 18, source: "Food bank", reason: "", visitId: "", householdSize: 0, note: "" }],
    settings: { pantryName: "P", lastBackupAt: "2027-01-02T10:00:00.000Z" },
  };
  const m = new Map([[S.KEY, JSON.stringify(v2)]]);
  const store = S.createStore({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
  const { data, warnings, readOnly } = store.load();
  assert.deepEqual(warnings, []);
  assert.equal(readOnly, false);
  for (const [k, v] of Object.entries(v2.items[0])) assert.deepEqual(data.items[0][k], v, k);
  for (const [k, v] of Object.entries(v2.transactions[0])) assert.deepEqual(data.transactions[0][k], v, k);
  assert.equal(data.settings.pantryName, "P");
  assert.deepEqual(data.bags, []);
  store.save(data);
  assert.equal(JSON.parse(m.get(S.KEY)).schemaVersion, S.SCHEMA_VERSION);
  assert.deepEqual(store.load().data, data, "saving and loading again changes nothing");
});

test("standard bags keep only real items and sensible amounts", () => {
  const bags = S.normalizeBags([{ name: " Family ", lines: [{ itemId: "milk", quantity: 2 }, { itemId: "gone", quantity: 1 }, { itemId: "rice", quantity: -1 }] }, { name: "", lines: [{ itemId: "milk", quantity: 1 }] }, null], [milk(), rice()]);
  assert.equal(bags.length, 1);
  assert.equal(bags[0].name, "Family");
  assert.deepEqual(bags[0].lines, [{ itemId: "milk", quantity: 2 }]);
});

test("an unfinished list survives saving, and tampering can't break it", () => {
  const m = new Map();
  const store = S.createStore({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
  const draft = store.loadDraft();
  assert.deepEqual(draft.receive.lines, []);
  draft.receive.lines.push({ key: "milk", itemId: "milk", quantity: "5", expires: "2027-02-01", lbs: "" });
  store.saveDraft(draft);
  assert.deepEqual(store.loadDraft(), draft);
  store.saveDraft(S.normalizeDraft({}));
  assert.equal(m.size, 0, "an empty list leaves nothing behind");
  for (const bad of ["[]", "5", '{"receive":5}', '{"receive":{"lines":[1,null,{"itemId":{}}],"newItems":{"x":null},"date":{}}}', "{"]) {
    m.set(S.DRAFT_KEY, bad);
    assert.doesNotThrow(() => store.loadDraft(), bad);
  }
});
