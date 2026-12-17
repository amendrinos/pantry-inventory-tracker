/*
 * Pantry Inventory Tracker: browser UI.
 * All rendering uses textContent / createElement (never innerHTML with data),
 * so item names from a CSV can't inject markup or script.
 */
(function () {
  "use strict";
  const L = window.PantryLogic;
  const STORE_ITEMS = "pantry.items.v1";
  const STORE_SETTINGS = "pantry.settings.v1";

  // ---------- state ----------
  const state = {
    items: load(STORE_ITEMS, []),
    settings: {
      pantryName: "",
      contactName: "",
      contactInfo: "",
      ...L.DEFAULT_SETTINGS,
      ...load(STORE_SETTINGS, {}),
    },
  };
  // Re-validate anything read from storage.
  state.items = state.items.map((i) => L.normalizeItem(i).item);

  function load(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v ?? fallback;
    } catch {
      return fallback;
    }
  }
  function saveItems() {
    localStorage.setItem(STORE_ITEMS, JSON.stringify(state.items));
  }
  function saveSettings() {
    localStorage.setItem(STORE_SETTINGS, JSON.stringify(state.settings));
  }
  const today = () => new Date();

  // ---------- helpers ----------
  const $ = (sel) => document.querySelector(sel);
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  }
  const STATUS_LABEL = {
    expired: "Past use-by",
    "past-best-by": "Past best-by",
    soon: "Distribute first",
    watch: "Watch",
    out: "Out of stock",
    low: "Low",
  };
  function badges(item) {
    const out = [];
    const e = L.expiryStatus(item, today(), state.settings);
    if (STATUS_LABEL[e]) out.push(el("span", { class: `badge ${e}`, text: STATUS_LABEL[e] }));
    const s = L.stockStatus(item, state.settings);
    if (STATUS_LABEL[s]) out.push(el("span", { class: `badge ${s}`, text: STATUS_LABEL[s] }));
    if (!out.length) out.push(el("span", { class: "badge ok", text: "OK" }));
    return out;
  }
  function dateText(item) {
    if (!item.expires) return "No date";
    const d = L.daysUntil(item.expires, today());
    const rel = d === 0 ? "today" : d > 0 ? `in ${d} day${d === 1 ? "" : "s"}` : `${-d} day${d === -1 ? "" : "s"} ago`;
    return `${item.dateType === "use-by" ? "Use by" : "Best by"} ${item.expires} (${rel})`;
  }
  function fmtQty(item) {
    return `${item.quantity} ${item.unit}`;
  }

  // ---------- tabs ----------
  function showTab(name) {
    document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== name));
    document.querySelectorAll(".tab").forEach((t) => {
      if (t.dataset.tab === name) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    if (name === "donations") renderDonations(true);
    if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));

  // ---------- dashboard ----------
  function renderDashboard() {
    const r = L.buildReport(state.items, today(), state.settings);
    const cards = $("#summary-cards");
    cards.replaceChildren(
      card(r.total, "Items tracked", ""),
      card(r.expired.length, "Past use-by: pull now", "red"),
      card(r.soon.length + r.pastBestBy.length, "Distribute first", "amber"),
      card(r.out.length, "Out of stock", "red"),
      card(r.low.length, "Running low", "amber"),
      card(r.watch.length, `Expiring in ${state.settings.watchDays} days`, "blue")
    );

    fillList($("#expiry-list"), [...r.expired, ...r.pastBestBy, ...r.soon], (i) => [
      el("strong", { text: i.name }),
      " ",
      ...badges(i),
      el("div", { class: "meta", text: `${fmtQty(i)} · ${dateText(i)}${i.location ? " · " + i.location : ""}` }),
    ], "Nothing past date or expiring soon.");

    fillList($("#low-list"), [...r.out, ...r.low], (i) => [
      el("strong", { text: i.name }),
      " ",
      ...badges(i),
      el("div", { class: "meta", text: `Have ${fmtQty(i)} · target ${i.par}` }),
    ], "Nothing is running low.");

    $("#watch-days-label").textContent = state.settings.watchDays;
    fillList($("#watch-list"), r.watch, (i) => [
      el("strong", { text: i.name }),
      el("div", { class: "meta", text: `${fmtQty(i)} · ${dateText(i)}` }),
    ], "Nothing else expiring in this window.");
  }
  function card(num, label, tone) {
    return el("div", { class: `card ${tone}` }, el("div", { class: "num", text: String(num) }), el("div", { class: "lbl", text: label }));
  }
  function fillList(ul, items, render, emptyText) {
    ul.replaceChildren(...(items.length ? items.map((i) => el("li", null, ...render(i))) : [el("li", { class: "hint", text: emptyText })]));
  }

  // ---------- inventory ----------
  const form = $("#item-form");
  $("#category-select").replaceChildren(...L.CATEGORIES.map((c) => el("option", { value: c, text: c })));

  function renderInventory() {
    const q = $("#search").value.trim().toLowerCase();
    const filter = $("#filter").value;
    const rows = L.sortByExpiry(state.items).filter((i) => {
      if (q && !`${i.name} ${i.category} ${i.location} ${i.notes}`.toLowerCase().includes(q)) return false;
      const e = L.expiryStatus(i, today(), state.settings);
      const s = L.stockStatus(i, state.settings);
      const expFlag = ["expired", "past-best-by", "soon"].includes(e);
      const stockFlag = s === "out" || s === "low";
      if (filter === "flagged") return expFlag || stockFlag;
      if (filter === "expiry") return expFlag || e === "watch";
      if (filter === "low") return stockFlag;
      return true;
    });
    $("#inventory-body").replaceChildren(
      ...rows.map((i) =>
        el("tr", null,
          el("td", null, el("strong", { text: i.name }), i.notes ? el("div", { class: "hint", text: i.notes }) : null),
          el("td", { text: i.category }),
          el("td", { text: fmtQty(i) }),
          el("td", { text: i.par ? String(i.par) : "—" }),
          el("td", { text: dateText(i) }),
          el("td", null, ...badges(i)),
          el("td", { text: i.location || "—" }),
          el("td", null,
            el("div", { class: "rowbtns" },
              el("button", { type: "button", text: "−1", title: "Hand out one", "aria-label": `Hand out one ${i.name}`, onclick: () => adjust(i.id, -1) }),
              el("button", { type: "button", text: "+1", title: "Add one", "aria-label": `Add one ${i.name}`, onclick: () => adjust(i.id, 1) }),
              el("button", { type: "button", text: "Edit", onclick: () => startEdit(i.id) }),
              el("button", { type: "button", text: "Remove", class: "danger", onclick: (ev) => removeItem(i.id, ev.currentTarget) })
            )
          )
        )
      )
    );
    $("#inventory-empty").hidden = state.items.length > 0;
  }

  function adjust(id, delta) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    item.quantity = Math.max(0, item.quantity + delta);
    commit();
  }
  function removeItem(id, btn) {
    // Two-step confirm without a blocking dialog.
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Confirm";
      setTimeout(() => { btn.dataset.armed = ""; btn.textContent = "Remove"; }, 3000);
      return;
    }
    state.items = state.items.filter((i) => i.id !== id);
    commit();
  }
  function startEdit(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    for (const [k, v] of Object.entries(item)) if (form.elements[k]) form.elements[k].value = v;
    $("#form-title").textContent = `Edit: ${item.name}`;
    $("#save-btn").textContent = "Save changes";
    $("#cancel-edit").hidden = false;
    form.scrollIntoView({ behavior: "smooth" });
    form.elements.name.focus();
  }
  function resetForm() {
    form.reset();
    form.elements.id.value = "";
    $("#form-title").textContent = "Add an item";
    $("#save-btn").textContent = "Add item";
    $("#cancel-edit").hidden = true;
  }
  $("#cancel-edit").addEventListener("click", resetForm);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const raw = Object.fromEntries(new FormData(form).entries());
    const { item, errors } = L.normalizeItem(raw);
    if (errors.length) {
      $("#form-status").textContent = "Please fix: " + errors.join(", ");
      return;
    }
    $("#form-status").textContent = "";
    const idx = state.items.findIndex((i) => i.id === item.id);
    if (idx >= 0) state.items[idx] = item;
    else state.items.push(item);
    resetForm();
    commit();
  });
  $("#search").addEventListener("input", renderInventory);
  $("#filter").addEventListener("change", renderInventory);

  // ---------- donations ----------
  $("#audience-select").replaceChildren(
    ...Object.entries(L.AUDIENCES).map(([k, a]) => el("option", { value: k, text: a.label }))
  );
  const donationForm = $("#donation-form");

  function currentNeeds() {
    return L.needsList(state.items, today(), state.settings);
  }
  function draftOptions() {
    return {
      pantryName: state.settings.pantryName || "our food pantry",
      contactName: state.settings.contactName,
      contactInfo: state.settings.contactInfo,
      audience: donationForm.elements.audience.value,
      dropOff: donationForm.elements.dropOff.value.trim(),
    };
  }
  function renderDonations(rebuildDraft) {
    const needs = currentNeeds();
    fillList($("#needs-list"), needs, (n) => [
      el("strong", { text: n.category }),
      " ",
      el("span", { class: `badge ${n.priority === "high" ? "out" : "low"}`, text: n.priority === "high" ? "Urgent" : "Needed" }),
      el("div", { class: "meta", text: n.items.map((i) => `${i.name}: have ${i.have}, target ${i.par}`).join(" · ") }),
    ], "Everything is at or above its target level.");
    if (rebuildDraft) $("#draft").value = L.draftDonationRequest(needs, draftOptions());
  }
  donationForm.addEventListener("change", () => renderDonations(true));
  donationForm.addEventListener("submit", (e) => e.preventDefault());
  $("#regen").addEventListener("click", () => renderDonations(true));

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      $("#copy-status").textContent = `${label} copied.`;
    } catch {
      $("#draft").select();
      $("#copy-status").textContent = "Copy blocked by the browser. Select the text and press Ctrl+C.";
    }
    setTimeout(() => ($("#copy-status").textContent = ""), 4000);
  }
  $("#copy-draft").addEventListener("click", () => copy($("#draft").value, "Draft"));
  $("#copy-prompt").addEventListener("click", () =>
    copy(L.buildClaudePrompt(currentNeeds(), $("#draft").value, draftOptions()), "Claude prompt")
  );

  // ---------- settings & data ----------
  const settingsForm = $("#settings-form");
  function fillSettings() {
    const s = state.settings;
    settingsForm.elements.pantryName.value = s.pantryName;
    settingsForm.elements.contactName.value = s.contactName;
    settingsForm.elements.contactInfo.value = s.contactInfo;
    settingsForm.elements.soonDays.value = s.soonDays;
    settingsForm.elements.watchDays.value = s.watchDays;
    settingsForm.elements.lowStockPct.value = Math.round(s.lowStockRatio * 100);
    $("#pantry-title").textContent = s.pantryName ? `${s.pantryName} Inventory` : "Pantry Inventory Tracker";
  }
  settingsForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = settingsForm.elements;
    const clamp = (v, lo, hi, d) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
    };
    state.settings.pantryName = f.pantryName.value.trim().slice(0, 80);
    state.settings.contactName = f.contactName.value.trim().slice(0, 80);
    state.settings.contactInfo = f.contactInfo.value.trim().slice(0, 120);
    state.settings.soonDays = clamp(f.soonDays.value, 1, 60, 7);
    state.settings.watchDays = Math.max(state.settings.soonDays, clamp(f.watchDays.value, 1, 365, 30));
    state.settings.lowStockRatio = clamp(f.lowStockPct.value, 5, 100, 50) / 100;
    saveSettings();
    fillSettings();
    renderAll();
    $("#settings-status").textContent = "Saved.";
    setTimeout(() => ($("#settings-status").textContent = ""), 3000);
  });

  $("#export-csv").addEventListener("click", () => {
    const blob = new Blob([L.toCSV(state.items)], { type: "text/csv" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `pantry-inventory-${L.formatDate(today())}.csv` });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  });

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
    if ($("#import-mode").value === "replace") {
      state.items = items;
    } else {
      const byId = new Map(state.items.map((i) => [i.id, i]));
      for (const i of items) byId.set(i.id, i);
      state.items = [...byId.values()];
    }
    commit();
    report.textContent =
      `Imported ${items.length} item${items.length === 1 ? "" : "s"}.` +
      (errors.length ? `\nSkipped ${errors.length} row(s):\n` + errors.slice(0, 20).join("\n") : "");
  });

  $("#load-sample").addEventListener("click", () => {
    const byId = new Map(state.items.map((i) => [i.id, i]));
    for (const i of window.PantrySample()) byId.set(i.id, L.normalizeItem(i).item);
    state.items = [...byId.values()];
    if (!state.settings.pantryName) {
      state.settings.pantryName = "Sample Community Pantry";
      saveSettings();
      fillSettings();
    }
    commit();
    showTab("dashboard");
  });

  $("#clear-all").addEventListener("click", (ev) => {
    const btn = ev.currentTarget;
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Click again to delete everything";
      setTimeout(() => { btn.dataset.armed = ""; btn.textContent = "Delete all items"; }, 4000);
      return;
    }
    state.items = [];
    btn.dataset.armed = "";
    btn.textContent = "Delete all items";
    commit();
  });

  // ---------- boot ----------
  function renderAll() {
    renderDashboard();
    renderInventory();
    renderDonations(false);
  }
  function commit() {
    saveItems();
    renderAll();
  }
  fillSettings();
  renderAll();
  const start = location.hash.slice(1);
  showTab(["dashboard", "inventory", "donations", "settings"].includes(start) ? start : "dashboard");
})();
