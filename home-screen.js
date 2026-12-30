/*
 * Pantry Inventory Tracker: the Home screen.
 *
 * Someone new sees what the tracker does, shown on made-up data. A pantry sees
 * what to do next and why, then how the last weeks went.
 */
(function (root) {
  "use strict";
  const L = root.PantryLogic;
  const P = root.PantryPlan;
  const C = root.PantryCharts;
  const { $, el, fill, icon, fmtNum, plural, amount, fmtDate } = root.PantryUI;

  const shortDate = (d) => L.parseDate(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const count = (n, unit) => amount(n < 10 ? Math.round(n * 10) / 10 : Math.round(n), unit);
  const per = (n) => (n < 1 ? "less than 1" : `about ${fmtNum(Math.round(n))}`);

  const small = (reason) => (reason ? `: ${reason[0].toLowerCase()}${reason.slice(1)}` : "");

  /** The words, icon and tone for one thing to do. Shared with the preview on the front page. */
  function describe(a, weeks) {
    const { item, row } = a;
    const rel = a.days === null ? "" : a.days === 0 ? "today" : a.days === 1 ? "tomorrow" : a.days === -1 ? "yesterday" : a.days < 0 ? `${-a.days} days ago` : `in ${a.days} days`;
    const place = item.location ? ` ${item.location}.` : "";
    const rate = row.forecast.perWeek;
    switch (a.kind) {
      case "hold":
        return { icon: "stop", tone: "stop", title: `Decide about ${amount(a.lot.quantity, item.unit)} of ${item.name}`, why: `On hold${a.hold.since ? ` since ${fmtDate(a.hold.since)}` : ""}${small(L.holdReason(a.hold))}. Throw it out, or take it off hold if it turns out to be fine.${place}` };
      case "remove":
        return { icon: "toss", tone: "stop", title: `Take ${count(a.lot.quantity, item.unit)} of ${item.name} off the shelf`, why: `The use-by date was ${fmtDate(a.lot.expires)}, ${rel}.${place}` };
      case "check":
        return { icon: "count", tone: "warn", title: `Check ${count(a.lot.quantity, item.unit)} of ${item.name}`, why: `Best by ${fmtDate(a.lot.expires)}, ${rel}. That date is about quality, so follow your food bank's rules for handing it out.${place}` };
      case "push":
        return {
          icon: "out",
          tone: "warn",
          title: `Give out ${fmtNum(Math.ceil(a.extra))} more ${L.unitFor(Math.ceil(a.extra), item.unit)} of ${item.name} by ${shortDate(a.lot.expires)}`,
          why: `Of the ${count(a.lot.quantity, item.unit)} with that date, only about ${fmtNum(Math.round(a.lot.quantity - a.extra))} will go by then. ${per(rate)[0].toUpperCase()}${per(rate).slice(1)} a week go out.`,
          save: item.lbsPerUnit && L.isFood(item) ? P.meals(a.extra * item.lbsPerUnit) : 0,
        };
      case "ask":
        return {
          icon: "mail",
          tone: "low",
          title: row.usable > 0 ? `${item.name} runs out ${a.days < 1 ? "today" : `around ${shortDate(row.runsOut)}`}` : `${item.name} is out`,
          why: `${row.usable > 0 ? `${count(row.usable, item.unit)} left and ${per(rate)} a week go out.` : `${per(rate)[0].toUpperCase()}${per(rate).slice(1)} a week went out when you had it.`} ${row.order ? `Ask for ${fmtNum(row.order)} to cover ${plural(row.covers || weeks, "week")}.` : ""}`,
        };
      case "use":
        return { icon: "out", tone: "warn", title: `Hand out ${item.name} first`, why: `${count(a.lot.quantity, item.unit)}, ${item.dateType === "use-by" ? "use by" : "best by"} ${fmtDate(a.lot.expires)}, ${rel}.${place}` };
      case "low":
        return { icon: "in", tone: "low", title: row.usable > 0 ? `${item.name} is running low` : `${item.name} is out`, why: [row.usable > 0 ? `${count(row.usable, item.unit)} left` : item.quantity > 0 ? "None that can be handed out" : "None left", item.par ? `target ${fmtNum(item.par)}` : ""].filter(Boolean).join(", ") + "." };
      default:
        return { icon: "count", tone: "info", title: `Count ${item.name}`, why: `${item.countedAt ? `Last counted ${shortDate(item.countedAt)}` : "Never counted"}, and ${per(rate)} a week go out, so the record may be off.` };
    }
  }

  function card(a, weeks, button) {
    const d = describe(a, weeks);
    return el(
      "li",
      { class: `todo-item t-${d.tone}`, "data-kind": a.kind },
      el("span", { class: "todo-icon" }, icon(d.icon)),
      el("div", { class: "todo-text" }, button?.name ? el("button", { type: "button", class: "namelink", text: d.title, onclick: button.name }) : el("strong", { text: d.title }), el("p", null, d.why, d.save >= 2 ? el("span", { class: "save", text: `Worth ${plural(d.save, "meal")}` }) : null)),
      button?.act || null
    );
  }

  function tile({ label, value, unit, note, spark, tone }) {
    return el("div", { class: `tile ${tone || ""}` }, el("div", { class: "tile-label", text: label }), el("div", { class: "tile-value" }, el("b", { text: value }), unit ? ` ${unit}` : ""), note ? el("div", { class: "tile-note", text: note }) : null, spark ? C.spark(spark) : null);
  }

  /** Pounds when the pantry records weights, otherwise plain counts. */
  const measure = (weeks) => (weeks.some((w) => w.out.lbs || w.in.lbs) ? { key: "lbs", unit: "lbs" } : { key: "units", unit: "items" });

  function flowChart(weeks, m) {
    return C.columns({
      label: `Food in and food handed out each week, in ${m.unit}`,
      unit: m.unit,
      series: [{ name: "Came in", cls: "s-in" }, { name: "Handed out", cls: "s-out" }],
      slots: weeks.map((w) => ({ label: shortDate(w.from), title: `${shortDate(w.from)} to ${shortDate(w.to)}`, values: [w.in[m.key], w.out[m.key]], visits: w.visits })),
      extra: (s) => [plural(s.visits, "visit")],
    });
  }

  function wasteChart(plan) {
    return C.columns({
      label: "Items expected to be left when they reach their date, by week",
      unit: "items",
      height: 200,
      series: [{ name: "Left over", cls: "s-risk" }],
      slots: plan.outlook.map((s) => ({ label: shortDate(s.from), title: `${shortDate(s.from)} to ${shortDate(s.to)}`, values: [Math.round(s.units)], items: s.items })),
      extra: (s) => s.items.slice(0, 3).map((i) => `${i.name}: ${count(i.left, i.unit)}`),
    });
  }

  function create(ctx) {
    const SHOWN = 5;
    let all = false;
    let preview = null;

    /** The front page shows the real thing working on made-up data, not a picture of it. */
    function drawPreview() {
      const host = $("#preview-body");
      if (preview) return;
      preview = true;
      const now = ctx.now();
      const sample = root.PantrySampleData(now);
      const settings = root.PantryStorage.normalizeSettings({});
      const plan = P.build({ ...sample, settings }, now);
      const seen = new Set();
      const top = P.actions(plan, now, settings).filter((a) => !seen.has(a.kind) && a.kind !== "check" && seen.add(a.kind)).slice(0, 3);
      const weeks = P.flow(sample.transactions, now, 8);
      fill(
        host,
        el("ul", { class: "todo" }, ...top.map((a) => card(a, plan.weeks))),
        el("div", { class: "tiles" }, tile({ label: "Food on hand", value: fmtNum(plan.stock.days), unit: plan.stock.days === 1 ? "day" : "days" }), tile({ label: "Could go to waste", value: fmtNum(plan.atRisk.meals), unit: L.unitFor(plan.atRisk.meals, "meals") }), tile({ label: "Visits a week", value: fmtNum(Math.round(plan.visits.perWeek)) })),
        flowChart(weeks, measure(weeks))
      );
    }

    const actions = {
      hold: (a) => ["Decide", () => ctx.openItem(a.item.id)],
      remove: (a) => ["Throw out", () => ctx.throwOutLot(a.item, a.lot), "danger"],
      check: (a) => ["Hand out", () => ctx.goLogItem("handout", a.item)],
      push: () => ["Put in bags", () => ctx.go("plan", "#bags-box-plan")],
      ask: () => ["Ask for it", () => ctx.go("donations")],
      use: (a) => ["Hand out", () => ctx.goLogItem("handout", a.item)],
      low: (a) => ["Food in", () => ctx.goLogItem("receive", a.item)],
      count: (a) => ["Count", () => ctx.goLogItem("count", a.item)],
    };

    function render() {
      const data = ctx.data();
      const empty = !data.items.length;
      $("#getting-started").hidden = !empty;
      $("#today").hidden = empty;
      ctx.nudges();
      if (empty) return drawPreview();
      const now = ctx.now();
      const plan = ctx.plan();
      const list = P.actions(plan, now, data.settings);

      $("#today-date").textContent = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
      // What can't wait a week. The rest is on the list, but it isn't news.
      const urgent = list.filter((a) => ["hold", "remove", "check"].includes(a.kind) || (["push", "ask", "use"].includes(a.kind) && a.days <= 7) || (a.kind === "low" && a.row.usable <= 0)).length;
      $("#home-h").textContent = urgent ? `${plural(urgent, "thing")} to do this week` : list.length ? "Nothing urgent this week" : "Everything is in good shape";

      fill(
        $("#todo-list"),
        list.length
          ? list.slice(0, all ? 200 : SHOWN).map((a) => {
              const [text, onclick, cls] = actions[a.kind](a);
              return card(a, plan.weeks, { name: () => ctx.openItem(a.item.id), act: el("button", { type: "button", class: cls || null, text, "aria-label": `${text}: ${a.item.name}`, onclick }) });
            })
          : el("li", { class: "allgood" }, icon("check"), plan.rows.length ? "Nothing is past its date, about to be, or running out." : "Count your shelves and this list fills itself in.")
      );
      const more = $("#todo-more");
      more.hidden = list.length <= SHOWN;
      more.textContent = all ? "Show fewer" : `Show all ${list.length}`;
      more.onclick = () => {
        all = !all;
        render();
      };

      const weeks = P.flow(data.transactions, now, 12);
      const m = measure(weeks);
      const sum = (from, to, k) => weeks.slice(from, to).reduce((n, w) => n + w[k][m.key], 0);
      const rate = (from, to) => {
        const gone = sum(from, to, "toss");
        const all = gone + sum(from, to, "out");
        return all ? gone / all : null;
      };
      const waste = rate(-4);
      const before = rate(-8, -4);
      const pct = (v) => `${v * 100 < 1 && v > 0 ? "<1" : Math.round(v * 100)}%`;
      const stocked = data.items.filter((i) => i.quantity > 0).length;
      const history = data.transactions.length > 0 && !plan.learning;
      fill(
        $("#figures"),
        history && plan.stock.days !== null
          ? tile({ label: "Food on hand lasts", value: fmtNum(plan.stock.days), unit: plan.stock.days === 1 ? "day" : "days", note: `${amount(Math.round(plan.stock.lbs), "lbs")}, about ${plural(plan.stock.meals, "meal")}` })
          : tile({ label: "In stock", value: `${fmtNum(stocked)} of ${fmtNum(data.items.length)}`, unit: "kinds", note: plan.stock.lbs ? `${amount(Math.round(plan.stock.lbs), "lbs")}, about ${plural(plan.stock.meals, "meal")}` : "" }),
        history ? tile({ label: "Could go to waste", value: fmtNum(plan.atRisk.meals || Math.round(plan.atRisk.units)), unit: L.unitFor(plan.atRisk.meals || Math.round(plan.atRisk.units), plan.atRisk.meals ? "meals" : "items"), note: `${plural(Math.round(plan.atRisk.units), "item")} in the next ${P.HORIZON_WEEKS} weeks`, tone: plan.atRisk.units >= 1 ? "t-warn" : "" }) : null,
        history ? tile({ label: "Visits a week", value: fmtNum(Math.round(plan.visits.perWeek)), note: `${fmtNum(weeks[11].visits)} in the last 7 days`, spark: weeks.map((w) => w.visits) }) : null,
        history && waste !== null ? tile({ label: "Thrown out, last 4 weeks", value: pct(waste), unit: `of ${m.unit}`, note: before === null ? "" : `${pct(before)} in the 4 weeks before` }) : null,
        history ? null : el("p", { class: "hint", text: "Log hand-outs for three weeks and this page starts telling you what will run out and what won't be used in time." })
      );

      const moved = data.transactions.some((t) => t.type === "receive" || t.type === "distribute");
      $("#flow-box").hidden = !moved;
      $("#lasting").hidden = true;
      if (moved) {
        const came = sum(-4, undefined, "in");
        const went = sum(-4, undefined, "out");
        const gap = went ? (came - went) / went : 0;
        $("#flow-say").textContent = !went ? "" : Math.abs(gap) < 0.05 ? "Over the last 4 weeks, about as much came in as went out." : `Over the last 4 weeks, ${Math.round(Math.abs(gap) * 100)}% ${gap > 0 ? "more" : "less"} came in than went out.`;
        fill($("#flow-chart"), flowChart(weeks, m));
        const soon = plan.rows.filter((r) => r.forecast.weeks >= 3 && r.forecast.perWeek >= 0.5 && r.days < 60).sort((a, b) => a.days - b.days);
        $("#lasting").hidden = !soon.length;
        fill(
          $("#lasting-list"),
          C.bars(
            soon.slice(0, 8).map((r) => ({ node: el("button", { type: "button", class: "namelink", text: r.item.name, onclick: () => ctx.openItem(r.item.id) }), value: r.days, text: r.days < 1 ? "out" : plural(Math.floor(r.days), "day"), cls: r.days <= 7 ? "s-stop" : r.days <= 14 ? "s-risk" : "s-in" })),
            { max: 35 }
          )
        );
      }
      const recent = ctx.activity().slice(0, 2);
      $("#recent-box").hidden = !recent.length;
      fill($("#recent-list"), recent.map(ctx.historyRow));
    }
    return { render };
  }

  root.PantryHomeScreen = { create, describe, flowChart, wasteChart, tile, measure, shortDate, count };
})(window);
