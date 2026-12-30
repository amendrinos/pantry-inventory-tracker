/*
 * Pantry Inventory Tracker: how fast food goes out, and how sure we are.
 *
 * Turns the hand-out history into a weekly demand estimate for each item. It
 * runs on the device, needs no service, and is written so a person can check
 * it. DECISIONS.md D18 gives the reasoning and the sources.
 *
 *   1. The history is cut into whole weeks counted back from today.
 *   2. An empty shelf hides demand. Weeks when an item was out are left out,
 *      and weeks when it was out on some open days are scaled up.
 *   3. Four simple methods forecast each past week using only the weeks before
 *      it. The one that has been closest is used for the weeks ahead.
 *   4. The errors from that replay give the range around the forecast. They
 *      are honest: each week's method was picked before that week was seen.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"));
  else root.PantryForecast = factory(root.PantryLogic);
})(typeof self !== "undefined" ? self : this, function (L) {
  "use strict";

  const MAX_WEEKS = 26;
  const MIN_TRAIN = 3; // weeks needed before a method may forecast
  // 80% of a normal distribution lies within this many standard deviations. The spread itself is judged from
  // only a few weeks, so the number is widened as Student's t is (the first term of its usual expansion).
  const Z80 = 1.2816;
  const reach = (weeks) => Z80 + (Z80 ** 3 + Z80) / (4 * Math.max(3, weeks));

  // ---------- history ----------

  /** The history sorted once by item and by day, so a whole inventory can be forecast quickly. */
  function indexHistory(transactions, today) {
    const agoOf = new Map();
    const ago = (date) => {
      if (!agoOf.has(date)) agoOf.set(date, -L.daysUntil(date, today));
      return agoOf.get(date);
    };
    const byItem = new Map();
    const openDays = new Set(); // days when anything was handed out
    const visitDay = new Map();
    const holds = new Map(); // item id -> [{ expires, from, to }] in days ago, for holds that have ended
    const since = new Map();
    let first = -1;
    for (const t of transactions) {
      const d = Math.max(0, ago(t.date));
      if (!Number.isFinite(d)) continue;
      if (t.type === "hold" || t.type === "release") {
        const [{ expires }] = t.lots;
        const key = `${t.itemId}|${expires}`;
        if (t.type === "hold") since.set(key, d);
        else if (since.has(key)) holds.set(t.itemId, [...(holds.get(t.itemId) || []), { expires, from: since.get(key), to: d }]);
        continue;
      }
      if (d > first) first = d;
      if (!byItem.has(t.itemId)) byItem.set(t.itemId, []);
      byItem.get(t.itemId).push({ ago: d, type: t.type, delta: t.delta, lots: t.lots || [] });
      if (t.type === "distribute") {
        openDays.add(d);
        if (t.visitId) visitDay.set(t.visitId, d);
      }
    }
    const open = Array.from({ length: MAX_WEEKS }, () => []);
    for (const d of openDays) if (d < MAX_WEEKS * 7) open[Math.floor(d / 7)].push(d);
    return { byItem, open, visitDay, holds, first, ago, handsOut: openDays.size > 0 };
  }

  /** Whole weeks available when the first record is `first` days old. */
  const wholeWeeks = (first) => Math.min(MAX_WEEKS, Math.floor((first + 1) / 7));

  /**
   * Weekly demand for one item, oldest week first. null means the item was off
   * the shelf that whole week, so nobody can say how many would have gone.
   */
  function weeklyDemand(item, index) {
    const events = index.byItem.get(item.id) || [];
    // Without a single hand-out on record, zeros would only mean nobody logs them.
    if (!events.length || !index.handsOut) return [];
    const first = events.reduce((m, e) => Math.max(m, e.ago), 0);
    const weeks = wholeWeeks(first);
    const days = weeks * 7;
    const net = new Array(days).fill(0);
    const came = new Array(days).fill(false);
    const out = new Array(days).fill(0);
    // Food that is on hold or past a use-by date can't be handed out, so on those days it doesn't count as there.
    const strict = item.dateType === "use-by";
    const held = [...(item.holds || []).map((h) => ({ expires: h.expires, from: h.since ? index.ago(h.since) : 0, to: -1 })), ...(index.holds.get(item.id) || [])];
    const byDate = strict || held.length > 0;
    const blocked = (expires, d) => (strict && expires && index.ago(expires) > d) || held.some((h) => h.expires === expires && d <= h.from && d > h.to);
    const dated = new Map(byDate ? L.lotsOf(item).map((l) => [l.expires, l.quantity]) : []);
    const moves = Array.from({ length: byDate ? days : 0 }, () => []);
    for (const e of events) {
      if (e.ago >= days) continue;
      net[e.ago] += e.delta;
      if (e.delta > 0) came[e.ago] = true;
      if (e.type === "distribute") out[e.ago] -= e.delta;
      if (byDate) moves[e.ago].push(...e.lots);
    }
    // Walk back from what is on the shelf now to know which days it was there.
    const there = new Array(days);
    let stock = item.quantity;
    for (let d = 0; d < days; d++) {
      const start = stock - net[d];
      let past = 0;
      for (const m of moves[d] || []) dated.set(m.expires, (dated.get(m.expires) || 0) - m.delta);
      for (const [expires, q] of dated) if (blocked(expires, d)) past += Math.max(0, q);
      there[d] = start - past > 0.001 || came[d] || out[d] > 0;
      stock = start;
    }
    const series = [];
    for (let w = weeks - 1; w >= 0; w--) {
      let units = 0;
      for (let d = w * 7; d < w * 7 + 7; d++) units += out[d];
      const open = index.open[w];
      const inStock = open.filter((d) => there[d]).length;
      series.push(!open.length ? 0 : !inStock ? null : L.round2((units * open.length) / inStock));
    }
    return series;
  }

  /** Household visits per week, oldest first. */
  function weeklyVisits(index) {
    const weeks = index.handsOut ? wholeWeeks(index.first) : 0;
    const series = new Array(Math.max(0, weeks)).fill(0);
    for (const d of index.visitDay.values()) if (d < weeks * 7) series[weeks - 1 - Math.floor(d / 7)] += 1;
    return series;
  }

  // ---------- methods ----------
  const mean = (a) => (a.length ? a.reduce((n, x) => n + x, 0) / a.length : 0);

  function smooth(y, alpha) {
    let level = mean(y.slice(0, MIN_TRAIN));
    for (const v of y.slice(MIN_TRAIN)) level += alpha * (v - level);
    return level;
  }

  /**
   * Teunter, Syntetos and Babai's method for things that are only taken now and
   * then: how often, and how many when it happens, are tracked separately.
   */
  function occasional(y, alpha, beta) {
    const start = y.slice(0, MIN_TRAIN);
    const some = start.filter((v) => v > 0);
    let chance = some.length / start.length;
    let size = mean(some) || mean(y.filter((v) => v > 0));
    for (const v of y.slice(MIN_TRAIN)) {
      chance += beta * ((v > 0 ? 1 : 0) - chance);
      if (v > 0) size += alpha * (v - size);
    }
    return chance * size;
  }

  // `c` is how much of the error comes from not knowing the true level (variance of
  // the level over variance of a week). It matters when adding up several weeks.
  const METHODS = [
    { id: "avg8", label: "the average of the last 8 weeks", c: 1 / 8, run: (y) => mean(y.slice(-8)) },
    { id: "avg4", label: "the average of the last 4 weeks", c: 1 / 4, run: (y) => mean(y.slice(-4)) },
    { id: "smooth", label: "an average that leans on recent weeks", c: 0.3 / 1.7, run: (y) => smooth(y, 0.3) },
    { id: "occasional", label: "a method for items taken now and then", c: 0.2 / 1.8, run: (y) => occasional(y, 0.2, 0.2) },
  ];

  /**
   * Forecast one weekly series.
   * { weeks, perWeek, sd, c, method, tested, confidence, errors: [{ actual, forecast, naive }] }
   */
  function forecast(series) {
    const y = series.filter((v) => v !== null);
    const n = y.length;
    const none = { weeks: n, perWeek: 0, sd: 0, c: 1, method: "", tested: 0, confidence: "none", errors: [], series };
    if (!n) return none;
    if (n <= MIN_TRAIN) {
      const m = mean(y);
      // Too little to test. A count that varies like random arrivals has a spread of about its square root.
      return { ...none, perWeek: m, sd: Math.max(Math.sqrt(m), Math.sqrt(mean(y.map((v) => (v - m) ** 2)))), c: 1 / n, method: "a plain average", confidence: "early" };
    }
    const missed = METHODS.map(() => 0);
    const errors = [];
    for (let t = MIN_TRAIN; t < n; t++) {
      const past = y.slice(0, t);
      const guesses = METHODS.map((m) => m.run(past));
      const pick = missed.indexOf(Math.min(...missed)); // chosen before looking at week t
      errors.push({ actual: y[t], forecast: guesses[pick], naive: past[t - 1] });
      guesses.forEach((g, i) => (missed[i] += Math.abs(y[t] - g)));
    }
    const best = missed.indexOf(Math.min(...missed));
    const perWeek = Math.max(0, METHODS[best].run(y));
    const rmse = Math.sqrt(mean(errors.map((e) => (e.actual - e.forecast) ** 2)));
    return {
      weeks: n,
      perWeek,
      // A short, lucky stretch must not look like certainty.
      sd: Math.max(rmse, Math.sqrt(perWeek) * (errors.length < 6 ? 1 : 0.5)),
      c: METHODS[best].c,
      method: METHODS[best].label,
      tested: errors.length,
      confidence: n >= 8 ? "good" : "fair",
      errors,
      series,
    };
  }

  /** Standard deviation of the total over `weeks` weeks. */
  function spread(f, weeks) {
    const week = (f.sd * f.sd) / (1 + f.c); // from one week to the next
    const level = week * f.c; // from not knowing the true level, which adds up in step
    return Math.sqrt(week * weeks + level * weeks * weeks);
  }

  /** How far the real total could be from the forecast, about 8 times out of 10. */
  const margin = (f, weeks) => reach(f.tested) * spread(f, weeks);

  /** Expected total over some weeks, with the range it should fall in 8 times out of 10. */
  function total(f, weeks) {
    const mid = f.perWeek * weeks;
    const half = margin(f, weeks);
    return { mid, low: Math.max(0, mid - half), high: mid + half };
  }

  /**
   * How far off the weekly forecasts were over the last `weeks` tested weeks, as a
   * share of what really went out, next to simply repeating the week before.
   */
  function accuracy(forecasts, weeks) {
    let actual = 0;
    let off = 0;
    let naive = 0;
    let items = 0;
    for (const f of forecasts) {
      const recent = f.errors.slice(-(weeks || 8));
      if (!recent.length) continue;
      items += 1;
      for (const e of recent) {
        actual += e.actual;
        off += Math.abs(e.actual - e.forecast);
        naive += Math.abs(e.actual - e.naive);
      }
    }
    return actual > 0 ? { items, off: off / actual, naive: naive / actual } : null;
  }

  return { MAX_WEEKS, METHODS, indexHistory, weeklyDemand, weeklyVisits, forecast, margin, total, accuracy };
});
