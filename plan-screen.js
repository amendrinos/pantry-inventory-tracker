/*
 * Pantry Inventory Tracker: the Plan screen. What to ask for, what to put in
 * the bags, what won't be used in time, and how far to trust the numbers.
 */
(function (root) {
  "use strict";
  const P = root.PantryPlan;
  const N = root.PantryNutrition;
  const C = root.PantryCharts;
  const L = root.PantryLogic;
  const H = root.PantryHomeScreen;
  const { $, el, fill, icon, fmtNum, plural, amount, toast } = root.PantryUI;

  const pct = (v) => `${Math.round(v * 100)}%`;
  const rankBadge = (item) => {
    const r = N.rank(item);
    return r ? el("span", { class: `badge r-${r.rank}`, title: r.why, text: N.RANKS[r.rank].label }) : null;
  };

  function create(ctx) {
    let showAll = false;
    let households = 0; // 0 means "use the forecast"
    let mix = { ...P.DEFAULT_MIX };
    let bags = null;
    let allBags = false;
    const BAGS = 6; // versions shown at first
    const MOST = 500; // households in a day

    const expected = () => P.perOpenDay(ctx.data().transactions, ctx.now());

    // ---------- what to ask for ----------
    function renderOrder(plan) {
      const rows = plan.order;
      const shown = showAll ? rows : rows.slice(0, 8);
      const bar = (r) => {
        const fillBar = el("i", { class: `fill ${r.days <= 7 ? "s-stop" : r.days <= 14 ? "s-risk" : "s-in"}` });
        fillBar.style.width = `${Math.min(100, (r.days / (plan.weeks * 7)) * 100)}%`;
        return el("span", { class: "bar-track", "aria-hidden": "true" }, fillBar);
      };
      fill(
        $("#order-body"),
        rows.length
          ? shown.map((r) =>
              el(
                "tr",
                null,
                el("th", { scope: "row" }, el("button", { type: "button", class: "namelink", text: r.item.name, onclick: () => ctx.openItem(r.item.id) }), r.keeps !== null ? el("small", { text: `Keeps about ${plural(r.keeps, "day")}, so ask often` }) : null),
                el("td", { "data-label": "On hand" }, amount(r.usable, r.item.unit)),
                el("td", { "data-label": "Goes out" }, r.basis === "use" ? [`${fmtNum(Math.round(r.forecast.perWeek * 10) / 10)} a week`] : "Not enough history"),
                el("td", { class: "lasts", "data-label": "Lasts" }, r.basis === "use" ? [bar(r), r.usable <= 0 ? "Out" : r.days < 1 ? "Under a day" : plural(Math.floor(r.days), "day")] : "–"),
                el("td", { class: "ask", "data-label": "Ask for" }, el("b", { text: fmtNum(r.order) }), ` ${L.unitFor(r.order, r.item.unit)}`)
              )
            )
          : el("tr", null, el("td", { colspan: "5", class: "hint", text: plan.rows.length ? "Nothing. What's on the shelf covers the weeks you chose." : "Add items and count them first." }))
      );
      const more = $("#order-more");
      more.hidden = rows.length <= 8;
      more.textContent = showAll ? "Show fewer" : `Show all ${rows.length}`;
      const lbs = rows.reduce((n, r) => n + r.orderLbs, 0);
      $("#order-say").textContent = rows.length ? `${plural(rows.length, "item")}, ${amount(Math.round(lbs), "lbs")} in all. Amounts cover ${plural(plan.weeks, "week")} of use plus a margin for busy weeks, and leave out food that will date first.` : "";
      $("#order-actions").hidden = !rows.length;
    }
    $("#order-more").addEventListener("click", () => {
      showAll = !showAll;
      renderOrder(ctx.plan());
    });
    $("#order-copy").addEventListener("click", async () => {
      const text = ctx.plan().order.map((r) => `${r.item.name}: ${amount(r.order, r.item.unit)}`).join("\n");
      try {
        await navigator.clipboard.writeText(text);
        toast("List copied. Paste it into an email or your food bank's order form.");
      } catch {
        toast("The browser blocked copying. Use Print instead.", { tone: "error" });
      }
    });
    $("#order-print").addEventListener("click", () => {
      // The whole list goes on paper, whatever is folded away on the screen.
      const was = showAll;
      showAll = true;
      renderOrder(ctx.plan());
      root.addEventListener("afterprint", () => ((showAll = was), renderOrder(ctx.plan())), { once: true });
      document.body.dataset.print = "order";
      root.print();
    });

    // ---------- bags ----------
    function renderBags(plan) {
      const n = households || expected();
      const box = $("#bag-households");
      if (document.activeElement !== box) box.value = n;
      $("#bag-less").disabled = n <= 1;
      $("#bag-more").disabled = n >= MOST;
      $("#bag-guess").textContent = households ? "" : ctx.data().transactions.some((t) => t.visitId) ? "Usual on a day you're open" : "";
      bags = P.buildBags(plan, { households: n, mix });
      fill(
        $("#bag-mix"),
        P.GROUPS.map((g) => {
          const change = (d) => () => {
            mix = { ...mix, [g.id]: Math.max(0, Math.min(9, mix[g.id] + d)) };
            renderBags(ctx.plan());
          };
          return el(
            "div",
            { class: "mix" },
            el("span", { text: g.label }),
            el("div", { class: "stepper small" }, el("button", { type: "button", "aria-label": `One less: ${g.label}`, disabled: mix[g.id] <= 0, onclick: change(-1) }, icon("minus")), el("output", { text: String(mix[g.id]) }), el("button", { type: "button", "aria-label": `One more: ${g.label}`, disabled: mix[g.id] >= 9, onclick: change(1) }, icon("plus")))
          );
        })
      );
      const risk = new Map(plan.rows.filter((r) => r.risk.length).map((r) => [r.item.id, r.risk[0]]));
      const groupName = Object.fromEntries(P.GROUPS.map((g) => [g.id, g.label.toLowerCase()]));
      const summary = !bags.versions.length
        ? "Nothing on the shelves fits a bag yet."
        : [
            `About ${amount(Math.round(bags.lbsEach), "lbs")} in each bag.`,
            bags.atRisk ? `${fmtNum(bags.saved)} of the items in them would otherwise pass their date.` : "",
            bags.filled < n ? `There's food for only ${fmtNum(bags.filled)} of ${plural(n, "bag")}.` : "",
          ].filter(Boolean).join(" ");
      $("#bag-say").textContent = summary;
      const ranked = bags.ranks.often + bags.ranks.sometimes + bags.ranks.rarely;
      fill($("#bag-ranks"), ranked ? [el("h3", { text: "Nutrition of these bags" }), rankSplit(bags.ranks)] : null);
      fill(
        $("#bag-list"),
        (allBags ? bags.versions : bags.versions.slice(0, BAGS)).map((v, i) =>
          el(
            "div",
            { class: "bag" },
            el("div", { class: "bag-head" }, el("h3", { text: v.count === bags.filled && bags.filled > 1 ? `All ${v.count} bags` : v.count === 1 ? `Bag ${v.from}` : `Bags ${v.from} to ${v.to}` }), el("button", { type: "button", class: "small", text: "Use for hand-outs", "aria-label": `Use for hand-outs: bag ${i + 1}`, onclick: () => saveBag(v) })),
            el(
              "ul",
              null,
              ...v.lines.map((l) => {
                const r = risk.get(l.item.id);
                return el("li", null, el("b", { text: fmtNum(l.quantity) }), el("span", { text: l.item.name }), r ? el("span", { class: "badge soon", text: `by ${H.shortDate(r.expires)}` }) : null);
              })
            ),
            Object.keys(v.short).length ? el("p", { class: "short", text: `Short of ${Object.entries(v.short).map(([g, q]) => `${q} ${groupName[g]}`).join(", ")}` }) : null
          )
        )
      );
      const more = $("#bag-more-versions");
      more.hidden = bags.versions.length <= BAGS;
      more.textContent = allBags ? "Show fewer" : `Show all ${bags.versions.length} versions`;
    }
    $("#bag-more-versions").addEventListener("click", () => {
      allBags = !allBags;
      renderBags(ctx.plan());
    });
    function saveBag(v) {
      const name = `Plan ${H.shortDate(ctx.todayStr())}${bags.versions.length > 1 ? `, bags ${v.from}-${v.to}` : ""}`.slice(0, 40);
      const max = root.PantryStorage.MAX_BAGS;
      const kept = ctx.data().bags.filter((b) => b.name !== name);
      if (kept.length >= max) return toast(`You can keep ${max} bags. Remove one under Settings first.`, { tone: "error" });
      const id = "b" + root.PantryLogic.makeId().slice(1);
      ctx.act((d) => (d.bags = [...d.bags.filter((b) => b.name !== name), { id, name, lines: v.lines.map((l) => ({ itemId: l.item.id, quantity: l.quantity })) }]), `Saved “${name}”. It's on the Hand out screen.`);
    }
    $("#bag-households").addEventListener("input", (e) => {
      const n = Math.round(Number(e.target.value));
      households = n >= 1 && n <= MOST ? n : 0;
      renderBags(ctx.plan());
    });
    const nudge = (d) => () => {
      households = Math.max(1, Math.min(MOST, (households || expected()) + d));
      $("#bag-households").value = households;
      renderBags(ctx.plan());
    };
    $("#bag-less").addEventListener("click", nudge(-1));
    $("#bag-more").addEventListener("click", nudge(1));

    // ---------- the rest ----------
    function renderWaste(plan) {
      const rows = plan.rows.filter((r) => r.risk.length).flatMap((r) => r.risk.map((l) => ({ r, l }))).sort((a, b) => a.l.days - b.l.days);
      $("#waste-say").textContent = rows.length
        ? `At the rate food goes out now, about ${plural(Math.round(plan.atRisk.units), "item")}${plan.atRisk.meals ? ` (${amount(Math.round(plan.atRisk.lbs), "lbs")}, around ${plural(plan.atRisk.meals, "meal")})` : ""} will still be here when ${Math.round(plan.atRisk.units) === 1 ? "its" : "their"} date comes.`
        : plan.learning ? "This fills in after three weeks of hand-outs." : "At the rate food goes out now, everything will be used in time.";
      $("#waste-detail").hidden = !rows.length;
      fill($("#waste-chart"), rows.length ? H.wasteChart(plan) : null);
      fill(
        $("#waste-body"),
        rows.map(({ r, l }) => el("tr", null, el("th", { scope: "row" }, el("button", { type: "button", class: "namelink", text: r.item.name, onclick: () => ctx.openItem(r.item.id) })), el("td", { text: H.shortDate(l.expires) }), el("td", null, el("b", { text: fmtNum(Math.max(1, Math.round(l.left))) }), ` of ${amount(l.quantity, r.item.unit)}`)))
      );
    }

    function renderTargets(plan) {
      const odd = P.oddTargets(plan);
      $("#targets-box").hidden = !odd.length;
      const set = (list) => {
        const to = new Map(list.map((o) => [o.item.id, o.target]));
        ctx.act((d) => (d.items = d.items.map((i) => (to.has(i.id) ? { ...i, par: to.get(i.id) } : i))), `Changed ${plural(list.length, "target")}.`);
      };
      fill(
        $("#targets-list"),
        odd.slice(0, 6).map((o) =>
          el(
            "li",
            null,
            el("div", null, el("strong", { text: o.item.name }), el("div", { class: "meta", text: `Target is ${fmtNum(o.par)}. At ${fmtNum(Math.round(o.perWeek * 10) / 10)} a week, ${fmtNum(o.target)} would do.` })),
            el("button", { type: "button", class: "small", text: `Set to ${fmtNum(o.target)}`, "aria-label": `Set to ${fmtNum(o.target)}: ${o.item.name}`, onclick: () => set([o]) })
          )
        )
      );
      $("#targets-all").textContent = `Change all ${odd.length}`;
      $("#targets-all").hidden = odd.length < 2;
      $("#targets-all").onclick = () => set(odd);
    }

    function renderTrust(plan) {
      const a = plan.accuracy;
      const box = $("#trust");
      if (!a) return fill(box, el("p", { text: "There isn't enough history to check the forecasts yet. That takes about four weeks of hand-outs." }));
      const better = a.naive > 0 ? 1 - a.off / a.naive : 0;
      fill(
        box,
        el("p", null, "Each of the last 8 weeks was forecast using only the weeks before it, then compared with what really went out."),
        C.bars([
          { name: "This forecast", value: a.off, text: `off by ${pct(a.off)}`, cls: "s-in" },
          { name: "Repeating last week", value: a.naive, text: `off by ${pct(a.naive)}`, cls: "s-quiet" },
        ]),
        el("p", { class: "hint" }, better > 0.02 ? `That's ${pct(better)} less error than assuming next week looks like last week. ` : "Right now that's no better than assuming next week looks like last week, so lean on your own judgment. ", el("a", { href: "#how", text: "How this works" }))
      );
    }

    $("#plan-weeks").addEventListener("change", (e) => ctx.commit((d) => (d.settings = { ...d.settings, coverWeeks: Number(e.target.value) })));

    function render() {
      const plan = ctx.plan();
      const any = ctx.data().items.length > 0;
      $("#plan-empty").hidden = any;
      $("#plan-full").hidden = !any;
      if (!any) return;
      const pick = $("#plan-weeks");
      if (![...pick.options].some((o) => Number(o.value) === plan.weeks)) pick.append(el("option", { value: String(plan.weeks), text: plural(plan.weeks, "week") }));
      pick.value = String(plan.weeks);
      $("#plan-basis").textContent = plan.learning ? "Working from your targets for now. After three weeks of hand-outs it works from real use." : `Worked out from ${plural(plan.visits.weeks, "week")} of your own history.`;
      renderOrder(plan);
      renderBags(plan);
      renderWaste(plan);
      renderTargets(plan);
      renderTrust(plan);
    }
    return { render };
  }

  function rankSplit(ranks) {
    return C.split([
      { name: "Choose often", value: ranks.often, cls: "r-often" },
      { name: "Choose sometimes", value: ranks.sometimes, cls: "r-sometimes" },
      { name: "Choose rarely", value: ranks.rarely, cls: "r-rarely" },
      { name: "Not ranked", value: ranks.none, cls: "r-none" },
    ]);
  }

  root.PantryPlanScreen = { create, rankBadge, rankSplit };
})(window);
