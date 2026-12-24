/*
 * Pantry Inventory Tracker: browser UI.
 *
 * Rules live in logic.js / ledger.js / storage.js and the Log screen is in
 * log-screen.js; this file wires the other screens to the page. All rendering
 * uses textContent / createElement (never innerHTML with data), so text from a
 * CSV or backup can't inject markup.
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
  const Q = window.PantryQuickLog;
  const Setup = window.PantrySetup;
  const Team = window.PantryTeam;
  const CATALOG = window.PantryCatalog;
  const { $, el, fill, svg, icon, fmtNum, plural, fmtDate, flash, showBanner, toast, clearToast, armed, download, openDialog } = window.PantryUI;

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

  // `shared` is what the team module needs to combine changes, or null when this device is on its own.
  const state = { data: S.emptyData(), shared: null, readOnly: false, lastRaw: null };
  const now = () => new Date();
  const todayStr = () => L.formatDate(now());

  function loadState() {
    const r = store.load();
    state.data = r.data;
    state.shared = Team.cleanShared(r.shared);
    state.readOnly = !!r.readOnly;
    state.lastRaw = r.raw ?? null;
    const msgs = [storageWarning, ...r.warnings].filter(Boolean);
    if (r.migrated) msgs.push("Your data was upgraded to the new format. Save a backup when you get a chance.");
    if (msgs.length) showBanner(msgs.join(" "), r.readOnly ? "error" : "info");
  }

  let askedPersist = false;
  /** Save state. Returns false (and shows why) if saving failed. */
  function persist(force) {
    if (force) state.readOnly = false;
    if (state.readOnly) {
      showBanner("Changes are paused because the saved data couldn't be opened safely. Reload the page, or restore a backup under Settings.", "error");
      return false;
    }
    const r = store.save(state.data, state.shared);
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
      render();
      showBanner("The data was changed in another tab or window, so this page reloaded it. Please make your change again.", "error");
      return false;
    }
    $("#confirm-restore")?.remove();
    $("#confirm-import")?.remove();
    const next = { ...state.data };
    mutator(next);
    return keep(team.on() ? team.record(next) : { data: next, shared: null });
  }

  let edits = 0; // changes made here, not counting ones that arrive from the team
  /** Save new data, or put the old data back if it can't be saved. */
  function keep({ data, shared }) {
    const before = [state.data, state.shared];
    state.data = data;
    state.shared = shared;
    const ok = persist();
    if (ok) edits += 1;
    else [state.data, state.shared] = before;
    render();
    if (ok) teamScreen.saved();
    return ok;
  }

  /** Make a change, say what happened, and offer to put everything back. */
  function act(mutator, message, onUndo) {
    const before = state.data;
    if (!commit(mutator)) return false;
    const after = state.data;
    const mine = edits;
    const together = team.on();
    toast(message, {
      undo: () => {
        // On a team, other people's changes may have arrived since. Undo leaves those alone.
        const ok = together && team.on() ? edits === mine : state.data === after;
        if (!ok) return toast("Something else was saved since then. Use History under Reports to undo it.", { tone: "error" });
        if (onUndo) onUndo();
        if (together ? keep(team.recordUndo(before, after)) : commit((d) => Object.assign(d, before))) toast("Undone.");
      },
    });
    return true;
  }

  // ---------- the team ----------
  let lastTouch = 0;
  let lastTyped = 0;
  for (const type of ["pointerdown", "wheel", "touchmove"]) window.addEventListener(type, () => (lastTouch = Date.now()), { capture: true, passive: true });
  window.addEventListener("input", () => (lastTyped = Date.now()), { capture: true, passive: true });
  /** True while redrawing would get in someone's way: mid-tap, mid-word, or with a form open. */
  function busy() {
    if ($("#confirm-restore") || $("#confirm-import")) return true;
    if ([...document.querySelectorAll("dialog[open]")].some((d) => d !== $("#item-dialog") || editing)) return true;
    const typing = document.activeElement?.matches?.("input:not([type=checkbox]):not([type=radio]), textarea, select");
    return Date.now() - lastTouch < 1500 || (typing && Date.now() - lastTyped < 15000);
  }
  const team = Team.create({
    config: window.PantryTeamConfig,
    store,
    host: {
      data: () => state.data,
      shared: () => state.shared,
      save(data, shared, how) {
        const before = [state.data, state.shared];
        state.data = data;
        state.shared = shared;
        if (!persist()) {
          [state.data, state.shared] = before;
          return false;
        }
        if (how === "quiet") return true;
        if (JSON.stringify(before[0].settings) !== JSON.stringify(data.settings)) fillSettings();
        render();
        return true;
      },
      reload() {
        if (store.peek() !== state.lastRaw) loadState();
      },
      replaced() {
        clearToast();
        log.reset();
        setup.reset();
        fillSettings();
        render();
      },
      waiting: busy,
      changed: () => teamScreen?.changed(),
      told: (message, tone) => showBanner(message, tone),
    },
  });
  let teamScreen = null;

  // Another tab changed the data: reload so tabs don't overwrite each other.
  window.addEventListener("storage", (e) => {
    if (e.key === S.TEAM_KEY) return team.reread();
    if (e.key !== S.KEY && e.key !== null) return;
    if (e.key === null) team.reread();
    loadState();
    fillSettings();
    render();
    if (team.on()) return teamScreen.changed(); // changes from the team arrive all the time
    showBanner("Data was updated in another tab or window. This page now shows the latest.", "info");
  });

  // ---------- shared pieces ----------
  const itemById = (id) => state.data.items.find((i) => i.id === id);
  const fmtQty = (item) => `${fmtNum(item.quantity)} ${item.unit}`;
  const STATUS_LABEL = {
    expired: "Past use-by",
    "past-best-by": "Past best-by",
    soon: "Use first",
    watch: "Coming up",
    out: "Out",
    low: "Low",
    uncounted: "Not counted yet",
  };
  const badge = (status) => el("span", { class: `badge ${status}`, text: STATUS_LABEL[status] });
  function lotBadge(item, lot) {
    const s = lot ? L.lotStatus(item, lot, now(), state.data.settings) : "none";
    return STATUS_LABEL[s] && s !== "watch" ? [badge(s)] : [];
  }
  /** Every reason an item needs attention, dates first. */
  function badges(item) {
    const order = ["expired", "past-best-by", "soon", "watch"];
    const dates = new Set(L.lotsOf(item).map((l) => L.lotStatus(item, l, now(), state.data.settings)));
    const stock = L.stockStatus(item, state.data.settings);
    return [...order.filter((s) => dates.has(s)), ...(STATUS_LABEL[stock] ? [stock] : [])].map(badge);
  }
  function relDays(days) {
    return days === 0 ? "today" : days === 1 ? "tomorrow" : days > 0 ? `in ${plural(days, "day")}` : days === -1 ? "yesterday" : `${plural(-days, "day")} ago`;
  }
  const dateWords = (item, expires) => `${item.dateType === "use-by" ? "use by" : "best by"} ${fmtDate(expires)}`;

  // ---------- screens ----------
  const PANELS = ["home", "log", "inventory", "reports", "donations", "settings", "setup", "team", "more"];
  const LOG_MODES = ["receive", "handout", "count", "discard"];
  // Links from before the Log screen existed still work.
  const OLD_NAMES = { dashboard: "home", stock: "receive" };
  let current = "home";

  function show(name, focus) {
    // An invite link. The key in it is taken out of the address bar and the history right away.
    if (name.startsWith("join=")) {
      const good = team.openLink("#" + name);
      history.replaceState(null, "", good || team.available ? "#team" : "#home");
      if (!good) showBanner(team.available ? "That invite link is incomplete. Ask for it again, and open the whole link." : team.tooOld ? "This browser is too old to share an inventory. Update it, then open the link again. On an iPhone you need iOS 16.4 or later." : "This copy of the tracker can't open invite links.", "error");
      name = location.hash.slice(1);
    }
    name = OLD_NAMES[name] || name;
    if (name === "team" && !team.available) name = "home";
    const mode = LOG_MODES.includes(name) ? name : name === "log" ? log.mode() : "";
    current = mode ? "log" : PANELS.includes(name) ? name : "home";
    document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== current));
    const underMore = ["donations", "settings", "setup", "team"].includes(current);
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.tab === current;
      if (on) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
      t.classList.toggle("parent", t.dataset.tab === "more" && underMore);
    });
    if (current === "donations") renderDonations(true);
    if (mode) log.show(mode);
    else render();
    if (focus) {
      window.scrollTo(0, 0);
      $("#main").focus({ preventScroll: true });
    }
  }
  function go(name) {
    if (location.hash === "#" + name) show(name, true);
    else location.hash = name;
  }
  window.addEventListener("hashchange", () => {
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    clearToast();
    show(location.hash.slice(1), true);
  });

  // The menu runs on the address, so the skip link must not change it.
  $(".skip").addEventListener("click", (e) => {
    e.preventDefault();
    $("#main").focus();
  });
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

  const log = window.PantryLogScreen.create({
    data: () => state.data,
    store,
    now,
    todayStr,
    commit,
    act,
    lotBadge,
    visible: () => current === "log",
    openItem: (id) => openItem(id),
  });

  const setup = window.PantrySetupScreen.create({ data: () => state.data, store, act, refresh: () => fillSettings(), canShare: () => team.available && !team.on() });
  teamScreen = window.PantryTeamScreen.create({
    team,
    data: () => state.data,
    idleFor: () => Date.now() - Math.max(lastTouch, lastTyped),
    visible: () => current === "team",
    backup: () => exportBackup(),
  });

  // ---------- home ----------
  const HOME_ROWS = 6;
  const expanded = { expiry: false, low: false };

  function card(num, label, tone) {
    return el("div", { class: `card ${tone || ""}` }, el("div", { class: "num", text: String(num) }), el("div", { class: "lbl", text: label }));
  }
  const nameButton = (item) => el("button", { type: "button", class: "namelink", text: item.name, onclick: () => openItem(item.id) });

  function fillAlerts(ul, moreBtn, which, rows, emptyText) {
    const shown = expanded[which] || !moreBtn ? rows : rows.slice(0, HOME_ROWS);
    ul.replaceChildren(...(shown.length ? shown : [el("li", { class: "allgood" }, icon("check"), emptyText)]));
    if (!moreBtn) return;
    moreBtn.hidden = rows.length <= HOME_ROWS;
    moreBtn.textContent = expanded[which] ? "Show fewer" : `Show all ${rows.length}`;
    moreBtn.onclick = () => {
      expanded[which] = !expanded[which];
      renderHome();
    };
  }

  function throwOutLot(item, lot) {
    const r = G.recordBatch(
      state.data.items,
      { type: "discard", lines: [{ itemId: item.id, quantity: lot.quantity, expires: lot.expires }], reason: "Past use-by date" },
      now()
    );
    if (r.errors.length) return toast(r.errors.join("; "), { tone: "error" });
    act(
      (d) => {
        d.items = r.items;
        d.transactions = [...d.transactions, ...r.transactions];
      },
      `Threw out ${fmtNum(lot.quantity)} ${item.unit} of ${item.name}.`
    );
  }

  function alertRow({ item, lot, status, days }) {
    const action =
      status === "expired"
        ? el("button", { type: "button", class: "danger", text: "Throw out", "aria-label": `Throw out ${fmtNum(lot.quantity)} ${item.unit} of ${item.name}`, onclick: () => throwOutLot(item, lot) })
        : status === "watch"
          ? null
          : el("button", { type: "button", text: "Hand out", "aria-label": `Hand out ${item.name}`, onclick: () => goLogItem("handout", item) });
    return el(
      "li",
      null,
      el(
        "div",
        { class: "alert-text" },
        nameButton(item),
        " ",
        status === "watch" ? null : badge(status),
        el("div", { class: "meta", text: [`${fmtNum(lot.quantity)} ${item.unit}`, `${dateWords(item, lot.expires)}, ${relDays(days)}`, item.location].filter(Boolean).join(" · ") })
      ),
      action
    );
  }

  /** Open the Log screen with one item found and ready for a number. */
  function goLogItem(mode, item) {
    $("#item-dialog").close();
    history.pushState(null, "", "#" + mode);
    show(mode, true);
    log.focusItem(mode, item);
  }

  function renderHome() {
    const { items, transactions, settings } = state.data;
    const empty = !items.length;
    $("#getting-started").hidden = !empty;
    $("#home-lists").hidden = empty;
    $("#summary-cards").hidden = empty;
    $("#recent-box").hidden = !transactions.length;
    renderNudges();
    if (empty) return;

    const alerts = L.dateAlerts(items, now(), settings);
    fillAlerts($("#expiry-list"), $("#expiry-more"), "expiry", alerts.filter((a) => a.status !== "watch").map(alertRow), "Nothing is past date or about to be.");
    const watch = alerts.filter((a) => a.status === "watch");
    $("#watch-box").hidden = !watch.length;
    $("#watch-summary").textContent = `Coming up in the next ${settings.watchDays} days (${watch.length})`;
    fillAlerts($("#watch-list"), null, "", watch.map(alertRow), "");

    const report = L.buildReport(items, now(), settings);
    const short = [...report.out, ...report.low];
    fillAlerts(
      $("#low-list"),
      $("#low-more"),
      "low",
      short.map((i) =>
        el(
          "li",
          null,
          el("div", { class: "alert-text" }, nameButton(i), " ", badge(i.quantity > 0 ? "low" : "out"), el("div", { class: "meta", text: [i.quantity > 0 ? `${fmtQty(i)} left` : "None left", i.par ? `target ${fmtNum(i.par)}` : ""].filter(Boolean).join(" · ") })),
          el("button", { type: "button", text: "Food in", "aria-label": `Log ${i.name} coming in`, onclick: () => goLogItem("receive", i) })
        )
      ),
      items.some((i) => i.par) ? "Nothing is running low." : "Nothing is out. Set a target on an item to be told when it runs low."
    );
    $("#low-actions").hidden = !L.needsList(items, now(), settings).length;

    const week = G.buildActivityReport(transactions, { from: G.weekStart(todayStr()), to: todayStr() });
    $("#summary-cards").replaceChildren(
      card(fmtNum(week.distributed.visits), "Households this week"),
      card(fmtNum(week.distributed.quantity), "Handed out this week"),
      card(fmtNum(week.received.quantity), "Came in this week"),
      card(`${fmtNum(items.filter((i) => i.quantity > 0).length)} of ${fmtNum(items.length)}`, "Kinds of item in stock")
    );
    $("#recent-list").replaceChildren(...G.groupHistory(transactions).slice(0, 5).map(historyRow));
  }

  /** Clear out the sample data, and nothing a pantry added itself. */
  function leaveSample() {
    const ok = act((d) => Object.assign(d, Setup.withoutSample(d)), "Sample data cleared.", () => setTimeout(fillSettings));
    if (!ok) return;
    fillSettings();
    window.scrollTo(0, 0);
  }

  /** At most a couple of short reminders: unfinished work first, then safety. */
  function renderNudges() {
    const { items, settings } = state.data;
    const out = [];
    const nudge = (text, ...buttons) => el("div", { class: "nudge" }, el("span", { text }), el("div", { class: "actions" }, ...buttons));
    if (Setup.hasSample(state.data)) {
      out.push(nudge("This is made-up sample data, so try anything.", el("button", { type: "button", id: "leave-sample", class: "primary", text: "Start my own pantry", onclick: leaveSample })));
    }
    const part = setup.unfinished();
    if (part) out.push(nudge(`You stopped at step ${part.step} of ${part.of} of the setup questions.`, el("a", { class: "button primary", href: "#setup", text: "Continue" })));
    for (const u of log.unfinished()) {
      out.push(nudge(`You have an unfinished ${u.noun} with ${plural(u.count, "item")}.`, el("a", { class: "button primary", href: "#" + u.mode, text: "Continue" })));
    }
    const uncounted = items.filter((i) => i.uncounted).length;
    if (uncounted) out.push(nudge(`${plural(uncounted, "item")} still ${uncounted === 1 ? "needs" : "need"} a first count.`, el("a", { class: "button primary", href: "#count", text: "Count shelves" })));
    // Often only this browser holds the data, so ask once there is a week of work to lose.
    // On a team, the coordinator keeps the backups.
    const keepsBackups = !team.on() || team.who().role === "lead";
    const last = settings.lastBackupAt ? new Date(settings.lastBackupAt) : null;
    const real = Setup.withoutSample(state.data).transactions; // sample data isn't worth a reminder
    const since = last ? real.filter((t) => t.recordedAt > settings.lastBackupAt).length : real.length;
    const days = last ? Math.floor((now() - last) / 86400000) : Infinity;
    if (keepsBackups && since >= 10 && days >= 7) {
      out.push(nudge(last ? `Your last backup was ${plural(days, "day")} ago.` : "Your inventory isn't backed up yet.", el("button", { type: "button", text: "Save a backup", onclick: exportBackup })));
    }
    $("#nudges").replaceChildren(...out.slice(0, 3));
  }

  // ---------- history ----------
  const HISTORY_PAGE = 20;
  let historyLimit = HISTORY_PAGE;
  const EVENT = {
    receive: { title: "Food in", icon: "in", cls: "m-receive" },
    distribute: { title: "Handed out", icon: "out", cls: "m-handout" },
    discard: { title: "Thrown out", icon: "toss", cls: "m-discard" },
    adjust: { title: "Count corrected", icon: "count", cls: "m-count" },
  };

  /** One visit, delivery, clear-out or count, with its items inside. */
  function historyRow(ev) {
    const t = ev.entries[0];
    const kind = EVENT[ev.type];
    const signed = (x) => `${x.delta > 0 ? "+" : "−"}${fmtNum(Math.abs(x.delta))} ${x.unit}`;
    const one = ev.entries.length === 1;
    const what = one ? `${t.itemName}, ${signed(t)}` : `${plural(ev.entries.length, "item")}${ev.type === "adjust" ? "" : `, ${fmtNum(Math.abs(ev.quantity))} in all`}`;
    const why = {
      receive: t.source,
      discard: t.reason,
      distribute: t.householdSize ? `household of ${t.householdSize}` : "household visit",
      adjust: "",
    }[ev.type];
    const undo = el("button", {
      type: "button",
      class: "small",
      text: "Undo",
      "aria-label": `Undo: ${kind.title}, ${what}, ${fmtDate(ev.date)}`,
      onclick: () => {
        const r = G.undoTransaction(state.data.items, state.data.transactions, ev.id);
        if (r.errors.length) return toast(r.errors.join("; "), { tone: "error" });
        act((d) => {
          d.items = r.items;
          d.transactions = r.transactions;
        }, `Removed from the history: ${kind.title.toLowerCase()}, ${what}.`);
      },
    });
    return el(
      "li",
      null,
      el("span", { class: `eventicon ${kind.cls}` }, icon(kind.icon)),
      el(
        "div",
        { class: "event" },
        el("div", null, el("strong", { text: kind.title }), ` ${what}`),
        el("div", { class: "meta", text: [fmtDate(ev.date), why, ev.lbs ? `${fmtNum(ev.lbs)} lbs` : "", t.note, team.nameOf(t.by) && `by ${team.nameOf(t.by)}`].filter(Boolean).join(" · ") }),
        one ? null : el("details", null, el("summary", { text: "Show items" }), el("ul", { class: "plainlist" }, ...ev.entries.map((x) => el("li", { text: `${x.itemName}: ${signed(x)}` }))))
      ),
      undo
    );
  }

  function renderHistory() {
    const type = $("#history-type").value;
    const events = G.groupHistory(type ? state.data.transactions.filter((t) => t.type === type) : state.data.transactions);
    $("#history-list").replaceChildren(...(events.length ? events.slice(0, historyLimit).map(historyRow) : [el("li", { class: "empty", text: "Nothing recorded yet." })]));
    $("#history-more").replaceChildren(
      ...(events.length > historyLimit
        ? [el("button", { type: "button", text: `Show older (${fmtNum(events.length - historyLimit)} more)`, onclick: () => ((historyLimit += 100), renderHistory()) })]
        : [])
    );
  }
  $("#history-type").addEventListener("change", () => {
    historyLimit = HISTORY_PAGE;
    renderHistory();
  });

  // ---------- inventory ----------
  const FILTERS = [
    ["all", "All", () => true],
    ["date", "Use first", (i) => L.lotsOf(i).some((l) => ["expired", "past-best-by", "soon"].includes(L.lotStatus(i, l, now(), state.data.settings)))],
    ["low", "Low or out", (i) => ["out", "low"].includes(L.stockStatus(i, state.data.settings))],
    ["stale", "Not counted in 30 days", (i) => !i.countedAt || L.daysUntil(i.countedAt, now()) < -30],
  ];
  let filter = "all";
  let inventoryLimit = 100;

  function renderInventory() {
    const { items } = state.data;
    $("#inventory-empty").hidden = items.length > 0;
    $("#filters").replaceChildren(
      ...FILTERS.map(([key, label, test]) =>
        el("button", {
          type: "button",
          class: "chip",
          "aria-pressed": String(filter === key),
          text: `${label} ${fmtNum(items.filter(test).length)}`,
          onclick: () => {
            filter = key;
            inventoryLimit = 100;
            renderInventory();
            $(`#filters [aria-pressed=true]`).focus();
          },
        })
      )
    );
    const q = $("#search").value.trim().toLowerCase();
    const code = L.cleanBarcode(q);
    const words = q.split(/\s+/);
    const test = FILTERS.find((f) => f[0] === filter)[2];
    const rows = items.filter((i) => {
      if (!test(i)) return false;
      const text = `${i.name} ${i.category} ${i.location} ${i.notes}`.toLowerCase();
      return !q || words.every((w) => text.includes(w)) || (code && i.barcodes.includes(code));
    });

    const by = $("#group").value;
    const groupOf = {
      category: (i) => i.category,
      location: (i) => i.location || "No shelf set",
      date: (i) => (!i.quantity ? "Out of stock" : !i.expires ? "No date" : L.parseDate(i.expires).toLocaleDateString(undefined, { month: "long", year: "numeric" })),
      name: () => "",
    }[by];
    const rank = {
      category: (i) => L.CATEGORIES.indexOf(i.category),
      location: (i) => (i.location ? 0 : 1),
      date: (i) => (!i.quantity ? "~~" : i.expires || "~"),
      name: () => 0,
    }[by];
    rows.sort((a, b) => {
      const x = rank(a);
      const y = rank(b);
      if (x !== y) return x < y ? -1 : 1;
      return (by === "location" ? a.location.localeCompare(b.location, undefined, { numeric: true }) : 0) || a.name.localeCompare(b.name);
    });

    const out = [];
    let list = null;
    let group = null;
    for (const i of rows.slice(0, inventoryLimit)) {
      const g = groupOf(i);
      if (g !== group) {
        group = g;
        list = el("ul", { class: "items" });
        if (g) out.push(el("h3", { text: g }));
        out.push(list);
      }
      const extra = L.lotsOf(i).length - 1;
      list.append(
        el(
          "li",
          null,
          el(
            "button",
            { type: "button", class: "itemrow", "data-item": i.id, onclick: () => openItem(i.id) },
            el(
              "span",
              { class: "itemrow-text" },
              el("strong", { text: i.name }),
              " ",
              ...badges(i),
              el("span", {
                class: "meta",
                text: [by === "location" ? i.category : i.location, i.expires ? dateWords(i, i.expires) + (extra > 0 ? ` and ${plural(extra, "other date")}` : "") : "", i.notes].filter(Boolean).join(" · "),
              })
            ),
            el("span", { class: "itemrow-qty" }, el("b", { text: fmtNum(i.quantity) }), el("small", { text: i.unit })),
            icon("chevron")
          )
        )
      );
    }
    if (items.length && !rows.length) out.push(el("div", { class: "box empty", text: q ? `Nothing matches “${$("#search").value.trim()}”.` : "Nothing here. That's good news." }));
    if (rows.length > inventoryLimit) {
      out.push(el("div", { class: "center" }, el("button", { type: "button", text: `Show ${fmtNum(rows.length - inventoryLimit)} more`, onclick: () => ((inventoryLimit += 500), renderInventory()) })));
    }
    $("#inventory-body").replaceChildren(...out);
  }
  $("#search").addEventListener("input", renderInventory);
  $("#group").addEventListener("change", renderInventory);
  $("#add-item").addEventListener("click", () => openForm(null));

  /** A paper sheet for counting: what the record says, and a blank to write in. */
  $("#print-sheet").addEventListener("click", () => {
    const items = [...state.data.items].sort((a, b) => (!a.location - !b.location) || a.location.localeCompare(b.location, undefined, { numeric: true }) || a.name.localeCompare(b.name));
    $("#print-area").replaceChildren(
      el("h1", { text: `${state.data.settings.pantryName || "Pantry"} count sheet, ${fmtDate(todayStr())}` }),
      el(
        "table",
        null,
        el("thead", null, el("tr", null, ...["Shelf", "Item", "On record", "Dates", "Counted"].map((h) => el("th", { text: h })))),
        el(
          "tbody",
          null,
          ...items.map((i) =>
            el("tr", null, el("td", { text: i.location || "" }), el("td", { text: i.name }), el("td", { text: fmtQty(i) }), el("td", { text: L.lotsOf(i).filter((l) => l.expires).map((l) => `${fmtNum(l.quantity)} by ${fmtDate(l.expires)}`).join(", ") }), el("td", { class: "blank" }))
          )
        )
      )
    );
    document.body.dataset.print = "sheet";
    window.print();
  });
  window.addEventListener("afterprint", () => delete document.body.dataset.print);

  // ---------- one item ----------
  const itemDialog = $("#item-dialog");
  const itemView = $("#item-view");
  const form = $("#item-form");
  let openId = ""; // the item being shown, or "" when adding
  let editing = null; // { id, lots } as they were when the form opened

  $("#category-select").replaceChildren(...L.CATEGORIES.map((c) => el("option", { value: c, text: c })));
  $("#unit-list").replaceChildren(...["cans", "jars", "boxes", "bags", "bottles", "packs", "cartons", "lbs", "units"].map((u) => el("option", { value: u })));

  function openItem(id) {
    if (!itemById(id)) return;
    openId = id;
    editing = null;
    renderItem();
    openDialog(itemDialog);
    itemDialog.scrollTop = 0;
  }

  function renderItem() {
    const item = itemById(openId);
    if (editing || !openId) return;
    if (!item) return itemDialog.close();
    form.hidden = true;
    itemView.hidden = false;
    $("#item-title").textContent = item.name;
    const lots = L.lotsOf(item);
    const facts = [
      ["Target", item.par ? `${fmtNum(item.par)} ${item.unit}` : "Not set"],
      ["Shelf or place", item.location || "Not set"],
      ["Category", item.category],
      ["Weight", item.lbsPerUnit ? `${fmtNum(item.lbsPerUnit)} lbs each` : "Not set"],
      ["Last counted", item.countedAt ? fmtDate(item.countedAt) : "Never"],
      item.barcodes.length ? ["Barcodes", item.barcodes.join(", ")] : null,
      item.notes ? ["Notes", item.notes] : null,
    ].filter(Boolean);
    const events = G.groupHistory(state.data.transactions.filter((t) => t.itemId === item.id));
    const to = (mode, text, iconName) => el("button", { type: "button", class: `m-${mode}`, onclick: () => goLogItem(mode, item) }, icon(iconName), text);
    fill(
      itemView,
      el("p", { class: "onhand" }, el("b", { text: fmtNum(item.quantity) }), ` ${item.unit} on hand `, ...badges(item)),
      el(
        "ul",
        { class: "lotlist" },
        ...lots.map((l) => {
          const s = L.lotStatus(item, l, now(), state.data.settings);
          return el("li", null, el("b", { text: fmtNum(l.quantity) }), l.expires ? ` ${dateWords(item, l.expires)}, ${relDays(L.daysUntil(l.expires, now()))}` : " with no date", s === "expired" ? el("button", { type: "button", class: "danger small", text: "Throw out", onclick: () => throwOutLot(item, l) }) : null);
        })
      ),
      el("div", { class: "itemactions" }, to("receive", "Food in", "in"), to("handout", "Hand out", "out"), to("count", "Count", "count"), to("discard", "Throw out", "toss")),
      el("dl", { class: "facts" }, ...facts.map(([k, v]) => el("div", null, el("dt", { text: k }), el("dd", { text: v })))),
      events.length ? el("details", null, el("summary", { text: `History (${events.length})` }), el("ul", { class: "history" }, ...events.slice(0, 15).map(historyRow))) : null,
      el("div", { class: "actions sheet-actions" }, el("button", { type: "button", class: "primary", id: "edit-item", text: "Edit item", onclick: () => openForm(item) }))
    );
  }

  function lotRow(lot, focus) {
    const n = $("#lot-rows").children.length + 1;
    const row = el(
      "div",
      { class: "lotrow" },
      el("label", null, "How many", el("input", { type: "number", min: "0", step: "any", inputmode: "decimal", class: "lot-qty", value: lot.quantity === "" ? "" : String(lot.quantity) })),
      el("label", null, "Date on package", el("input", { type: "date", class: "lot-date", value: lot.expires })),
      n > 1 ? el("button", { type: "button", class: "iconbtn", "aria-label": `Remove date ${n}`, onclick: () => row.remove() }, icon("close")) : null
    );
    $("#lot-rows").append(row);
    if (focus) $(".lot-qty", row).focus();
  }
  const readLots = () => [...document.querySelectorAll("#lot-rows .lotrow")].map((r) => ({ quantity: $(".lot-qty", r).value.trim(), expires: $(".lot-date", r).value }));

  function openForm(item, defaults) {
    form.reset();
    openId = item ? item.id : "";
    const lots = item ? L.lotsOf(item) : [];
    editing = { id: openId, lots };
    itemView.hidden = true;
    form.hidden = false;
    flash($("#form-status"), "");
    $("#item-title").textContent = item ? `Edit ${item.name}` : "Add an item";
    $("#save-btn").textContent = item ? "Save changes" : "Add item";
    $("#save-another").hidden = !!item;
    $("#remove-item").hidden = !item;
    $("#item-suggest").hidden = true;
    const src = item || { category: L.CATEGORIES[0], dateType: "best-by", ...defaults };
    const f = form.elements;
    for (const k of ["name", "unit", "category", "location", "dateType", "notes"]) f[k].value = src[k] || (k === "category" ? L.CATEGORIES[0] : k === "dateType" ? "best-by" : "");
    f.par.value = src.par || "";
    f.lbsPerUnit.value = src.lbsPerUnit || "";
    f.barcodes.value = (src.barcodes || []).join(" ");
    $("#item-extra").open = false;
    $("#lot-rows").replaceChildren();
    if (lots.length) lots.forEach((l) => lotRow(l));
    else lotRow({ quantity: item ? 0 : "", expires: "" });
    openDialog(itemDialog);
    itemDialog.scrollTop = 0;
    f.name.focus();
  }
  $("#add-lot").addEventListener("click", () => lotRow({ quantity: "", expires: "" }, true));
  itemDialog.addEventListener("close", () => {
    openId = "";
    editing = null;
  });

  // Picking a common food fills in the category, unit and weight.
  form.elements.name.addEventListener("input", (e) => {
    const q = e.target.value.trim();
    const found = editing && !editing.id && q.length >= 2 ? Q.findMatches(q, CATALOG, 5) : [];
    const list = $("#item-suggest");
    list.hidden = !found.length;
    list.replaceChildren(
      ...found.map((m) =>
        el(
          "li",
          null,
          el("button", {
            type: "button",
            class: "chip",
            text: m.item.name,
            onclick: () => {
              for (const k of ["name", "category", "unit", "dateType"]) form.elements[k].value = m.item[k];
              form.elements.lbsPerUnit.value = m.item.lbsPerUnit || "";
              list.hidden = true;
              $("#lot-rows .lot-qty").focus();
            },
          })
        )
      )
    );
  });

  $("#item-scan").addEventListener("click", () => {
    window.PantryScan.open({
      title: "Scan this item's barcode",
      onCode: (code, api) => {
        const other = state.data.items.find((i) => i.barcodes.includes(code) && i.id !== editing?.id);
        if (other) return api.say(`That barcode already belongs to ${other.name}.`, "error");
        form.elements.barcodes.value = L.cleanBarcodes(`${form.elements.barcodes.value} ${code}`).join(" ");
        api.close();
      },
    });
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const again = ev.submitter?.id === "save-another";
    const status = $("#form-status");
    const f = form.elements;
    const typed = readLots();
    const bad = typed.find((l) => l.quantity !== "" && !(Number(l.quantity) >= 0 && Number(l.quantity) <= 1e6));
    if (bad) return flash(status, "Please fix: quantity must be a number from 0 to 1,000,000", "error");
    const lots = L.cleanLots(typed);
    const existing = editing.id ? itemById(editing.id) : null;
    if (editing.id && !existing) return flash(status, "That item was removed (maybe in another tab). Nothing was saved.", "error");

    const raw = { id: editing.id, quantity: 0 };
    for (const k of ["name", "unit", "category", "location", "dateType", "notes", "par", "lbsPerUnit", "barcodes"]) raw[k] = f[k].value;
    const { item, errors } = L.normalizeItem(raw);
    if (errors.length) return flash(status, "Please fix: " + errors.join("; "), "error");
    const clash = state.data.items.find((i) => i.id !== item.id && i.barcodes.some((b) => item.barcodes.includes(b)));
    if (clash) return flash(status, `That barcode already belongs to ${clash.name}.`, "error");
    const twin = !existing && state.data.items.find((i) => L.itemKey(i) === L.itemKey(item));
    if (twin) return flash(status, `${twin.name} is already in your inventory. Use Food in to add more, or give this one a different name.`, "error");
    if (!existing && state.data.items.length >= S.MAX_ITEMS) return flash(status, `The tracker holds at most ${fmtNum(S.MAX_ITEMS)} items.`, "error");

    // Only touch the stock if the volunteer changed it here, so anything
    // handed out since the form opened isn't silently put back.
    const same = (a, b) => JSON.stringify(L.cleanLots(a)) === JSON.stringify(L.cleanLots(b));
    const changed = !same(lots, editing.lots);
    if (existing && changed && !same(L.lotsOf(existing), editing.lots)) {
      return flash(status, "The stock for this item changed while the form was open. Close it, check the new number, and try again.", "error");
    }
    const kept = existing
      ? { quantity: existing.quantity, lots: existing.lots, expires: existing.expires, countedAt: existing.countedAt, uncounted: existing.uncounted }
      : { quantity: 0, lots: [], expires: "", countedAt: typed[0].quantity === "" ? "" : todayStr(), uncounted: typed[0].quantity === "" && !lots.length };
    const base = { ...item, ...kept };
    let items = existing ? state.data.items.map((i) => (i.id === base.id ? base : i)) : [...state.data.items, base];
    let tx = null;
    if (changed) {
      const r = G.setLots(items, base.id, lots, existing ? "Edited count" : "Starting count", now());
      if (r.errors.length) return flash(status, "Please fix: " + r.errors.join("; "), "error");
      items = r.items;
      tx = r.transaction;
    }
    const ok = act((d) => {
      d.items = items;
      if (tx) d.transactions = [...d.transactions, tx];
    }, `${existing ? "Saved" : "Added"} ${item.name}.`);
    if (!ok) return flash(status, "Not saved. Close this and see the message at the top of the page.", "error");
    if (again) openForm(null, { category: item.category, location: item.location });
    else itemDialog.close();
  });

  $("#remove-item").addEventListener("click", () => {
    const item = itemById(editing?.id);
    if (!item) return itemDialog.close();
    itemDialog.close();
    act((d) => {
      d.items = d.items.filter((x) => x.id !== item.id);
      d.bags = S.normalizeBags(d.bags, d.items);
    }, `Removed ${item.name}. Its history stays in your reports.`);
  });

  // ---------- setting up from common foods ----------
  const starterForm = $("#starter-form");
  function starterCount() {
    const n = starterForm.querySelectorAll("input:checked").length;
    $("#starter-add").textContent = n ? `Add ${plural(n, "item")}` : "Add items";
    $("#starter-add").disabled = !n;
  }
  function openStarter() {
    const have = new Set(state.data.items.map((i) => i.name.toLowerCase()));
    fill(
      $("#starter-list"),
      window.PantrySetupScreen.foodTicks((x) => ({ checked: x.starter && !state.data.items.length, disabled: have.has(x.name.toLowerCase()) }))
    );
    starterCount();
    openDialog($("#starter-dialog"));
    $("#starter-dialog").scrollTop = 0;
  }
  starterForm.addEventListener("change", starterCount);
  $("#starter-none").addEventListener("click", () => {
    starterForm.querySelectorAll("input:checked").forEach((b) => (b.checked = false));
    starterCount();
  });
  starterForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const names = new Set([...starterForm.querySelectorAll("input:checked")].map((b) => b.value));
    const added = CATALOG.filter((x) => names.has(x.name)).map((x) => L.normalizeItem({ ...x, quantity: 0, uncounted: true }).item);
    if (!added.length) return;
    $("#starter-dialog").close();
    if (act((d) => (d.items = [...d.items, ...added]), `Added ${plural(added.length, "item")}. Now count what you have.`)) go("count");
  });
  $("#gs-starter").addEventListener("click", openStarter);
  $("#empty-starter").addEventListener("click", openStarter);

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
      const label = `Week of ${fmtDate(w.week)}: ${plural(w.visits, "visit")}, ${plural(w.quantity, "item")}${w.lbs ? `, ${fmtNum(w.lbs)} lbs` : ""}`;
      return svg(
        "g",
        { class: "bar", tabindex: "0", role: "img", "aria-label": label },
        svg("title", {}, label),
        svg("rect", { x, y: pad.t, width: bw, height: H - pad.t - pad.b, class: "hit" }),
        h > 0 ? svg("rect", { x: x + bw * 0.18, y: y(0) - h, width: bw * 0.64, height: h, rx: Math.min(4, h / 2), class: "fill" }) : null,
        idx % labelEvery === 0 ? svg("text", { x: x + bw / 2, y: H - pad.b + 16, class: "axis", "text-anchor": "middle" }, fmtDate(w.week).split(",")[0]) : null
      );
    });
    host.replaceChildren(
      svg(
        "svg",
        { viewBox: `0 0 ${W} ${H}`, class: "barchart", role: "group", "aria-label": "Household visits per week" },
        ...grid,
        svg("line", { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: "baseline" }),
        ...bars,
        svg("text", { x: pad.l, y: H - 6, class: "axis" }, "Household visits in the week that starts on each date")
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
      range.from || range.to ? `Showing ${range.from ? fmtDate(range.from) : "the beginning"} to ${range.to ? fmtDate(range.to) : "today"}.` : "Showing all recorded activity.";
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
  $("#print-report").addEventListener("click", () => {
    delete document.body.dataset.print;
    window.print();
  });
  $("#export-history").addEventListener("click", () => {
    const range = currentRange();
    download(`pantry-history-${range.from || "start"}-to-${range.to || todayStr()}.csv`, G.transactionsToCSV(team.named(state.data.transactions), range), "text/csv");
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
  function fillList(ul, items, render, emptyText) {
    ul.replaceChildren(...(items.length ? items.map((i) => el("li", null, ...render(i))) : [el("li", { class: "hint", text: emptyText })]));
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
      "Everything is at or above its target. Set targets on your items to build this list."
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
    $("#pantry-title").textContent = s.pantryName || "Pantry Inventory Tracker";
    document.title = s.pantryName ? `${s.pantryName} · Pantry Inventory` : "Pantry Inventory Tracker";
    $("#last-backup").textContent = s.lastBackupAt
      ? `Last backup saved ${new Date(s.lastBackupAt).toLocaleString()}.`
      : "No backup saved from this browser yet.";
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
    toast("Settings saved.");
  });

  /** What goes in a backup: people's names rather than account ids, and never the team's key. */
  const backupData = () => ({ ...state.data, transactions: team.named(state.data.transactions) });
  const backupName = () => `pantry-backup-${todayStr()}.json`;
  const backupDone = (text) => {
    commit((d) => (d.settings = { ...d.settings, lastBackupAt: now().toISOString() }));
    fillSettings();
    flash($("#backup-status"), text);
    toast(text);
  };
  function exportBackup() {
    download(backupName(), S.makeBackup(backupData(), now()), "application/json");
    backupDone("Backup saved to your downloads. Keep a copy somewhere safe, like a shared drive.");
  }
  $("#export-backup").addEventListener("click", exportBackup);
  // Phones can hand the file straight to Messages, Mail, AirDrop or Files.
  const backupFile = () => new File([S.makeBackup(backupData(), now())], backupName(), { type: "application/json" });
  try {
    $("#share-backup").hidden = !(navigator.canShare && navigator.canShare({ files: [backupFile()] }));
  } catch {
    // no file sharing here; the download button does the job
  }
  $("#share-backup").addEventListener("click", async () => {
    try {
      await navigator.share({ files: [backupFile()], title: "Pantry inventory backup" });
      backupDone("Backup sent.");
    } catch (e) {
      if (e.name !== "AbortError") toast("This browser couldn't share the file. Use Save a backup instead.", { tone: "error" });
    }
  });

  $("#import-backup").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    const status = $("#backup-status");
    if (file.size > S.MAX_BACKUP_BYTES) return flash(status, "That file is too large to be a backup from this app.", "error");
    const r = S.readBackup(await file.text());
    if (r.error) return flash(status, r.error, "error");
    if (team.on() && team.who().role !== "lead") return flash(status, "Restoring would replace the inventory for your whole team, so only a coordinator can do it.", "error");
    // Restoring replaces everything, so it takes a second, explicit click.
    flash(
      status,
      `"${file.name}" has ${plural(r.data.items.length, "item")} and ${plural(r.data.transactions.length, "history entry", "history entries")}. Restoring replaces everything ${team.on() ? "for your whole team" : "in this browser"}.`
    );
    $("#confirm-restore")?.remove();
    setTimeout(() => $("#confirm-restore")?.remove(), 120000);
    status.append(
      " ",
      el("button", {
        type: "button",
        class: "primary small",
        id: "confirm-restore",
        text: "Replace my data",
        onclick: () => {
          if (!team.on()) state.readOnly = false; // a backup is the way out of unreadable data
          if (!keep(team.on() ? team.record(r.data) : { data: r.data, shared: null })) return;
          fillSettings();
          log.reset();
          render();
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
    // Rows without an id update the item with the same name and unit.
    const byName = new Map(state.data.items.map((i) => [L.itemKey(i), i.id]));
    for (const i of items) {
      if (i.noId && byName.has(L.itemKey(i))) i.id = byName.get(L.itemKey(i));
      delete i.noId;
    }
    const updates = items.filter((i) => itemById(i.id)).length;
    report.textContent =
      `Ready to import ${plural(items.length, "item")} from "${file.name}"` +
      (replace
        ? `. This REPLACES all ${plural(state.data.items.length, "current item")}.`
        : `: ${fmtNum(items.length - updates)} new, ${fmtNum(updates)} updating items you already have.`) +
      " Quantity changes are recorded as count corrections." +
      skipped;
    $("#confirm-import")?.remove();
    setTimeout(() => $("#confirm-import")?.remove(), 120000);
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
            const stock = existing || { quantity: 0, lots: [], expires: "", countedAt: "", barcodes: [] };
            const base = { ...imp, quantity: stock.quantity, lots: stock.lots, expires: stock.expires, countedAt: stock.countedAt };
            if (!imp.barcodes.length) base.barcodes = stock.barcodes;
            next = next.some((i) => i.id === base.id) ? next.map((i) => (i.id === base.id ? base : i)) : [...next, base];
            const r = G.setLots(next, base.id, imp.lots, "Spreadsheet import", now());
            if (r.errors.length) continue;
            next = r.items;
            if (r.transaction) txs.push(r.transaction);
          }
          const ok = act((d) => {
            d.items = next;
            d.transactions = [...d.transactions, ...txs];
            d.bags = S.normalizeBags(d.bags, next);
          }, `Imported ${plural(items.length, "item")}.`);
          report.textContent = ok ? `Imported ${plural(items.length, "item")}.` + skipped : "Nothing was imported. See the message at the top of the page.";
        },
      })
    );
  });

  function renderBagList() {
    const { bags } = state.data;
    $("#bags-box").hidden = !bags.length;
    $("#bags-list").replaceChildren(
      ...bags.map((b) =>
        el(
          "li",
          null,
          el("div", null, el("strong", { text: b.name }), el("div", { class: "meta", text: b.lines.map((l) => `${fmtNum(l.quantity)} ${itemById(l.itemId)?.name || "removed item"}`).join(", ") })),
          el("button", { type: "button", class: "small", text: "Remove", "aria-label": `Remove the bag ${b.name}`, onclick: () => act((d) => (d.bags = d.bags.filter((x) => x.id !== b.id)), `Removed the bag “${b.name}”.`) })
        )
      )
    );
  }

  function loadSample() {
    if (team.on()) return;
    const sample = window.PantrySampleData(now());
    const ids = new Set(sample.items.map((i) => i.id));
    const bagIds = new Set(sample.bags.map((b) => b.id));
    const ok = act((d) => {
      d.items = [...d.items.filter((i) => !ids.has(i.id)), ...sample.items];
      d.transactions = [...d.transactions.filter((t) => !ids.has(t.itemId)), ...sample.transactions];
      d.bags = [...d.bags.filter((b) => !bagIds.has(b.id)), ...sample.bags];
      if (!d.settings.pantryName) d.settings = { ...d.settings, pantryName: "Sample Community Pantry" };
    }, "Sample data loaded. It's all made up, so try anything.", () => setTimeout(fillSettings));
    if (ok) {
      fillSettings();
      go("home");
      window.scrollTo(0, 0);
    }
  }
  $("#load-sample").addEventListener("click", loadSample);
  $("#gs-sample").addEventListener("click", loadSample);

  $("#clear-all").addEventListener("click", (ev) => {
    if (team.on() || !armed(ev.currentTarget, "Press again to delete everything")) return;
    state.data = S.emptyData();
    state.shared = null;
    if (persist(true)) {
      log.reset();
      setup.reset();
      render();
      fillSettings();
      showBanner("All data was deleted from this browser.", "info");
    } else {
      loadState();
      render();
    }
  });

  // ---------- drawing ----------
  /** Redraw the screen that is showing. The others are drawn when they are opened. */
  function render() {
    if (current === "home") renderHome();
    else if (current === "log") log.render();
    else if (current === "inventory") renderInventory();
    else if (current === "reports") {
      renderReports();
      renderHistory();
    } else if (current === "donations") renderDonations(false);
    else if (current === "settings") renderBagList();
    else if (current === "setup") setup.render();
    else if (current === "team") teamScreen.render();
    $("#location-list").replaceChildren(...[...new Set(state.data.items.map((i) => i.location).filter(Boolean))].sort().map((x) => el("option", { value: x })));
    renderItem();
  }

  // ---------- start ----------
  loadState();
  fillSettings();
  teamScreen.start();
  // The browser would otherwise come back to the old scroll position before the page is drawn.
  if (location.hash) show(location.hash.slice(1));
  else show("home");

  // Works without a connection after the first visit (needs https or localhost).
  if ("serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
