/*
 * Pantry Inventory Tracker: the Log screen.
 *
 * One list for everything that changes stock: food in, hand-outs, shelf counts
 * and throw-outs. Items go on the list by tapping, typing, talking, scanning or
 * a standard bag, and the whole list is saved (and undone) as one event.
 * The rules are in ledger.js; this file only builds the list.
 */
(function (root) {
  "use strict";
  const L = root.PantryLogic;
  const G = root.PantryLedger;
  const S = root.PantryStorage;
  const Q = root.PantryQuickLog;
  const { $, el, fill, icon, fmtNum, plural, amount, fmtDate, flash, toast, clearToast, announce, stepper } = root.PantryUI;
  const H = root.PantryHoldScreen;

  const PAGE = 60; // rows drawn at once, so a big inventory stays quick on an old phone
  const MODES = {
    receive: { save: "Save delivery", noun: "delivery", hint: "Add everything that arrived, then save once." },
    handout: { save: "Save visit", noun: "visit", hint: "Tap what this household is taking. Food to use first is at the top." },
    count: { save: "Save count", noun: "count", hint: "Enter what you see. Tap the check mark if the number is already right." },
    discard: { save: "Throw out", noun: "throw-out list", hint: "Each package date is listed on its own. Food that is on hold or past its use-by date comes first." },
  };

  root.PantryLogScreen = {
    /**
     * ctx: data(), store, now(), todayStr(), act(mutate, message, onUndo), badges(item),
     *      visible(), openItem(id)
     */
    create(ctx) {
      let mode = "handout";
      let query = "";
      let picked = false;
      let limit = PAGE;
      let place = ""; // count mode: one shelf, or "" for all
      let carts = ctx.store.loadDraft();
      const rowViews = new Map(); // row key -> { li, refresh }

      const cart = () => carts[mode];
      const emptyCart = () => ({ lines: [], newItems: {}, date: "", source: cart().source, reason: cart().reason, note: "", people: "" });
      const today = () => ctx.todayStr();
      const when = () => L.parseDate(cart().date) || ctx.now();
      const makesNew = () => mode === "receive" || mode === "count";
      const findItem = (id) => ctx.data().items.find((i) => i.id === id) || cart().newItems[id] || null;
      const isNew = (id) => !!cart().newItems[id] && !ctx.data().items.some((i) => i.id === id);

      let saveTimer = 0;
      const saveDraft = () => {
        clearTimeout(saveTimer);
        ctx.store.saveDraft(carts);
      };
      // Typing changes the list on every key, so the draft is written just after.
      const saveSoon = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveDraft, 250);
      };
      root.addEventListener("pagehide", saveDraft);

      // ---------- lines ----------
      const line = (key) => cart().lines.find((l) => l.key === key) || null;
      const linesFor = (itemId) => cart().lines.filter((l) => l.itemId === itemId);
      /** A line that will be saved. In a count, 0 is an answer; elsewhere it means nothing. */
      const active = (l) => !!findItem(l.itemId) && (mode === "count" ? l.quantity !== "" : l.quantity !== "" && Number(l.quantity) !== 0);
      const activeLines = () => cart().lines.filter(active);

      function setQty(key, itemId, value) {
        const v = String(value).trim();
        let l = line(key);
        if (!l) {
          if (v === "") return;
          l = { key, itemId, quantity: "", expires: mode === "discard" ? key.slice(itemId.length + 1) : "", lbs: "" };
          cart().lines.push(l);
        }
        l.quantity = v;
        if (mode === "count") l.at = ctx.now().toISOString();
        // Keep a date someone already chose while they retype the number.
        if (v === "" && !l.expires && !l.lbs && linesFor(itemId).length === 1) cart().lines = cart().lines.filter((x) => x !== l);
        saveSoon();
      }
      function addQty(key, itemId, n) {
        const now = Number(line(key)?.quantity) || 0;
        setQty(key, itemId, L.round2(now + n));
      }
      function dropLines(test) {
        cart().lines = cart().lines.filter((l) => !test(l));
        saveSoon();
      }

      // ---------- rows ----------
      /** Everything that could be on the list in this mode: [{ key, item, lot?, max, group, fresh }]. */
      function allRows() {
        const items = ctx.data().items;
        const byName = (a, b) => a.name.localeCompare(b.name);
        const fresh = makesNew()
          ? Object.values(cart().newItems)
              .filter((i) => isNew(i.id))
              .map((item) => ({ key: item.id, item, fresh: true, group: "New items" }))
          : [];
        if (mode === "receive") return [...fresh, ...[...items].sort(byName).map((item) => ({ key: item.id, item }))];
        if (mode === "handout") {
          const rows = G.pickList(items, when()).map((item) => ({ key: item.id, item, max: L.usableQuantity(item, when()) }));
          // Someone who looks for food that can't go out has it in their hand, so say why instead of finding nothing.
          const not = query.trim() && !picked ? items.map((item) => ({ key: item.id, item, stop: H.stop(item, when()) })).filter((r) => r.stop) : [];
          return [...rows, ...not];
        }
        if (mode === "count") {
          const at = (i) => i.location || "No shelf set";
          const list = items.filter((i) => !place || at(i) === place);
          list.sort((a, b) => (!a.location - !b.location) || at(a).localeCompare(at(b), undefined, { numeric: true }) || byName(a, b));
          return [...fresh, ...list.map((item) => ({ key: item.id, item, group: at(item) }))];
        }
        const rows = [];
        for (const item of items) {
          for (const lot of L.lotsOf(item)) rows.push({ key: `${item.id}|${lot.expires}`, item, lot, max: lot.quantity });
        }
        // Unsafe food first, then by date.
        const unsafe = (r) => (L.holdOf(r.item, r.lot.expires) ? 2e6 : L.lotExpired(r.item, r.lot, ctx.now()) ? 1e6 : 0);
        const day = (r) => (r.lot.expires ? L.daysUntil(r.lot.expires, ctx.now()) : unsafe(r) ? 0 : Infinity) - unsafe(r);
        return rows.sort((a, b) => (day(a) === day(b) ? byName(a.item, b.item) : day(a) - day(b)));
      }

      function matching(rows) {
        if (picked) {
          const on = new Set(activeLines().map((l) => (mode === "receive" ? l.itemId : l.key)));
          return rows.filter((r) => on.has(r.key) || r.fresh);
        }
        const q = query.trim().toLowerCase();
        if (!q) return rows;
        const code = L.cleanBarcode(q);
        const words = q.split(/\s+/);
        const plain = rows.filter((r) => {
          const text = `${r.item.name} ${r.item.category} ${r.item.location}`.toLowerCase();
          return words.every((w) => text.includes(w)) || (code && r.item.barcodes.includes(code));
        });
        if (plain.length) return plain;
        // Nothing contains the words as typed, so allow for spelling.
        const close = new Set(Q.findMatches(q, [...new Set(rows.map((r) => r.item))], 6).filter((m) => m.score >= 0.6).map((m) => m.item.id));
        return rows.filter((r) => close.has(r.item.id));
      }

      function metaText(r) {
        const { item, lot } = r;
        if (r.fresh) return "";
        if (mode === "discard") {
          return [amount(lot.quantity, item.unit), lot.expires ? `${item.dateType === "use-by" ? "use by" : "best by"} ${fmtDate(lot.expires)}` : "no date", item.location, L.holdOf(item, lot.expires)?.why].filter((x) => x && x !== "Other").join(" · ");
        }
        if (mode === "count") {
          const { hold } = L.heldBack(item, ctx.now());
          return item.uncounted ? "Not counted yet" : `Record says ${amount(item.quantity, item.unit)}${hold ? `, with the ${fmtNum(hold)} on hold` : ""}${item.countedAt ? ` · counted ${fmtDate(item.countedAt)}` : ""}`;
        }
        const next = mode === "handout" ? L.nextLot(item, when()) : L.lotsOf(item)[0];
        const have = mode === "handout" ? r.max : item.quantity;
        return [`${amount(have, item.unit)} on hand`, next?.expires ? fmtDate(next.expires) : "", item.location].filter(Boolean).join(" · ");
      }

      /** Fields to describe an item that isn't in the inventory yet. */
      function newItemFields(item) {
        const field = (label, input) => el("label", null, label, input);
        const change = (k) => (e) => {
          item[k] = e.target.value;
          saveSoon();
        };
        return el(
          "div",
          { class: "newfields" },
          field("Name", el("input", { value: item.name, maxlength: "120", oninput: change("name") })),
          field("Counted in", el("input", { value: item.unit, maxlength: "30", oninput: change("unit") })),
          field("Category", (() => {
            const s = el("select", { onchange: change("category") }, ...L.CATEGORIES.map((c) => el("option", { value: c, text: c })));
            s.value = item.category;
            return s;
          })()),
          field("Shelf or place", el("input", { value: item.location, maxlength: "60", list: "location-list", oninput: change("location") }))
        );
      }

      function buildRow(r) {
        const { item, key } = r;
        const li = el("li", { class: "row", "data-key": key, "data-item": item.id });
        if (r.stop) {
          li.append(
            el(
              "div",
              { class: "row-main" },
              el("div", { class: "row-text" }, el("button", { type: "button", class: "namelink", onclick: () => ctx.openItem(item.id), text: item.name }), ...ctx.lotBadge(item, L.lotsOf(item)[0])),
            ),
            el("p", { class: "row-note", "data-tone": "error", text: r.stop })
          );
          return { li, refresh() {}, input: li.querySelector("button") };
        }
        const note = el("p", { class: "row-note" });
        const extra = el("div", { class: "row-extra" });
        const recorded = mode === "count" && !item.uncounted && !r.fresh ? item.quantity : null;
        const step = stepper({
          label: r.lot?.expires ? `${item.name} dated ${fmtDate(r.lot.expires)}` : item.name,
          max: mode === "count" || mode === "receive" ? null : r.max,
          placeholder: recorded == null ? null : String(recorded),
          get: () => line(key)?.quantity ?? "",
          set: (v) => {
            setQty(key, item.id, v);
            refresh();
            refreshBar();
          },
          step: (d) => {
            const v = line(key)?.quantity ?? "";
            const from = v === "" ? recorded ?? 0 : Number(v) || 0;
            let to = Math.max(0, L.round2(from + d));
            if (r.max != null && mode !== "count") to = Math.min(to, r.max);
            setQty(key, item.id, mode !== "count" && to === 0 ? "" : to);
            step.input.value = line(key)?.quantity ?? "";
            refresh();
            refreshBar();
            announce(`${item.name}: ${to}`);
          },
        });

        const actions = [];
        if (recorded != null) {
          actions.push(
            el("button", {
              type: "button",
              class: "same",
              "aria-label": `${item.name}: ${fmtNum(recorded)} is right`,
              onclick: () => {
                setQty(key, item.id, line(key)?.quantity === String(recorded) ? "" : recorded);
                step.input.value = line(key)?.quantity ?? "";
                refresh();
                refreshBar();
              },
            }, icon("check"))
          );
        }
        if (mode === "discard") {
          actions.push(
            el("button", {
              type: "button",
              class: "small",
              text: "All",
              "aria-label": `All ${fmtNum(r.max)} ${item.name}`,
              onclick: () => {
                setQty(key, item.id, r.max);
                step.input.value = String(r.max);
                refresh();
                refreshBar();
              },
            })
          );
        }

        li.append(
          el(
            "div",
            { class: "row-main" },
            el(
              "div",
              { class: "row-text" },
              r.fresh
                ? el("strong", { text: item.name || "New item" })
                : el("button", { type: "button", class: "namelink", onclick: () => ctx.openItem(item.id), text: item.name }),
              ...(r.fresh ? [el("span", { class: "badge new", text: "New" })] : r.lot ? ctx.lotBadge(item, r.lot) : mode === "handout" ? ctx.lotBadge(item, L.nextLot(item, when())) : []),
              r.fresh ? null : el("div", { class: "meta", text: metaText(r) }),
              mode === "handout" && H.leave(item) ? el("div", { class: "row-leave" }, icon("stop"), H.leave(item)) : null
            ),
            el("div", { class: "row-controls" }, ...actions, step.node)
          ),
          note,
          extra
        );
        if (r.fresh) {
          li.append(
            newItemFields(item),
            el("button", {
              type: "button",
              class: "link",
              text: "Take this off the list",
              onclick: () => {
                delete cart().newItems[item.id];
                dropLines((l) => l.itemId === item.id);
                render();
              },
            })
          );
        }

        function dateField(l, label) {
          return el("label", { class: "datefield" }, label, el("input", {
            type: "date",
            value: l.expires,
            onchange: (e) => {
              l.expires = e.target.value;
              saveSoon();
              refresh();
            },
          }));
        }
        /** Food in: package date, weight, and more dates for the same item. */
        function fillExtra() {
          const main = line(key);
          const others = linesFor(item.id).filter((l) => l !== main);
          const showLbs = extra.dataset.lbs === "1" || main.lbs;
          fill(
            extra,
            el(
              "div",
              { class: "extra-line" },
              dateField(main, "Date on package"),
              el("button", { type: "button", class: "small", text: "+12", "aria-label": `Add 12 ${item.name}`, onclick: () => bump(12) }),
              el("button", { type: "button", class: "small", text: "+24", "aria-label": `Add 24 ${item.name}`, onclick: () => bump(24) })
            ),
            showLbs
              ? el("label", { class: "lbsfield" }, "Weighed total, lbs", el("input", {
                  type: "number", min: "0", step: "any", inputmode: "decimal", value: main.lbs,
                  oninput: (e) => {
                    main.lbs = e.target.value;
                    saveSoon();
                  },
                }))
              : null,
            ...others.map((l) => {
              const s = stepper({
                label: `${item.name}, other date`,
                get: () => l.quantity,
                set: (v) => {
                  l.quantity = v.trim();
                  saveSoon();
                  refreshBar();
                },
                step: (d) => {
                  l.quantity = String(Math.max(0, L.round2((Number(l.quantity) || 0) + d)));
                  s.refresh();
                  s.input.value = l.quantity;
                  saveSoon();
                  refreshBar();
                },
              });
              s.input.value = l.quantity;
              s.refresh();
              return el("div", { class: "extra-line" }, dateField(l, "Another date"), s.node, el("button", {
                type: "button", class: "iconbtn", "aria-label": `Remove this date of ${item.name}`,
                onclick: () => {
                  dropLines((x) => x === l);
                  fillExtra();
                  refreshBar();
                },
              }, icon("close")));
            }),
            el(
              "div",
              { class: "extra-links" },
              el("button", {
                type: "button", class: "link", text: "Another package date",
                onclick: () => {
                  addLot(item.id, "", 1, "new");
                  fillExtra();
                  refreshBar();
                  extra.querySelectorAll("input[type=date]")[linesFor(item.id).length - 1]?.focus();
                },
              }),
              showLbs ? null : el("button", {
                type: "button", class: "link", text: "Add a weight",
                onclick: () => {
                  extra.dataset.lbs = "1";
                  fillExtra();
                  extra.querySelector(".lbsfield input").focus();
                },
              })
            )
          );
        }
        function bump(n) {
          addQty(key, item.id, n);
          step.input.value = line(key).quantity;
          refresh();
          refreshBar();
        }

        function refresh() {
          const l = line(key);
          const on = !!l && active(l);
          li.classList.toggle("on", on);
          step.refresh();
          let problem = "";
          if (on) {
            const n = Number(l.quantity);
            if (!Number.isFinite(n) || n < 0) problem = "Enter a number, 0 or more.";
            else if (r.max != null && mode !== "count" && n > r.max) {
              const why = mode === "handout" ? L.whyFewer(item, when()) : "";
              problem = why ? `Only ${amount(r.max, item.unit)} can be handed out. ${why}` : `Only ${amount(r.max, item.unit)} here.`;
            }
          }
          const held = mode === "receive" && linesFor(item.id).filter(active).some((x) => L.holdOf(item, x.expires));
          const hint = mode === "count" && on ? countNote(Number(l.quantity)) : held ? "That date is on hold, so this will be on hold too." : "";
          note.textContent = problem || hint;
          note.dataset.tone = problem || held ? "error" : "";
          li.querySelector(".same")?.setAttribute("aria-pressed", String(on && Number(l.quantity) === recorded));
          const wantsExtra = mode === "receive" && !!l && (on || !!l.expires || linesFor(item.id).length > 1);
          if (wantsExtra && !extra.childNodes.length) fillExtra();
          else if (!wantsExtra && extra.childNodes.length) extra.replaceChildren();
        }
        function countNote(n) {
          if (recorded == null) return "";
          const d = L.round2(n - recorded);
          return d === 0 ? "Matches the record." : `${d > 0 ? `${fmtNum(d)} more` : `${fmtNum(-d)} fewer`} than the record.`;
        }
        refresh();
        return { li, refresh, input: step.input };
      }

      /**
       * Put more of an item on the food-in list, keeping package dates apart.
       * how: "exact" adds to the line with this date; "last" adds to whichever
       * line was used last (scanning one can after another); "new" starts a line.
       */
      function addLot(itemId, expires, n, how) {
        const mine = linesFor(itemId);
        const into = how === "new" ? null : how === "last" ? mine[mine.length - 1] : mine.find((l) => l.expires === expires || l.quantity === "");
        if (into) {
          into.quantity = String(L.round2((Number(into.quantity) || 0) + n));
          into.expires = into.expires || expires;
        } else {
          const key = mine.length ? `${itemId}#${Date.now().toString(36)}${cart().lines.length}` : itemId;
          cart().lines.push({ key, itemId, quantity: String(n), expires, lbs: "" });
        }
        saveSoon();
      }

      // ---------- drawing ----------
      function render() {
        if (!ctx.visible()) return;
        const c = cart();
        // Lines for things that no longer exist can't be saved or seen, so drop them.
        const stopped = [];
        c.lines = c.lines.filter((l) => {
          const item = findItem(l.itemId);
          if (!item) return false;
          if (mode === "handout") {
            const ok = L.usableQuantity(item, when()) > 0;
            // Someone may have put it on hold while this visit was being packed.
            if (!ok && active(l) && L.heldBack(item, when()).hold) stopped.push(item.name);
            return ok;
          }
          return mode !== "discard" || L.lotsOf(item).some((x) => `${l.itemId}|${x.expires}` === l.key);
        });
        const box = $("#log");
        box.dataset.mode = mode;
        document.querySelectorAll(".mode").forEach((b) => {
          if (b.dataset.mode === mode) b.setAttribute("aria-current", "true");
          else b.removeAttribute("aria-current");
        });
        for (const m of Object.keys(MODES)) document.querySelectorAll(`#log .for-${m}`).forEach((n) => (n.hidden = m !== mode));
        $("#log-hint").textContent = MODES[mode].hint;
        $("#log-save").textContent = MODES[mode].save;
        $("#log-source").value = c.source || G.SOURCES[0];
        $("#log-reason").value = c.reason || G.DISCARD_REASONS[0];
        $("#log-date").value = c.date || today();
        $("#log-date").max = today();
        $("#log-people").value = c.people;
        household();
        $("#log-note").value = c.note;
        renderPlaces();
        renderBags();
        renderTally();
        renderRows();
        if (stopped.length) {
          saveSoon();
          showNotes(stopped.map((name) => `${name} is on hold, so it was taken off this list. Take it out of the bag.`));
        }
      }

      /** Switch off a plus or minus that has nowhere to go. */
      function household() {
        const n = Number($("#log-people").value) || 0;
        $("#people-less").disabled = n <= 0;
        $("#people-more").disabled = n >= G.MAX_HOUSEHOLD;
      }
      function renderPlaces() {
        const names = [...new Set(ctx.data().items.map((i) => i.location || "No shelf set"))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        if (!names.includes(place)) place = "";
        $("#log-location").replaceChildren(el("option", { value: "", text: "All shelves" }), ...names.map((n) => el("option", { value: n, text: n })));
        $("#log-location").value = place;
      }

      function renderTally() {
        const day = G.buildActivityReport(ctx.data().transactions, { from: today(), to: today() });
        const text = {
          handout: day.distributed.visits ? `Today: ${plural(day.distributed.visits, "visit")}, ${plural(day.distributed.quantity, "item")}` : "",
          receive: day.received.quantity ? `In today: ${plural(day.received.quantity, "item")}` : "",
        }[mode];
        $("#log-tally").textContent = text || "";
      }

      function renderRows() {
        rowViews.clear();
        const rows = allRows();
        const shown = matching(rows);
        const page = shown.slice(0, limit);
        const out = [];
        let group = null;
        for (const r of page) {
          if (r.group && r.group !== group && (mode === "count" || r.fresh)) {
            group = r.group;
            out.push(el("li", { class: "group", text: group }));
          } else if (!r.group && group === "New items") {
            group = "";
            out.push(el("li", { class: "group", text: "Your items" }));
          }
          const v = buildRow(r);
          rowViews.set(r.key, v);
          out.push(v.li);
        }
        out.push(...emptyRows(rows, shown));
        $("#log-rows").replaceChildren(...out);
        $("#log-more").replaceChildren(
          ...(shown.length > limit
            ? [el("button", { type: "button", text: `Show ${fmtNum(shown.length - limit)} more`, onclick: () => ((limit += 300), renderRows()) })]
            : [])
        );
        $("#view-all").setAttribute("aria-pressed", String(!picked));
        $("#view-picked").setAttribute("aria-pressed", String(picked));
        refreshBar();
      }

      /** What to say, and offer, when the list is empty or a search finds nothing. */
      function emptyRows(rows, shown) {
        const q = query.trim();
        const out = [];
        if (picked && !shown.length) return [el("li", { class: "empty", text: "Nothing on this list yet." })];
        if (!picked && q && makesNew() && !L.cleanBarcode(q)) {
          const exact = rows.some((r) => r.item.name.toLowerCase() === q.toLowerCase());
          const ideas = Q.findMatches(q, root.PantryCatalog, 4).filter((m) => m.score >= 0.6 && !rows.some((r) => r.item.name.toLowerCase() === m.item.name.toLowerCase()));
          if (!exact) {
            out.push(
              el("li", { class: "addnew" },
                el("span", { class: "hint", text: shown.length ? "Not one of these?" : "Not in your inventory yet." }),
                ...ideas.map((m) => el("button", { type: "button", onclick: () => addNewItem(m.item), text: `Add ${m.item.name}` })),
                el("button", { type: "button", onclick: () => addNewItem(Q.suggestItem(q)), text: `Add “${Q.suggestItem(q).name}”` })
              )
            );
          }
          return out;
        }
        if (!shown.length) {
          const text = q
            ? `Nothing${makesNew() ? "" : " in stock"} matches “${q}”.`
            : { receive: "No items yet. Type a name above to add your first one.", count: "No items yet. Type a name above to add your first one.", handout: "Nothing is in stock to hand out.", discard: "Nothing is in stock." }[mode];
          out.push(el("li", { class: "empty", text }));
        }
        return out;
      }

      function refreshBar() {
        const list = activeLines();
        const total = list.reduce((n, l) => n + (Number(l.quantity) || 0), 0);
        const things = new Set(list.map((l) => l.itemId)).size;
        const of = mode === "count" ? `${fmtNum(things)} of ${fmtNum(ctx.data().items.length + Object.keys(cart().newItems).length)} counted` : `${plural(things, "item")}, ${fmtNum(total)} in all`;
        $("#log-total").textContent = things ? of : "";
        $("#view-picked").textContent = things ? `On this list (${fmtNum(things)})` : "On this list";
        $("#savebar").hidden = !things && !$("#log-status").textContent;
        $("#log-save").disabled = !things;
        $("#save-bag")?.toggleAttribute("hidden", !things);
        $("#log-clear").hidden = !things;
        document.querySelectorAll(".mode").forEach((b) => {
          b.classList.toggle("has-draft", carts[b.dataset.mode].lines.some((l) => l.quantity !== "" && Number(l.quantity) !== 0));
        });
      }

      const setStatus = (text, tone) => {
        flash($("#log-status"), text, tone);
        refreshBar();
      };

      function showNotes(notes) {
        const box = $("#log-notes");
        box.hidden = !notes.length;
        box.replaceChildren(
          ...(notes.length ? [el("ul", null, ...notes.map((n) => el("li", { text: n }))), el("button", { type: "button", class: "link", text: "OK", onclick: () => (box.hidden = true) })] : [])
        );
      }

      // ---------- adding things ----------
      function addNewItem(details, quantity, options) {
        const { expires, barcode, quiet } = options || {};
        const { item } = L.normalizeItem({ location: "", par: 0, ...details, quantity: 0, id: "" });
        if (barcode) item.barcodes = [barcode];
        // The same name and unit is the same item, even if it was typed twice.
        const twin = [...ctx.data().items, ...Object.values(cart().newItems)].find((i) => L.itemKey(i) === L.itemKey(item));
        const target = twin || item;
        if (!twin) cart().newItems[item.id] = item;
        if (mode === "receive") addLot(target.id, expires || "", quantity ?? 1, "exact");
        else setQty(target.id, target.id, quantity ?? 1);
        if (!quiet) {
          query = "";
          $("#log-search").value = "";
          render();
          const v = rowViews.get(target.id);
          v?.li.scrollIntoView({ block: "center" });
          v?.input.focus();
        }
        return target;
      }

      /** Add `n` of an existing item, whatever the mode. Returns what is now on the list for it. */
      function addExisting(item, n, expires, how) {
        if (mode === "receive") {
          addLot(item.id, expires || "", n, how || "exact");
          return linesFor(item.id).reduce((s, l) => s + (Number(l.quantity) || 0), 0);
        }
        if (mode === "discard") {
          // Oldest date first, up to what each date has.
          let left = n;
          const lots = L.lotsOf(item).filter((l) => !expires || l.expires === expires);
          lots.forEach((lot, i) => {
            const key = `${item.id}|${lot.expires}`;
            const has = Number(line(key)?.quantity) || 0;
            const take = i === lots.length - 1 ? left : Math.min(left, Math.max(0, lot.quantity - has));
            if (take > 0) addQty(key, item.id, take);
            left = L.round2(left - take);
          });
          return linesFor(item.id).reduce((s, l) => s + (Number(l.quantity) || 0), 0);
        }
        addQty(item.id, item.id, n);
        return Number(line(item.id).quantity);
      }

      function readTypedList() {
        const box = $("#log-text");
        const { lines, dropped } = Q.parseList(box.value, [...ctx.data().items, ...Object.values(cart().newItems)], ctx.now());
        if (!lines.length) return showNotes(["Couldn't find any items in that. Try something like “12 peanut butter, 6 milk”."]);
        box.value = addLines(lines, dropped).join("\n");
      }

      /** Put lines that were typed or read on this list, and say what needs a second look. Returns what wasn't found. */
      function addLines(lines, dropped) {
        const notes = [];
        const missed = [];
        const started = new Set();
        for (const l of lines) {
          const item = l.itemId ? findItem(l.itemId) : null;
          if (!item) {
            if (!makesNew()) {
              missed.push(l.text);
              continue;
            }
            addNewItem(l.suggestion, l.quantity, { expires: l.expires, quiet: true });
            notes.push(`“${l.name}” is new. Check its details below.`);
          } else {
            const stop = mode === "handout" ? H.stop(item, when()) : "";
            if (stop) {
              notes.push(stop);
              continue;
            }
            // Counting replaces the number; saying an item twice in one go adds up.
            if (mode === "count" && !started.has(item.id)) setQty(item.id, item.id, 0);
            started.add(item.id);
            addExisting(item, l.quantity, l.expires);
            if (l.unsure) notes.push(`“${l.name}” was read as ${item.name}. Is that right?`);
            if (l.unitClash) notes.push(`You said ${amount(l.quantity, l.unit)}, but ${item.name} is counted in ${item.unit}. Check the number.`);
          }
          if (l.badDate) notes.push(`The date for “${l.name}” isn't a real date, so it was left out.`);
          if (!l.counted) notes.push(`No number was given for “${l.name}”, so it's set to 1.`);
        }
        if (missed.length) notes.push(`Not found in stock, so left off: ${missed.join(", ")}.`);
        if (dropped.length) notes.push(`Couldn't read: ${dropped.join(", ")}.`);
        toggleTypebox(false);
        picked = true;
        query = "";
        $("#log-search").value = "";
        render();
        showNotes(notes);
        announce(`${plural(lines.length - missed.length, "line")} added. Check the list, then save.`);
        $("#log-form").scrollIntoView({ block: "start" });
        return missed;
      }

      function toggleTypebox(open) {
        $("#log-typebox").hidden = !open;
        $("#log-type").setAttribute("aria-expanded", String(open));
        if (open) $("#log-text").focus();
      }

      // ---------- barcodes ----------
      const byBarcode = (code) => [...ctx.data().items, ...Object.values(cart().newItems)].find((i) => i.barcodes.includes(code));

      /** A known barcode adds one to the list. Returns false if nothing has this barcode. */
      function addBarcode(code, say) {
        const item = byBarcode(code);
        if (!item) return false;
        if (mode === "handout" && L.usableQuantity(item, when()) <= (Number(line(item.id)?.quantity) || 0)) {
          say(H.stop(item, when()) || `${item.name}: no more in stock that can be handed out.`, "error");
          return true;
        }
        if (mode === "discard" && item.quantity <= linesFor(item.id).reduce((s, l) => s + (Number(l.quantity) || 0), 0)) {
          say(`${item.name}: that's all the record has.`, "error");
          return true;
        }
        const n = addExisting(item, 1, "", "last");
        // A barcode doesn't say which date is on the package.
        const leave = mode === "handout" ? H.leave(item) : "";
        say(`${item.name}: ${fmtNum(n)}${leave ? `. ${leave}` : ""}`, leave ? "ask" : "ok");
        render();
        return true;
      }

      /** `typed` is a code from a USB scanner, which needs no camera. */
      function startScan(typed) {
        root.PantryScan.open({
          code: typed,
          title: { receive: "Scan food coming in", handout: "Scan items going out", count: "Scan what's on the shelf", discard: "Scan items to throw out" }[mode],
          onCode: (code, api) => {
            api.slot.replaceChildren();
            if (addBarcode(code, api.say)) return;
            api.pause();
            api.say("New barcode. What is it?", "ask");
            api.slot.replaceChildren(askWhatItIs(code, api));
            $("#scan-name").focus();
          },
        });
      }

      /** First time a barcode is seen: match it to an item once, and it's known from then on. */
      function askWhatItIs(code, api) {
        const list = el("div", { class: "choices" });
        const done = (item) => {
          api.resume();
          addBarcode(code, api.say);
          if (!item) render();
        };
        const linkTo = (item) => {
          if (isNew(item.id)) item.barcodes = L.cleanBarcodes([...item.barcodes, code]);
          else {
            const ok = ctx.commit((d) => {
              d.items = d.items.map((i) => (i.id === item.id ? { ...i, barcodes: L.cleanBarcodes([...i.barcodes, code]) } : i));
            });
            if (!ok) return api.say("That couldn't be saved. Close the scanner and see the message at the top.", "error");
          }
          done(item);
        };
        const update = () => {
          const q = $("#scan-name", api.slot)?.value.trim() || "";
          const have = q ? Q.findMatches(q, [...ctx.data().items, ...Object.values(cart().newItems)], 4) : [];
          const ideas = q && makesNew() ? Q.findMatches(q, root.PantryCatalog, 3).filter((m) => m.score >= 0.6 && !have.some((h) => h.item.name === m.item.name)) : [];
          const create = (details) => {
            addNewItem(details, 0, { barcode: code, quiet: true });
            const twin = byBarcode(code);
            if (!twin) {
              // The name matched an item that was already there.
              const same = [...ctx.data().items].find((i) => i.name.toLowerCase() === details.name.toLowerCase());
              return same ? linkTo(same) : null;
            }
            done(twin);
          };
          list.replaceChildren(
            ...have.map((m) => el("button", { type: "button", text: m.item.name, onclick: () => linkTo(m.item) })),
            ...ideas.map((m) => el("button", { type: "button", class: "ghost", text: `New: ${m.item.name}`, onclick: () => create(m.item) })),
            ...(q && makesNew() ? [el("button", { type: "button", class: "ghost", text: `New: “${Q.suggestItem(q).name}”`, onclick: () => create(Q.suggestItem(q)) })] : [])
          );
          if (q && !list.childNodes.length) list.append(el("p", { class: "hint", text: "Nothing in your inventory matches that." }));
        };
        return el(
          "div",
          { class: "asknew" },
          el("label", null, `Name for ${code.length > 8 ? code.padStart(12, "0") : code}`, el("input", { id: "scan-name", maxlength: "120", placeholder: "Peanut butter", oninput: update })),
          list,
          el("button", { type: "button", class: "link", text: "Skip this one", onclick: () => (api.resume(), api.say("Skipped. Hold the next barcode across the line.")) })
        );
      }

      // ---------- standard bags ----------
      function renderBags() {
        if (mode !== "handout") return;
        const host = $("#log-bags");
        const last = G.groupHistory(ctx.data().transactions.filter((t) => t.type === "distribute"))[0];
        const bags = ctx.data().bags;
        const chip = (text, onclick) => el("button", { type: "button", class: "chip", text, onclick });
        fill(
          host,
          ...bags.map((b) => chip(b.name, () => fillFrom(b.lines, b.name))),
          ...(last ? [chip("Same as last visit", () => fillFrom(last.entries.map((t) => ({ itemId: t.itemId, quantity: -t.delta })), "the last visit"))] : []),
          bags.length < S.MAX_BAGS ? el("button", { type: "button", class: "link", id: "save-bag", text: "Save this list as a standard bag", onclick: askBagName }) : null
        );
        $("#save-bag")?.toggleAttribute("hidden", !activeLines().length);
      }
      function fillFrom(lines, name) {
        const short = [];
        for (const l of lines) {
          const item = ctx.data().items.find((i) => i.id === l.itemId);
          if (!item) continue;
          const has = Number(line(item.id)?.quantity) || 0;
          const take = Math.min(l.quantity, Math.max(0, L.round2(L.usableQuantity(item, when()) - has)));
          if (take < l.quantity) short.push(`${item.name}${take > 0 ? ` (only ${fmtNum(take)})` : ""}`);
          if (take > 0) addQty(item.id, item.id, take);
        }
        picked = activeLines().length > 0;
        render();
        showNotes(short.length ? [`Not enough in stock for ${name}: ${short.join(", ")}.`] : []);
      }
      function askBagName() {
        const input = el("input", { id: "bag-name", maxlength: "40", placeholder: "Family of 4", "aria-label": "Name for this bag" });
        const out = el("p", { class: "status", role: "status" });
        const save = () => {
          const name = input.value.trim();
          const lines = activeLines().map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity) }));
          const [bag] = name ? S.normalizeBags([{ name, lines }], ctx.data().items) : [];
          if (!bag) {
            flash(out, name ? "Put something on the list first." : "Give the bag a name first.", "error");
            return input.focus();
          }
          // Saving under the same name updates that bag.
          return ctx.act((d) => (d.bags = [...d.bags.filter((b) => b.name.toLowerCase() !== name.toLowerCase()), bag]), `Saved the bag “${name}”.`);
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
        });
        const buttons = [el("button", { type: "button", class: "primary", text: "Save bag", onclick: save }), el("button", { type: "button", text: "Cancel", onclick: renderBags })];
        $("#log-bags").replaceChildren(el("div", { class: "bagname" }, el("div", { class: "actions" }, input, ...buttons), out));
        input.focus();
      }

      // ---------- saving ----------
      function save() {
        const c = cart();
        const list = activeLines();
        if (!list.length) return setStatus("Nothing is on this list yet.", "error");
        const data = ctx.data();
        // Bring in new items first, at zero, so the ledger records how they got here.
        const usedNew = [...new Set(list.map((l) => l.itemId))].filter(isNew);
        const fresh = [];
        for (const id of usedNew) {
          const { item, errors } = L.normalizeItem({ ...c.newItems[id], quantity: 0, lots: [] });
          if (errors.length) return setStatus(`New item: ${errors.join("; ")}`, "error");
          fresh.push(item);
        }
        if (data.items.length + fresh.length > S.MAX_ITEMS) return setStatus(`The tracker holds at most ${fmtNum(S.MAX_ITEMS)} items.`, "error");
        const items = [...data.items, ...fresh];
        const date = c.date || today();
        // A count can take a while. Food logged since a shelf was counted, here or
        // by someone else on the team, has already changed what is on it.
        let moved = 0;
        const counted = (l) => {
          const since = l.at ? data.transactions.filter((t) => t.itemId === l.itemId && t.type !== "adjust" && t.recordedAt > l.at).reduce((n, t) => n + t.delta, 0) : 0;
          if (since) moved += 1;
          return since ? Math.max(0, L.round2(Number(l.quantity) + since)) : l.quantity;
        };
        const r =
          mode === "handout"
            ? G.recordVisit(items, { lines: list, householdSize: c.people.trim(), note: c.note, date }, ctx.now())
            : G.recordBatch(
                items,
                {
                  type: mode === "count" ? "adjust" : mode,
                  lines: list.map((l) => (mode === "count" ? { itemId: l.itemId, quantity: counted(l) } : { itemId: l.itemId, quantity: l.quantity, expires: l.expires, lbs: l.lbs })),
                  source: c.source || G.SOURCES[0],
                  reason: c.reason || G.DISCARD_REASONS[0],
                  note: c.note || (mode === "count" ? "Shelf count" : ""),
                  date,
                },
                ctx.now()
              );
        if (r.errors.length) {
          setStatus(`Not saved. ${[...new Set(r.errors)].map((e) => e.replace(/\.$/, "")).join("; ")}.`, "error");
          // Go to the first number that is wrong, ready to be typed again.
          const wrong = [...rowViews.values()].find((v) => v.li.querySelector(".row-note[data-tone=error]") && v.li.classList.contains("on"));
          wrong?.li.scrollIntoView({ block: "center" });
          wrong?.input.focus();
          return;
        }

        const things = new Set(list.map((l) => l.itemId)).size;
        const message = {
          handout: `Visit saved: ${plural(things, "item")} handed out.`,
          receive: `Delivery saved: ${plural(things, "item")} added.`,
          discard: `Saved: ${plural(things, "item")} thrown out.`,
          count: r.transactions.length ? `Count saved: ${fmtNum(r.transactions.length)} corrected, ${fmtNum(r.unchanged)} already right.` : `Count saved: all ${fmtNum(things)} matched.`,
        }[mode] + (moved ? ` ${plural(moved, "number")} allowed for food logged since you counted.` : "");
        const at = mode;
        const saved = c;
        // The list is emptied before the page redraws, and comes back if the save is undone.
        carts[at] = emptyCart();
        const ok = ctx.act(
          (d) => {
            d.items = r.items;
            d.transactions = [...d.transactions, ...r.transactions];
          },
          message,
          () => {
            if (!carts[at].lines.length) carts[at] = saved;
            saveDraft();
          }
        );
        if (!ok) {
          carts[at] = saved;
          render();
          return setStatus("Not saved. See the message at the top of the page.", "error");
        }
        saveDraft();
        picked = false;
        query = "";
        $("#log-search").value = "";
        showNotes([]);
        flash($("#log-status"), "");
        render();
        $("#main").scrollIntoView({ block: "start" });
      }

      function clearList() {
        const saved = cart();
        const at = mode;
        carts[at] = emptyCart();
        picked = false;
        saveDraft();
        flash($("#log-status"), "");
        showNotes([]);
        render();
        toast("List cleared.", {
          undo: () => {
            carts[at] = saved;
            saveDraft();
            render();
          },
        });
      }

      // ---------- wiring ----------
      $("#log-source").replaceChildren(...G.SOURCES.map((s) => el("option", { value: s, text: s })));
      $("#log-reason").replaceChildren(...G.DISCARD_REASONS.map((s) => el("option", { value: s, text: s })));
      const bind = (sel, key) =>
        $(sel).addEventListener("input", (e) => {
          cart()[key] = e.target.value;
          saveSoon();
        });
      bind("#log-source", "source");
      bind("#log-reason", "reason");
      bind("#log-note", "note");
      bind("#log-people", "people");
      $("#log-date").addEventListener("change", (e) => {
        cart().date = e.target.value === today() ? "" : e.target.value;
        saveSoon();
        if (mode === "handout") renderRows(); // what counts as past its date depends on the day
      });
      const people = (d) => {
        const n = Math.min(G.MAX_HOUSEHOLD, Math.max(0, (Number($("#log-people").value) || 0) + d));
        $("#log-people").value = cart().people = n ? String(n) : "";
        household();
        saveSoon();
      };
      $("#log-people").addEventListener("input", household);
      $("#people-less").addEventListener("click", () => people(-1));
      $("#people-more").addEventListener("click", () => people(1));
      $("#log-location").addEventListener("change", (e) => {
        place = e.target.value;
        limit = PAGE;
        renderRows();
      });
      $("#log-search").addEventListener("input", (e) => {
        query = e.target.value;
        picked = false;
        limit = PAGE;
        renderRows();
      });
      $("#log-search").addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault(); // never save the whole list from the search box
        // A USB scanner types the digits and presses Enter.
        const code = L.cleanBarcode(e.target.value);
        if (code) {
          query = e.target.value = "";
          if (!addBarcode(code, (t, tone) => toast(t, { tone }))) startScan(code);
          return;
        }
        rowViews.values().next().value?.input.focus();
      });
      $("#log-scan").addEventListener("click", () => startScan(""));
      $("#log-type").addEventListener("click", () => toggleTypebox($("#log-typebox").hidden));
      $("#log-read").addEventListener("click", readTypedList);
      $("#view-all").addEventListener("click", () => {
        picked = false;
        renderRows();
      });
      $("#view-picked").addEventListener("click", () => {
        picked = true;
        query = "";
        $("#log-search").value = "";
        renderRows();
      });
      $("#log-clear").addEventListener("click", clearList);
      $("#log-form").addEventListener("submit", (e) => {
        e.preventDefault();
        save();
      });
      for (const type of ["input", "click"]) $("#log-form").addEventListener(type, clearToast);
      // Enter in a quantity box moves on to the next item instead of saving half a list.
      $("#log-form").addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.target.tagName !== "INPUT" || e.defaultPrevented) return;
        e.preventDefault();
        if (!e.target.closest(".row-controls")) return e.target.blur();
        const inputs = [...document.querySelectorAll("#log-rows .row-controls input")];
        const next = inputs[inputs.indexOf(e.target) + 1];
        if (next) next.focus();
        else e.target.blur();
      });

      return {
        render,
        mode: () => mode,
        show(next) {
          if (!MODES[next]) return;
          if (next !== mode) {
            mode = next;
            query = "";
            $("#log-search").value = "";
            picked = false;
            place = "";
            limit = PAGE;
            toggleTypebox(false);
            showNotes([]);
            flash($("#log-status"), "");
          }
          render();
        },
        /** Lines read from a delivery slip or a photo, for someone to check and save. */
        fill(next, lines, dropped) {
          this.show(next);
          addLines(lines, dropped);
        },
        /** Jump here with one item already found. */
        focusItem(next, item) {
          this.show(next);
          query = item.name;
          $("#log-search").value = item.name;
          picked = false;
          renderRows();
          const row = [...rowViews].find(([key]) => key === item.id || key.startsWith(item.id + "|"));
          row?.[1].input.focus();
        },
        /** Unfinished lists, for a reminder on the home screen: [{ mode, noun, count }]. */
        unfinished: () =>
          Object.keys(MODES)
            .map((m) => ({ mode: m, noun: MODES[m].noun, count: new Set(carts[m].lines.filter((l) => l.quantity !== "" && Number(l.quantity) !== 0).map((l) => l.itemId)).size }))
            .filter((x) => x.count),
        reset() {
          carts = S.normalizeDraft({});
          saveDraft();
          render();
        },
      };
    },
  };
})(window);
