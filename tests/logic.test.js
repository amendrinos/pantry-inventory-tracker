// Run with: node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const G = require("../ledger.js");

const TODAY = new Date(2027, 0, 10); // Jan 10, 2027

function item(overrides) {
  return L.normalizeItem({
    name: "Test item",
    category: "Canned vegetables",
    quantity: 10,
    unit: "cans",
    par: 10,
    expires: "",
    dateType: "best-by",
    ...overrides,
  }).item;
}

test("parseDate rejects impossible and malformed dates", () => {
  assert.equal(L.parseDate("2027-02-31"), null);
  assert.equal(L.parseDate("01/10/2027"), null);
  assert.equal(L.parseDate(""), null);
  assert.equal(L.formatDate(L.parseDate("2027-03-05")), "2027-03-05");
});

test("daysUntil counts calendar days from today", () => {
  assert.equal(L.daysUntil("2027-01-10", TODAY), 0);
  assert.equal(L.daysUntil("2027-01-17", TODAY), 7);
  assert.equal(L.daysUntil("2027-01-09", TODAY), -1);
});

test("expiryStatus separates use-by (safety) from best-by (quality)", () => {
  assert.equal(L.expiryStatus(item({ expires: "2027-01-05", dateType: "use-by" }), TODAY), "expired");
  assert.equal(L.expiryStatus(item({ expires: "2027-01-05", dateType: "best-by" }), TODAY), "past-best-by");
  assert.equal(L.expiryStatus(item({ expires: "2027-01-17" }), TODAY), "soon");
  assert.equal(L.expiryStatus(item({ expires: "2027-01-18" }), TODAY), "watch");
  assert.equal(L.expiryStatus(item({ expires: "2027-06-01" }), TODAY), "ok");
  assert.equal(L.expiryStatus(item({ expires: "" }), TODAY), "none");
  // Nothing on the shelf means nothing to flag.
  assert.equal(L.expiryStatus(item({ expires: "2027-01-05", quantity: 0 }), TODAY), "none");
});

test("expiry windows are configurable", () => {
  const i = item({ expires: "2027-01-20" });
  assert.equal(L.expiryStatus(i, TODAY, { soonDays: 14 }), "soon");
  assert.equal(L.expiryStatus(i, TODAY, { soonDays: 3, watchDays: 5 }), "ok");
});

test("stockStatus compares against par", () => {
  assert.equal(L.stockStatus(item({ quantity: 0 })), "out");
  assert.equal(L.stockStatus(item({ quantity: 4, par: 10 })), "low");
  assert.equal(L.stockStatus(item({ quantity: 5, par: 10 })), "ok");
  assert.equal(L.stockStatus(item({ quantity: 5, par: 0 })), "no-par");
  assert.equal(L.stockStatus(item({ quantity: 6, par: 10 }), { lowStockRatio: 0.75 }), "low");
});

test("normalizeItem validates and sanitizes input", () => {
  const bad = L.normalizeItem({ name: " ", quantity: "-3", expires: "2027-13-01" });
  assert.equal(bad.errors.length, 3);

  const ok = L.normalizeItem({ name: "  Rice  ", quantity: "5", category: "Made up", dateType: "USE-BY" });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.item.name, "Rice");
  assert.equal(ok.item.category, "Other");
  assert.equal(ok.item.dateType, "use-by");
  assert.equal(ok.item.unit, "units");
  assert.ok(ok.item.id);
});

test("an id can't be a name that every JavaScript object already has", () => {
  for (const id of ["__proto__", "constructor", "toString"]) {
    assert.match(item({ id }).id, /^i[a-z0-9]{6,}$/, id);
    const t = G.normalizeTransaction({ id, type: "receive", date: "2027-01-05", itemId: id, delta: 2 });
    assert.match(t.id, /^t[a-z0-9]{6,}$/, id);
    assert.equal(t.itemId, "", id);
  }
  assert.equal(item({ id: " corn " }).id, "corn");
  // Such rows are matched by name instead, like rows without an id.
  const { items } = L.itemsFromCSV("id,name,quantity,unit,expires\nconstructor,Corn,3,cans,2027-02-01\nconstructor,Corn,4,cans,2027-03-01\n");
  assert.deepEqual(items.map((i) => [i.name, i.quantity]), [["Corn", 7]]);
});

test("buildReport sorts flags first-expiring-first", () => {
  const items = [
    item({ id: "a", name: "Later", expires: "2027-01-16" }),
    item({ id: "b", name: "Sooner", expires: "2027-01-12" }),
    item({ id: "c", name: "Formula", expires: "2027-01-08", dateType: "use-by" }),
    item({ id: "d", name: "Tuna", quantity: 0 }),
    item({ id: "e", name: "PB", quantity: 2, par: 10 }),
  ];
  const r = L.buildReport(items, TODAY);
  assert.deepEqual(r.soon.map((i) => i.id), ["b", "a"]);
  assert.deepEqual(r.expired.map((i) => i.id), ["c"]);
  assert.deepEqual(r.out.map((i) => i.id), ["d"]);
  assert.deepEqual(r.low.map((i) => i.id), ["e"]);
});

test("needsList treats past-use-by stock as unusable and ranks urgent first", () => {
  const items = [
    item({ name: "Formula", category: "Baby & infant", quantity: 8, par: 10, expires: "2027-01-01", dateType: "use-by" }),
    item({ name: "Corn", category: "Canned vegetables", quantity: 8, par: 10 }),
    item({ name: "Beans", category: "Canned vegetables", quantity: 20, par: 10 }),
    item({ name: "No target", category: "Snacks", quantity: 0, par: 0 }),
  ];
  const needs = L.needsList(items, TODAY);
  assert.equal(needs.length, 2);
  assert.equal(needs[0].category, "Baby & infant");
  assert.equal(needs[0].priority, "high");
  assert.equal(needs[0].items[0].have, 0);
  assert.equal(needs[1].category, "Canned vegetables");
  assert.equal(needs[1].priority, "medium");
  assert.deepEqual(needs[1].items.map((i) => i.name), ["Corn"]);
});

test("draftDonationRequest lists needs and pantry details", () => {
  const needs = L.needsList([item({ name: "Peanut butter", category: "Canned protein", quantity: 0, par: 20 })], TODAY);
  const draft = L.draftDonationRequest(needs, {
    pantryName: "Test Pantry",
    contactName: "Sam",
    contactInfo: "sam@example.org",
    dropOff: "Tuesdays 9-12",
  });
  assert.match(draft, /^Subject: Donation request from Test Pantry/);
  assert.match(draft, /Canned protein \(urgent\): Peanut butter/);
  assert.match(draft, /Drop-off: Tuesdays 9-12/);
  assert.match(draft, /Sam\nTest Pantry\nsam@example.org$/);

  const pub = L.draftDonationRequest(needs, { audience: "public", contactInfo: "555-0100" });
  assert.doesNotMatch(pub, /Subject:/);
  assert.match(pub, /Questions\? 555-0100$/);

  assert.match(L.draftDonationRequest([], {}), /nothing is below its target/);
});

test("buildClaudePrompt includes shortfalls and guardrails, not extra data", () => {
  const needs = L.needsList([item({ name: "Rice", category: "Grains & pasta", quantity: 1, par: 10, unit: "bags" })], TODAY);
  const prompt = L.buildClaudePrompt(needs, "DRAFT TEXT", { pantryName: "Test Pantry", audience: "faith" });
  assert.match(prompt, /Rice \(have 1, target 10 bags\)/);
  assert.match(prompt, /Church or faith community/);
  assert.match(prompt, /Do not invent facts/);
  assert.match(prompt, /DRAFT TEXT/);
});

test("CSV round-trips, including quotes, commas and newlines", () => {
  const items = [
    item({ id: "x1", name: 'Soup, "hearty"', notes: "line one\nline two", expires: "2027-02-01" }),
    item({ id: "x2", name: "Rice", quantity: 3.5 }),
  ];
  const csv = L.toCSV(items);
  const back = L.itemsFromCSV(csv);
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.items, items);
});

test("CSV export neutralizes spreadsheet formula injection", () => {
  const csv = L.toCSV([item({ id: "f1", name: '=HYPERLINK("http://evil.example","click")', notes: "@SUM(1)" })]);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /'@SUM\(1\)/);
  // Plain negative numbers are left alone.
  assert.doesNotMatch(L.toCSV([item({ id: "n", name: "x", notes: "-5" })]), /'-5/);
});

test("a formula can't hide behind a separator, for spreadsheets that split cells at another one", () => {
  // Excel splits at semicolons in much of Europe, and then every piece is a cell of its own.
  for (const by of [";", ",", "\t", "\n", "\r"]) {
    for (const start of ["=", "+", "-", "@", "＝", "＋", "－", "＠"]) {
      const cell = L.csvEscape(`Beans${by}${start}HYPERLINK("https://evil.example")`);
      assert.ok(cell.startsWith('"'), "quoted");
      for (const piece of cell.replace(/"/g, "").split(/[;,\t\r\n]/)) assert.doesNotMatch(piece, /^[=+\-@＝＋－＠]/, JSON.stringify(by + start));
    }
  }
  assert.equal(L.csvEscape("Beans - low salt = best"), "Beans - low salt = best", "signs inside a text are fine");
});

test("what was put in front of a formula for the spreadsheet is taken off again on the way back", () => {
  const items = [item({ id: "f1", name: "@home meal kit", notes: "10 in;-2 damaged\n=5 left" }), item({ id: "f2", name: "'Quoted' brand", notes: "'=5" })];
  const back = L.itemsFromCSV(L.toCSV(items));
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.items, items);
});

test("itemsFromCSV reports bad rows instead of failing", () => {
  const csv = "Name,Quantity,Expires\nRice,5,2027-03-01\n,2,\nBeans,lots,\n";
  const { items, errors } = L.itemsFromCSV(csv);
  assert.equal(items.length, 1);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^row 3: name is required/);
  assert.match(errors[1], /^row 4: quantity/);
  assert.deepEqual(L.itemsFromCSV("foo,bar\n1,2").errors, ['header must include at least "name" and "quantity"']);
});

test("one of something is written as one", () => {
  for (const [unit, one] of [["cans", "can"], ["boxes", "box"], ["loaves", "loaf"], ["lbs", "lb"], ["units", "unit"], ["bunches", "bunch"], ["pouches", "pouch"], ["Cans", "Can"], ["dozen", "dozen"], ["glass", "glass"], ["15 oz cans", "15 oz can"], ["gas", "gas"], ["pieces", "piece"], ["cases", "case"], ["packages", "package"]]) {
    assert.equal(L.unitFor(1, unit), one, unit);
    assert.equal(L.unitFor(2, unit), unit, unit);
    assert.equal(L.unitFor(0, unit), unit, unit);
    assert.equal(L.unitFor(0.5, unit), unit, unit);
  }
  assert.equal(L.unitFor(1, ""), "");
  const needs = [{ category: "Dairy & eggs", priority: "high", items: [{ name: "Eggs", unit: "cartons", short: 0.4, have: 0, par: 1 }] }];
  assert.match(L.draftDonationRequest(needs, { amounts: true }), /Eggs \(about 1 carton\)/);
  assert.match(L.buildClaudePrompt(needs, "", {}), /target 1 carton\)/);
});
