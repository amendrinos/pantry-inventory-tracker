/*
 * How good are the forecasts? Run with: npm run measure
 *
 * Makes up demand where the true rate is known, forecasts four weeks from
 * thirteen, and compares. All of it is simulated. No pantry's data is used, so
 * this shows how the method behaves, not how it will do in a real pantry.
 */
"use strict";
const F = require("../forecast.js");
const P = require("../plan.js");
const S = require("../storage.js");
const sampleData = require("../sample-data.js");

/** The same "random" numbers every run, so the results can be checked. */
function random(seed) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}
function poisson(mean, next) {
  const stop = Math.exp(-mean);
  let n = 0;
  for (let p = next(); p > stop; p *= next()) n++;
  return n;
}
const pct = (v) => `${(v * 100).toFixed(1)}%`;

const HISTORY = 13;
const AHEAD = 4;
const RUNS = 4000;
const cases = [
  { name: "Steady, 2 to 27 a week", rate: (r) => 2 + r * 25, change: () => 1 },
  { name: "Now and then, 0.3 to 2 a week", rate: (r) => 0.3 + r * 1.7, change: () => 1 },
  { name: "Jumped 60% six weeks ago", rate: (r) => 3 + r * 12, change: (w) => (w < 7 ? 1 : 1.6) },
  { name: "Climbing 6% every week", rate: (r) => 4 + r * 12, change: (w) => 1.06 ** w },
];

const rows = cases.map(({ name, rate, change }) => {
  const next = random(7);
  let inside = 0;
  let off = 0;
  let naive = 0;
  let total = 0;
  for (let i = 0; i < RUNS; i++) {
    const m = rate(next());
    const past = Array.from({ length: HISTORY }, (_, w) => poisson(m * change(w), next));
    let real = 0;
    for (let w = HISTORY; w < HISTORY + AHEAD; w++) real += poisson(m * change(w), next);
    const f = F.total(F.forecast(past), AHEAD);
    if (real >= f.low && real <= f.high) inside++;
    off += Math.abs(real - f.mid);
    naive += Math.abs(real - past[HISTORY - 1] * AHEAD);
    total += real;
  }
  return { "Made-up demand": name, "Real total fell in the range": pct(inside / RUNS), "Forecast off by": pct(off / total), "Repeating last week off by": pct(naive / total) };
});
console.log(`Four-week totals from ${HISTORY} weeks of history, ${RUNS} runs each. The range aims for 80%.`);
console.table(rows);

const checks = Array.from({ length: 28 }, (_, i) => {
  const today = new Date(2026, 11, 1 + i * 9, 10);
  return P.build({ ...sampleData(today), settings: S.normalizeSettings({}) }, today).accuracy;
});
const avg = (k) => checks.reduce((n, c) => n + c[k], 0) / checks.length;
console.log(`Sample pantry, week by week, item by item, on ${checks.length} different dates: off by ${pct(avg("off"))}, against ${pct(avg("naive"))} for repeating last week.`);
