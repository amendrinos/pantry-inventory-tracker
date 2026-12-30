const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");

const NOW = new Date(2027, 0, 10, 12, 0, 0);

function items() {
  return [
    { name: "Rice", category: "Grains & pasta", quantity: 10, unit: "bags", par: 20, lbsPerUnit: 2, id: "rice" },
    { name: "Tuna", category: "Canned protein", quantity: 5, unit: "cans", par: 10, lbsPerUnit: 0.3125, id: "tuna" },
    { name: "Formula", category: "Baby & infant", quantity: 3, unit: "cans", expires: "2027-01-05", dateType: "use-by", id: "formula" },
    { name: "Soup", category: "Soups & meals", quantity: 8, unit: "cans", expires: "2027-01-12", id: "soup" },
  ].map((r) => L.normalizeItem(r).item);
}

test("receive adds stock and computes pounds from lbsPerUnit", () => {
  const start = items();
  const r = G.recordMovement(start, { type: "receive", itemId: "rice", quantity: 5, source: "Food bank" }, NOW);
  assert.deepEqual(r.errors, []);
  assert.equal(r.items.find((i) => i.id === "rice").quantity, 15);
  assert.equal(start.find((i) => i.id === "rice").quantity, 10, "input not mutated");
  assert.equal(r.transaction.delta, 5);
  assert.equal(r.transaction.lbs, 10);
  assert.equal(r.transaction.source, "Food bank");
  assert.equal(r.transaction.date, "2027-01-10");
  assert.equal(r.transaction.itemName, "Rice");
});

test("receive accepts a weighed total that overrides lbsPerUnit", () => {
  const r = G.recordMovement(items(), { type: "receive", itemId: "rice", quantity: 5, lbs: "9.5" }, NOW);
  assert.equal(r.transaction.lbs, 9.5);
  assert.equal(r.transaction.source, "Other");
});

test("discard can't remove more than on hand, and records a reason", () => {
  const bad = G.recordMovement(items(), { type: "discard", itemId: "tuna", quantity: 6 }, NOW);
  assert.match(bad.errors[0], /only 5 cans on hand/);
  assert.match(G.recordMovement([{ id: "one", name: "Corn", unit: "cans", quantity: 1 }], { type: "discard", itemId: "one", quantity: 2 }, NOW).errors[0], /only 1 can on hand/);
  const ok = G.recordMovement(items(), { type: "discard", itemId: "formula", quantity: 3, reason: "Past use-by date" }, NOW);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.items.find((i) => i.id === "formula").quantity, 0);
  assert.equal(ok.transaction.delta, -3);
  assert.equal(ok.transaction.reason, "Past use-by date");
});

test("adjust sets the counted total and records the difference", () => {
  const r = G.recordMovement(items(), { type: "adjust", itemId: "tuna", quantity: 2 }, NOW);
  assert.equal(r.transaction.delta, -3);
  assert.equal(r.items.find((i) => i.id === "tuna").quantity, 2);
  assert.match(G.recordMovement(items(), { type: "adjust", itemId: "tuna", quantity: 5 }, NOW).errors[0], /nothing to change/);
});

test("movement validation rejects bad input without changing stock", () => {
  const start = items();
  const cases = [
    [{ type: "distribute", itemId: "rice", quantity: 1 }, /unknown movement type/],
    [{ type: "bogus", itemId: "rice", quantity: 1 }, /unknown movement type/],
    [{ type: "receive", itemId: "nope", quantity: 1 }, /item not found/],
    [{ type: "receive", itemId: "rice", quantity: 0 }, /at least 0.01/],
    [{ type: "receive", itemId: "rice", quantity: 0.004 }, /at least 0.01/],
    [{ type: "receive", itemId: "rice", quantity: "abc" }, /quantity/],
    [{ type: "receive", itemId: "rice", quantity: 1, date: "2027-02-01" }, /not in the future/],
    [{ type: "receive", itemId: "rice", quantity: 1, source: "<script>" }, /unknown source/],
    [{ type: "receive", itemId: "rice", quantity: 1, lbs: -4 }, /pounds/],
  ];
  for (const [input, re] of cases) {
    const r = G.recordMovement(start, input, NOW);
    assert.match(r.errors.join(" "), re, JSON.stringify(input));
    assert.equal(r.items, start);
    assert.equal(r.transaction, null);
  }
});

test("recordVisit hands out several items as one visit", () => {
  const r = G.recordVisit(
    items(),
    { lines: [{ itemId: "rice", quantity: 2 }, { itemId: "tuna", quantity: 3 }, { itemId: "soup", quantity: 0 }], householdSize: 4 },
    NOW
  );
  assert.deepEqual(r.errors, []);
  assert.equal(r.transactions.length, 2);
  assert.equal(new Set(r.transactions.map((t) => t.visitId)).size, 1);
  assert.ok(r.transactions.every((t) => t.type === "distribute" && t.householdSize === 4 && t.delta < 0));
  assert.equal(r.items.find((i) => i.id === "rice").quantity, 8);
  assert.equal(r.items.find((i) => i.id === "tuna").quantity, 2);
});

test("recordVisit is all-or-nothing and blocks past-use-by items", () => {
  const start = items();
  const over = G.recordVisit(start, { lines: [{ itemId: "rice", quantity: 2 }, { itemId: "tuna", quantity: 9 }] }, NOW);
  assert.match(over.errors.join(), /Tuna: only 5 cans/);
  assert.equal(over.items, start);

  const dup = G.recordVisit(start, { lines: [{ itemId: "tuna", quantity: 3 }, { itemId: "tuna", quantity: 3 }] }, NOW);
  assert.match(dup.errors.join(), /Tuna: only 5/, "lines for the same item are summed");

  const expired = G.recordVisit(start, { lines: [{ itemId: "formula", quantity: 1 }] }, NOW);
  assert.match(expired.errors.join(), /past its use-by/);

  assert.match(G.recordVisit(start, { lines: [] }, NOW).errors.join(), /at least one item/);
  assert.match(G.recordVisit(start, { lines: [{ itemId: "rice", quantity: 1 }], householdSize: 2.5 }, NOW).errors.join(), /whole number/);
  assert.match(G.recordVisit(start, { lines: [{ itemId: "rice", quantity: 1 }], householdSize: 99 }, NOW).errors.join(), /whole number/);
});

test("pickList is first-expiring-first-out and skips unusable stock", () => {
  const list = G.pickList(items(), NOW).map((i) => i.id);
  assert.deepEqual(list, ["soup", "rice", "tuna"]);
});

test("undoVisit restores stock and removes the visit's history", () => {
  const v = G.recordVisit(items(), { lines: [{ itemId: "rice", quantity: 2 }] }, NOW);
  const other = G.recordMovement(v.items, { type: "receive", itemId: "tuna", quantity: 1 }, NOW);
  const txs = [...v.transactions, other.transaction];
  const u = G.undoVisit(other.items, txs, v.transactions[0].visitId);
  assert.deepEqual(u.errors, []);
  assert.equal(u.items.find((i) => i.id === "rice").quantity, 10);
  assert.deepEqual(u.transactions, [other.transaction]);
  assert.match(G.undoVisit(other.items, txs, "missing").errors[0], /not found/);
});

test("weekStart returns the Monday of the week", () => {
  assert.equal(G.weekStart("2027-01-10"), "2027-01-04"); // Sunday
  assert.equal(G.weekStart("2027-01-04"), "2027-01-04"); // Monday
  assert.equal(G.weekStart("2027-01-06"), "2027-01-04");
});

test("buildActivityReport totals a date range", () => {
  let state = items();
  const txs = [];
  const add = (r) => {
    assert.deepEqual(r.errors, []);
    state = r.items;
    txs.push(...(r.transactions || [r.transaction]));
  };
  add(G.recordMovement(state, { type: "receive", itemId: "rice", quantity: 10, source: "Food bank", date: "2027-01-03" }, NOW));
  add(G.recordMovement(state, { type: "receive", itemId: "tuna", quantity: 8, source: "Food drive", date: "2027-01-08" }, NOW));
  add(G.recordVisit(state, { lines: [{ itemId: "rice", quantity: 2 }, { itemId: "tuna", quantity: 2 }], householdSize: 3, date: "2027-01-08" }, NOW));
  add(G.recordVisit(state, { lines: [{ itemId: "rice", quantity: 1 }], date: "2027-01-09" }, NOW));
  add(G.recordMovement(state, { type: "discard", itemId: "formula", quantity: 3, reason: "Past use-by date", date: "2027-01-09" }, NOW));
  add(G.recordMovement(state, { type: "adjust", itemId: "soup", quantity: 7, date: "2027-01-09" }, NOW));

  const all = G.buildActivityReport(txs);
  assert.equal(all.received.quantity, 18);
  assert.equal(all.received.lbs, 22.5);
  assert.deepEqual(all.received.bySource.map((s) => s.key), ["Food bank", "Food drive"]);
  assert.equal(all.distributed.quantity, 5);
  assert.equal(all.distributed.visits, 2);
  assert.equal(all.distributed.people, 3);
  assert.equal(all.distributed.visitsWithSize, 1);
  assert.equal(all.distributed.lbs, 6.63);
  assert.equal(all.discarded.quantity, 3);
  assert.equal(all.discarded.byReason[0].key, "Past use-by date");
  assert.deepEqual(all.adjustments, { count: 1, net: -1 });
  assert.deepEqual(all.weekly.map((w) => [w.week, w.visits]), [["2027-01-04", 2]]);

  const soap = { ...txs.find((t) => t.type === "distribute"), itemId: "soap", category: "Hygiene & household", delta: -4, lbs: 6 };
  const mixed = G.buildActivityReport([...txs, soap]).distributed;
  assert.deepEqual([mixed.lbs, mixed.foodLbs], [12.63, 6.63], "nobody eats soap, so it can't count as meals");
  // Baby food and diapers share a category.
  for (const [itemName, food] of [["Diapers size 4", false], ["Baby wipes", false], ["Pull-ups", false], ["Infant formula", true], ["Baby cereal", true]]) {
    const baby = G.buildActivityReport([{ ...soap, category: "Baby & infant", itemName }]).distributed;
    assert.equal(baby.foodLbs, food ? 6 : 0, itemName);
    assert.equal(L.isFood({ category: "Baby & infant", name: itemName }), food, itemName);
  }

  const range = G.buildActivityReport(txs, { from: "2027-01-04", to: "2027-01-08" });
  assert.equal(range.received.quantity, 8);
  assert.equal(range.distributed.visits, 1);
  assert.equal(range.discarded.quantity, 0);
});

test("transactionsToCSV filters by range, labels types and escapes formulas", () => {
  const r = G.recordMovement(items(), { type: "receive", itemId: "rice", quantity: 1, note: "=cmd()", date: "2027-01-09" }, NOW);
  const csv = G.transactionsToCSV([r.transaction], { from: "2027-01-01" });
  assert.match(csv, /^date,type,itemName/);
  assert.match(csv, /2027-01-09,Received,Rice/);
  assert.match(csv, /'=cmd\(\)/);
  assert.equal(G.transactionsToCSV([r.transaction], { from: "2027-01-10" }).trim().split("\n").length, 1);
});

test("a file of the history says which package dates came in or went out, so a recalled one can be followed", () => {
  const stock = items().map((i) => (i.id === "rice" ? L.withLots(i, [{ expires: "2027-02-01", quantity: 2 }, { expires: "", quantity: 9 }]) : i));
  const visit = G.recordVisit(stock, { lines: [{ itemId: "rice", quantity: 3 }], date: "2027-01-09" }, NOW);
  const more = G.recordMovement(stock, { type: "receive", itemId: "rice", quantity: 6, expires: "2027-03-01", date: "2027-01-09" }, NOW);
  const old = { ...more.transaction, id: "old", lots: [] };
  const [head, ...rows] = L.parseCSV(G.transactionsToCSV([...visit.transactions, more.transaction, old]));
  const dates = rows.map((r) => r[head.indexOf("packageDates")]);
  assert.deepEqual(dates, ["2027-02-01: 2; no date: 1", "2027-03-01: 6", ""]);
});

test("normalizeTransaction rejects malformed history entries", () => {
  assert.equal(G.normalizeTransaction(null), null);
  assert.equal(G.normalizeTransaction({ type: "steal", date: "2027-01-01", delta: 1 }), null);
  assert.equal(G.normalizeTransaction({ type: "receive", date: "yesterday", delta: 1 }), null);
  assert.equal(G.normalizeTransaction({ type: "receive", date: "2027-01-01", delta: "NaN" }), null);
  const t = G.normalizeTransaction({ type: "receive", date: "2027-01-01", delta: 2, source: "Hacker", category: "Nope", householdSize: 500 });
  assert.equal(t.source, "Other");
  assert.equal(t.category, "Other");
  assert.equal(t.householdSize, 0);
});

test("undoTransaction reverses a single entry and refuses if stock was used", () => {
  const r = G.recordMovement(items(), { type: "receive", itemId: "tuna", quantity: 4 }, NOW);
  const u = G.undoTransaction(r.items, [r.transaction], r.transaction.id);
  assert.deepEqual(u.errors, []);
  assert.equal(u.items.find((i) => i.id === "tuna").quantity, 5);
  assert.deepEqual(u.transactions, []);

  const used = r.items.map((i) => (i.id === "tuna" ? L.withLots(i, [{ expires: "", quantity: 2 }]) : i));
  assert.match(G.undoTransaction(used, [r.transaction], r.transaction.id).errors[0], /can't undo/);

  const d = G.recordMovement(items(), { type: "discard", itemId: "tuna", quantity: 2 }, NOW);
  assert.equal(G.undoTransaction(d.items, [d.transaction], d.transaction.id).items.find((i) => i.id === "tuna").quantity, 5);

  const v = G.recordVisit(items(), { lines: [{ itemId: "rice", quantity: 1 }] }, NOW);
  assert.equal(G.undoTransaction(v.items, v.transactions, v.transactions[0].id).items.find((i) => i.id === "rice").quantity, 10);
  assert.match(G.undoTransaction(items(), [], "x").errors[0], /not found/);
});

test("undo of a hand-out without a visit id touches only that entry", () => {
  const rec = G.recordMovement(items(), { type: "receive", itemId: "rice", quantity: 10 }, NOW);
  const dis = G.recordMovement(rec.items, { type: "discard", itemId: "rice", quantity: 1 }, NOW);
  const imported = G.normalizeTransaction({ id: "x1", type: "distribute", date: "2027-01-09", delta: -2, itemId: "rice", visitId: "" });
  const stock = dis.items.map((i) => (i.id === "rice" ? L.withLots(i, [{ expires: "", quantity: 17 }]) : i));
  const txs = [rec.transaction, dis.transaction, imported];
  const u = G.undoTransaction(stock, txs, "x1");
  assert.deepEqual(u.errors, []);
  assert.equal(u.items.find((i) => i.id === "rice").quantity, 19);
  assert.deepEqual(u.transactions.map((t) => t.id), [rec.transaction.id, dis.transaction.id]);
  assert.match(G.undoVisit(stock, txs, "").errors[0], /not found/);
});

test("normalizeTransaction rejects non-string dates and sign mismatches", () => {
  const base = { type: "receive", date: "2027-01-01", delta: 2 };
  assert.equal(G.normalizeTransaction({ ...base, date: ["2027-01-01"] }), null);
  assert.equal(G.normalizeTransaction({ ...base, date: " 2027-01-01 " }).date, "2027-01-01");
  assert.equal(G.normalizeTransaction({ ...base, delta: -2 }), null);
  assert.equal(G.normalizeTransaction({ ...base, type: "discard" }), null);
  assert.equal(G.normalizeTransaction({ ...base, type: "distribute" }), null);
  assert.equal(G.normalizeTransaction({ ...base, delta: 0 }), null);
  assert.equal(G.normalizeTransaction({ ...base, delta: [2] }), null);
  assert.equal(G.normalizeTransaction({ ...base, type: "__proto__" }), null);
  assert.equal(G.normalizeTransaction({ ...base, recordedAt: { x: 1 } }).recordedAt, "");
});

test("tiny quantities that round to zero are rejected in visits", () => {
  assert.match(G.recordVisit(items(), { lines: [{ itemId: "rice", quantity: 0.004 }] }, NOW).errors.join(), /at least 0.01/);
});

test("a team's history also has what was undone and by whom, and stock that changed without an entry", () => {
  const entry = (id, more) => ({ id, type: "distribute", date: "2027-01-08", recordedAt: "2027-01-08T15:00:00.000Z", itemId: "rice", itemName: "Rice", unit: "bags", delta: -2, lbs: 4, visitId: "v1", by: "ana", ...more });
  const at = (day, hour) => new Date(2027, 0, day, hour).getTime();
  const tuna = { id: "tuna", name: "Tuna", unit: "cans", kind: "change", quantity: -3 };
  const trail = {
    undone: [
      { entry: entry("t2", { visitId: "v2" }), by: "ben", at: at(9, 10), sent: at(12, 1) },
      { entry: entry("t3", { visitId: "v2", itemId: "tuna", itemName: "Tuna" }), by: "ben", at: at(9, 10), sent: at(12, 1) },
      { entry: entry("t4", { visitId: "", type: "receive", delta: 2 }), by: "cy", at: at(7, 10) },
    ],
    other: [{ by: "ben", at: at(9, 11), start: false, items: [{ ...tuna, id: "rice" }, tuna] }],
  };
  const show = (rows) => rows.map((r) => [r.date, r.event?.entries.map((t) => t.id).join() || r.other.items.map((i) => i.id).join(), r.undone?.by || r.other?.by || ""]);
  const all = G.activity([entry("t1")], trail);
  assert.deepEqual(show(all), [["2027-01-09", "rice,tuna", "ben"], ["2027-01-09", "t2,t3", "ben"], ["2027-01-08", "t1", ""], ["2027-01-07", "t4", "cy"]]);
  assert.deepEqual([all[1].undone, all[1].event.date], [{ by: "ben", sent: at(12, 1) }, "2027-01-08"], "what was undone together is one line, with both dates");
  assert.deepEqual(show(G.activity([entry("t1")], trail, { type: "distribute" })), [["2027-01-09", "t2,t3", "ben"], ["2027-01-08", "t1", ""]]);
  assert.deepEqual(show(G.activity([entry("t1")], trail, { type: "other" })), [["2027-01-09", "rice,tuna", "ben"], ["2027-01-09", "t2,t3", "ben"], ["2027-01-07", "t4", "cy"]]);
  assert.deepEqual(show(G.activity([entry("t1")], trail, { itemId: "tuna" })), [["2027-01-09", "tuna", "ben"], ["2027-01-09", "t3", "ben"]]);
  // On a single device there is only the history itself.
  assert.deepEqual(show(G.activity([entry("t1")], { undone: [], other: [] })), [["2027-01-08", "t1", ""]]);
});

test("a file of the history says who brought an entry in, if it's from before sharing", () => {
  const r = G.recordMovement(items(), { type: "receive", itemId: "rice", quantity: 1 }, NOW);
  const csv = G.transactionsToCSV([{ ...r.transaction, by: "Ana" }, { ...r.transaction, id: "t2", by: "Ana", before: 1 }]);
  assert.deepEqual(csv.trim().split("\r\n").map((line) => line.split(",").pop()), ["loggedBy", "Ana", "Brought in by Ana"]);
});
