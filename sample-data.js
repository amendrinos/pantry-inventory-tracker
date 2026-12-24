/*
 * Sample data for demos: fictional inventory plus six weeks of synthetic
 * history (donations, household visits, discards). Dates are relative to
 * today so the dashboard and reports always show a realistic mix.
 * Contains no real people or organizations.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"), require("./ledger.js"));
  else root.PantrySampleData = factory(root.PantryLogic, root.PantryLedger);
})(typeof self !== "undefined" ? self : this, function (L, G) {
  "use strict";

  function offset(now, days) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
  }

  // Small deterministic random generator so the demo is the same every time.
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function baseItems(now) {
    const o = (d) => offset(now, d);
    return [
      { id: "s1", name: "Canned green beans", category: "Canned vegetables", quantity: 40, unit: "cans", par: 80, expires: o(240), dateType: "best-by", location: "Shelf A1", notes: "", lbsPerUnit: 0.9 },
      { id: "s2", name: "Canned corn", category: "Canned vegetables", quantity: 20, unit: "cans", par: 80, expires: o(25), dateType: "best-by", location: "Shelf A1", notes: "", lbsPerUnit: 0.9 },
      { id: "s3", name: "Peanut butter (16 oz)", category: "Canned protein", quantity: 10, unit: "jars", par: 40, expires: o(120), dateType: "best-by", location: "Shelf B2", notes: "Top request", lbsPerUnit: 1 },
      { id: "s4", name: "Canned tuna", category: "Canned protein", quantity: 12, unit: "cans", par: 60, expires: "", dateType: "best-by", location: "Shelf B2", notes: "", lbsPerUnit: 0.3 },
      { id: "s5", name: "Canned chicken", category: "Canned protein", quantity: 20, unit: "cans", par: 40, expires: o(3), dateType: "best-by", location: "Shelf B3", notes: "", lbsPerUnit: 0.8 },
      { id: "s6", name: "White rice (2 lb)", category: "Grains & pasta", quantity: 25, unit: "bags", par: 40, expires: o(300), dateType: "best-by", location: "Shelf C1", notes: "", lbsPerUnit: 2 },
      { id: "s7", name: "Spaghetti (1 lb)", category: "Grains & pasta", quantity: 48, unit: "boxes", par: 40, expires: o(-12), dateType: "best-by", location: "Shelf C2", notes: "Check boxes before handing out", lbsPerUnit: 1 },
      { id: "s8", name: "Oatmeal", category: "Cereal & breakfast", quantity: 15, unit: "canisters", par: 30, expires: o(60), dateType: "best-by", location: "Shelf C3", notes: "", lbsPerUnit: 2.6 },
      { id: "s9", name: "Black beans (dry, 1 lb)", category: "Beans & legumes", quantity: 30, unit: "bags", par: 30, expires: o(400), dateType: "best-by", location: "Shelf D1", notes: "", lbsPerUnit: 1 },
      { id: "s10", name: "Chicken noodle soup", category: "Soups & meals", quantity: 30, unit: "cans", par: 50, expires: o(14), dateType: "best-by", location: "Shelf D2", notes: "", lbsPerUnit: 0.7 },
      { id: "s11", name: "Infant formula", category: "Baby & infant", quantity: 4, unit: "cans", par: 20, expires: o(-2), dateType: "use-by", location: "Office cabinet", notes: "Never hand out after use-by", lbsPerUnit: 0.8 },
      { id: "s12", name: "Diapers size 4", category: "Baby & infant", quantity: 14, unit: "packs", par: 15, expires: "", dateType: "best-by", location: "Office cabinet", notes: "", lbsPerUnit: 0 },
      { id: "s13", name: "Milk (shelf-stable)", category: "Dairy & eggs", quantity: 10, unit: "cartons", par: 24, expires: o(6), dateType: "use-by", location: "Shelf E1", notes: "", lbsPerUnit: 2.2 },
      { id: "s14", name: "Apples", category: "Fresh produce", quantity: 0, unit: "lbs", par: 0, expires: o(4), dateType: "use-by", location: "Cooler", notes: "Grocery rescue pickup", lbsPerUnit: 1 },
      { id: "s15", name: "Toothpaste", category: "Hygiene & household", quantity: 18, unit: "tubes", par: 30, expires: "", dateType: "best-by", location: "Shelf F1", notes: "", lbsPerUnit: 0.3 },
    ];
  }

  /** Returns { items, transactions, bags } built with the real ledger rules. */
  return function sampleData(now) {
    now = now || new Date();
    const rand = rng(20270101);
    let items = baseItems(now).map((r) => L.normalizeItem(r).item);
    const transactions = [];
    const keep = (r) => {
      if (r.errors.length) return;
      items = r.items;
      transactions.push(...(r.transactions || [r.transaction]));
    };

    // Day, source, then [item, quantity, days from now until the package date].
    const deliveries = [
      [-41, "Food bank", ["s1", 48, 240], ["s6", 30, 300], ["s9", 20, 400]],
      [-34, "Food drive", ["s3", 24, 120], ["s10", 36, 14], ["s15", 20, null]],
      [-27, "Food bank", ["s2", 24, 25], ["s8", 12, 60]],
      [-27, "Grocery rescue", ["s5", 24, 3]],
      [-20, "Individual donor", ["s1", 24, 410]],
      [-20, "Purchased", ["s12", 10, null]],
      [-13, "Food bank", ["s6", 20, 520], ["s13", 24, 6], ["s2", 24, 380]],
      [-13, "Grocery rescue", ["s10", 24, 200]],
      [-6, "Grocery rescue", ["s14", 60, 4]],
      [-6, "Individual donor", ["s3", 12, 300]],
      [-6, "Food drive", ["s9", 10, 400]],
    ];
    const visitDays = [-40, -38, -33, -31, -26, -24, -19, -17, -12, -10, -5, -3, -1];
    const deliver = (day) => {
      for (const [, source, ...lines] of deliveries.filter((d) => d[0] === day)) {
        keep(
          G.recordBatch(
            items,
            { type: "receive", source, date: offset(now, day), lines: lines.map(([itemId, quantity, d]) => ({ itemId, quantity, expires: d == null ? "" : offset(now, d) })) },
            now
          )
        );
      }
    };

    for (let day = -42; day <= 0; day++) {
      deliver(day);
      if (!visitDays.includes(day)) continue;
      const households = 3 + Math.floor(rand() * 5);
      for (let h = 0; h < households; h++) {
        const available = G.pickList(items, new Date(now.getFullYear(), now.getMonth(), now.getDate() + day));
        const lines = [];
        for (const item of available) {
          if (item.id === "s11") continue; // formula is given on request only
          if (rand() < 0.3) lines.push({ itemId: item.id, quantity: 1 });
        }
        if (!lines.length) continue;
        const size = rand() < 0.8 ? 1 + Math.floor(rand() * 6) : "";
        keep(G.recordVisit(items, { lines, householdSize: size, date: offset(now, day) }, now));
      }
    }
    keep(G.recordMovement(items, { type: "discard", itemId: "s13", quantity: 2, reason: "Spoiled or damaged", date: offset(now, -9) }, now));
    keep(G.recordMovement(items, { type: "discard", itemId: "s14", quantity: 8, reason: "Spoiled or damaged", date: offset(now, -2) }, now));
    keep(G.recordMovement(items, { type: "adjust", itemId: "s4", quantity: 0, date: offset(now, -1), note: "Shelf count" }, now));
    items = items.map((i) => (/^Shelf [A-C]/.test(i.location) ? { ...i, countedAt: offset(now, -12) } : i));
    const bags = [
      { id: "sb1", name: "Standard bag", lines: [["s1", 2], ["s2", 2], ["s3", 1], ["s6", 1], ["s7", 1], ["s9", 1]] },
      { id: "sb2", name: "Small bag", lines: [["s1", 1], ["s3", 1], ["s10", 2]] },
    ].map((b) => ({ ...b, lines: b.lines.map(([itemId, quantity]) => ({ itemId, quantity })) }));
    return { items, transactions, bags };
  };
});
