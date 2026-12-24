const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");
const Q = require("../quicklog.js");
const CATALOG = require("../catalog.js");

const TODAY = new Date(2026, 11, 23); // Dec 23, 2026
const ITEMS = [
  ["corn", "Canned corn", "cans"],
  ["beans", "Canned green beans", "cans"],
  ["pb", "Peanut butter (16 oz)", "jars"],
  ["tuna", "Canned tuna", "cans"],
  ["milk", "Milk (shelf-stable)", "cartons"],
  ["black", "Black beans (dry, 1 lb)", "bags"],
  ["soup", "Chicken noodle soup", "cans"],
  ["diapers", "Diapers size 4", "packs"],
  ["apples", "Apples", "lbs"],
].map(([id, name, unit]) => L.normalizeItem({ id, name, unit, quantity: 5 }).item);

const read = (text) => Q.parseList(text, ITEMS, TODAY);
/** Compact view: ["40 corn", "12 pb 2028-01-31"] */
const short = (text) => read(text).lines.map((l) => [l.quantity, l.itemId || `new:${l.suggestion.name}`, l.expires].filter((x) => x !== "").join(" "));

test("reads a typed list with commas, new lines and bullets", () => {
  assert.deepEqual(short("40 cans green beans, 12 peanut butter\n- 6 milk\n• 3 tuna"), ["40 beans", "12 pb", "6 milk", "3 tuna"]);
  assert.deepEqual(short("corn 12\ntuna x5\nmilk: 7 cartons"), ["12 corn", "5 tuna", "7 milk"]);
  assert.deepEqual(short("1,200 cans corn"), ["1200 corn"]);
});

test("reads dictation: number words and no punctuation", () => {
  assert.deepEqual(short("forty cans of corn twelve peanut butter and six milk"), ["40 corn", "12 pb", "6 milk"]);
  assert.deepEqual(short("twenty five tuna one hundred twenty cans of corn"), ["25 tuna", "120 corn"]);
  assert.deepEqual(short("a dozen milk"), ["12 milk"]);
});

test("multiplies cases, and asks when a case can't be converted", () => {
  assert.deepEqual(short("2 cases of 24 corn"), ["48 corn"]);
  const [l] = read("2 cases corn").lines;
  assert.equal(l.quantity, 2);
  assert.equal(l.unitClash, true);
  assert.equal(read("10 lbs apples").lines[0].unitClash, false);
});

test("package sizes and product numbers are not counts", () => {
  assert.deepEqual(short("10 peanut butter 16 oz 4 tuna"), ["10 pb", "4 tuna"]);
  assert.deepEqual(short("3 diapers size 4"), ["3 diapers"]);
  const flour = read("3 5 lb bags of flour").lines[0];
  assert.equal(flour.quantity, 3);
  assert.equal(flour.suggestion.name, "Flour (5 lb)");
  assert.equal(flour.suggestion.lbsPerUnit, 5);
});

test("'and' joins names unless a count follows it", () => {
  assert.deepEqual(short("5 mac and cheese and 2 tuna"), ["5 new:Mac and cheese", "2 tuna"]);
});

test("reads package dates the way people write them", () => {
  assert.deepEqual(short("12 milk exp 1/5, 4 tuna best by 2/10/27, 3 corn exp Jan 2028, 2 soup 2027-06-01"), [
    "12 milk 2027-01-05",
    "4 tuna 2027-02-10",
    "3 corn 2028-01-31",
    "2 soup 2027-06-01",
  ]);
  assert.deepEqual(short("6 milk, expires January 5th, 3 soup"), ["6 milk 2027-01-05", "3 soup"], "a date after a comma belongs to the item before it");
  assert.equal(Q.readDate("3/2027", TODAY), "2027-03-31");
  assert.equal(Q.readDate("Feb 2028", TODAY), "2028-02-29");
  assert.equal(Q.readDate("12/20", TODAY), "2026-12-20", "a few days ago is this year, not next");
  assert.equal(Q.readDate("13/40/2027", TODAY), "");
});

test("an impossible date is reported, not saved or put in the name", () => {
  const [l] = read("12 corn exp 2/30/2027").lines;
  assert.equal(l.itemId, "corn");
  assert.equal(l.expires, "");
  assert.equal(l.badDate, true);
});

test("matching allows for typos and says when it isn't sure", () => {
  assert.deepEqual(short("4 chiken noodle soup, 2 tunna"), ["4 soup", "2 tuna"]);
  assert.equal(read("5 beans").lines[0].unsure, true, "two kinds of beans");
  assert.equal(read("5 tuna").lines[0].unsure, false);
  assert.equal(read("5 tuna").lines[0].counted, true);
  assert.equal(read("tuna").lines[0].counted, false, "no number was given");
});

test("unknown food becomes a suggestion, filled in from the common foods list", () => {
  const [l] = read("6 canned peaches").lines;
  assert.equal(l.itemId, "");
  assert.equal(l.suggestion.category, "Canned fruit");
  assert.equal(l.suggestion.unit, "cans");
  const [odd] = read("6 xyzzy").lines;
  assert.deepEqual(odd.suggestion, { name: "Xyzzy", category: "Other", unit: "units", dateType: "best-by", lbsPerUnit: 0 });
});

test("junk input never throws and is capped", () => {
  for (const t of ["", "   ", ",,,", "30 cans", "exp", "x".repeat(50000), "\u00010 \u0001", "0 0 0 0", "- - -", "((((", "of of of"]) {
    assert.doesNotThrow(() => read(t), t.slice(0, 20));
  }
  assert.deepEqual(read("30 cans").lines, []);
  assert.deepEqual(read("30 cans").dropped, ["30 cans"]);
});

test("the common foods list is valid, and its weights match the names", () => {
  const names = new Set();
  for (const c of CATALOG) {
    const { item, errors } = L.normalizeItem({ ...c, quantity: 0 });
    assert.deepEqual(errors, [], c.name);
    assert.equal(item.category, c.category, `${c.name} has a known category`);
    assert.ok(!names.has(c.name.toLowerCase()), `${c.name} is listed once`);
    names.add(c.name.toLowerCase());
    const stated = Q.poundsInName(c.name);
    if (stated && c.unit !== "cases" && !/fluid|gallon|milk|juice|oil/i.test(c.name)) {
      assert.ok(Math.abs(stated - c.lbsPerUnit) <= 0.011, `${c.name}: name says ${stated} lb, list says ${c.lbsPerUnit}`);
    }
  }
});
