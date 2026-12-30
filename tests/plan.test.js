const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");
const S = require("../storage.js");
const F = require("../forecast.js");
const N = require("../nutrition.js");
const P = require("../plan.js");
const sampleData = require("../sample-data.js");

const NOW = new Date(2026, 11, 28, 12);
const ago = (n) => L.formatDate(new Date(2026, 11, 28 - n));
const item = (o) => L.normalizeItem({ id: "a", name: "Corn", category: "Canned vegetables", unit: "cans", quantity: 0, ...o }).item;
const tx = (type, delta, daysAgo, o) => ({ id: "t" + Math.random(), type, delta, date: ago(daysAgo), itemId: "a", itemName: "Corn", lbs: 0, visitId: type === "distribute" ? "v" + daysAgo : "", ...o });
const near = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is within ${by} of ${b}`);

/** Repeatable random numbers. */
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647);
}
/** Random arrivals: how many, when the average is `m`. */
function poisson(m, rand) {
  const stop = Math.exp(-m);
  let n = 0;
  for (let p = rand(); p > stop; p *= rand()) n += 1;
  return n;
}

// ---------- forecasting ----------

test("weeks are counted back from today, and a part week at the start is left out", () => {
  const history = [tx("receive", 100, 24), tx("distribute", -4, 22), tx("distribute", -5, 15), tx("distribute", -6, 8), tx("distribute", -7, 1)];
  const index = F.indexHistory(history, NOW);
  // 25 days on record is three whole weeks: days 0-6, 7-13 and 14-20.
  assert.deepEqual(F.weeklyDemand(item({ quantity: 78 }), index), [5, 6, 7]);
});

test("a week with an empty shelf is unknown, not zero", () => {
  const other = (d) => tx("distribute", -1, d, { itemId: "b" }); // the pantry was open
  const history = [tx("receive", 10, 27), tx("distribute", -10, 22), other(15), other(8), tx("receive", 30, 3), tx("distribute", -10, 1)];
  const y = F.weeklyDemand(item({ quantity: 20 }), F.indexHistory(history, NOW));
  assert.deepEqual(y, [10, null, null, 10]);
  assert.equal(F.forecast(y).perWeek, 10);
});

test("a week when it ran out partway is scaled up to the days it was there", () => {
  const other = (d) => tx("distribute", -1, d, { itemId: "b" });
  // Open on two days that week. All six went on the first, so the second had none to give.
  const history = [tx("receive", 6, 6), tx("distribute", -6, 5), other(5), other(2)];
  assert.deepEqual(F.weeklyDemand(item({ quantity: 0 }), F.indexHistory(history, NOW)), [12]);
});

test("a week the pantry was closed counts as no demand", () => {
  const history = [tx("receive", 50, 20), tx("distribute", -8, 17), tx("distribute", -8, 1)];
  assert.deepEqual(F.weeklyDemand(item({ quantity: 34 }), F.indexHistory(history, NOW)), [8, 0, 8]);
});

test("steady use is forecast as steady, and a change in use is followed", () => {
  near(F.forecast([10, 10, 10, 10, 10, 10, 10, 10]).perWeek, 10, 0.001);
  const f = F.forecast([5, 5, 5, 5, 5, 5, 20, 20, 20, 20, 20, 20]);
  near(f.perWeek, 20, 2.5);
  assert.equal(F.forecast([]).perWeek, 0);
  assert.equal(F.forecast([]).confidence, "none");
  assert.equal(F.forecast([4, 6]).confidence, "early");
});

test("each tested week is forecast without seeing it", () => {
  const y = [3, 9, 4, 8, 5, 12, 2, 7];
  const f = F.forecast(y);
  const changed = F.forecast([...y.slice(0, -1), 500]);
  assert.equal(f.errors.length, y.length - 3);
  // Only the last week differs, so every forecast, including the one for that week, is the same.
  assert.deepEqual(changed.errors.map((e) => e.forecast), f.errors.map((e) => e.forecast));
});

test("the range holds the real total about 8 times out of 10", () => {
  // Made-up pantries whose true rate is known, checked against the four weeks that follow.
  const rand = rng(7);
  let inside = 0;
  let all = 0;
  for (let run = 0; run < 1500; run++) {
    const rate = 2 + rand() * 25;
    const past = Array.from({ length: 13 }, () => poisson(rate, rand));
    const f = F.forecast(past);
    let real = 0;
    for (let w = 0; w < 4; w++) real += poisson(rate, rand);
    const r = F.total(f, 4);
    if (real >= r.low && real <= r.high) inside += 1;
    all += 1;
  }
  const share = inside / all;
  assert.ok(share > 0.77 && share < 0.84, `${Math.round(share * 100)}% inside`);
});

test("on random demand the forecast beats repeating last week", () => {
  const rand = rng(11);
  const forecasts = Array.from({ length: 200 }, () => {
    const rate = 1 + rand() * 20;
    return F.forecast(Array.from({ length: 16 }, () => poisson(rate, rand)));
  });
  const a = F.accuracy(forecasts, 8);
  assert.ok(a.off < a.naive * 0.9, `${a.off} against ${a.naive}`);
});

// ---------- planning ----------

const plan = (items, transactions, settings) => P.build({ items, transactions, settings: S.normalizeSettings(settings) }, NOW);
/** Ten a week for eight weeks. */
const steady = () => [tx("receive", 400, 57), ...Array.from({ length: 8 }, (_, w) => tx("distribute", -10, w * 7 + 2))];

test("food is used in date order, and what's left on its date is at risk", () => {
  const corn = item({ lots: [{ expires: ago(-13), quantity: 50 }, { expires: ago(-300), quantity: 40 }], lbsPerUnit: 1 });
  const [r] = plan([corn], steady()).rows;
  near(r.forecast.perWeek, 10, 0.01);
  near(r.atRisk, 30, 0.1); // 14 days at 10 a week uses 20 of the 50
  assert.equal(r.risk.length, 1);
  assert.equal(r.lots[1].left, 0);
  const waste = (o) => plan([{ ...corn, ...o }], steady()).atRisk;
  assert.deepEqual([waste({}).meals, waste({ category: "Hygiene & household" }).meals], [25, 0], "soap that goes to waste isn't meals");
});

test("the second date starts only after the first is used", () => {
  const lots = P.simulateDates(item({ lots: [{ expires: ago(-6), quantity: 10 }, { expires: ago(-13), quantity: 30 }] }), 10, NOW);
  near(lots[0].left, 0, 0.01);
  near(lots[1].left, 20, 0.01); // the first ten take the first week, so one week is left for these
});

test("nothing is called at risk before there is any history", () => {
  const r = plan([item({ lots: [{ expires: ago(-3), quantity: 500 }] })], []);
  assert.equal(r.atRisk.units, 0);
  assert.equal(r.learning, true);
});

test("the amount to ask for covers use, a margin, and food that will date first", () => {
  const one = plan([item({ quantity: 10 })], steady()).rows[0];
  assert.ok(one.order >= 30 && one.order <= 45, `${one.order}`); // 40 for four weeks, less 10, plus a margin
  const plenty = plan([item({ quantity: 200 })], steady()).rows[0];
  assert.equal(plenty.order, 0);
  const dating = plan([item({ lots: [{ expires: ago(-6), quantity: 200 }] })], steady()).rows[0];
  assert.ok(dating.order >= 30, `${dating.order}`); // 190 of those will be gone before they're needed
  assert.ok(plan([item({ quantity: 10 })], steady(), { coverWeeks: 8 }).rows[0].order > one.order + 30);
});

test("food that keeps a week is asked for a week at a time", () => {
  const receive = (d) => tx("receive", 10, d, { lots: [{ expires: ago(d - 7), delta: 10 }] });
  const bread = item({ name: "Bread", quantity: 0 });
  const [r] = plan([bread], [receive(57), receive(30), receive(9), ...steady().slice(1)]).rows;
  assert.equal(r.covers, 1);
  assert.equal(r.keeps, 7);
  assert.ok(r.order >= 10 && r.order < 20, `${r.order}`);
});

test("without enough history the target is used instead", () => {
  const [r] = plan([item({ quantity: 5, par: 20 })], []).rows;
  assert.equal(r.order, 15);
  assert.equal(r.basis, "target");
});

test("actions put safety first and explain themselves", () => {
  const formula = item({ id: "f", name: "Formula", dateType: "use-by", lots: [{ expires: ago(2), quantity: 3 }] });
  const corn = item({ lots: [{ expires: ago(-6), quantity: 60 }] });
  const p = plan([corn, formula], steady());
  const list = P.actions(p, NOW, S.normalizeSettings({}));
  assert.equal(list[0].kind, "remove");
  assert.equal(list[0].item.name, "Formula");
  const push = list.find((a) => a.kind === "push");
  near(push.extra, 50, 0.1);
  assert.equal(push.perWeek, 50);
  assert.ok(!list.some((a) => a.kind === "ask" && a.item.id === "f"));
});

test("targets far from real use are pointed out", () => {
  const p = plan([item({ quantity: 50, par: 400 })], steady());
  const [odd] = P.oddTargets(p);
  assert.equal(odd.par, 400);
  assert.ok(odd.target >= 40 && odd.target <= 60, `${odd.target}`);
  assert.equal(P.oddTargets(plan([item({ quantity: 50, par: 45 })], steady())).length, 0);
});

test("before there is history, dates and targets still give a list to work from", () => {
  const p = P.build({ items: [item({ id: "m", name: "Milk", lots: [{ expires: ago(-3), quantity: 6 }] }), item({ id: "b", name: "Beans", quantity: 2, par: 40 }), item({ id: "o", name: "Oats" })], transactions: [], settings: S.normalizeSettings({}) }, NOW);
  const list = P.actions(p, NOW, S.normalizeSettings({}));
  assert.deepEqual(list.map((a) => [a.kind, a.item.name]), [["use", "Milk"], ["low", "Oats"], ["low", "Beans"]]);
});

test("a request asks only for what will run short, with the amounts from the plan", () => {
  const corn = item({ quantity: 12, unit: "cans" });
  const rice = item({ id: "b", name: "Rice", category: "Grains & pasta", quantity: 500 });
  const history = [...steady(), ...steady().map((t) => ({ ...t, id: t.id + "b", itemId: "b", itemName: "Rice" }))];
  const p = P.build({ items: [corn, rice], transactions: history, settings: S.normalizeSettings({}) }, NOW);
  const needs = P.needs(p, S.normalizeSettings({}));
  assert.deepEqual(needs.map((g) => [g.category, g.priority, g.items.map((i) => i.name)]), [["Canned vegetables", "high", ["Corn"]]]);
  assert.equal(needs[0].items[0].short, p.order.find((r) => r.item.id === "a").order);
  const letter = L.draftDonationRequest(needs, { pantryName: "Hope", amounts: true });
  assert.match(letter, new RegExp(`Corn \\(about ${needs[0].items[0].short} cans\\)`));
  assert.doesNotMatch(L.draftDonationRequest(needs, { pantryName: "Hope" }), /about \d/);
});

test("weekly totals put each day in the right week and count a visit once", () => {
  const history = [
    tx("receive", 10, 0, { lbs: 12 }),
    tx("distribute", -2, 6, { visitId: "v1", lbs: 2 }),
    tx("distribute", -1, 6, { visitId: "v1", itemId: "b", lbs: 1 }),
    tx("distribute", -4, 7, { visitId: "v2", lbs: 4 }),
    tx("discard", -3, 13, { lbs: 3 }),
    tx("distribute", -9, 14, { visitId: "v3" }),
  ];
  const [older, latest] = P.flow(history, NOW, 2);
  assert.deepEqual([latest.from, latest.to, older.from, older.to], [ago(6), ago(0), ago(13), ago(7)]);
  assert.deepEqual([latest.in.lbs, latest.out.units, latest.out.lbs, latest.visits], [12, 3, 3, 1]);
  assert.deepEqual([older.out.units, older.toss.units, older.visits], [4, 3, 1]);
});

// ---------- bags ----------

test("bags never use more than there is, or anything past a use-by date", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const now = new Date(2026, 11, 20 + seed * 9, 12);
    const d = sampleData(now);
    const p = P.build({ ...d, settings: S.normalizeSettings({}) }, now);
    for (const households of [1, 7, 23, 60, 400]) {
      const b = P.buildBags(p, { households });
      const used = new Map();
      let count = 0;
      for (const v of b.versions) {
        assert.equal(v.from, count + 1);
        count += v.count;
        assert.equal(v.to, count);
        for (const l of v.lines) {
          assert.ok(l.quantity >= 1 && l.quantity <= 2);
          used.set(l.item.id, (used.get(l.item.id) || 0) + l.quantity * v.count);
        }
      }
      assert.equal(b.filled, count);
      assert.ok(count <= households);
      for (const [id, q] of used) {
        const i = d.items.find((x) => x.id === id);
        assert.ok(q <= L.usableQuantity(i, now), `${i.name}: ${q}`);
      }
      assert.ok(!used.has("s11"), "formula is given on request");
      assert.ok(b.saved <= b.atRisk);
    }
  }
});

test("bags take food that would go to waste before food that keeps", () => {
  const old = item({ id: "old", name: "Old peas", lots: [{ expires: ago(-6), quantity: 60 }] });
  const fresh = item({ id: "new", name: "New peas", lots: [{ expires: ago(-600), quantity: 60 }] });
  const history = [...steady().map((t) => ({ ...t, itemId: "old" })), ...steady().map((t) => ({ ...t, itemId: "new", id: t.id + "n" }))];
  const b = P.buildBags(plan([fresh, old], history), { households: 10, mix: { produce: 1, protein: 0, grains: 0, dairy: 0, meals: 0 } });
  assert.equal(b.versions.length, 1);
  assert.equal(b.versions[0].lines[0].item.id, "old");
  assert.equal(b.saved, 10);
});

test("when something runs short, later bags say what is missing", () => {
  const milk = item({ id: "m", name: "Milk", category: "Dairy & eggs", quantity: 3 });
  const rice = item({ id: "r", name: "Rice", category: "Grains & pasta", quantity: 50 });
  const b = P.buildBags(plan([milk, rice], []), { households: 5, mix: { produce: 0, protein: 0, grains: 1, dairy: 1, meals: 0 } });
  assert.deepEqual(b.versions.map((v) => [v.count, v.short.dairy || 0]), [[3, 0], [2, 1]]);
});

// ---------- nutrition ----------

test("a food gets the rank of its worst number", () => {
  const rank = (category, satFat, sodium, sugar, o) => N.rank(item({ category, nutrition: { satFat, sodium, sugar, ...o } }))?.rank;
  assert.equal(rank("Canned vegetables", 0, 230, 0), "often");
  assert.equal(rank("Canned vegetables", 0, 231, 0), "sometimes");
  assert.equal(rank("Canned vegetables", 0, 480, 0), "rarely");
  assert.equal(rank("Canned fruit", 0, 10, 12), "rarely"); // added sugar
  assert.equal(rank("Canned fruit", 0, 10, 12, { sugarIs: "total" }), "often");
  assert.equal(rank("Fresh produce", 3, 10, 0), "sometimes"); // any fat over 2 g is "sometimes", never "rarely"
  assert.equal(rank("Canned protein", 5, 10, 0), "rarely");
  assert.equal(rank("Soups & meals", 1, 480, 2), "often");
  assert.equal(rank("Soups & meals", 1, 600, 2), "rarely");
  assert.equal(rank("Beverages", 0, 0, 0), "often");
  assert.equal(rank("Beverages", 0, 10, 0), "sometimes");
});

test("grains need a whole grain first, and snacks and desserts can't be choose often", () => {
  const rank = (category, o) => N.rank(item({ category, nutrition: { satFat: 0, sodium: 0, sugar: 0, ...o } }))?.rank;
  assert.equal(rank("Grains & pasta"), "sometimes");
  assert.equal(rank("Grains & pasta", { whole: true }), "often");
  assert.equal(rank("Snacks", { whole: true }), "sometimes");
  assert.equal(rank("Snacks"), "rarely");
  assert.equal(rank("Snacks", { kind: "dessert" }), "rarely");
});

test("without label numbers nothing is guessed", () => {
  assert.equal(N.rank(item({ category: "Canned vegetables" })), null);
  assert.equal(N.rank(item({ category: "Canned vegetables", nutrition: { satFat: 0, sodium: "", sugar: 0 } })), null);
  assert.equal(N.rank(item({ category: "Hygiene & household", nutrition: { satFat: 0, sodium: 0, sugar: 0 } })), null);
  assert.equal(N.rank(item({ category: "Fresh produce" })).rank, "often");
  assert.equal(item({ nutrition: { satFat: "", sodium: "", sugar: "" } }).nutrition, undefined);
  assert.equal(item({ nutrition: { satFat: -1, sodium: "abc", sugar: 1e9 } }).nutrition, undefined);
});

// ---------- the demo ----------

test("the sample pantry adds up and always has something to show, whatever the date", () => {
  for (const day of [0, 1, 2, 3, 4, 5, 6, 14, 18, 48, 62, 120, 200, 310]) {
    const now = new Date(2026, 11, 28 + day, 12);
    const d = sampleData(now);
    for (const i of d.items) {
      const moved = d.transactions.filter((t) => t.itemId === i.id).reduce((n, t) => L.round2(n + t.delta), 0);
      assert.equal(moved, i.quantity, `${i.name} on day ${day}`);
      assert.ok(i.quantity >= 0);
    }
    assert.ok(d.transactions.every((t) => G.normalizeTransaction(t)));
    const settings = S.normalizeSettings({});
    const p = P.build({ ...d, settings }, now);
    const kinds = new Set(P.actions(p, now, settings).map((a) => a.kind));
    for (const k of ["remove", "check", "push", "ask"]) assert.ok(kinds.has(k), `${k} on day ${day}`);
    assert.ok(p.accuracy.off < p.accuracy.naive);
    assert.ok(p.visits.perWeek > 10);
    assert.ok(JSON.stringify({ ...d, settings }).length < 2e6, "small enough for a phone's storage");
  }
});

test("a big pantry can fill every bag its shelves hold, however many versions that takes", () => {
  // 120 kinds with small stocks and different dates, so something runs out every few bags.
  const items = Array.from({ length: 120 }, (_, k) => item({ id: `i${k}`, name: `Food ${k}`, category: L.CATEGORIES[k % 10], lots: [{ expires: ago(-5 - (k % 40)), quantity: 3 + ((k * 7) % 25) }] }));
  const history = items.flatMap((i) => [1, 8, 15, 22].map((d) => ({ ...tx("distribute", -1, d), id: `${i.id}-${d}`, itemId: i.id })));
  const b = P.buildBags(P.build({ items, transactions: history, settings: S.normalizeSettings({}) }, NOW), { households: 150 });
  assert.ok(b.versions.length > 8);
  const used = new Map();
  for (const v of b.versions) for (const l of v.lines) used.set(l.item.id, (used.get(l.item.id) || 0) + l.quantity * v.count);
  for (const i of items) assert.ok((used.get(i.id) || 0) <= i.quantity, i.name);
  const left = items.reduce((n, i) => n + i.quantity - (used.get(i.id) || 0), 0);
  assert.ok(b.filled === 150 || left === 0, `${b.filled} bags, ${left} left on the shelves`);
});

test("how many to expect on an open day comes from the open days there were", () => {
  const visit = (id, d) => tx("distribute", -1, d, { visitId: id });
  // Three weeks old, open once a week, two households each time.
  const history = [0, 7, 14].flatMap((d) => [visit(`a${d}`, d), visit(`b${d}`, d), { ...visit(`b${d}`, d), id: `again${d}` }]);
  assert.equal(P.perOpenDay(history, NOW), 2);
  assert.equal(P.perOpenDay([visit("old", 100)], NOW), 10, "nothing recent to go on");
  assert.equal(P.perOpenDay([], NOW), 10);
});

// ---------- found in review, 28 December 2026 ----------

test("a pantry that logs deliveries and counts but no hand-outs still works from its targets", () => {
  const beans = item({ id: "b", name: "Beans", quantity: 0, par: 40 });
  const milk = item({ id: "m", name: "Milk", lots: [{ expires: ago(-35), quantity: 40 }] });
  const history = [tx("receive", 30, 28, { itemId: "b" }), tx("adjust", -30, 2, { itemId: "b" }), tx("receive", 40, 28, { itemId: "m" })];
  const p = plan([beans, milk], history);
  assert.deepEqual([p.order.map((r) => [r.item.name, r.order, r.basis]), p.learning], [[["Beans", 40, "target"]], true]);
  assert.equal(p.atRisk.units, 0, "nobody knows yet how fast the milk goes");
  assert.deepEqual(P.actions(p, NOW, S.normalizeSettings({})).map((a) => [a.kind, a.item.name]), [["low", "Beans"]]);
  assert.equal(P.needs(p, S.normalizeSettings({}))[0].priority, "high");
});

test("something nobody has taken yet is only called waste once there has been time to take it", () => {
  const corn = item({ lots: [{ expires: ago(-20), quantity: 40 }] });
  const other = (d) => tx("distribute", -1, d, { itemId: "x" });
  const early = plan([corn], [tx("receive", 40, 8), other(1), other(8)]);
  assert.equal(early.atRisk.units, 0);
  const later = plan([corn], [tx("receive", 40, 30), other(1), other(8), other(15), other(22), other(29)]);
  assert.equal(later.atRisk.units, 40);
});

test("a slow item that is out is still on the list", () => {
  const formula = item({ name: "Infant formula", quantity: 0, par: 20 });
  const history = [tx("receive", 4, 57), ...[50, 36, 22, 8].map((d) => tx("distribute", -1, d))];
  const list = P.actions(plan([formula], history), NOW, S.normalizeSettings({}));
  assert.deepEqual(list.map((a) => a.kind), ["low"]);
});

test("weeks when the only stock was past its use-by date say nothing about demand", () => {
  const milk = { ...item({ name: "Milk", dateType: "use-by", quantity: 0 }) };
  const dated = (type, delta, d, expires) => tx(type, delta, d, { lots: [{ expires, delta }] });
  const old = ago(15); // the last cartons went out of date 15 days ago and were thrown out yesterday
  const history = [
    dated("receive", 76, 60, old),
    ...[58, 51, 44, 37, 30, 23, 16].map((d) => dated("distribute", -10, d, old)),
    dated("discard", -6, 1, old),
    ...[2, 9].map((d) => tx("distribute", -5, d, { itemId: "x" })), // the pantry was open, for other things
  ];
  const [r] = plan([milk], history).rows;
  assert.deepEqual(r.forecast.series.slice(-2), [null, null]);
  near(r.forecast.perWeek, 10, 0.01);
});

