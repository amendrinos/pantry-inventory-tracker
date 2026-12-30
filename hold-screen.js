/*
 * Pantry Inventory Tracker: putting food on hold, and taking it off hold.
 *
 * For recalls, and for food that someone isn't sure about. It is all in the
 * window of one item, plus the words that other screens use about it.
 *
 * Anyone may put food on hold, because stopping is always safe. On a team, only
 * a coordinator can take it off again. The app decides that, because the food
 * records are locked and the storage service can't read them: DECISIONS.md D36.
 */
(function (root) {
  "use strict";
  const L = root.PantryLogic;
  const G = root.PantryLedger;
  const { el, icon, plural, fmtDate, amount, flash } = root.PantryUI;

  const NOTICES = [
    ["the FDA", "https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts"],
    ["the USDA", "https://www.fsis.usda.gov/recalls"],
  ];
  const list = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

  /** "dated Mar 1, 2027 and Jun 1, 2027", or "without a date". */
  function dated(dates) {
    const real = dates.filter(Boolean).map(fmtDate);
    return list([...(real.length ? [`dated ${list(real)}`] : []), ...(dates.includes("") ? ["without a date"] : [])]);
  }

  /** Which of an item's packages to leave on the shelf while handing it out, or "". */
  function leave(item) {
    const dates = L.lotsOf(item).map((l) => l.expires).filter((d) => L.holdOf(item, d));
    return dates.length ? `Leave the ones ${dated(dates)}. They're on hold.` : "";
  }

  /** Why none of an item can be handed out, or "". */
  function stop(item, today) {
    const { hold, expired } = L.heldBack(item, today);
    if (L.usableQuantity(item, today) > 0 || !(hold || expired)) return "";
    return `${item.name} is ${list([...(hold ? ["on hold"] : []), ...(expired ? ["past its use-by date"] : [])])}. Don't hand it out.`;
  }

  /** ctx: { data, now, act, canEnd, redraw } */
  function create(ctx) {
    let open = null; // { id, type: "hold" or "release", dates } while the form is showing

    /** What a recall means for food that has already left, or "". */
    function gone(item, dates) {
      const { out, unknown } = G.traceDates(ctx.data().transactions, item.id, dates);
      if (!out.quantity && !unknown) return "";
      const which = dates.length > 1 ? "with those dates" : dates[0] ? "with that date" : "without a date";
      const when = out.from === out.to ? `on ${fmtDate(out.from)}` : `from ${fmtDate(out.from)} to ${fmtDate(out.to)}`;
      const were = (n) => (n === 1 ? "was" : "were");
      return [
        out.quantity ? `${amount(out.quantity, item.unit)} ${which} ${were(out.quantity)} handed out in ${plural(out.visits, "visit")} ${when}.` : "",
        unknown ? `${out.quantity ? "Another " : ""}${amount(unknown, item.unit)} ${were(unknown)} handed out before the tracker kept dates.` : "",
      ].filter(Boolean).join(" ");
    }

    const show = (id, type, dates) => {
      open = { id, type, dates };
      ctx.redraw();
      document.querySelector("#hold-form :is(input, select)")?.focus();
    };
    const close = () => {
      open = null;
      ctx.redraw();
      document.querySelector("#hold-start")?.focus();
    };

    /** What follows a package date that is on hold: why, since when, and what can be done. `left` is how many there are. */
    function about(item, expires, left) {
      const h = L.holdOf(item, expires);
      const more = [...[L.holdReason(h), h.since && `Since ${fmtDate(h.since)}`].filter(Boolean).map((t) => `${t}.`), gone(item, [expires])];
      return [
        ctx.canEnd() ? el("button", { type: "button", class: "small", text: "Take off hold", onclick: () => show(item.id, "release", [expires]) }) : null,
        el("p", { class: "meta", text: [...more, left ? "" : "More with that date would be on hold as well.", ctx.canEnd() ? "" : "Only a coordinator can take it off hold."].filter(Boolean).join(" ") }),
      ];
    }

    /** Dates that are on hold although there is nothing left of them. */
    const empty = (item) =>
      (item.holds || [])
        .filter((h) => !L.lotsOf(item).some((l) => l.expires === h.expires))
        .map((h) => el("li", { class: "held" }, el("span", { text: `None left ${dated([h.expires])}, and still on hold.` }), ...about(item, h.expires, 0)));

    /** The button that starts a hold, or the form while it is open. */
    function box(item) {
      if (open && open.id !== item.id) open = null;
      if (open) return form(item, open);
      const free = L.lotsOf(item).map((l) => l.expires).filter((d) => !L.holdOf(item, d));
      return free.length ? el("button", { type: "button", class: "small", id: "hold-start", onclick: () => show(item.id, "hold", free) }, icon("stop"), "Put on hold") : null;
    }

    function form(item, { type, dates }) {
      const on = type === "hold";
      const status = el("p", { class: "status", role: "alert" });
      const why = el("select", null, ...L.HOLD_REASONS.map((r) => el("option", { value: r, text: r })));
      const note = el("input", { maxlength: String(L.MAX_HOLD_NOTE), placeholder: on ? "Lot number, or who told you" : "Why it's fine, such as another lot number" });
      const amounts = new Map(L.lotsOf(item).map((l) => [l.expires, l.quantity]));
      const boxes = dates.map((d) => el("input", { type: "checkbox", value: d, checked: true, onchange: () => trace() }));
      const chosen = () => (dates.length > 1 ? dates.filter((_, i) => boxes[i].checked) : dates);
      const left = el("p", { class: "hint" });
      const trace = () => {
        const text = on ? gone(item, chosen()) : "";
        left.textContent = text && `${text} The tracker doesn't record who got them, so a sign at the door may help.`;
        left.hidden = !text;
      };
      trace();
      const label = on ? "Put on hold" : "Take off hold";
      return el(
        "form",
        {
          id: "hold-form",
          class: "holdform",
          autocomplete: "off",
          onsubmit: (e) => {
            e.preventDefault();
            const input = { itemId: item.id, dates: chosen(), why: why.value, note: note.value };
            const r = (on ? G.setHold : G.endHold)(ctx.data().items, input, ctx.now());
            if (r.errors.length) return flash(status, `Not saved: ${r.errors.join("; ")}.`, "error");
            const n = L.round2(r.transactions.reduce((sum, t) => sum + t.held, 0));
            const what = n ? `${amount(n, item.unit)} of ${item.name}` : `${item.name} ${dated(input.dates)}`;
            const was = open;
            open = null;
            const saved = ctx.act(
              (d) => {
                d.items = r.items;
                d.transactions = [...d.transactions, ...r.transactions];
              },
              on ? `Put ${what} on hold.` : `Took ${what} off hold.`
            );
            if (saved) return document.querySelector("#item-title")?.focus();
            open = was;
            flash(status, "Not saved. Close this and see the message at the top of the page.", "error");
          },
        },
        el("h3", { text: label }),
        el("p", {
          class: "hint",
          text: on
            ? "Nobody can hand out food that is on hold. It stays in the stock until it is thrown out or taken off hold."
            : `${amounts.get(dates[0]) ? amount(amounts.get(dates[0]), item.unit) : "Food"} ${dated(dates)} can be handed out again after this.`,
        }),
        on && dates.length > 1
          ? el("fieldset", { class: "ticks" }, el("legend", { text: "Which ones?" }), ...dates.map((d, i) => el("label", { class: "check" }, boxes[i], ` ${amount(amounts.get(d), item.unit)} ${dated([d])}`)))
          : null,
        on ? el("label", null, "Why", why) : null,
        el("label", null, "Note", note),
        left,
        on ? el("p", { class: "hint" }, "Food recalls are listed by ", ...NOTICES.flatMap(([name, href], i) => [i ? " and " : "", el("a", { href, target: "_blank", rel: "noopener noreferrer", text: name })]), ".") : null,
        status,
        el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: label }), el("button", { type: "button", text: "Cancel", onclick: close }))
      );
    }

    return {
      about,
      empty,
      box,
      /** Someone is filling in the form, so what is around it mustn't be drawn again. */
      busy: () => !!open && !!document.querySelector("#hold-form"),
      stopEditing: () => (open = null),
    };
  }

  root.PantryHoldScreen = { create, leave, stop };
})(window);
