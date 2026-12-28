const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const S = require("../storage.js");
const G = require("../ledger.js");
const Setup = require("../setup.js");
const sampleData = require("../sample-data.js");

const NOW = new Date(2026, 11, 23);
const answers = (o) => Setup.normalizeAnswers(o);
const own = (o) => L.normalizeItem({ quantity: 0, ...o }).item;
const CORN = "Canned corn (15 oz)";
const PB = "Peanut butter (16 oz)";

test("answers become items with targets, a bag and the pantry's details", () => {
  const a = answers({
    pantryName: " Hope Pantry ",
    contactName: "Sam",
    foods: [CORN, PB, "Salt"],
    otherFoods: "masa harina\nadobo, Goya black beans (dry, 1 lb)",
    bag: { [CORN]: "2", [PB]: "1" },
    households: "30",
    weeks: 2,
    targets: { [PB]: "45" },
  });
  const { data, added } = Setup.applySetup(a, S.emptyData());
  assert.equal(added, 6);
  const get = (n) => data.items.find((i) => i.name === n);
  assert.equal(get(CORN).par, 120, "2 a bag, 30 households, 2 weeks");
  assert.equal(get(PB).par, 45, "their own number wins");
  assert.equal(get("Salt").par, 0);
  assert.equal(get("Masa harina").uncounted, true);
  assert.ok(get("Goya black beans (dry, 1 lb)"), "a comma inside brackets doesn't split a name");
  assert.equal(get(CORN).category, "Canned vegetables");
  assert.deepEqual(data.bags.map((b) => [b.name, b.lines.map((l) => l.quantity)]), [["Standard bag", [2, 1]]]);
  assert.equal(data.settings.pantryName, "Hope Pantry");
  assert.deepEqual(data.transactions, []);
  // What was built is valid as saved data.
  const again = S.normalizeData(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(again.warnings, []);
  assert.deepEqual(again.data.items, data.items);
});

test("stock, history and other bags a pantry already has are left alone", () => {
  let items = [own({ id: "a1", name: "Canned corn (15 oz)", unit: "cans", par: 10 }), own({ id: "a2", name: "Rice", unit: "bags", par: 25 })];
  const r = G.recordMovement(items, { type: "receive", itemId: "a1", quantity: 12, source: "Food bank", date: "2026-12-20" }, NOW);
  items = r.items || items.map((i) => (i.id === r.item.id ? r.item : i));
  const transactions = r.transactions || [r.transaction];
  const data = { ...S.emptyData(), items, transactions, bags: [{ id: "b1", name: "Standard bag", lines: [{ itemId: "a2", quantity: 1 }] }] };
  const a = answers({ foods: [CORN, "Salt"], bag: { [CORN]: 1 }, households: 20, weeks: 1 });
  const out = Setup.applySetup(a, data);
  assert.equal(out.added, 1, "corn was already there");
  assert.equal(out.data.items.length, 3);
  assert.deepEqual(out.data.items.map((i) => [i.name, i.quantity, i.par]), [[CORN, 12, 20], ["Rice", 0, 25], ["Salt", 0, 0]]);
  assert.deepEqual(out.data.transactions, transactions);
  assert.deepEqual(out.data.bags.map((b) => b.name).sort(), ["Standard bag", "Usual bag"]);
  // Answering again updates the same bag and adds nothing twice.
  const twice = Setup.applySetup(answers({ ...a, bag: { [CORN]: 3 } }), out.data);
  assert.equal(twice.added, 0);
  assert.equal(twice.data.bags.length, 2);
  assert.equal(twice.data.bags.find((b) => b.id === Setup.BAG_ID).lines[0].quantity, 3);
});

test("sample data is cleared out, and only sample data", () => {
  const sample = sampleData(NOW);
  const mine = own({ id: "imine", name: "Rice", quantity: 5 });
  const renamed = own({ id: "s3", name: "Our own peanut butter", quantity: 2 });
  const data = {
    ...S.emptyData(),
    items: [...sample.items.filter((i) => i.id !== "s3"), renamed, mine],
    transactions: sample.transactions,
    bags: sample.bags,
    settings: S.normalizeSettings({ pantryName: "Sample Community Pantry" }),
  };
  assert.equal(Setup.hasSample(data), true);
  const out = Setup.withoutSample(data);
  assert.deepEqual(out.items.map((i) => i.id), ["s3", "imine"]);
  assert.ok(out.transactions.every((t) => t.itemId === "s3"));
  assert.equal(out.settings.pantryName, "");
  assert.equal(Setup.hasSample(out), false);
  const real = { ...S.emptyData(), items: [mine] };
  assert.equal(Setup.withoutSample(real), real);
});

test("answers from storage are cleaned, whatever is in them", () => {
  for (const bad of [null, 5, "x", [], { foods: "x", bag: [], targets: 3, step: "zz", tracking: "paper", weeks: -1 }]) {
    const a = answers(bad);
    assert.deepEqual([a.step, a.foods, a.weeks, a.tracking, a.done], [0, [], 2, [], false]);
  }
  const a = answers({ step: 99, foods: [CORN, CORN, "Not a real food", 7], bag: { [CORN]: "-4", x: "abc", __proto__: { y: 1 } }, households: "1e99", who: "constructor", devices: ["phone", "toaster"] });
  assert.equal(a.step, 5);
  assert.deepEqual(a.foods, [CORN]);
  assert.equal(a.bag[Setup.key(CORN)], "");
  assert.equal(a.households, "");
  assert.equal(a.who, "");
  assert.deepEqual(a.devices, ["phone"]);
  // A food whose name matches something built in to JavaScript is just a name.
  assert.equal(Setup.targetFor(a, { name: "constructor" }), "");
});

test("the copy to send says what was answered and what was left blank", () => {
  const a = answers({ pantryName: "Hope Pantry", tracking: ["paper", "eye"], who: "shift", foods: [CORN], bag: { [CORN]: 2 }, households: 10, weeks: 1, hardest: "Finding time" });
  const text = Setup.answersText(a, []);
  assert.match(text, /Pantry: Hope Pantry/);
  assert.match(text, /How do you keep track of food now\? On paper, By eye or from memory/);
  assert.match(text, /A usual bag: 2 Canned corn \(15 oz\)/);
  assert.match(text, /Targets: Canned corn \(15 oz\) 20/);
  assert.match(text, /Contact: \(left blank\)/);
});

test("the weeks to keep on hand carry over to the plan, only if that step was answered", () => {
  const answered = Setup.applySetup(Setup.normalizeAnswers({ households: "20", weeks: 2 }), S.emptyData());
  assert.equal(answered.data.settings.coverWeeks, 2);
  const skipped = Setup.applySetup(Setup.normalizeAnswers({ weeks: 2 }), S.emptyData());
  assert.equal(skipped.data.settings.coverWeeks, 4);
});

