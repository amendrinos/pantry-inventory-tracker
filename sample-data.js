/*
 * Sample data for demos: fictional inventory plus six weeks of synthetic
 * history (donations, household visits, discards). Dates are relative to
 * today so the dashboard and reports always show a realistic mix.
 * Contains no real people or organizations.
 */
(function (root) {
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

  /** Returns { items, transactions } built with the real ledger rules. */
  root.PantrySampleData = function (now) {
    const L = root.PantryLogic;
    const G = root.PantryLedger;
    now = now || new Date();
    const rand = rng(20270101);
    let items = baseItems(now).map((r) => L.normalizeItem(r).item);
    const transactions = [];
    const keep = (r) => {
      if (r.errors.length) return;
      items = r.items;
      transactions.push(...(r.transactions || [r.transaction]));
    };

    const receipts = [
      [-41, "s1", 48, "Food bank"], [-41, "s6", 30, "Food bank"], [-41, "s9", 20, "Food bank"],
      [-34, "s3", 24, "Food drive"], [-34, "s10", 36, "Food drive"], [-34, "s15", 20, "Food drive"],
      [-27, "s2", 24, "Food bank"], [-27, "s8", 12, "Food bank"], [-27, "s5", 24, "Grocery rescue"],
      [-20, "s1", 24, "Individual donor"], [-20, "s12", 10, "Purchased"],
      [-13, "s6", 20, "Food bank"], [-13, "s13", 24, "Food bank"], [-13, "s10", 24, "Grocery rescue"],
      [-6, "s14", 60, "Grocery rescue"], [-6, "s3", 12, "Individual donor"], [-6, "s9", 10, "Food drive"],
    ];
    const visitDays = [-40, -38, -33, -31, -26, -24, -19, -17, -12, -10, -5, -3, -1];
    const order = (day) => {
      for (const r of receipts.filter((x) => x[0] === day)) {
        keep(G.recordMovement(items, { type: "receive", itemId: r[1], quantity: r[2], source: r[3], date: offset(now, day) }, now));
      }
    };

    for (let day = -42; day <= 0; day++) {
      order(day);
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
    return { items, transactions };
  };
})(typeof self !== "undefined" ? self : this);
