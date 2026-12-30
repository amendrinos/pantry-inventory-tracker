/*
 * Pantry Inventory Tracker: what to do next.
 *
 * Puts the stock, the package dates and the forecast together to answer the
 * questions a coordinator has every week: what will run out, what will go past
 * its date before anyone takes it, how much to ask for, and what to put in the
 * bags. Every answer carries the numbers it came from.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"), require("./forecast.js"), require("./nutrition.js"));
  else root.PantryPlan = factory(root.PantryLogic, root.PantryForecast, root.PantryNutrition);
})(typeof self !== "undefined" ? self : this, function (L, F, N) {
  "use strict";

  const LBS_PER_MEAL = 1.2; // Feeding America's conversion
  const HORIZON_WEEKS = 8; // how far ahead dates are checked against use
  const OLD_COUNT_DAYS = 45;
  const FOOD_ONLY = (i) => i.category !== "Hygiene & household";

  const addDays = (today, n) => L.formatDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
  const meals = (lbs) => Math.round(lbs / LBS_PER_MEAL);

  /** How many days each item usually keeps after it arrives: the middle value of its deliveries. */
  function shelfLives(transactions) {
    const seen = new Map();
    for (const t of transactions) {
      if (t.type !== "receive" || !t.lots) continue;
      const came = L.parseDate(t.date);
      for (const l of t.lots) {
        const days = came && l.expires ? L.daysUntil(l.expires, came) : null;
        if (days === null || days < 0) continue;
        if (!seen.has(t.itemId)) seen.set(t.itemId, []);
        seen.get(t.itemId).push(days);
      }
    }
    return new Map([...seen].map(([id, d]) => [id, d.sort((a, b) => a - b)[Math.floor(d.length / 2)]]));
  }

  // ---------- one item ----------

  /**
   * Use stock in date order at the expected rate and see what is left of each
   * package date when it arrives. Returns [{ expires, days, quantity, left }].
   * Stock already past a best-by date is assumed to go out first.
   */
  function simulateDates(item, perWeek, today) {
    const perDay = perWeek / 7;
    const out = [];
    let day = 0; // how many days of hand-outs are already spoken for
    for (const lot of L.lotsOf(item)) {
      if (!L.canHandOut(item, lot, today)) continue;
      const days = lot.expires ? L.daysUntil(lot.expires, today) : null;
      let used = lot.quantity;
      if (days !== null && days >= 0) used = Math.min(lot.quantity, Math.max(0, days + 1 - day) * perDay);
      if (perDay > 0) day += used / perDay;
      out.push({ expires: lot.expires, days, quantity: lot.quantity, left: L.round2(lot.quantity - used) });
    }
    return out;
  }

  /** Everything the plan knows about one item. */
  function planItem(item, index, today, wanted, keeps) {
    // No point asking for a month of bread. Fresh food is planned a delivery at a time.
    const weeks = keeps == null ? wanted : Math.min(wanted, Math.max(1, Math.floor(keeps / 7)));
    const f = F.forecast(F.weeklyDemand(item, index));
    const usable = L.usableQuantity(item, today);
    const lots = simulateDates(item, f.perWeek, today);
    // Something nobody has taken yet isn't "going to waste" until there has been time to take it.
    const known = f.perWeek > 0 || f.weeks >= 3;
    const risk = lots.filter((l) => known && l.days !== null && l.days >= 0 && l.days <= HORIZON_WEEKS * 7 && l.left >= 1);
    const atRisk = L.round2(risk.reduce((n, l) => n + l.left, 0));
    const lasts = (rate) => (rate > 0 ? (usable / rate) * 7 : Infinity);

    let order = 0;
    let basis = "";
    if (f.weeks >= 3 && f.perWeek > 0) {
      const lost = risk.filter((l) => l.days <= weeks * 7).reduce((n, l) => n + l.left, 0);
      const want = f.perWeek * weeks + F.margin(f, weeks);
      order = Math.max(0, Math.ceil(want - (usable - lost)));
      basis = "use";
    } else if (item.par) {
      order = Math.max(0, Math.ceil(item.par - usable));
      basis = "target";
    }
    const target = f.weeks >= 4 && f.perWeek > 0 ? Math.ceil(f.perWeek * weeks + F.margin(f, weeks)) : 0;
    const days = lasts(f.perWeek);
    return {
      item,
      forecast: f,
      usable,
      lots,
      risk,
      atRisk,
      atRiskLbs: L.round2(atRisk * item.lbsPerUnit),
      days,
      daysLow: lasts(f.perWeek + F.margin(f, 2) / 2), // if use runs high
      runsOut: Number.isFinite(days) && days < 730 ? addDays(today, Math.floor(days)) : "",
      order,
      orderLbs: L.round2(order * item.lbsPerUnit),
      basis,
      target,
      covers: weeks,
      keeps: weeks < wanted ? keeps : null, // set when shelf life is what limits the amount
    };
  }

  // ---------- the whole pantry ----------

  /** `weeks` is how many weeks of food the pantry wants to have on hand. */
  function build(data, today, options) {
    const weeks = options?.weeks || data.settings.coverWeeks || 4;
    const index = F.indexHistory(data.transactions, today);
    const items = data.items.filter((i) => !i.uncounted);
    const lives = shelfLives(data.transactions);
    const rows = items.map((i) => planItem(i, index, today, weeks, lives.get(i.id)));
    const visits = F.forecast(F.weeklyVisits(index));

    const stockLbs = rows.reduce((n, r) => n + (FOOD_ONLY(r.item) ? r.usable * r.item.lbsPerUnit : 0), 0);
    const useLbs = rows.reduce((n, r) => n + (FOOD_ONLY(r.item) ? r.forecast.perWeek * r.item.lbsPerUnit : 0), 0);
    const atRisk = rows.reduce((n, r) => n + r.atRisk, 0);
    const atRiskLbs = rows.reduce((n, r) => n + r.atRiskLbs, 0);

    // Units expected to be left when their date comes, by week from today.
    const outlook = Array.from({ length: HORIZON_WEEKS }, (_, w) => ({ week: w, from: addDays(today, w * 7), to: addDays(today, w * 7 + 6), units: 0, lbs: 0, items: [] }));
    for (const r of rows) {
      for (const l of r.risk) {
        const slot = outlook[Math.min(HORIZON_WEEKS - 1, Math.floor(l.days / 7))];
        slot.units = L.round2(slot.units + l.left);
        slot.lbs = L.round2(slot.lbs + l.left * r.item.lbsPerUnit);
        slot.items.push({ name: r.item.name, unit: r.item.unit, left: l.left });
      }
    }
    for (const s of outlook) s.items.sort((a, b) => b.left - a.left);

    return {
      weeks,
      rows,
      visits,
      learning: visits.weeks < 3 && rows.every((r) => r.forecast.weeks < 3),
      accuracy: F.accuracy(rows.map((r) => r.forecast)),
      stock: { lbs: L.round2(stockLbs), meals: meals(stockLbs), days: useLbs > 0 ? Math.round((stockLbs / useLbs) * 7) : null, lbsPerWeek: L.round2(useLbs) },
      atRisk: { units: L.round2(atRisk), lbs: L.round2(atRiskLbs), meals: meals(atRiskLbs) },
      outlook,
      order: rows.filter((r) => r.order >= 1).sort((a, b) => a.days - b.days || b.order - a.order),
    };
  }

  /** Food in, out and thrown out for each of the last `weeks` weeks, oldest first. */
  function flow(transactions, today, weeks) {
    const out = Array.from({ length: weeks }, (_, i) => ({ from: addDays(today, -(weeks - i) * 7 + 1), to: addDays(today, -(weeks - 1 - i) * 7), in: { lbs: 0, units: 0 }, out: { lbs: 0, units: 0 }, toss: { lbs: 0, units: 0 }, visits: new Set() }));
    const kind = { receive: "in", distribute: "out", discard: "toss" };
    const first = out[0].from;
    const slots = new Map();
    for (const t of transactions) {
      if (!kind[t.type] || t.date < first) continue;
      if (!slots.has(t.date)) slots.set(t.date, Math.min(weeks - 1, weeks - 1 - Math.floor(Math.max(0, -L.daysUntil(t.date, today)) / 7)));
      const w = out[slots.get(t.date)];
      w[kind[t.type]].lbs += t.lbs;
      w[kind[t.type]].units += Math.abs(t.delta);
      if (t.type === "distribute" && t.visitId) w.visits.add(t.visitId);
    }
    for (const w of out) for (const k of ["in", "out", "toss"]) for (const m of ["lbs", "units"]) w[k][m] = L.round2(w[k][m]);
    return out.map((w) => ({ ...w, visits: w.visits.size }));
  }

  // ---------- what to do, most useful first ----------

  /**
   * [{ kind, score, item, lot, ... }], where kind is:
   *   "hold"    on hold, so someone has to decide what happens to it
   *   "remove"  past a use-by date, so it must come off the shelf
   *   "check"   past a best-by date: look at it, then hand it out or bin it
   *   "push"    more than will be used by its date
   *   "ask"     will run out within two weeks
   *   "use"     close to its date, though it should go in time
   *   "low"     out or under its target, when it moves too slowly or is too new to say more
   *   "count"   moves fast and hasn't been counted for a while
   */
  function actions(plan, today, settings) {
    const out = [];
    const low = { ...L.DEFAULT_SETTINGS, ...settings }.lowStockRatio;
    const isLow = (r) => (r.item.par ? r.usable <= 0 || r.usable < r.item.par * low : r.usable <= 0 && (r.forecast.weeks < 3 || r.forecast.perWeek > 0));
    for (const r of plan.rows) {
      const { item } = r;
      const next = r.risk[0];
      for (const lot of L.lotsOf(item)) {
        const status = L.lotStatus(item, lot, today, settings);
        const days = L.daysUntil(lot.expires, today);
        if (status === "hold") out.push({ kind: "hold", score: 2000 + (item.lbsPerUnit || 1), row: r, item, lot, days, hold: L.holdOf(item, lot.expires) });
        else if (status === "expired") out.push({ kind: "remove", score: 1000 - days, row: r, item, lot, days });
        else if (status === "past-best-by") out.push({ kind: "check", score: 500 - days, row: r, item, lot, days });
        else if (status === "soon" && !(next && next.expires === lot.expires)) out.push({ kind: "use", score: (r.forecast.weeks ? 200 : 400) - days * 5, row: r, item, lot, days });
      }
      if (next) {
        // The next date only. Later ones may be solved by moving this one.
        const weeksLeft = Math.max(1, (next.days + 1) / 7);
        out.push({ kind: "push", score: 420 - next.days * 4 + Math.min(80, next.left * (item.lbsPerUnit || 0.5)), row: r, item, lot: next, days: next.days, extra: next.left, perWeek: Math.ceil(next.left / weeksLeft) });
      }
      if (r.forecast.weeks >= 3 && r.forecast.perWeek >= 1 && r.days <= 14) out.push({ kind: "ask", score: 450 - r.days * 12, row: r, item, days: Math.floor(r.days) });
      else if ((r.forecast.weeks < 3 || r.forecast.perWeek < 1) && isLow(r)) out.push({ kind: "low", score: r.usable <= 0 ? 340 : 300 - (100 * r.usable) / item.par, row: r, item, days: null });
      const age = item.countedAt ? -L.daysUntil(item.countedAt, today) : null;
      if (r.forecast.perWeek >= 5 && r.usable > 0 && (age === null || age > OLD_COUNT_DAYS)) out.push({ kind: "count", score: 60 + Math.min(60, r.forecast.perWeek), row: r, item, days: age });
    }
    return out.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  }

  /**
   * What to ask donors for, in the shape logic.js uses for its letters: only what
   * is running short, not every top-up. Grouped by category, most urgent first.
   */
  function needs(plan, settings) {
    const low = { ...L.DEFAULT_SETTINGS, ...settings }.lowStockRatio;
    const groups = new Map();
    for (const r of plan.order) {
      const urgent = r.basis === "use" ? r.days <= 10 : r.usable < r.item.par * low;
      if (r.basis === "use" && r.days > 21) continue;
      const g = groups.get(r.item.category) || { category: r.item.category, items: [], shortTotal: 0, priority: "medium" };
      g.items.push({ name: r.item.name, unit: r.item.unit, have: r.usable, par: L.round2(r.usable + r.order), short: r.order, days: r.basis === "use" ? Math.floor(r.days) : null });
      g.shortTotal += r.order;
      if (urgent) g.priority = "high";
      groups.set(r.item.category, g);
    }
    return [...groups.values()].sort((a, b) => (a.priority === "high" ? 0 : 1) - (b.priority === "high" ? 0 : 1) || b.shortTotal - a.shortTotal);
  }

  /** Targets that don't match how fast the item really goes. */
  function oddTargets(plan) {
    return plan.rows
      .filter((r) => r.target && r.item.par && (r.item.par > r.target * 1.75 || r.item.par < r.target * 0.6))
      .map((r) => ({ item: r.item, par: r.item.par, target: r.target, perWeek: r.forecast.perWeek }))
      .sort((a, b) => Math.abs(Math.log(b.par / b.target)) - Math.abs(Math.log(a.par / a.target)));
  }

  // ---------- what to put in the bags ----------

  // About half fruit and vegetables, a quarter grains, a quarter protein, and dairy, as on USDA's MyPlate.
  const GROUPS = [
    { id: "produce", label: "Fruit and vegetables", per: 4, categories: ["Fresh produce", "Canned vegetables", "Canned fruit"] },
    { id: "protein", label: "Protein", per: 3, categories: ["Canned protein", "Beans & legumes"] },
    { id: "grains", label: "Grains", per: 2, categories: ["Grains & pasta", "Cereal & breakfast"] },
    { id: "dairy", label: "Dairy", per: 1, categories: ["Dairy & eggs"] },
    { id: "meals", label: "Ready meals", per: 1, categories: ["Soups & meals", "Frozen"] },
  ];
  const DEFAULT_MIX = Object.fromEntries(GROUPS.map((g) => [g.id, g.per]));
  const MAX_SAME = 2; // of one item in a bag
  const FINE_VERSIONS = 8; // after this many, bags only change when something runs out

  /** How many households usually come on a day the pantry is open, from the last 8 weeks. */
  function perOpenDay(transactions, today) {
    const from = addDays(today, -55);
    const days = new Set();
    const visits = new Set();
    for (const t of transactions) {
      if (t.type !== "distribute" || !t.visitId || t.date < from) continue;
      days.add(t.date);
      visits.add(t.visitId);
    }
    return days.size ? Math.max(1, Math.round(visits.size / days.size)) : 10;
  }

  /** How much this item should go in a bag right now. Higher goes first. */
  function pull(c, households) {
    let s = 0;
    if (c.risk > 0) s += 60 - Math.min(40, c.riskDays) + 10; // food that would otherwise be wasted
    const rank = c.rank?.rank;
    s += rank === "often" ? 24 : rank === "sometimes" ? 12 : rank === "rarely" ? 0 : 8;
    // Prefer what there is plenty of, so scarce food isn't gone in a week.
    s += Math.min(20, (c.left / Math.max(1, households)) * 4);
    return s;
  }

  /**
   * Fill bags for `households` from what can be handed out. When something runs
   * short partway, the bags after that get the next best thing, so the answer is
   * a few versions: [{ from, to, count, lines, short }]. Greedy, not optimal.
   */
  function buildBags(plan, options) {
    const households = Math.max(1, Math.min(500, Math.round(options?.households || 1)));
    const mix = { ...DEFAULT_MIX, ...options?.mix };
    const stock = new Map();
    for (const r of plan.rows) {
      const group = GROUPS.find((g) => g.categories.includes(r.item.category));
      const whole = Math.floor(r.usable);
      if (!group || whole < 1) continue;
      stock.set(r.item.id, { item: r.item, group: group.id, left: whole, risk: Math.floor(r.atRisk), riskDays: r.risk[0]?.days ?? 99, rank: N.rank(r.item) });
    }
    const start = new Map([...stock].map(([id, c]) => [id, c.risk]));
    const versions = [];
    let done = 0;
    while (done < households) { // each turn fills at least one bag
      const lines = new Map();
      const short = {};
      for (const g of GROUPS) {
        const options = [...stock.values()].filter((c) => c.group === g.id).map((c) => ({ c, score: pull(c, households - done) }));
        options.sort((a, b) => b.score - a.score || a.c.item.name.localeCompare(b.c.item.name));
        let need = Math.max(0, Math.min(12, Math.round(mix[g.id] || 0)));
        // One of each first, for variety, then a second of the best ones.
        for (let round = 1; round <= MAX_SAME && need > 0; round++) {
          for (const { c } of options) {
            if (!need) break;
            const has = lines.get(c.item.id) || 0;
            if (has < round && c.left > has) {
              lines.set(c.item.id, has + 1);
              need -= 1;
            }
          }
        }
        if (need) short[g.id] = need;
      }
      if (!lines.size) break;
      // The same bag again until something in it runs out, or stops being at risk.
      let count = households - done;
      for (const [id, q] of lines) {
        const c = stock.get(id);
        count = Math.min(count, Math.floor(c.left / q));
        if (c.risk > 0 && versions.length < FINE_VERSIONS) count = Math.min(count, Math.max(1, Math.ceil(c.risk / q)));
      }
      for (const [id, q] of lines) {
        const c = stock.get(id);
        c.left -= q * count;
        c.risk = Math.max(0, c.risk - q * count);
      }
      const same = versions[versions.length - 1];
      const key = JSON.stringify([...lines]);
      if (same && same.key === key) {
        same.count += count;
        same.to += count;
      } else {
        versions.push({ key, from: done + 1, to: done + count, count, short, lines: [...lines].map(([id, quantity]) => ({ item: stock.get(id).item, quantity })) });
      }
      done += count;
    }

    let atRisk = 0;
    let saved = 0;
    let units = 0;
    let lbs = 0;
    const ranks = { often: 0, sometimes: 0, rarely: 0, none: 0 };
    for (const [id, risk] of start) {
      atRisk += risk;
      saved += risk - stock.get(id).risk;
    }
    for (const v of versions) {
      for (const l of v.lines) {
        units += l.quantity * v.count;
        lbs += l.quantity * v.count * l.item.lbsPerUnit;
        ranks[N.rank(l.item)?.rank || "none"] += l.quantity * v.count;
      }
    }
    return { households, filled: done, versions: versions.map(({ from, to, count, lines, short }) => ({ from, to, count, lines, short })), atRisk, saved, units, lbs: L.round2(lbs), lbsEach: done ? L.round2(lbs / done) : 0, ranks };
  }

  return { LBS_PER_MEAL, HORIZON_WEEKS, GROUPS, DEFAULT_MIX, build, actions, flow, needs, oddTargets, perOpenDay, buildBags, simulateDates, shelfLives, meals };
});
