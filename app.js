/*
 * Pantry Inventory Tracker: browser UI.
 *
 * Rules live in logic.js / ledger.js / storage.js; this file only wires them
 * to the page. All rendering uses textContent / createElement (never
 * innerHTML with data), so text from a CSV or backup can't inject markup.
 */
(function () {
  "use strict";
  // Refuse to run inside someone else's frame (clickjacking). A meta CSP
  // can't set frame-ancestors, so this is the fallback on static hosting.
  if (window.top !== window.self) {
    document.documentElement.hidden = true;
    return;
  }
  const L = window.PantryLogic;
  const G = window.PantryLedger;
  const S = window.PantryStorage;

  // ---------- storage ----------
  function memoryBackend() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  }
  let backend;
  let storageWarning = "";
  try {
    backend = window.localStorage;
    backend.getItem(S.KEY);
  } catch {
    backend = memoryBackend();
    storageWarning = "This browser is blocking storage, so nothing you enter will be saved after you close the page.";
  }
  const store = S.createStore(backend);

  const state = { data: S.emptyData(), readOnly: false, lastRaw: null };
  const now = () => new Date();
  const todayStr = () => L.formatDate(now());

  function loadState() {
    const r = store.load();
    state.data = r.data;
    state.readOnly = !!r.readOnly;
    state.lastRaw = r.raw ?? null;
    const msgs = [storageWarning, ...r.warnings].filter(Boolean);
    if (r.migrated) msgs.push("Your data was upgraded to the new format. Export a backup when you get a chance.");
    if (msgs.length) showBanner(msgs.join(" "), r.readOnly ? "error" : "info");
  }

  let askedPersist = false;
  /** Save state. Returns false (and shows why) if saving failed. */
  function persist(force) {
    if (force) state.readOnly = false;
    if (state.readOnly) {
      showBanner("Changes are disabled because this data came from a newer version of the app.", "error");
      return false;
    }
    const r = store.save(state.data);
    if (!r.ok) {
      showBanner(r.error, "error");
      return false;
    }
    state.lastRaw = r.raw;
    if (!askedPersist && navigator.storage && navigator.storage.persist) {
      askedPersist = true;
      navigator.storage.persist().catch(() => {});
    }
    return true;
  }

  /** Apply a change to a copy of the data and keep it only if it saved. */
  function commit(mutator) {
    // If another tab saved since we last read, reload instead of overwriting its change.
    if (!state.readOnly && store.peek() !== state.lastRaw) {
      loadState();
      fillSettings();
      renderAll();
      showBanner("The data was changed in another tab or window, so this page reloaded it. Please make your change again.", "error");
      return false;
    }
    document.querySelector("#confirm-restore")?.remove();
    document.querySelector("#confirm-import")?.remove();
    const before = state.data;
    state.data = { ...state.data };
    mutator(state.data);
    if (!persist()) {
      state.data = before;
      renderAll();
      return false;
    }
    renderAll();
    return true;
  }

  // Another tab changed the data: reload so tabs don't overwrite each other.
  window.addEventListener("storage", (e) => {
    if (e.key !== S.KEY && e.key !== null) return;
    loadState();
    fillSettings();
    renderAll();
    showBanner("Data was updated in another tab or window. This page now shows the latest.", "info");
  });

  // ---------- helpers ----------
  const $ = (sel) => document.querySelector(sel);
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else if (k === "value") node.value = v;
        else node.setAttribute(k, v === true ? "" : v);
      }
    }
    for (const c of children) if (c != null && c !== false) node.append(c);
    return node;
  }
  const SVG_NS = "http://www.w3.org/2000/svg";
  function svg(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    for (const c of children) if (c != null) node.append(c);
    return node;
  }
  function fmtNum(n) {
    return Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  function plural(n, one, many) {
    return `${fmtNum(n)} ${n === 1 ? one : many || one + "s"}`;
  }
  function flash(node, text, tone) {
    node.textContent = text;
    node.dataset.tone = tone || "ok";
  }
  function showBanner(text, tone) {
    const b = $("#banner");
    b.replaceChildren(el("span", { text }), el("button", { type: "button", class: "link", text: "Dismiss", onclick: () => (b.hidden = true) }));
    b.dataset.tone = tone || "info";
    b.hidden = false;
  }
  function announce(text) {
    const live = $("#sr-status");
    live.textContent = "";
    setTimeout(() => (live.textContent = text), 50);
  }
  /** Two-click confirm without a blocking dialog. Returns true on the second click. */
  function armed(btn, confirmText) {
    if (btn.dataset.armed === "1") {
      btn.dataset.armed = "";
      btn.textContent = btn.dataset.label;
      if (btn.dataset.aria) btn.setAttribute("aria-label", btn.dataset.aria);
      return true;
    }
    btn.dataset.label = btn.textContent;
    btn.dataset.aria = btn.getAttribute("aria-label") || "";
    btn.dataset.armed = "1";
    btn.textContent = confirmText;
    if (btn.dataset.aria) btn.setAttribute("aria-label", `${confirmText}: ${btn.dataset.aria}`);
    announce(`Press again to confirm: ${btn.dataset.aria || btn.dataset.label}.`);
    setTimeout(() => {
      if (btn.dataset.armed === "1") {
        btn.dataset.armed = "";
        btn.textContent = btn.dataset.label;
        if (btn.dataset.aria) btn.setAttribute("aria-label", btn.dataset.aria);
      }
    }, 6000);
    return false;
  }
  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const a = el("a", { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 0);
  }
  const itemById = (id) => state.data.items.find((i) => i.id === id);

  const STATUS_LABEL = {
    expired: "Past use-by",
    "past-best-by": "Past best-by",
    soon: "Distribute first",
    watch: "Watch",
    out: "Out of stock",
    low: "Low",
  };
  function badges(item, when) {
    const out = [];
    const e = L.expiryStatus(item, when || now(), state.data.settings);
    if (STATUS_LABEL[e]) out.push(el("span", { class: `badge ${e}`, text: STATUS_LABEL[e] }));
    const s = L.stockStatus(item, state.data.settings);
    if (STATUS_LABEL[s]) out.push(el("span", { class: `badge ${s}`, text: STATUS_LABEL[s] }));
    if (!out.length) out.push(el("span", { class: "badge ok", text: "OK" }));
    return out;
  }
  function dateText(item) {
    if (!item.expires) return "No date";
    const d = L.daysUntil(item.expires, now());
    const rel = d === 0 ? "today" : d > 0 ? `in ${plural(d, "day")}` : `${plural(-d, "day")} ago`;
    return `${item.dateType === "use-by" ? "Use by" : "Best by"} ${item.expires} (${rel})`;
  }
  const fmtQty = (item) => `${fmtNum(item.quantity)} ${item.unit}`;

  // ---------- tabs ----------
  const TABS = ["dashboard", "handout", "stock", "inventory", "reports", "donations", "settings"];
  function showTab(name, focus) {
    document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== name));
    document.querySelectorAll(".tab").forEach((t) => {
      if (t.dataset.tab === name) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    if (name === "donations") renderDonations(true);
    if (name === "reports") renderReports();
    if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
    if (focus) $("#main").focus();
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab, true)));
  window.addEventListener("hashchange", () => {
    const h = location.hash.slice(1);
    if (TABS.includes(h)) showTab(h);
  });

  // ---------- dashboard ----------
  function card(num, label, tone) {
    return el("div", { class: `card ${tone || ""}` }, el("div", { class: "num", text: String(num) }), el("div", { class: "lbl", text: label }));
  }
  function fillList(ul, items, render, emptyText) {
    ul.replaceChildren(...(items.length ? items.map((i) => el("li", null, ...render(i))) : [el("li", { class: "hint", text: emptyText })]));
  }
  function renderDashboard() {
    const r = L.buildReport(state.data.items, now(), state.data.settings);
    $("#summary-cards").replaceChildren(
      card(r.total, "Items tracked"),
      card(r.expired.length, "Past use-by: pull now", "red"),
      card(r.soon.length + r.pastBestBy.length, "Distribute first", "amber"),
      card(r.out.length, "Out of stock", "red"),
      card(r.low.length, "Running low", "amber"),
      card(r.watch.length, `Expiring in ${state.data.settings.watchDays} days`, "blue")
    );
    fillList(
      $("#expiry-list"),
      [...r.expired, ...r.pastBestBy, ...r.soon],
      (i) => [
        el("strong", { text: i.name }),
        " ",
        ...badges(i),
        el("div", { class: "meta", text: `${fmtQty(i)} · ${dateText(i)}${i.location ? " · " + i.location : ""}` }),
      ],
      "Nothing past date or expiring soon."
    );
    fillList(
      $("#low-list"),
      [...r.out, ...r.low],
      (i) => [el("strong", { text: i.name }), " ", ...badges(i), el("div", { class: "meta", text: `Have ${fmtQty(i)} · target ${fmtNum(i.par)}` })],
      "Nothing is running low."
    );
    $("#watch-days-label").textContent = state.data.settings.watchDays;
    fillList(
      $("#watch-list"),
      r.watch,
      (i) => [el("strong", { text: i.name }), el("div", { class: "meta", text: `${fmtQty(i)} · ${dateText(i)}` })],
      "Nothing else expiring in this window."
    );
    $("#getting-started").hidden = state.data.items.length > 0;
  }

  // ---------- hand out ----------
  const visitForm = $("#visit-form");
  const visitQty = new Map(); // itemId -> entered quantity, kept while filtering

  function renderHandout() {
    if (!visitForm.elements.date.value) visitForm.elements.date.value = todayStr();
    visitForm.elements.date.max = todayStr();
    const q = $("#visit-search").value.trim().toLowerCase();
    const when = L.parseDate(visitForm.elements.date.value) || now();
    const all = G.pickList(state.data.items, when);
    const list = all.filter((i) => !q || `${i.name} ${i.category} ${i.location}`.toLowerCase().includes(q));
    for (const id of [...visitQty.keys()]) if (!itemById(id)) visitQty.delete(id);
    $("#visit-body").replaceChildren(
      ...list.map((i) => {
        const inputId = `give-${i.id}`;
        const exp = L.expiryStatus(i, when, state.data.settings);
        return el(
          "tr",
          null,
          el(
            "td",
            { "data-label": "Item" },
            el("label", { for: inputId, class: "plain" }, el("strong", { text: i.name })),
            el("div", { class: "hint", text: [i.category, i.location].filter(Boolean).join(" · ") })
          ),
          el("td", { "data-label": "On hand", text: fmtQty(i) }),
          el(
            "td",
            { "data-label": "Date" },
            ...(STATUS_LABEL[exp] ? [el("span", { class: `badge ${exp}`, text: STATUS_LABEL[exp] })] : []),
            el("div", { class: "hint", text: i.expires || "No date" })
          ),
          el(
            "td",
            { "data-label": "Give" },
            el("input", {
              id: inputId,
              type: "number",
              min: "0",
              max: String(i.quantity),
              step: "any",
              inputmode: "decimal",
              class: "qty",
              value: visitQty.get(i.id) || "",
              "data-item": i.id,
              oninput: (e) => {
                const v = e.target.value.trim();
                if (v === "" || Number(v) === 0) visitQty.delete(i.id);
                else visitQty.set(i.id, v);
                updateVisitTotal();
              },
            })
          )
        );
      })
    );
    $("#visit-empty").hidden = all.length > 0;
    updateVisitTotal();
  }
  function updateVisitTotal() {
    let n = 0;
    for (const v of visitQty.values()) n += Number(v) || 0;
    $("#visit-total").textContent = visitQty.size ? `${plural(visitQty.size, "item")} selected, ${fmtNum(n)} in total` : "";
  }
  $("#visit-search").addEventListener("input", renderHandout);
  visitForm.elements.date.addEventListener("change", renderHandout);
  visitForm.addEventListener("reset", () => {
    visitQty.clear();
    setTimeout(() => {
      visitForm.elements.date.value = todayStr();
      renderHandout();
    });
  });
  visitForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const lines = [...visitQty.entries()].map(([itemId, quantity]) => ({ itemId, quantity }));
    const r = G.recordVisit(
      state.data.items,
      { lines, householdSize: visitForm.elements.householdSize.value.trim(), date: visitForm.elements.date.value },
      now()
    );
    const status = $("#visit-status");
    if (r.errors.length) return flash(status, "Not saved: " + r.errors.join("; "), "error");
    const ok = commit((d) => {
      d.items = r.items;
      d.transactions = [...d.transactions, ...r.transactions];
    });
    if (!ok) return flash(status, "Not saved. See the message at the top of the page.", "error");
    visitQty.clear();
    visitForm.elements.householdSize.value = "";
    $("#visit-search").value = "";
    renderHandout();
    flash(status, `Visit recorded: ${plural(r.transactions.length, "item")} handed out. Ready for the next household.`);
  });

  // ---------- stock in / out ----------
  const moveForm = $("#move-form");
  $("#move-source").replaceChildren(...G.SOURCES.map((s) => el("option", { value: s, text: s })));
  $("#move-reason").replaceChildren(...G.DISCARD_REASONS.map((s) => el("option", { value: s, text: s })));
  const moveType = () => moveForm.elements.type.value;

  function renderMoveForm() {
    const sel = $("#move-item");
    const keep = sel.value;
    const items = [...state.data.items].sort((a, b) => a.name.localeCompare(b.name));
    sel.replaceChildren(
      el("option", { value: "", text: items.length ? "Choose an item" : "Add items under Inventory first" }),
      ...items.map((i) => el("option", { value: i.id, text: `${i.name} (${fmtQty(i)})` }))
    );
    if (keep && itemById(keep)) sel.value = keep;
    if (!moveForm.elements.date.value) moveForm.elements.date.value = todayStr();
    moveForm.elements.date.max = todayStr();
    const type = moveType();
    $("#move-qty-label").textContent = { receive: "Quantity received", discard: "Quantity thrown out", adjust: "Counted on the shelf" }[type];
    document.querySelectorAll("#move-form .for-receive").forEach((n) => (n.hidden = type !== "receive"));
    document.querySelectorAll("#move-form .for-discard").forEach((n) => (n.hidden = type !== "discard"));
    updateMoveHint();
  }
  function updateMoveHint() {
    const item = itemById($("#move-item").value);
    const hint = $("#move-hint");
    if (!item) return (hint.textContent = "");
    const f = moveForm.elements;
    const qty = Number(f.quantity.value);
    let text = `On hand: ${fmtQty(item)}.`;
    if (moveType() === "receive" && item.lbsPerUnit && qty > 0 && !f.lbs.value) {
      text += ` About ${fmtNum(qty * item.lbsPerUnit)} lbs at ${fmtNum(item.lbsPerUnit)} lbs each.`;
    }
    if (moveType() === "adjust" && f.quantity.value !== "" && Number.isFinite(qty)) {
      const diff = qty - item.quantity;
      text += diff === 0 ? " No change." : ` This records ${diff > 0 ? "+" : ""}${fmtNum(diff)} ${item.unit}.`;
    }
    hint.textContent = text;
  }
  moveForm.addEventListener("change", (e) => {
    if (e.target.name === "type") renderMoveForm();
    else updateMoveHint();
  });
  moveForm.elements.quantity.addEventListener("input", updateMoveHint);
  moveForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = moveForm.elements;
    const type = moveType();
    const input = {
      type,
      itemId: f.itemId.value,
      quantity: f.quantity.value,
      date: f.date.value,
      note: f.note.value,
      source: type === "receive" ? f.source.value : "",
      lbs: type === "receive" ? f.lbs.value.trim() : "",
      reason: type === "discard" ? f.reason.value : "",
    };
    const status = $("#move-status");
    if (!input.itemId) return flash(status, "Choose an item first.", "error");
    const r = G.recordMovement(state.data.items, input, now());
    if (r.errors.length) return flash(status, "Not saved: " + r.errors.join("; "), "error");
    const ok = commit((d) => {
      d.items = r.items;
      d.transactions = [...d.transactions, r.transaction];
    });
    if (!ok) return flash(status, "Not saved. See the message at the top of the page.", "error");
    const t = r.transaction;
    flash(status, `Saved: ${G.TYPES[t.type].label.toLowerCase()} ${fmtNum(Math.abs(t.delta))} ${t.unit} of ${t.itemName}.`);
    f.quantity.value = "";
    f.lbs.value = "";
    f.note.value = "";
    updateMoveHint();
  });

  function describe(t) {
    if (t.type === "receive") return `From ${t.source}`;
    if (t.type === "discard") return t.reason;
    if (t.type === "distribute") return t.householdSize ? `Household of ${t.householdSize}` : "Household visit";
    return "";
  }
  function renderHistory() {
    const recent = [...state.data.transactions]
      .sort((a, b) => b.date.localeCompare(a.date) || b.recordedAt.localeCompare(a.recordedAt))
      .slice(0, 50);
    $("#history-body").replaceChildren(
      ...recent.map((t) => {
        const isVisit = t.type === "distribute";
        const btn = el("button", {
          type: "button",
          class: "danger small",
          text: isVisit ? "Undo visit" : "Undo",
          "aria-label": `${isVisit ? "Undo the visit that included" : "Undo"} ${t.itemName} on ${t.date}`,
          onclick: (e) => {
            if (!armed(e.currentTarget, "Confirm undo")) return;
            const r = G.undoTransaction(state.data.items, state.data.transactions, t.id);
            if (r.errors.length) return showBanner(r.errors.join("; "), "error");
            commit((d) => {
              d.items = r.items;
              d.transactions = r.transactions;
            });
          },
        });
        return el(
          "tr",
          null,
          el("td", { "data-label": "Date", text: t.date }),
          el("td", { "data-label": "What", text: G.TYPES[t.type].label }),
          el("td", { "data-label": "Item", text: t.itemName }),
          el("td", { "data-label": "Change", class: t.delta < 0 ? "neg" : "pos", text: `${t.delta > 0 ? "+" : ""}${fmtNum(t.delta)} ${t.unit}` }),
          el("td", { "data-label": "Lbs", text: t.lbs ? fmtNum(t.lbs) : "—" }),
          el("td", { "data-label": "Details", text: [describe(t), t.note].filter(Boolean).join(" · ") }),
          el("td", { class: "rowbtns" }, btn)
        );
      })
    );
    $("#history-empty").hidden = recent.length > 0;
  }

  // ---------- inventory ----------
  const form = $("#item-form");
  $("#category-select").replaceChildren(...L.CATEGORIES.map((c) => el("option", { value: c, text: c })));

  function renderInventory() {
    const q = $("#search").value.trim().toLowerCase();
    const filter = $("#filter").value;
    const s = state.data.settings;
    const rows = L.sortByExpiry(state.data.items).filter((i) => {
      if (q && !`${i.name} ${i.category} ${i.location} ${i.notes}`.toLowerCase().includes(q)) return false;
      const e = L.expiryStatus(i, now(), s);
      const st = L.stockStatus(i, s);
      const expFlag = ["expired", "past-best-by", "soon"].includes(e);
      const stockFlag = st === "out" || st === "low";
      if (filter === "flagged") return expFlag || stockFlag;
      if (filter === "expiry") return expFlag || e === "watch";
      if (filter === "low") return stockFlag;
      return true;
    });
    $("#inventory-body").replaceChildren(
      ...rows.map((i) =>
        el(
          "tr",
          null,
          el("td", { "data-label": "Item" }, el("strong", { text: i.name }), i.notes ? el("div", { class: "hint", text: i.notes }) : null),
          el("td", { "data-label": "Category", text: i.category }),
          el("td", { "data-label": "Qty", text: fmtQty(i) }),
          el("td", { "data-label": "Par", text: i.par ? fmtNum(i.par) : "—" }),
          el("td", { "data-label": "Date", text: dateText(i) }),
          el("td", { "data-label": "Status" }, ...badges(i)),
          el("td", { "data-label": "Location", text: i.location || "—" }),
          el(
            "td",
            { class: "rowbtns" },
            el("button", { type: "button", class: "small", text: "Receive", "aria-label": `Receive ${i.name}`, onclick: () => startMove(i.id, "receive") }),
            el("button", { type: "button", class: "small", text: "Edit", "aria-label": `Edit ${i.name}`, onclick: () => startEdit(i.id) }),
            el("button", {
              type: "button",
              class: "small danger",
              text: "Remove",
              "aria-label": `Remove ${i.name}`,
              onclick: (ev) => {
                if (!armed(ev.currentTarget, "Confirm")) return;
                commit((d) => {
                  d.items = d.items.filter((x) => x.id !== i.id);
                });
              },
            })
          )
        )
      )
    );
    $("#inventory-empty").hidden = state.data.items.length > 0;
  }

  function startMove(itemId, type) {
    moveForm.elements.type.value = type;
    renderMoveForm();
    $("#move-item").value = itemId;
    updateMoveHint();
    showTab("stock");
    moveForm.elements.quantity.focus();
  }
  function startEdit(id) {
    const item = itemById(id);
    if (!item) return;
    for (const [k, v] of Object.entries(item)) if (form.elements[k]) form.elements[k].value = k === "lbsPerUnit" && !v ? "" : v;
    form.elements.origQuantity.value = String(item.quantity);
    $("#form-title").textContent = `Edit: ${item.name}`;
    $("#save-btn").textContent = "Save changes";
    $("#cancel-edit").hidden = false;
    flash($("#form-status"), "");
    form.scrollIntoView({ behavior: "smooth" });
    form.elements.name.focus();
  }
  function resetForm() {
    form.reset();
    form.elements.id.value = "";
    form.elements.origQuantity.value = "";
    $("#form-title").textContent = "Add an item";
    $("#save-btn").textContent = "Add item";
    $("#cancel-edit").hidden = true;
  }
  $("#cancel-edit").addEventListener("click", resetForm);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const raw = Object.fromEntries(new FormData(form).entries());
    const status = $("#form-status");
    const { item, errors } = L.normalizeItem(raw);
    if (errors.length) return flash(status, "Please fix: " + errors.join("; "), "error");
    const existing = raw.id ? itemById(raw.id) : null;
    if (raw.id && !existing) return flash(status, "That item was removed (maybe in another tab). Nothing was saved.", "error");
    // Quantity changes go through the ledger so they show in the history (D5).
    // Only treat the quantity as changed if the volunteer edited it, so stock
    // moved since the form was opened isn't silently reverted.
    const typedQty = String(raw.quantity).trim() !== String(raw.origQuantity).trim();
    const targetQty = existing && !typedQty ? existing.quantity : item.quantity;
    const base = { ...item, quantity: existing ? existing.quantity : 0 };
    let items = existing ? state.data.items.map((i) => (i.id === base.id ? base : i)) : [...state.data.items, base];
    let tx = null;
    if (targetQty !== base.quantity) {
      const r = G.recordMovement(items, { type: "adjust", itemId: base.id, quantity: targetQty, note: existing ? "Edited count" : "Starting count" }, now());
      if (r.errors.length) return flash(status, "Please fix: " + r.errors.join("; "), "error");
      items = r.items;
      tx = r.transaction;
    }
    const ok = commit((d) => {
      d.items = items;
      if (tx) d.transactions = [...d.transactions, tx];
    });
    if (!ok) return flash(status, "Not saved. See the message at the top of the page.", "error");
    resetForm();
    flash(status, `${existing ? "Saved" : "Added"} ${item.name}.`);
  });
  $("#search").addEventListener("input", renderInventory);
  $("#filter").addEventListener("change", renderInventory);
  $("#print-inventory").addEventListener("click", () => window.print());

  // ---------- reports ----------
  const reportForm = $("#report-form");
  function presetRange(preset) {
    const d = now();
    const y = d.getFullYear();
    const m = d.getMonth();
    const f = L.formatDate;
    switch (preset) {
      case "this-month":
        return { from: f(new Date(y, m, 1)), to: f(d) };
      case "last-month":
        return { from: f(new Date(y, m - 1, 1)), to: f(new Date(y, m, 0)) };
      case "last-30":
        return { from: f(new Date(y, m, d.getDate() - 29)), to: f(d) };
      case "this-year":
        return { from: f(new Date(y, 0, 1)), to: f(d) };
      default:
        return { from: "", to: "" };
    }
  }
  reportForm.addEventListener("change", (e) => {
    if (e.target.name === "preset") {
      if (e.target.value !== "custom") {
        const r = presetRange(e.target.value);
        reportForm.elements.from.value = r.from;
        reportForm.elements.to.value = r.to;
      }
    } else {
      reportForm.elements.preset.value = "custom";
    }
    renderReports();
  });
  reportForm.addEventListener("submit", (e) => e.preventDefault());
  function currentRange() {
    const from = reportForm.elements.from.value;
    const to = reportForm.elements.to.value;
    return from && to && from > to ? { from: to, to: from } : { from, to };
  }
  function tableRows(tbody, rows, cols, emptyText) {
    tbody.replaceChildren(
      ...(rows.length
        ? rows.map((r) => el("tr", null, ...cols.map((c) => el("td", { text: c(r) }))))
        : [el("tr", null, el("td", { colspan: String(cols.length), class: "hint", text: emptyText }))])
    );
  }
  function fillWeeks(weekly, range) {
    if (!weekly.length) return [];
    const start = G.weekStart(range.from || weekly[0].week);
    const end = G.weekStart(range.to || todayStr());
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
  function renderChart(weeks) {
    const host = $("#weekly-chart");
    weeks = weeks.slice(-26);
    if (!weeks.some((w) => w.visits || w.quantity)) {
      return host.replaceChildren(el("p", { class: "hint", text: "No hand-outs recorded in this period." }));
    }
    const W = 640;
    const H = 220;
    const pad = { l: 36, r: 8, t: 12, b: 40 };
    const max = Math.max(1, ...weeks.map((w) => w.visits));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * Math.ceil(max / step);
    const bw = (W - pad.l - pad.r) / weeks.length;
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
    const grid = [];
    for (let v = 0; v <= top; v += step) {
      grid.push(svg("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: "grid" }));
      grid.push(svg("text", { x: pad.l - 6, y: y(v) + 4, class: "axis", "text-anchor": "end" }, String(v)));
    }
    const labelEvery = Math.ceil(weeks.length / 8);
    const bars = weeks.map((w, idx) => {
      const x = pad.l + idx * bw;
      const h = Math.max(0, y(0) - y(w.visits));
      const label = `Week of ${w.week}: ${plural(w.visits, "visit")}, ${plural(w.quantity, "item")}${w.lbs ? `, ${fmtNum(w.lbs)} lbs` : ""}`;
      return svg(
        "g",
        { class: "bar", tabindex: "0", role: "img", "aria-label": label },
        svg("title", {}, label),
        svg("rect", { x, y: pad.t, width: bw, height: H - pad.t - pad.b, class: "hit" }),
        h > 0 ? svg("rect", { x: x + bw * 0.18, y: y(0) - h, width: bw * 0.64, height: h, rx: Math.min(4, h / 2), class: "fill" }) : null,
        idx % labelEvery === 0 ? svg("text", { x: x + bw / 2, y: H - pad.b + 16, class: "axis", "text-anchor": "middle" }, w.week.slice(5)) : null
      );
    });
    host.replaceChildren(
      svg(
        "svg",
        { viewBox: `0 0 ${W} ${H}`, class: "barchart", role: "group", "aria-label": "Household visits per week" },
        ...grid,
        svg("line", { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: "baseline" }),
        ...bars,
        svg("text", { x: pad.l, y: H - 6, class: "axis" }, "Household visits, by week starting (month-day)")
      )
    );
  }
  function renderReports() {
    const preset = reportForm.elements.preset.value;
    if (preset !== "custom") {
      const r = presetRange(preset);
      reportForm.elements.from.value = r.from;
      reportForm.elements.to.value = r.to;
    }
    const range = currentRange();
    const r = G.buildActivityReport(state.data.transactions, range);
    $("#report-range").textContent =
      range.from || range.to ? `Showing ${range.from || "the beginning"} to ${range.to || "today"}.` : "Showing all recorded activity.";
    const lbs = (n) => (n ? `${fmtNum(n)} lbs` : "no weights");
    $("#report-cards").replaceChildren(
      card(fmtNum(r.distributed.visits), "Household visits"),
      card(fmtNum(r.distributed.people), `People in those households${r.distributed.visitsWithSize < r.distributed.visits ? " (where given)" : ""}`),
      card(fmtNum(r.distributed.quantity), `Items handed out · ${lbs(r.distributed.lbs)}`, "blue"),
      card(fmtNum(r.received.quantity), `Items received · ${lbs(r.received.lbs)}`),
      card(fmtNum(r.discarded.quantity), `Items thrown out · ${lbs(r.discarded.lbs)}`, r.discarded.quantity ? "amber" : "")
    );
    const weeks = fillWeeks(r.weekly, range);
    renderChart(weeks);
    tableRows($("#weekly-body"), weeks, [(w) => w.week, (w) => fmtNum(w.visits), (w) => fmtNum(w.quantity), (w) => fmtNum(w.lbs)], "No hand-outs.");
    tableRows($("#by-source"), r.received.bySource, [(x) => x.key, (x) => fmtNum(x.count), (x) => fmtNum(x.quantity), (x) => fmtNum(x.lbs)], "Nothing received.");
    tableRows($("#by-category"), r.distributed.byCategory, [(x) => x.key, (x) => fmtNum(x.quantity), (x) => fmtNum(x.lbs)], "Nothing handed out.");
    tableRows($("#in-by-category"), r.received.byCategory, [(x) => x.key, (x) => fmtNum(x.quantity), (x) => fmtNum(x.lbs)], "Nothing received.");
    tableRows($("#by-reason"), r.discarded.byReason, [(x) => x.key, (x) => fmtNum(x.quantity), (x) => fmtNum(x.lbs)], "Nothing thrown out.");
  }
  $("#print-report").addEventListener("click", () => window.print());
  $("#export-history").addEventListener("click", () => {
    const range = currentRange();
    download(`pantry-history-${range.from || "start"}-to-${range.to || todayStr()}.csv`, G.transactionsToCSV(state.data.transactions, range), "text/csv");
  });

  // ---------- donations ----------
  $("#audience-select").replaceChildren(...Object.entries(L.AUDIENCES).map(([k, a]) => el("option", { value: k, text: a.label })));
  const donationForm = $("#donation-form");
  const currentNeeds = () => L.needsList(state.data.items, now(), state.data.settings);
  function draftOptions() {
    const s = state.data.settings;
    return {
      pantryName: s.pantryName || "our food pantry",
      contactName: s.contactName,
      contactInfo: s.contactInfo,
      audience: donationForm.elements.audience.value,
      dropOff: donationForm.elements.dropOff.value.trim(),
    };
  }
  function renderDonations(rebuildDraft) {
    const needs = currentNeeds();
    fillList(
      $("#needs-list"),
      needs,
      (n) => [
        el("strong", { text: n.category }),
        " ",
        el("span", { class: `badge ${n.priority === "high" ? "out" : "low"}`, text: n.priority === "high" ? "Urgent" : "Needed" }),
        el("div", { class: "meta", text: n.items.map((i) => `${i.name}: have ${fmtNum(i.have)}, target ${fmtNum(i.par)}`).join(" · ") }),
      ],
      "Everything is at or above its target level."
    );
    if (rebuildDraft) $("#draft").value = L.draftDonationRequest(needs, draftOptions());
  }
  donationForm.addEventListener("change", () => renderDonations(true));
  donationForm.addEventListener("submit", (e) => e.preventDefault());
  $("#regen").addEventListener("click", () => renderDonations(true));
  async function copy(text, label) {
    const status = $("#copy-status");
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = `${label} copied.`;
    } catch {
      $("#draft").select();
      status.textContent = "Copy blocked by the browser. Select the text and press Ctrl+C (Cmd+C on a Mac).";
    }
    setTimeout(() => (status.textContent = ""), 5000);
  }
  $("#copy-draft").addEventListener("click", () => copy($("#draft").value, "Draft"));
  $("#copy-prompt").addEventListener("click", () => copy(L.buildClaudePrompt(currentNeeds(), $("#draft").value, draftOptions()), "Claude prompt"));

  // ---------- settings & data ----------
  const settingsForm = $("#settings-form");
  function fillSettings() {
    const s = state.data.settings;
    const f = settingsForm.elements;
    f.pantryName.value = s.pantryName;
    f.contactName.value = s.contactName;
    f.contactInfo.value = s.contactInfo;
    f.soonDays.value = s.soonDays;
    f.watchDays.value = s.watchDays;
    f.lowStockPct.value = Math.round(s.lowStockRatio * 100);
    $("#pantry-title").textContent = s.pantryName ? `${s.pantryName} Inventory` : "Pantry Inventory Tracker";
    document.title = s.pantryName ? `${s.pantryName} · Pantry Inventory` : "Pantry Inventory Tracker";
    $("#last-backup").textContent = s.lastBackupAt
      ? `Last backup exported ${new Date(s.lastBackupAt).toLocaleString()}.`
      : "No backup exported from this browser yet.";
  }
  settingsForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = settingsForm.elements;
    const next = S.normalizeSettings({
      ...state.data.settings,
      pantryName: f.pantryName.value,
      contactName: f.contactName.value,
      contactInfo: f.contactInfo.value,
      soonDays: f.soonDays.value,
      watchDays: f.watchDays.value,
      lowStockRatio: Number(f.lowStockPct.value) / 100,
    });
    if (!commit((d) => (d.settings = next))) return;
    fillSettings();
    flash($("#settings-status"), "Saved.");
    setTimeout(() => ($("#settings-status").textContent = ""), 3000);
  });

  $("#export-backup").addEventListener("click", () => {
    download(`pantry-backup-${todayStr()}.json`, S.makeBackup(state.data, now()), "application/json");
    commit((d) => (d.settings = { ...d.settings, lastBackupAt: now().toISOString() }));
    fillSettings();
    flash($("#backup-status"), "Backup downloaded. Keep it somewhere safe, like a shared drive.");
  });

  $("#import-backup").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    const status = $("#backup-status");
    if (file.size > S.MAX_BACKUP_BYTES) return flash(status, "That file is too large to be a backup from this app.", "error");
    const r = S.readBackup(await file.text());
    if (r.error) return flash(status, r.error, "error");
    // Restoring replaces everything, so it takes a second, explicit click.
    flash(
      status,
      `"${file.name}" has ${plural(r.data.items.length, "item")} and ${plural(r.data.transactions.length, "history entry", "history entries")}. Restoring replaces everything in this browser.`
    );
    document.querySelector("#confirm-restore")?.remove();
    setTimeout(() => document.querySelector("#confirm-restore")?.remove(), 120000);
    status.append(
      " ",
      el("button", {
        type: "button",
        class: "primary small",
        id: "confirm-restore",
        text: "Replace my data",
        onclick: () => {
          const before = state.data;
          state.data = r.data;
          if (!persist(true)) {
            state.data = before;
            return;
          }
          fillSettings();
          renderAll();
          flash(status, `Restored ${plural(r.data.items.length, "item")}.${r.warnings.length ? " " + r.warnings.join("; ") : ""}`);
        },
      })
    );
  });

  $("#export-csv").addEventListener("click", () => download(`pantry-items-${todayStr()}.csv`, L.toCSV(state.data.items), "text/csv"));

  $("#import-csv").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    const report = $("#import-report");
    report.hidden = false;
    if (file.size > 2 * 1024 * 1024) {
      report.textContent = "That file is over 2 MB, which is too big for an inventory CSV. Nothing was imported.";
      return;
    }
    const { items, errors } = L.itemsFromCSV(await file.text());
    const skipped = errors.length ? `\nSkipped ${plural(errors.length, "row")}:\n` + errors.slice(0, 20).join("\n") : "";
    if (!items.length) {
      report.textContent = "Nothing was imported: no valid rows were found." + skipped;
      return;
    }
    const replace = $("#import-mode").value === "replace";
    const kept = replace ? 0 : state.data.items.filter((i) => !items.some((x) => x.id === i.id)).length;
    if (kept + items.length > S.MAX_ITEMS) {
      report.textContent = `Nothing was imported: the tracker holds at most ${fmtNum(S.MAX_ITEMS)} items.`;
      return;
    }
    const updates = items.filter((i) => itemById(i.id)).length;
    report.textContent =
      `Ready to import ${plural(items.length, "item")} from "${file.name}"` +
      (replace
        ? `. This REPLACES all ${plural(state.data.items.length, "current item")}.`
        : `: ${fmtNum(items.length - updates)} new, ${fmtNum(updates)} updating items with the same id.`) +
      " Quantity changes are recorded as count corrections." +
      skipped;
    document.querySelector("#confirm-import")?.remove();
    setTimeout(() => document.querySelector("#confirm-import")?.remove(), 120000);
    report.after(
      el("button", {
        type: "button",
        class: "primary",
        id: "confirm-import",
        text: replace ? "Replace all items" : "Import",
        onclick: () => {
          let next = replace ? [] : [...state.data.items];
          const txs = [];
          for (const imp of items) {
            const existing = state.data.items.find((i) => i.id === imp.id);
            const base = { ...imp, quantity: existing ? existing.quantity : 0 };
            next = next.some((i) => i.id === base.id) ? next.map((i) => (i.id === base.id ? base : i)) : [...next, base];
            if (imp.quantity !== base.quantity) {
              const r = G.recordMovement(next, { type: "adjust", itemId: base.id, quantity: imp.quantity, note: "Spreadsheet import" }, now());
              if (!r.errors.length) {
                next = r.items;
                txs.push(r.transaction);
              }
            }
          }
          const ok = commit((d) => {
            d.items = next;
            d.transactions = [...d.transactions, ...txs];
          });
          report.textContent = ok ? `Imported ${plural(items.length, "item")}.` + skipped : "Nothing was imported. See the message at the top of the page.";
        },
      })
    );
  });

  function loadSample() {
    const sample = window.PantrySampleData(now());
    const ok = commit((d) => {
      const ids = new Set(sample.items.map((i) => i.id));
      d.items = [...d.items.filter((i) => !ids.has(i.id)), ...sample.items];
      d.transactions = [...d.transactions.filter((t) => !ids.has(t.itemId)), ...sample.transactions];
      if (!d.settings.pantryName) d.settings = { ...d.settings, pantryName: "Sample Community Pantry" };
    });
    if (ok) {
      fillSettings();
      showTab("dashboard", true);
    }
  }
  $("#load-sample").addEventListener("click", loadSample);
  $("#gs-sample").addEventListener("click", loadSample);

  $("#clear-all").addEventListener("click", (ev) => {
    if (!armed(ev.currentTarget, "Click again to delete everything")) return;
    state.data = S.emptyData();
    if (persist(true)) {
      renderAll();
      fillSettings();
      resetForm();
      showBanner("All data was deleted from this browser.", "info");
    } else {
      loadState();
      renderAll();
    }
  });

  // ---------- boot ----------
  function renderAll() {
    renderDashboard();
    renderHandout();
    renderMoveForm();
    renderHistory();
    renderInventory();
    renderDonations(false);
    if (!$("#reports").hidden) renderReports();
  }
  loadState();
  fillSettings();
  renderAll();
  const start = location.hash.slice(1);
  showTab(TABS.includes(start) ? start : "dashboard");
})();
