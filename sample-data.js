/*
 * Sample data for demos: a made-up pantry with 13 weeks of made-up history
 * (deliveries, household visits, throw-outs). Dates are relative to today, so
 * the demo always looks current, and the same day always gives the same demo.
 * Contains no real people or organizations. Label numbers are typical ones.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"), require("./ledger.js"));
  else root.PantrySampleData = factory(root.PantryLogic, root.PantryLedger);
})(typeof self !== "undefined" ? self : this, function (L, G) {
  "use strict";

  const WEEKS = 13;
  const START = -WEEKS * 7;

  function offset(now, days) {
    return L.formatDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  }

  // Small deterministic random generator so the demo is the same every time.
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // Label numbers per serving: [saturated fat g, sodium mg, sugar g, whole grain first].
  // take: the chance that a household takes some, and how many. Trend: how that chance
  // changed over that time. shelf: days a new delivery lasts. aim: what should be left today.
  const ROWS = [
    // id, name, category, unit, lbs, shelf, date type, target, take, count, trend, shelf life, source, aim, label
    ["s1", "Canned green beans", "Canned vegetables", "cans", 0.9, "Shelf A1", "", 80, 0.5, 2, 0, 420, "Food bank", 74, [0, 380, 0]],
    ["s2", "Canned corn", "Canned vegetables", "cans", 0.9, "Shelf A1", "", 80, 0.42, 1, 0, 400, "Food bank", 0, [0, 220, 0]],
    ["s16", "Canned diced tomatoes", "Canned vegetables", "cans", 0.9, "Shelf A2", "", 60, 0.38, 1, 0.1, 500, "Food bank", 46, [0, 200, 0]],
    ["s17", "Canned carrots", "Canned vegetables", "cans", 0.9, "Shelf A2", "", 40, 0.16, 1, 0, 480, "Food drive", 61, [0, 230, 0]],
    ["s18", "Pasta sauce (24 oz)", "Canned vegetables", "jars", 1.5, "Shelf A2", "", 40, 0.34, 1, 0.15, 330, "Food bank", 13, [0.5, 460, 5]],
    ["s19", "Canned peaches in juice", "Canned fruit", "cans", 0.9, "Shelf A3", "", 50, 0.36, 1, 0, 380, "Food bank", 40, [0, 10, 0]],
    ["s20", "Applesauce, unsweetened (24 oz)", "Canned fruit", "jars", 1.5, "Shelf A3", "", 30, 0.24, 1, 0, 240, "Food drive", 19, [0, 0, 0]],
    ["s21", "Fruit cocktail in syrup", "Canned fruit", "cans", 0.9, "Shelf A3", "", 30, 0.14, 1, -0.2, 300, "Food drive", 44, [0, 10, 14]],
    ["s3", "Peanut butter (16 oz)", "Canned protein", "jars", 1, "Shelf B2", "", 40, 0.46, 1, 0.35, 300, "Food bank", 9, [3, 140, 3], "Top request"],
    ["s4", "Canned tuna", "Canned protein", "cans", 0.3, "Shelf B2", "", 60, 0.44, 2, 0.1, 900, "Food bank", 0, [0, 180, 0]],
    ["s5", "Canned chicken", "Canned protein", "cans", 0.8, "Shelf B3", "", 40, 0.4, 1, 0.1, 500, "Food bank", 22, [0.5, 270, 0]],
    ["s22", "Beef stew (20 oz)", "Soups & meals", "cans", 1.3, "Shelf B3", "", 30, 0.2, 1, 0, 600, "Food bank", 31, [4, 890, 3]],
    ["s6", "White rice (2 lb)", "Grains & pasta", "bags", 2, "Shelf C1", "", 40, 0.44, 1, 0, 500, "Food bank", 38, [0, 0, 0]],
    ["s23", "Brown rice (1 lb)", "Grains & pasta", "bags", 1, "Shelf C1", "", 20, 0.14, 1, 0, 180, "Food bank", 17, [0.5, 5, 0, true]],
    ["s7", "Spaghetti (1 lb)", "Grains & pasta", "boxes", 1, "Shelf C2", "", 40, 0.42, 1, 0, 700, "Food bank", 14, [0, 0, 1]],
    ["s24", "Macaroni and cheese", "Grains & pasta", "boxes", 0.45, "Shelf C2", "", 40, 0.36, 2, 0, 270, "Food drive", 34, [2, 560, 7]],
    ["s25", "All-purpose flour (5 lb)", "Grains & pasta", "bags", 5, "Shelf C4", "", 15, 0.09, 1, 0, 240, "Food bank", 13, [0, 0, 0]],
    ["s26", "Whole wheat bread", "Grains & pasta", "loaves", 1.25, "Bread rack", "", 25, 0.62, 1, 0, 6, "Grocery rescue", 0, [0, 140, 3, true]],
    ["s8", "Oatmeal", "Cereal & breakfast", "canisters", 2.6, "Shelf C3", "", 30, 0.26, 1, 0.1, 360, "Food bank", 15, [0.5, 0, 0, true]],
    ["s27", "Corn flakes", "Cereal & breakfast", "boxes", 0.75, "Shelf C3", "", 30, 0.34, 1, 0, 250, "Food drive", 21, [0, 300, 4]],
    ["s28", "Pancake mix (2 lb)", "Cereal & breakfast", "boxes", 2, "Shelf C3", "", 15, 0.1, 1, 0, 300, "Food drive", 12, [0.5, 590, 7]],
    ["s9", "Black beans (dry, 1 lb)", "Beans & legumes", "bags", 1, "Shelf D1", "", 30, 0.2, 1, 0, 600, "Food bank", 34, [0, 0, 0]],
    ["s29", "Pinto beans, canned", "Beans & legumes", "cans", 0.9, "Shelf D1", "", 50, 0.36, 1, 0.1, 700, "Food bank", 41, [0, 220, 0]],
    ["s30", "Lentils (dry, 1 lb)", "Beans & legumes", "bags", 1, "Shelf D1", "", 20, 0.09, 1, 0, 500, "Purchased", 18, [0, 0, 0]],
    ["s10", "Chicken noodle soup", "Soups & meals", "cans", 0.7, "Shelf D2", "", 50, 0.38, 2, 0, 480, "Food drive", 18, [0.5, 790, 1]],
    ["s31", "Tomato soup", "Soups & meals", "cans", 0.7, "Shelf D2", "", 40, 0.26, 1, 0, 450, "Food drive", 29, [0, 480, 10]],
    ["s32", "Canned ravioli", "Soups & meals", "cans", 0.9, "Shelf D2", "", 40, 0.32, 1, 0, 500, "Food drive", 27, [2.5, 750, 8]],
    ["s11", "Infant formula", "Baby & infant", "cans", 0.8, "Office cabinet", "use-by", 20, 0.05, 1, 0, 300, "Purchased", 5, null, "Given on request"],
    ["s12", "Diapers size 4", "Baby & infant", "packs", 0, "Office cabinet", "", 15, 0.1, 1, 0, 0, "Purchased", 6, null],
    ["s13", "Milk (shelf-stable)", "Dairy & eggs", "cartons", 2.2, "Shelf E1", "use-by", 24, 0.4, 1, 0, 120, "Food bank", 0, [1.5, 130, 0]],
    ["s33", "Eggs (dozen)", "Dairy & eggs", "cartons", 1.5, "Cooler", "use-by", 20, 0.55, 1, 0, 24, "Grocery rescue", 11, [1.5, 70, 0]],
    ["s34", "Cheddar cheese (8 oz)", "Dairy & eggs", "packs", 0.5, "Cooler", "use-by", 20, 0.4, 1, 0, 40, "Grocery rescue", 14, [6, 180, 0]],
    ["s14", "Apples", "Fresh produce", "lbs", 1, "Cooler", "use-by", 0, 0.5, 2, 0, 16, "Grocery rescue", 0, null, "Grocery rescue pickup"],
    ["s35", "Potatoes", "Fresh produce", "lbs", 1, "Cooler", "", 0, 0.42, 4, 0, 30, "Grocery rescue", 62, null],
    ["s36", "Carrots, fresh", "Fresh produce", "lbs", 1, "Cooler", "use-by", 0, 0.34, 1, 0, 28, "Grocery rescue", 23, null],
    ["s37", "Frozen mixed vegetables", "Frozen", "bags", 0.75, "Freezer 1", "", 30, 0.4, 1, 0, 300, "Food bank", 33, [0, 45, 0]],
    ["s38", "Frozen chicken thighs (3 lb)", "Frozen", "packs", 3, "Freezer 1", "", 25, 0.36, 1, 0.1, 240, "Grocery rescue", 12, [4, 190, 0]],
    ["s39", "Granola bars", "Snacks", "boxes", 0.5, "Shelf E2", "", 40, 0.44, 1, 0, 200, "Food drive", 30, [1, 95, 6, true]],
    ["s40", "Crackers (1 lb)", "Snacks", "boxes", 1, "Shelf E2", "", 25, 0.24, 1, 0, 160, "Food drive", 22, [1, 230, 1]],
    ["s41", "Orange juice (64 oz)", "Beverages", "bottles", 4.2, "Shelf E1", "", 20, 0.24, 1, 0, 90, "Food bank", 14, [0, 10, 22, false, "total", "produce"]],
    ["s42", "Cooking oil (48 oz)", "Other", "bottles", 2.8, "Shelf E3", "", 20, 0.16, 1, 0, 500, "Purchased", 9, null],
    ["s15", "Toothpaste", "Hygiene & household", "tubes", 0.3, "Shelf F1", "", 30, 0.2, 1, 0, 0, "Food drive", 23, null],
    ["s43", "Bar soap", "Hygiene & household", "bars", 0.25, "Shelf F1", "", 40, 0.28, 1, 0, 0, "Food drive", 36, null],
    ["s44", "Toilet paper", "Hygiene & household", "rolls", 0.3, "Shelf F2", "", 60, 0.4, 2, 0, 0, "Purchased", 28, null],
  ];

  // Special deliveries that give the demo something to solve: [day, id, quantity, days from now until the date].
  const SPECIAL = [
    [-9, "s2", 96, 26], // far more corn than will go before it dates
    [-9, "s13", 40, 9], // milk that dates next week
    [-5, "s14", 80, 5], // a big apple pickup
    [-4, "s26", 22, 2],
    [-24, "s7", 62, -6], // pasta just past its best-by date
    [-30, "s5", 24, 12],
  ];
  const STOPPED = { s4: -20, s2: -10, s13: -16, s14: -8, s26: -8 }; // no ordinary deliveries after this day

  function spec(r) {
    const [id, name, category, unit, lbsPerUnit, location, dateType, par, chance, count, trend, life, source, aim, label, notes] = r;
    return { id, name, category, unit, lbsPerUnit, location, dateType: dateType || "best-by", par, chance, count, trend, life, source, aim, label, notes: notes || "" };
  }

  function normal(now, s) {
    const nutrition = s.label && { satFat: s.label[0], sodium: s.label[1], sugar: s.label[2], whole: s.label[3], sugarIs: s.label[4], kind: s.label[5] };
    return L.normalizeItem({ ...s, quantity: 0, nutrition }).item;
  }

  /** Returns { items, transactions, bags } built with the real ledger rules. */
  function sampleData(now) {
    now = now || new Date();
    const rand = rng(20270101);
    const specs = ROWS.map(spec);
    let items = specs.map((s) => normal(now, s));
    const transactions = [];
    const keep = (r) => {
      if (r.errors.length) return;
      items = r.items;
      transactions.push(...(r.transactions || [r.transaction]));
    };

    // Who comes and what they'd like, decided first so deliveries can be sized to match.
    const visits = [];
    for (let day = START; day <= 0; day++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
      if (d.getDay() !== 2 && d.getDay() !== 6) continue; // open Tuesdays and Saturdays
      const progress = (day - START) / -START;
      const late = d.getDate() > 21 ? 1.25 : 1; // busier once the month's money has run out
      const households = Math.round((8 + 3 * progress) * late + (rand() - 0.5) * 4);
      for (let h = 0; h < households; h++) {
        const size = rand() < 0.85 ? 1 + Math.floor(rand() * rand() * 8) : "";
        const wants = [];
        for (const s of specs) {
          const chance = s.chance * (1 + s.trend * (progress * 2 - 1));
          if (rand() < chance) wants.push([s.id, 1 + Math.floor(rand() * s.count)]);
        }
        visits.push({ day, size, wants });
      }
    }

    // Ordinary deliveries: enough to last until the next one, ending with `aim` on the shelf.
    const every = { "Food bank": 14, "Grocery rescue": 7, "Food drive": 28, "Individual donor": 28, Purchased: 28 };
    const deliveries = new Map();
    const deliver = (day, source, line) => {
      const key = `${day}|${source}`;
      if (!deliveries.has(key)) deliveries.set(key, { day, source, lines: [] });
      deliveries.get(key).lines.push(line);
    };
    const special = new Map();
    for (const [, id, q] of SPECIAL) special.set(id, (special.get(id) || 0) + q);
    specs.forEach((s, n) => {
      const gap = every[s.source];
      const stop = STOPPED[s.id] ?? 0;
      let stock = 0;
      const days = [];
      for (let day = START - 2 + (gap > 7 ? n % 3 : 0); day < 0; day += gap) if (day <= stop) days.push(day);
      days.forEach((day, i) => {
        const next = i + 1 < days.length ? days[i + 1] : 1;
        const last = i + 1 === days.length;
        const need = visits.filter((v) => v.day >= day && v.day < next).reduce((sum, v) => sum + (v.wants.find((w) => w[0] === s.id)?.[1] || 0), 0);
        const buffer = last ? s.aim : Math.round(need * 0.35) + 3;
        const q = Math.max(0, (last && STOPPED[s.id] ? Math.round(need * 0.8) : need) + buffer - stock);
        if (q) deliver(day, s.source, { itemId: s.id, quantity: q, expires: s.life ? offset(now, day + s.life + (n % 5) * 9) : "" });
        stock = Math.max(0, stock + q - need);
      });
    });
    for (const [day, id, quantity, until] of SPECIAL) deliver(day, id === "s14" || id === "s26" ? "Grocery rescue" : "Food bank", { itemId: id, quantity, expires: offset(now, until) });

    const byDay = [...deliveries.values()].sort((a, b) => a.day - b.day);
    let v = 0;
    let next = 0;
    for (let day = START - 2; day <= 0; day++) {
      for (; next < byDay.length && byDay[next].day === day; next++) {
        const d = byDay[next];
        keep(G.recordBatch(items, { type: "receive", source: d.source, date: offset(now, day), lines: d.lines }, now));
      }
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
      // Anything past a use-by date is cleared out at the start of the week.
      if (today.getDay() === 1) {
        for (const i of items) {
          for (const l of L.lotsOf(i)) {
            const gone = l.expires && l.expires < offset(now, day) && (i.dateType === "use-by" || i.unit === "loaves");
            if (gone && day < -1) keep(G.recordBatch(items, { type: "discard", reason: i.dateType === "use-by" ? "Past use-by date" : "Spoiled or damaged", date: offset(now, day), lines: [{ itemId: i.id, quantity: l.quantity, expires: l.expires }] }, now));
          }
        }
      }
      for (; v < visits.length && visits[v].day === day; v++) {
        const at = new Map(items.map((i) => [i.id, i]));
        const lines = [];
        for (const [itemId, want] of visits[v].wants) {
          const quantity = Math.min(want, L.usableQuantity(at.get(itemId), today));
          if (quantity > 0) lines.push({ itemId, quantity });
        }
        if (lines.length) keep(G.recordVisit(items, { lines, householdSize: visits[v].size, date: offset(now, day) }, now));
      }
    }
    // One thing that must not be handed out, so the safety check has something to show.
    keep(G.recordBatch(items, { type: "receive", source: "Individual donor", date: offset(now, -12), lines: [{ itemId: "s11", quantity: 4, expires: offset(now, -2) }] }, now));
    keep(G.recordMovement(items, { type: "discard", itemId: "s10", quantity: 3, reason: "Spoiled or damaged", date: offset(now, -16) }, now));
    items = items.map((i) => ({ ...i, countedAt: offset(now, /^Shelf [A-C]/.test(i.location) ? -12 : /^Shelf/.test(i.location) ? -52 : -33) }));
    const bags = [
      { id: "sb1", name: "Standard bag", lines: [["s1", 2], ["s16", 1], ["s19", 1], ["s5", 1], ["s29", 1], ["s6", 1], ["s7", 1]] },
      { id: "sb2", name: "Small bag", lines: [["s1", 1], ["s19", 1], ["s5", 1], ["s31", 1]] },
    ].map((b) => ({ ...b, lines: b.lines.map(([itemId, quantity]) => ({ itemId, quantity })) }));
    return { items, transactions, bags };
  }
  /** The items alone, without working through the history. */
  sampleData.items = (now) => ROWS.map((r) => normal(now, spec(r)));
  return sampleData;
});
