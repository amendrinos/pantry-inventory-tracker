// Food on hold: a recall, or anything else that makes people stop and check first.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const F = require("../forecast.js");
const P = require("../plan.js");

const NOW = new Date(2027, 0, 10, 12, 0, 0);
const make = (o) => L.normalizeItem({ name: "Peanut butter", unit: "jars", category: "Canned protein", dateType: "best-by", id: "pb", ...o }).item;
const butter = (o) => make({ lots: [{ expires: "2027-03-01", quantity: 4 }, { expires: "2027-06-01", quantity: 6 }], ...o });
const lots = (item) => item.lots.map((l) => `${l.quantity}@${l.expires || "none"}`);
/** Hold some dates of an item, the way the app does. */
const hold = (items, dates, more) => G.setHold(items, { itemId: "pb", dates, why: "Recalled", ...more }, NOW);
const held = (dates, o) => hold([butter(o)], dates).items[0];

test("food on hold is still in the stock, but it can't be handed out", () => {
  const item = held(["2027-03-01"]);
  assert.equal(item.quantity, 10);
  assert.deepEqual(lots(item), ["4@2027-03-01", "6@2027-06-01"]);
  assert.equal(L.usableQuantity(item, NOW), 6);
  assert.equal(L.nextLot(item, NOW).expires, "2027-06-01");
  assert.deepEqual(L.holdOf(item, "2027-03-01"), { expires: "2027-03-01", why: "Recalled", note: "", since: "2027-01-10" });
  assert.equal(L.holdOf(item, "2027-06-01"), null);
});

test("a hand-out skips what is on hold, and says why there isn't more", () => {
  const items = [held(["2027-03-01"])];
  const ok = G.recordVisit(items, { lines: [{ itemId: "pb", quantity: 6 }] }, NOW);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(lots(ok.items[0]), ["4@2027-03-01"]);
  assert.match(G.recordVisit(items, { lines: [{ itemId: "pb", quantity: 7 }] }, NOW).errors[0], /only 6 jars can be handed out\. 4 more are on hold/);
  const all = [held(["2027-03-01", "2027-06-01"])];
  assert.match(G.recordVisit(all, { lines: [{ itemId: "pb", quantity: 1 }] }, NOW).errors[0], /Peanut butter is on hold and can't be handed out/);
  assert.deepEqual(G.pickList(all, NOW), []);
});

test("a visit logged for an earlier day can't use food that is on hold now", () => {
  const r = G.recordVisit([held(["2027-03-01"])], { lines: [{ itemId: "pb", quantity: 8 }], date: "2027-01-08" }, NOW);
  assert.match(r.errors[0], /only 6 jars/);
});

test("new food with a date that is on hold is on hold too", () => {
  const r = G.recordMovement([held(["2027-03-01"])], { type: "receive", itemId: "pb", quantity: 5, expires: "2027-03-01" }, NOW);
  assert.equal(r.items[0].quantity, 15);
  assert.equal(L.usableQuantity(r.items[0], NOW), 6);
  const other = G.recordMovement([held(["2027-03-01"])], { type: "receive", itemId: "pb", quantity: 5, expires: "2027-08-01" }, NOW);
  assert.equal(L.usableQuantity(other.items[0], NOW), 11);
});

test("food without a date can be on hold", () => {
  const item = hold([make({ quantity: 3, expires: "" })], [""]).items[0];
  assert.equal(L.usableQuantity(item, NOW), 0);
  assert.equal(L.holdOf(item, "").why, "Recalled");
});

test("a hold outlives the food, so undoing a throw-out doesn't put it back in the bags", () => {
  const start = [held(["2027-03-01"])];
  const out = G.recordBatch(start, { type: "discard", reason: "Recalled", lines: [{ itemId: "pb", quantity: 4, expires: "2027-03-01" }] }, NOW);
  assert.deepEqual(out.errors, []);
  assert.equal(L.usableQuantity(out.items[0], NOW), 6);
  assert.ok(L.holdOf(out.items[0], "2027-03-01"));
  const back = G.undoTransaction(out.items, out.transactions, out.transactions[0].id);
  assert.deepEqual(lots(back.items[0]), ["4@2027-03-01", "6@2027-06-01"]);
  assert.equal(L.usableQuantity(back.items[0], NOW), 6);
});

test("putting food on hold and back is written down, with the amount, the date and the reason", () => {
  const on = hold([butter()], ["2027-03-01", "2027-06-01"], { note: " FDA notice, lot 4412 " });
  assert.deepEqual(on.errors, []);
  assert.deepEqual(on.transactions.map((t) => [t.type, t.delta, t.held, t.lots, t.reason, t.note]), [
    ["hold", 0, 4, [{ expires: "2027-03-01", delta: 0 }], "Recalled", "FDA notice, lot 4412"],
    ["hold", 0, 6, [{ expires: "2027-06-01", delta: 0 }], "Recalled", "FDA notice, lot 4412"],
  ]);
  assert.equal(on.transactions[0].groupId, on.transactions[1].groupId, "one event in the history");
  assert.equal(G.groupHistory(on.transactions).length, 1);
  const off = G.endHold(on.items, { itemId: "pb", dates: ["2027-03-01"], note: "Different lot number" }, NOW);
  assert.deepEqual(off.errors, []);
  assert.equal(L.holdOf(off.items[0], "2027-03-01"), null);
  assert.ok(L.holdOf(off.items[0], "2027-06-01"));
  assert.deepEqual(off.transactions.map((t) => [t.type, t.delta, t.held, t.lots, t.note]), [["release", 0, 4, [{ expires: "2027-03-01", delta: 0 }], "Different lot number"]]);
  for (const t of [...on.transactions, ...off.transactions]) assert.deepEqual(G.normalizeTransaction(JSON.parse(JSON.stringify(t))), t);
});

test("mistakes are refused and change nothing", () => {
  const items = [butter()];
  for (const [r, words] of [
    [hold(items, []), /which date/],
    [hold(items, ["2027-02-31"]), /real date/],
    [hold(items, ["2027-03-01"], { why: "Because" }), /unknown reason/],
    [hold(items, ["2027-03-01"], { itemId: "nope" }), /not found/],
    [G.endHold(items, { itemId: "pb", dates: ["2027-03-01"] }, NOW), /isn't on hold/],
  ]) {
    assert.match(r.errors[0], words);
    assert.equal(r.items, items);
    assert.deepEqual(r.transactions, []);
  }
  const twice = hold(hold(items, ["2027-03-01"]).items, ["2027-03-01"], { why: "Other" });
  assert.match(twice.errors[0], /already on hold/);
});

test("entries about holds don't count as food moved, and can't be undone from the history", () => {
  const { items, transactions } = hold([butter()], ["2027-03-01"]);
  const r = G.buildActivityReport(transactions, {});
  assert.equal(r.received.quantity + r.distributed.quantity + r.discarded.quantity + r.adjustments.count, 0);
  assert.equal(r.transactionCount, 0);
  const u = G.undoTransaction(items, transactions, transactions[0].id);
  assert.match(u.errors[0], /Open the item/);
  assert.equal(u.items, items);
  for (const bad of [{ delta: 3 }, { held: -1 }, { held: "x" }, { lots: [] }, { lots: [{ expires: "soon", delta: 0 }] }]) assert.equal(G.normalizeTransaction({ ...transactions[0], ...bad }), null, JSON.stringify(bad));
  assert.equal(G.normalizeTransaction({ ...transactions[0], type: "distribute" }), null, "a hand-out of nothing is still refused");
});

test("holds are cleaned like everything else that comes from a file", () => {
  const item = make({
    quantity: 1,
    holds: [
      { expires: "2027-06-01", why: "Recalled", since: "2027-01-02" },
      { expires: "2027-03-01", why: "<b>", note: "x".repeat(500), since: "whenever" },
      { expires: "2027-03-01", why: "Other" },
      { expires: "nope", why: "Recalled" },
      null,
      "2027-09-09",
    ],
  });
  assert.deepEqual(item.holds.map((h) => [h.expires, h.why, h.note.length, h.since]), [["2027-03-01", "Other", 200, ""], ["2027-06-01", "Recalled", 0, "2027-01-02"]]);
  assert.equal("holds" in make({ quantity: 1 }), false);
  assert.equal("holds" in make({ quantity: 1, holds: [] }), false);
  assert.equal("holds" in make({ quantity: 1, holds: { 0: 1 } }), false);
});

test("a backup keeps holds, and an app that doesn't know them refuses the file", () => {
  const { items, transactions } = hold([butter()], ["2027-03-01"], { note: "FDA" });
  const text = S.makeBackup({ ...S.emptyData(), items, transactions }, NOW);
  const { data, warnings, error } = S.readBackup(text);
  assert.equal(error, "");
  assert.deepEqual(warnings, []);
  assert.deepEqual(data.items, items);
  assert.deepEqual(data.transactions, transactions);
  assert.equal(JSON.parse(text).schemaVersion, 4);
});

test("spreadsheets show what is on hold, and bring it back", () => {
  const item = held(["2027-03-01"]);
  const csv = L.toCSV([item]);
  const [head, a, b] = csv.trim().split("\r\n").map((r) => r.split(","));
  const col = head.indexOf("onHold");
  assert.ok(col > 0);
  assert.deepEqual([a[col], b[col]], ["Recalled", ""]);
  const [again] = L.itemsFromCSV(csv).items;
  assert.equal(L.usableQuantity(again, NOW), 6);
  assert.equal(L.holdOf(again, "2027-03-01").why, "Recalled");
  assert.equal("holds" in L.itemsFromCSV("name,quantity\r\nRice,2\r\n").items[0], false);
  const typed = L.itemsFromCSV("name,quantity,expires,onHold\r\nRice,2,2027-05-01,yes\r\nBeans,1,2027-05-01,no\r\n").items;
  assert.equal(L.holdOf(typed[0], "2027-05-01").why, "Other", "any word but no puts it on hold");
  assert.equal(L.holdOf(typed[1], "2027-05-01"), null);
});

test("alerts put food on hold first, whatever its date is", () => {
  const milk = make({ id: "milk", name: "Milk", dateType: "use-by", quantity: 2, expires: "2027-01-01" });
  const a = L.dateAlerts([milk, held(["2027-06-01"])], NOW, {});
  assert.deepEqual(a.map((x) => [x.item.id, x.status, x.lot.quantity]), [["pb", "hold", 6], ["milk", "expired", 2]]);
  assert.deepEqual(L.buildReport([milk, held(["2027-06-01"])], NOW, {}).hold.map((i) => i.id), ["pb"]);
  // Once it is thrown out there is nothing left to do.
  assert.deepEqual(L.dateAlerts([{ ...held(["2027-06-01"]), lots: [], quantity: 0, expires: "" }], NOW, {}), []);
});

test("a count takes missing food from what can be handed out, and never adds to what is on hold", () => {
  const less = G.recordBatch([held(["2027-03-01"])], { type: "adjust", lines: [{ itemId: "pb", quantity: 7 }] }, NOW);
  assert.deepEqual(lots(less.items[0]), ["4@2027-03-01", "3@2027-06-01"]);
  const muchLess = G.recordBatch([held(["2027-03-01"])], { type: "adjust", lines: [{ itemId: "pb", quantity: 3 }] }, NOW);
  assert.deepEqual(lots(muchLess.items[0]), ["3@2027-03-01"]);
  const more = G.recordBatch([held(["2027-03-01"])], { type: "adjust", lines: [{ itemId: "pb", quantity: 12 }] }, NOW);
  assert.deepEqual(lots(more.items[0]), ["4@2027-03-01", "8@2027-06-01"]);
  const all = G.recordBatch([held(["2027-03-01", "2027-06-01"])], { type: "adjust", lines: [{ itemId: "pb", quantity: 12 }] }, NOW);
  assert.equal(L.usableQuantity(all.items[0], NOW), 0, "extra food can't be told from the food on hold, so it is on hold too");
});

test("changing a date in the item form can't take food off hold", () => {
  const items = [held(["2027-03-01"])];
  const moved = G.setLots(items, "pb", [{ expires: "2027-09-01", quantity: 4 }, { expires: "2027-06-01", quantity: 6 }], "", NOW);
  assert.match(moved.errors[0], /on hold/);
  assert.equal(moved.items, items);
  // Adding it to a date that isn't on hold is the same thing.
  assert.match(G.setLots(items, "pb", [{ expires: "2027-06-01", quantity: 10 }], "", NOW).errors[0], /on hold/);
  // Fewer on hold because some were thrown out without a record is fine, and so is more of the rest, or more on hold.
  assert.deepEqual(G.setLots(items, "pb", [{ expires: "2027-03-01", quantity: 2 }, { expires: "2027-06-01", quantity: 6 }], "", NOW).errors, []);
  assert.deepEqual(G.setLots(items, "pb", [{ expires: "2027-03-01", quantity: 4 }, { expires: "2027-06-01", quantity: 9 }], "", NOW).errors, []);
  assert.deepEqual(G.setLots(items, "pb", [{ expires: "2027-03-01", quantity: 5 }, { expires: "2027-06-01", quantity: 5 }], "", NOW).errors, []);
});

test("the plan and the letters to donors don't count on food that is on hold", () => {
  const item = held(["2027-03-01"], { par: 10 });
  const data = { ...S.emptyData(), items: [item] };
  const plan = P.build(data, NOW);
  assert.equal(plan.rows[0].usable, 6);
  assert.equal(plan.rows[0].order, 4);
  assert.deepEqual(plan.rows[0].lots.map((l) => l.expires), ["2027-06-01"]);
  assert.equal(L.needsList([item], NOW, {})[0].items[0].have, 6);
  const [first] = P.actions(plan, NOW, data.settings);
  assert.equal(first.kind, "hold");
  assert.equal(first.lot.quantity, 4);
  assert.equal(first.hold.why, "Recalled");
  assert.equal(P.actions(plan, NOW, data.settings).filter((a) => a.lot?.expires === "2027-03-01").length, 1, "one job for that date, not two");
});

test("weeks in which an item was on hold don't look like weeks without demand", () => {
  // Ten go out every week. Three weeks ago all of it was put on hold.
  const day = (n) => L.formatDate(new Date(2027, 0, 10 - n));
  const t = (type, ago, delta, more) => ({ id: `${type}${ago}`, type, date: day(ago), recordedAt: "", itemId: "pb", itemName: "Peanut butter", unit: "jars", category: "Canned protein", delta, lbs: 0, lots: [{ expires: "2027-06-01", delta }], visitId: type === "distribute" ? `v${ago}` : "", ...more });
  const other = (ago) => ({ ...t("distribute", ago, -1), id: `o${ago}`, itemId: "rice", visitId: `o${ago}`, lots: [] });
  const sold = [];
  for (let w = 0; w < 12; w++) if (w >= 3) sold.push(t("distribute", w * 7 + 2, -10));
  for (let w = 0; w < 12; w++) sold.push(other(w * 7 + 2));
  const came = t("receive", 83, 150);
  const on = t("hold", 21, 0, { held: 60 });
  const item = { ...butter({ lots: [{ expires: "2027-06-01", quantity: 60 }] }), holds: [{ expires: "2027-06-01", why: "Recalled", note: "", since: day(21) }] };
  const now = F.weeklyDemand(item, F.indexHistory([came, on, ...sold], NOW));
  assert.deepEqual(now.slice(-4), [10, null, null, null]);
  // Put back yesterday: those weeks still say nothing about demand.
  const { holds, ...free } = item;
  assert.ok(holds);
  const after = F.weeklyDemand(free, F.indexHistory([came, on, t("release", 1, 0, { held: 60 }), ...sold], NOW));
  assert.deepEqual(after.slice(-3, -1), [null, null]);
});

test("a recall can be traced back: when food with that date came in, and when it went out", () => {
  const MAR = "2027-03-01";
  const days = (n) => new Date(2027, 0, 10 - n, 12, 0, 0);
  let items = [make({ quantity: 0 })];
  const transactions = [];
  const log = (r) => {
    assert.deepEqual(r.errors, []);
    items = r.items;
    transactions.push(...(r.transactions || [r.transaction]));
  };
  log(G.recordBatch(items, { type: "receive", source: "Food drive", lines: [{ itemId: "pb", quantity: 12, expires: MAR }] }, days(9)));
  log(G.recordBatch(items, { type: "receive", source: "Food bank", lines: [{ itemId: "pb", quantity: 20, expires: "2027-08-01" }, { itemId: "pb", quantity: 3, expires: MAR }] }, days(7)));
  log(G.recordVisit(items, { lines: [{ itemId: "pb", quantity: 4 }], householdSize: 3 }, days(6)));
  log(G.recordVisit(items, { lines: [{ itemId: "pb", quantity: 5 }] }, days(6)));
  log(G.recordVisit(items, { lines: [{ itemId: "pb", quantity: 8 }] }, days(2))); // the last 6 with that date, and 2 others
  log(G.recordBatch(items, { type: "discard", reason: "Other", lines: [{ itemId: "pb", quantity: 1, expires: "2027-08-01" }] }, days(1)));
  assert.deepEqual(G.traceDates(transactions, "pb", [MAR]), {
    in: { quantity: 15, from: "2027-01-01", to: "2027-01-03", sources: ["Food drive", "Food bank"] },
    out: { quantity: 15, visits: 3, from: "2027-01-04", to: "2027-01-08" },
    unknown: 0,
  });
  // A visit that took from two of the dates is one visit.
  assert.deepEqual(G.traceDates(transactions, "pb", [MAR, "2027-08-01"]).out, { quantity: 17, visits: 3, from: "2027-01-04", to: "2027-01-08" });
  // Entries from before dates were kept can't say which food it was.
  assert.equal(G.traceDates([...transactions, { ...transactions[4], id: "old", lots: [], delta: -2 }], "pb", [MAR]).unknown, 2);
  assert.deepEqual(G.traceDates(transactions, "pb", ["2027-12-12"]), { in: { quantity: 0, from: "", to: "", sources: [] }, out: { quantity: 0, visits: 0, from: "", to: "" }, unknown: 0 });
});

test("food on hold is thrown out for the reason it was on hold", () => {
  assert.deepEqual(L.HOLD_REASONS.map((why) => G.discardReason({ why })), ["Recalled", "Spoiled or damaged", "Other"]);
  assert.ok(L.HOLD_REASONS.every((why) => G.DISCARD_REASONS.includes(G.discardReason({ why }))));
  // Also when it goes with other food, for which someone picked another reason.
  const clearOut = (why) => {
    const { items } = hold([butter()], ["2027-03-01"], { why });
    const lines = [{ itemId: "pb", quantity: 4, expires: "2027-03-01" }, { itemId: "pb", quantity: 1, expires: "2027-06-01" }];
    return G.recordBatch(items, { type: "discard", lines, reason: "Past use-by date" }, NOW).transactions.map((t) => t.reason);
  };
  assert.deepEqual(clearOut("Recalled"), ["Recalled", "Past use-by date"]);
  assert.deepEqual(clearOut("Other"), ["Past use-by date", "Past use-by date"], "a hold that gives no reason leaves the one that was picked");
});

test("the reason for a hold reads well, whatever was filled in", () => {
  assert.equal(L.holdReason({ why: "Recalled", note: "" }), "Recalled");
  assert.equal(L.holdReason({ why: "Recalled", note: "FDA notice, lot 4412." }), "Recalled, FDA notice, lot 4412");
  assert.equal(L.holdReason({ why: "Other", note: "Dented" }), "Dented");
  assert.equal(L.holdReason({ why: "Other", note: "" }), "");
});

test("the history can show only what was put on hold or taken off it", () => {
  const on = hold([butter()], ["2027-03-01"]);
  const off = G.endHold(on.items, { itemId: "pb", dates: ["2027-03-01"] }, NOW);
  const out = G.recordVisit(off.items, { lines: [{ itemId: "pb", quantity: 1 }] }, NOW);
  const all = [...on.transactions, ...off.transactions, ...out.transactions];
  assert.deepEqual(G.activity(all, { undone: [], other: [] }, { type: "hold" }).map((r) => r.event.type).sort(), ["hold", "release"]);
});
