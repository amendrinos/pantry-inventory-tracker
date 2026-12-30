/*
 * Pantry Inventory Tracker: the Reports screen. What a coordinator tells a
 * board or a funder, in sentences first, with the numbers behind them.
 */
(function (root) {
  "use strict";
  const L = root.PantryLogic;
  const G = root.PantryLedger;
  const P = root.PantryPlan;
  const N = root.PantryNutrition;
  const C = root.PantryCharts;
  const H = root.PantryHomeScreen;
  const { $, el, fill, fmtNum, plural, amount, fmtDate, download } = root.PantryUI;

  const pct = (v) => (v > 0 && v < 0.01 ? "Under 1%" : `${Math.round(v * 100)}%`);
  const DAY = 86400000;
  const FROM = { "Food bank": "the food bank", "Grocery rescue": "grocery rescue", "Food drive": "food drives", "Individual donor": "individual donors", Purchased: "your own purchases" };

  function create(ctx) {
    const form = $("#report-form");
    let metric = "lbs";

    function presetRange(preset) {
      const d = ctx.now();
      const y = d.getFullYear();
      const m = d.getMonth();
      const f = L.formatDate;
      const back = (n) => ({ from: f(new Date(y, m, d.getDate() - n + 1)), to: f(d) });
      switch (preset) {
        case "last-30":
          return back(30);
        case "last-90":
          return back(90);
        case "this-month":
          return { from: f(new Date(y, m, 1)), to: f(d) };
        case "last-month":
          return { from: f(new Date(y, m - 1, 1)), to: f(new Date(y, m, 0)) };
        case "this-year":
          return { from: f(new Date(y, 0, 1)), to: f(d) };
        default:
          return { from: "", to: "" };
      }
    }
    form.addEventListener("change", (e) => {
      if (e.target.name === "preset") {
        if (e.target.value !== "custom") {
          const r = presetRange(e.target.value);
          form.elements.from.value = r.from;
          form.elements.to.value = r.to;
        }
      } else form.elements.preset.value = "custom";
      render();
    });
    form.addEventListener("submit", (e) => e.preventDefault());

    function range() {
      const from = form.elements.from.value;
      const to = form.elements.to.value;
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }

    /** The same number of days just before, if the records go back that far. */
    function before(r, transactions) {
      if (!r.from || !r.to) return null;
      const from = L.parseDate(r.from);
      const days = Math.round((L.parseDate(r.to) - from) / DAY) + 1;
      const prev = { from: L.formatDate(new Date(from.getFullYear(), from.getMonth(), from.getDate() - days)), to: L.formatDate(new Date(from.getFullYear(), from.getMonth(), from.getDate() - 1)) };
      const first = transactions.reduce((m, t) => (t.date < m ? t.date : m), "9999");
      return first <= prev.from ? { ...G.buildActivityReport(transactions, prev), days } : null;
    }

    function weeksIn(weekly, r) {
      if (!weekly.length) return [];
      const start = G.weekStart(r.from || weekly[0].week);
      const end = G.weekStart(r.to || ctx.todayStr());
      const map = new Map(weekly.map((w) => [w.week, w]));
      const out = [];
      const d = L.parseDate(start);
      for (let guard = 0; guard < 600 && L.formatDate(d) <= end; guard++) {
        const k = L.formatDate(d);
        out.push(map.get(k) || { week: k, quantity: 0, lbs: 0, visits: 0 });
        d.setDate(d.getDate() + 7);
      }
      return out;
    }

    function tableRows(tbody, rows, cols, emptyText) {
      tbody.replaceChildren(
        ...(rows.length ? rows.map((r) => el("tr", null, ...cols.map((c) => el("td", { text: c(r) })))) : [el("tr", null, el("td", { colspan: String(cols.length), class: "hint", text: emptyText }))])
      );
    }

    /** What the numbers say, only where they say something. */
    function takeaways(r, prev, ranks) {
      const out = [];
      const useLbs = r.distributed.lbs > 0;
      const val = (x) => (useLbs ? x.lbs : x.quantity);
      const change = (a, b) => (b > 0 ? (a - b) / b : null);
      if (prev && r.distributed.visits) {
        const c = change(r.distributed.visits, prev.distributed.visits);
        if (c !== null) out.push(Math.abs(c) < 0.03 ? `About as many visits as in the ${prev.days} days before.` : `${pct(Math.abs(c))} ${c > 0 ? "more" : "fewer"} visits than in the ${prev.days} days before.`);
      }
      const src = r.received.bySource;
      const got = src.reduce((n, s) => n + val(s), 0);
      if (got && src.length > 1) {
        const top = [...src].sort((a, b) => val(b) - val(a))[0];
        const share = val(top) / got;
        out.push(`${pct(share)} of what came in was from ${FROM[top.key] || "other sources"}${share > 0.6 ? ", so a gap there would be felt quickly" : ""}.`);
      }
      const gone = val(r.discarded) + val(r.distributed);
      if (gone && r.discarded.quantity) {
        const why = [...r.discarded.byReason].sort((a, b) => val(b) - val(a))[0];
        out.push(`${pct(val(r.discarded) / gone)} of what left the shelves was thrown out, mostly for “${why.key.toLowerCase()}”.`);
      } else if (gone) out.push("Nothing was thrown out.");
      const ranked = ranks.often + ranks.sometimes + ranks.rarely;
      if (ranked >= 20) out.push(`${pct(ranks.often / ranked)} of the ranked food handed out was “choose often”.`);
      return out;
    }

    function delta(now, was) {
      if (was == null || !was) return "";
      const c = Math.round(((now - was) / was) * 100);
      return c === 0 ? "Same as the period before" : `${c > 0 ? "Up" : "Down"} ${Math.abs(c)}% on the period before`;
    }

    function drawFlow(transactions, r) {
      // Weeks counted back from the last day shown, so the latest one is always whole. The first may be cut short.
      const end = L.parseDate(r.to || ctx.todayStr());
      const from = r.from || transactions.reduce((m, t) => (t.date < m ? t.date : m), ctx.todayStr());
      const n = Math.max(1, Math.min(26, Math.ceil((Math.round((end - L.parseDate(from)) / DAY) + 1) / 7)));
      const weeks = P.flow(transactions.filter((t) => t.date >= from && t.date <= L.formatDate(end)), end, n);
      if (weeks[0].from < from) weeks[0].from = from;
      const weighed = weeks.some((w) => w.in.lbs || w.out.lbs);
      $("#metric-lbs").hidden = !weighed;
      if (!weighed && metric === "lbs") metric = "units";
      document.querySelectorAll("#metric button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.metric === metric)));
      if (!weeks.some((w) => w.visits || w.in.units || w.out.units || w.toss.units)) return fill($("#weekly-chart"), el("p", { class: "hint", text: "Nothing was recorded in this period." }));
      const slot = (w, values) => ({ label: H.shortDate(w.from), title: `${H.shortDate(w.from)} to ${H.shortDate(w.to)}`, values });
      fill(
        $("#weekly-chart"),
        metric === "visits"
          ? C.columns({ label: "Visits each week", series: [{ name: "Visits", cls: "s-out" }], slots: weeks.map((w) => slot(w, [w.visits])) })
          : C.columns({
              label: `Food in, handed out and thrown out each week, in ${metric === "lbs" ? "pounds" : "items"}`,
              unit: metric === "lbs" ? "lbs" : "items",
              series: [{ name: "Came in", cls: "s-in" }, { name: "Handed out", cls: "s-out" }, { name: "Thrown out", cls: "s-toss" }],
              slots: weeks.map((w) => slot(w, [w.in[metric], w.out[metric], w.toss[metric]])),
            })
      );
    }
    document.querySelectorAll("#metric button").forEach((b) =>
      b.addEventListener("click", () => {
        metric = b.dataset.metric;
        drawFlow(ctx.data().transactions, range());
      })
    );

    function barList(host, rows, cls, emptyText) {
      const lbs = rows.some((x) => x.lbs);
      const val = (x) => (lbs ? x.lbs : x.quantity);
      const text = (v) => (lbs ? amount(Math.round(v), "lbs") : fmtNum(Math.round(v)));
      const list = [...rows].sort((a, b) => val(b) - val(a)).filter((x) => val(x) > 0);
      const top = list.length <= 11 ? 11 : 10;
      const shown = list.slice(0, top).map((x) => ({ name: x.key, value: val(x), text: text(val(x)), cls }));
      const rest = list.slice(top).reduce((n, x) => n + val(x), 0);
      if (rest) shown.push({ name: "Everything else", value: rest, text: text(rest), cls: "s-quiet" });
      fill(host, shown.length ? C.bars(shown) : el("p", { class: "hint", text: emptyText }));
    }

    function render() {
      const preset = form.elements.preset.value;
      if (preset !== "custom") {
        const r = presetRange(preset);
        form.elements.from.value = r.from;
        form.elements.to.value = r.to;
      }
      form.classList.toggle("custom", preset === "custom");
      const { items, transactions, settings } = ctx.data();
      const span = range();
      const r = G.buildActivityReport(transactions, span);
      const prev = before(span, transactions);
      $("#report-range").textContent = span.from || span.to ? `${span.from ? fmtDate(span.from) : "The beginning"} to ${span.to ? fmtDate(span.to) : "today"}` : "Everything on record";
      $("#report-pantry").textContent = settings.pantryName || "";

      const ranks = { often: 0, sometimes: 0, rarely: 0, none: 0 };
      const byId = new Map(items.map((i) => [i.id, N.rank(i)?.rank || "none"]));
      const isFood = new Map(items.map((i) => [i.id, N.kindOf(i) !== "none"]));
      for (const t of transactions) {
        if (t.type !== "distribute" || (span.from && t.date < span.from) || (span.to && t.date > span.to)) continue;
        if (isFood.get(t.itemId) !== false) ranks[byId.get(t.itemId) || "none"] += Math.abs(t.delta);
      }

      const lbs = r.distributed.foodLbs;
      const hero = lbs ? P.meals(lbs) : r.distributed.quantity;
      $("#hero-num").textContent = fmtNum(hero);
      $("#hero-what").textContent = lbs ? `${hero === 1 ? "meal's" : "meals'"} worth of food handed out` : `${L.unitFor(hero, "items")} handed out`;
      fill($("#hero-say"), takeaways(r, prev, ranks).map((t) => el("li", { text: t })));
      const card = (num, label, note) => el("div", { class: "card tile" }, el("div", { class: "lbl tile-label", text: label }), el("div", { class: "num tile-value" }, el("b", { text: num })), ...note.filter(Boolean).map((t) => el("div", { class: "tile-note", text: t })));
      const weight = (x) => (x.lbs ? amount(Math.round(x.lbs), "lbs") : "");
      fill(
        $("#report-cards"),
        card(fmtNum(r.distributed.visits), "Visits", [r.distributed.people ? `${r.distributed.visitsWithSize < r.distributed.visits ? "At least " : ""}${plural(r.distributed.people, "person", "people")}` : "", delta(r.distributed.visits, prev?.distributed.visits)]),
        card(fmtNum(r.distributed.quantity), "Items handed out", [weight(r.distributed), delta(r.distributed.quantity, prev?.distributed.quantity)]),
        card(fmtNum(r.received.quantity), "Items received", [weight(r.received), delta(r.received.quantity, prev?.received.quantity)]),
        card(fmtNum(r.discarded.quantity), "Items thrown out", [weight(r.discarded), delta(r.discarded.quantity, prev?.discarded.quantity)])
      );
      drawFlow(transactions, span);
      const n = (x) => fmtNum(x);
      const weeks = weeksIn(r.weekly, span);
      tableRows($("#weekly-body"), weeks, [(w) => fmtDate(w.week), (w) => n(w.visits), (w) => n(w.quantity), (w) => n(w.lbs)], "No hand-outs.");
      barList($("#source-bars"), r.received.bySource, "s-in", "Nothing received.");
      barList($("#category-bars"), r.distributed.byCategory, "s-out", "Nothing handed out.");
      barList($("#reason-bars"), r.discarded.byReason, "s-toss", "Nothing thrown out.");
      tableRows($("#by-source"), r.received.bySource, [(x) => x.key, (x) => n(x.count), (x) => n(x.quantity), (x) => n(x.lbs)], "Nothing received.");
      tableRows($("#by-category"), r.distributed.byCategory, [(x) => x.key, (x) => n(x.quantity), (x) => n(x.lbs)], "Nothing handed out.");
      tableRows($("#in-by-category"), r.received.byCategory, [(x) => x.key, (x) => n(x.quantity), (x) => n(x.lbs)], "Nothing received.");
      tableRows($("#by-reason"), r.discarded.byReason, [(x) => x.key, (x) => n(x.quantity), (x) => n(x.lbs)], "Nothing thrown out.");
      const total = ranks.often + ranks.sometimes + ranks.rarely + ranks.none;
      const known = total - ranks.none;
      fill(
        $("#nutrition-split"),
        known ? root.PantryPlanScreen.rankSplit(ranks) : null,
        el("p", { class: "hint" }, known ? `${fmtNum(known)} of ${plural(total, "food item")} handed out ${known === 1 ? "has" : "have"} a rank. ` : "No food handed out in this period has a rank yet. Copy three numbers from a package's nutrition label when you edit an item. ", el("a", { href: "#how", text: "What the ranks mean" }))
      );
    }

    $("#print-report").addEventListener("click", () => {
      delete document.body.dataset.print;
      root.print();
    });
    $("#export-history").addEventListener("click", () => {
      const r = range();
      download(`pantry-history-${r.from || "start"}-to-${r.to || ctx.todayStr()}.csv`, G.transactionsToCSV(ctx.named(ctx.data().transactions), r), "text/csv");
    });
    return { render };
  }

  root.PantryReportsScreen = { create };
})(window);
