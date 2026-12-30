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
  const P = window.PantryPlan;
  const N = window.PantryNutrition;
  const C = window.PantryCharts;
  const { $, el, fill, icon, fmtNum, plural, amount, fmtDate, flash, showBanner, toast, clearToast, armed, download, openDialog, scriptUrl } = window.PantryUI;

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
  for (const type of ["pointerdown", "wheel", "touchmove"]) window.addEventListener(type, () => ((lastTouch = Date.now()), team.touch()), { capture: true, passive: true });
  for (const type of ["input", "keydown"]) window.addEventListener(type, () => ((lastTyped = Date.now()), team.touch()), { capture: true, passive: true });
  /** True while redrawing would get in someone's way: mid-tap, mid-word, or with a form open. */
  function busy() {
    if ($("#confirm-restore") || $("#confirm-import")) return true;
    if ([...document.querySelectorAll("dialog[open]")].some((d) => d !== $("#item-dialog") || editing)) return true;
    const typing = document.activeElement?.matches?.("input:not([type=checkbox]):not([type=radio]), textarea, select");
    return Date.now() - lastTouch < 1500 || (typing && Date.now() - lastTyped < 15000);
  }
  // People only ever sign in at the site's own address. The old one, on github.io, is shared
  // with other projects, and Google answers at a second one too (firebaseapp.com).
  const teamConfig = window.PantryTeamConfig;
  const { home: newAddress } = teamConfig;
  const moved = !!(newAddress && teamConfig.projectId) && location.protocol === "https:" && location.origin !== new URL(newAddress).origin;
  const team = Team.create({
    config: moved ? null : teamConfig,
    store,
    keychain: window.PantryKeychain.browser(),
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
      changed() {
        guard();
        teamScreen?.changed();
        if (current === "home" && nudged !== JSON.stringify(teamNews())) renderNudges();
      },
      told: (message, tone) => showBanner(message, tone),
    },
  });
  let teamScreen = null;

  // Once Google has cancelled a sign-in, or it's a month old, this device shows none of the
  // inventory until the password is typed. These screens don't show any.
  const NO_DATA = ["team", "security", "how"];
  const shut = () => !!team.who()?.over;
  let shutSince = 0;
  let cameFrom = "";
  function guard() {
    if (shut() === document.body.classList.contains("shut")) return;
    if (!shut()) {
      shutSince = 0;
      document.body.classList.remove("shut");
      if (cameFrom) go(cameFrom);
      cameFrom = "";
      return;
    }
    shutSince = shutSince || Date.now();
    // Someone may be halfway through typing something. What they save is kept, and sent after they sign in.
    if (busy() && Date.now() - shutSince < 2 * 60000) return void setTimeout(guard, 2000);
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    show(location.hash.slice(1) || "home", true);
  }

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
  const fmtQty = (item) => amount(item.quantity, item.unit);
  const STATUS_LABEL = {
    hold: "On hold",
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
    const order = ["hold", "expired", "past-best-by", "soon", "watch"];
    const dates = new Set(L.lotsOf(item).map((l) => L.lotStatus(item, l, now(), state.data.settings)));
    const stock = L.stockStatus(item, state.data.settings);
    return [...order.filter((s) => dates.has(s)), ...(STATUS_LABEL[stock] ? [stock] : [])].map(badge);
  }
  function relDays(days) {
    return days === 0 ? "today" : days === 1 ? "tomorrow" : days > 0 ? `in ${plural(days, "day")}` : days === -1 ? "yesterday" : `${plural(-days, "day")} ago`;
  }
  const dateWords = (item, expires) => `${item.dateType === "use-by" ? "use by" : "best by"} ${fmtDate(expires)}`;

  // ---------- screens ----------
  const PANELS = ["home", "plan", "log", "inventory", "reports", "donations", "settings", "setup", "team", "assistant", "how", "security", "more"];
  const LOG_MODES = ["receive", "handout", "count", "discard"];
  // Links from before the Log screen existed still work.
  const OLD_NAMES = { dashboard: "home", stock: "receive" };
  let current = "home";

  function show(name, focus) {
    // An invite link. The code in it is taken out of the address bar and the history right away.
    if (name.startsWith("join=")) {
      const good = team.openLink("#" + name);
      history.replaceState(null, "", good || team.available ? "#team" : "#home");
      if (!good) showBanner(team.available ? "That invite link is incomplete. Ask for it again, and open the whole link." : team.tooOld ? "This browser is too old to share an inventory. Update it, then open the link again. On an iPhone you need iOS 16.4 or later." : "This copy of the tracker can't open invite links.", "error");
      name = location.hash.slice(1);
    }
    name = OLD_NAMES[name] || name;
    if (name === "team" && !team.available) name = "home";
    if (shut() && !NO_DATA.includes(name)) {
      cameFrom = name;
      name = "team";
      history.replaceState(null, "", "#team");
    }
    document.body.classList.toggle("shut", shut());
    const mode = LOG_MODES.includes(name) ? name : name === "log" ? log.mode() : "";
    current = mode ? "log" : PANELS.includes(name) ? name : "home";
    document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== current));
    const underMore = ["reports", "donations", "settings", "setup", "assistant", "how", "security"].includes(current);
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.tab === current;
      if (on) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
      t.classList.toggle("parent", t.dataset.tab === "more" && underMore);
    });
    dress();
    if (current === "donations") renderDonations(true);
    if (mode) log.show(mode);
    else render();
    if (focus) {
      window.scrollTo(0, 0);
      $("#main").focus({ preventScroll: true });
    }
  }
  /** Someone new gets a front page across the whole window, with the menu along the top. */
  const dress = () => document.body.classList.toggle("fresh", current === "home" && !state.data.items.length);
  /** Go to a screen, and optionally to one part of it. */
  function go(name, part) {
    if (location.hash === "#" + name) show(name, true);
    else location.hash = name;
    if (part) setTimeout(() => $(part)?.scrollIntoView({ block: "start" }), 60);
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

  // ---------- plan ----------
  let planned = { data: null, day: "", plan: null };
  /** The plan for the data as it is now. Worked out once per change, because several screens use it. */
  function plan() {
    if (planned.data !== state.data || planned.day !== todayStr()) planned = { data: state.data, day: todayStr(), plan: P.build(state.data, now()) };
    return planned.plan;
  }

  // ---------- home ----------
  function throwOutLot(item, lot) {
    const hold = L.holdOf(item, lot.expires);
    const r = G.recordBatch(
      state.data.items,
      { type: "discard", lines: [{ itemId: item.id, quantity: lot.quantity, expires: lot.expires }], reason: hold ? G.discardReason(hold) : "Past use-by date" },
      now()
    );
    if (r.errors.length) return toast(r.errors.join("; "), { tone: "error" });
    act(
      (d) => {
        d.items = r.items;
        d.transactions = [...d.transactions, ...r.transactions];
      },
      `Threw out ${amount(lot.quantity, item.unit)} of ${item.name}.`
    );
  }

  /** Open the Log screen with one item found and ready for a number. */
  function goLogItem(mode, item) {
    $("#item-dialog").close();
    history.pushState(null, "", "#" + mode);
    show(mode, true);
    log.focusItem(mode, item);
  }

  /** Clear out the sample data, and nothing a pantry added itself. */
  function leaveSample() {
    const ok = act((d) => Object.assign(d, Setup.withoutSample(d)), "Sample data cleared.", () => setTimeout(fillSettings));
    if (!ok) return;
    fillSettings();
    window.scrollTo(0, 0);
  }

  /** What about the team is worth a reminder on Home. `bare` is a coordinator without two-step sign-in. */
  function teamNews() {
    const { asked, stale } = team.status();
    const me = team.on() ? team.who() : {};
    return { asked, stale, bare: me.role === "lead" && !me.second };
  }
  let nudged = "";
  /** At most a couple of short reminders: unfinished work first, then safety. */
  function renderNudges() {
    const { items, settings } = state.data;
    const out = [];
    const nudge = (text, ...buttons) => el("div", { class: "nudge" }, el("span", { text }), el("div", { class: "actions" }, ...buttons));
    if (Setup.hasSample(state.data)) {
      out.push(nudge("You're looking at a made-up pantry. Change anything you like.", el("button", { type: "button", id: "leave-sample", class: "primary", text: "Start my own pantry", onclick: leaveSample })));
    }
    const { asked, stale, bare } = teamNews();
    nudged = JSON.stringify({ asked, stale, bare });
    if (bare) out.push(nudge("You're a coordinator. Set up two-step sign-in, and you can invite and remove people.", el("a", { class: "button primary", href: "#team", text: "Set it up" })));
    if (team.on() && asked) out.push(nudge(`${plural(asked, "person is", "people are")} asking to join your pantry.`, el("a", { class: "button primary", href: "#team", text: "See who" })));
    if (team.on() && stale) out.push(nudge("Someone who left your team still has a copy of the pantry's key.", el("a", { class: "button primary", href: "#team", text: "Change the lock" })));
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
  const HISTORY_PAGE = 10;
  let historyLimit = HISTORY_PAGE;
  const EVENT = {
    receive: { title: "Food in", icon: "in", cls: "m-receive" },
    distribute: { title: "Handed out", icon: "out", cls: "m-handout" },
    discard: { title: "Thrown out", icon: "toss", cls: "m-discard" },
    adjust: { title: "Count corrected", icon: "count", cls: "m-count" },
    hold: { title: "Put on hold", icon: "stop", cls: "m-discard" },
    release: { title: "Taken off hold", icon: "check", cls: "m-receive" },
  };

  // Changes to the stock that have no entry, in a team's history.
  const OTHER = {
    count: { title: "Counted", icon: "count", cls: "m-count" },
    change: { title: "Stock changed", icon: "info", cls: "m-discard" },
    add: { title: "Item added", icon: "plus", cls: "m-receive" },
    remove: { title: "Item removed", icon: "toss", cls: "m-discard" },
    release: { title: "Taken off hold", icon: "check", cls: "m-discard" },
  };
  const signed = (n, unit) => `${n > 0 ? "+" : "−"}${amount(Math.abs(n), unit)}`.trim();
  const dayOf = (ms) => fmtDate(todayStr(new Date(ms)));
  /** What only a team's history has besides its entries is in there too: see activity() in ledger.js. */
  const activity = (filter) => G.activity(state.data.transactions, team.trail(), filter);

  function historyLine(kind, what, meta, lines, ...more) {
    return el(
      "li",
      null,
      el("span", { class: `eventicon ${kind.cls}` }, icon(kind.icon)),
      el(
        "div",
        { class: "event" },
        el("div", null, el("strong", { text: kind.title }), " ", what),
        el("div", { class: "meta", text: meta.filter(Boolean).join(" · ") }),
        lines.length > 1 ? el("details", null, el("summary", { text: "Show items" }), el("ul", { class: "plainlist" }, ...lines.map((text) => el("li", { text })))) : null
      ),
      ...more
    );
  }

  /** One visit, delivery, clear-out or count, with its items inside. Or one that was undone, or a change without an entry. */
  function historyRow({ date, event: ev, undone, other }) {
    if (other) return otherRow(date, other);
    const t = ev.entries[0];
    const kind = EVENT[ev.type];
    const one = ev.entries.length === 1;
    const moved = (x) =>
      G.isHold(x)
        ? `${amount(x.held, x.unit)}, ${x.lots[0].expires ? `dated ${fmtDate(x.lots[0].expires)}` : "without a date"}`
        : signed(x.delta, x.unit) + (x.to === undefined ? "" : ` (${fmtNum(x.to)} counted)`);
    const what = one
      ? `${t.itemName}, ${moved(t)}`
      : G.isHold(t)
        ? `${t.itemName}, ${plural(ev.entries.length, "date")}`
        : `${plural(ev.entries.length, "item")}${ev.type === "adjust" ? "" : `, ${fmtNum(Math.abs(ev.quantity))} in all`}`;
    const lines = ev.entries.map((x) => `${x.itemName}: ${moved(x)}`);
    const name = team.nameOf(t.by);
    if (undone) {
      const by = team.nameOf(undone.by);
      const meta = [fmtDate(date), by && `by ${by}`, undone.sent && `sent ${dayOf(undone.sent)}`, `logged ${fmtDate(ev.date)}${name ? ` by ${name}` : ""}`];
      return historyLine({ title: "Undone", icon: "undo", cls: "m-discard" }, el("s", { text: `${kind.title.toLowerCase()}, ${what}` }), meta, lines);
    }
    const why = {
      receive: t.source,
      discard: t.reason,
      distribute: t.householdSize ? `household of ${t.householdSize}` : "visit",
      adjust: "",
      hold: t.reason,
      release: "",
    }[ev.type];
    const undo = !G.isHold(t) && el("button", {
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
    const by = name && (t.before ? `from before sharing, brought in by ${name}` : `by ${name}`);
    return historyLine(kind, what, [fmtDate(date), why, ev.lbs ? amount(ev.lbs, "lbs") : "", t.note, by, t.sent && `sent ${dayOf(t.sent)}`], lines, undo || null);
  }

  function otherRow(date, { by, sent, start, items }) {
    const kinds = [...new Set(items.map((i) => i.kind))];
    const kind = start ? { ...OTHER.add, title: "Brought in", icon: "in" } : kinds.length === 1 ? OTHER[kinds[0]] : { ...OTHER.change, title: "Several changes" };
    const moved = (i) => ({ remove: "", release: "", change: signed(i.quantity, i.unit) })[i.kind] ?? amount(i.quantity, i.unit).trim();
    const words = (i, more) => [more && OTHER[i.kind].title.toLowerCase(), moved(i)].filter(Boolean).join(", ");
    const lines = items.map((i) => [i.name, words(i, kinds.length > 1)].filter(Boolean).join(": "));
    const what = items.length === 1 ? [items[0].name, moved(items[0])].filter(Boolean).join(", ") : plural(items.length, "item");
    const name = team.nameOf(by);
    return historyLine(kind, what, [fmtDate(date), start && "when sharing began", kinds.includes("change") && "without an entry", name && `by ${name}`, sent && `sent ${dayOf(sent)}`], lines);
  }

  function renderHistory() {
    const select = $("#history-type");
    const extra = $("option[value=other]", select);
    if (team.on() && !extra) select.append(el("option", { value: "other", text: "Undone and other changes" }));
    else if (!team.on()) extra?.remove();
    $("#history-hint").hidden = select.value !== "other";
    const rows = activity({ type: select.value });
    $("#history-list").replaceChildren(...(rows.length ? rows.slice(0, historyLimit).map(historyRow) : [el("li", { class: "empty", text: "Nothing recorded yet." })]));
    $("#history-more").replaceChildren(
      ...(rows.length > historyLimit
        ? [el("button", { type: "button", text: `Show older (${fmtNum(rows.length - historyLimit)} more)`, onclick: () => ((historyLimit += 100), renderHistory()) })]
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
    ["hold", "On hold", (i) => L.heldBack(i, now()).hold > 0],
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
      ...FILTERS.filter(([key, , test]) => key !== "hold" || filter === key || items.some(test)).map(([key, label, test]) =>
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

    const lasts = new Map(plan().rows.filter((r) => r.basis === "use" && r.forecast.weeks >= 3 && r.usable > 0 && r.days < 120).map((r) => [r.item.id, r.days]));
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
              window.PantryPlanScreen.rankBadge(i),
              el("span", {
                class: "meta",
                text: [by === "location" ? i.category : i.location, i.expires ? dateWords(i, i.expires) + (extra > 0 ? ` and ${plural(extra, "other date")}` : "") : "", i.notes].filter(Boolean).join(" · "),
              })
            ),
            lasts.has(i.id) ? el("span", { class: `itemrow-lasts${lasts.get(i.id) <= 7 ? " stop" : lasts.get(i.id) <= 14 ? " warn" : ""}` }, "Lasts ", el("b", { text: lasts.get(i.id) < 1 ? "under a day" : lasts.get(i.id) < 21 ? plural(Math.floor(lasts.get(i.id)), "day") : plural(Math.floor(lasts.get(i.id) / 7), "week") })) : null,
            el("span", { class: "itemrow-qty" }, el("b", { text: fmtNum(i.quantity) }), el("small", { text: L.unitFor(i.quantity, i.unit) })),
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
            el("tr", null, el("td", { text: i.location || "" }), el("td", { text: i.name }), el("td", { text: fmtQty(i) }), el("td", { text: L.lotsOf(i).filter((l) => l.expires || L.holdOf(i, l.expires)).map((l) => `${fmtNum(l.quantity)} ${l.expires ? `by ${fmtDate(l.expires)}` : "without a date"}${L.holdOf(i, l.expires) ? " (on hold)" : ""}`).join(", ") }), el("td", { class: "blank" }))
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
    holds.stopEditing();
    openId = id;
    editing = null;
    renderItem();
    openDialog(itemDialog);
    itemDialog.scrollTop = 0;
  }

  /** How fast an item goes: the weeks so far, the next four, and what that means. */
  function movement(row) {
    const f = row.forecast;
    const week = window.PantryForecast.total(f, 1);
    const n = (x) => fmtNum(Math.round(x));
    const by = (days) => (days < 730 ? fmtDate(L.formatDate(new Date(now().getFullYear(), now().getMonth(), now().getDate() + Math.floor(days)))) : "");
    const lasts =
      row.usable <= 0
        ? `Ask for ${fmtNum(row.order)} to cover ${plural(row.covers, "week")}.`
        : by(row.days)
          ? `What's here should last until ${by(row.days)}${row.daysLow < row.days - 2 ? `, or ${by(row.daysLow)} if it goes quickly` : ""}.`
          : "What's here will last a long time.";
    const risk = row.risk[0];
    return el(
      "div",
      { class: "movement" },
      el("h3", { text: "How fast it goes" }),
      el("p", null, `Usually ${n(week.low)} to ${n(week.high)} a week. ${lasts}`),
      risk ? el("p", { class: "warnline", text: `About ${n(risk.left)} of the ${fmtNum(risk.quantity)} dated ${fmtDate(risk.expires)} will still be here by then.` }) : null,
      C.outlook({ past: f.series, weeks: 4, mid: f.perWeek, low: week.low, high: week.high, label: `Handed out each week, then the next week weeks expected between ${n(week.low)} and ${n(week.high)} a week` }),
      el("p", { class: "hint", text: `Based on ${plural(f.weeks, "week")}, using ${f.method}${f.series.includes(null) ? ". Weeks marked “out” had none on the shelf, so they are left out" : ""}.` })
    );
  }

  const holds = window.PantryHoldScreen.create({ data: () => state.data, now, act, canEnd: () => !team.on() || team.who().role === "lead", redraw: () => renderItem() });

  function renderItem() {
    const item = itemById(openId);
    if (editing || !openId || (item && holds.busy())) return;
    if (!item) return itemDialog.close();
    form.hidden = true;
    itemView.hidden = false;
    $("#item-title").textContent = item.name;
    const lots = L.lotsOf(item);
    const facts = [
      ["Target", item.par ? amount(item.par, item.unit) : "Not set"],
      ["Shelf or place", item.location || "Not set"],
      ["Category", item.category],
      ["Weight", item.lbsPerUnit ? `${amount(item.lbsPerUnit, "lbs")} each` : "Not set"],
      ["Last counted", item.countedAt ? fmtDate(item.countedAt) : "Never"],
      item.barcodes.length ? ["Barcodes", item.barcodes.join(", ")] : null,
      item.notes ? ["Notes", item.notes] : null,
    ].filter(Boolean);
    const events = activity({ itemId: item.id });
    const row = plan().rows.find((r) => r.item.id === item.id);
    const rank = N.rank(item);
    const to = (mode, text, iconName) => el("button", { type: "button", class: `m-${mode}`, onclick: () => goLogItem(mode, item) }, icon(iconName), text);
    fill(
      itemView,
      el("p", { class: "onhand" }, el("b", { text: fmtNum(item.quantity) }), ` ${L.unitFor(item.quantity, item.unit)} on hand `, ...badges(item)),
      el(
        "ul",
        { class: "lotlist" },
        ...lots.map((l) => {
          const s = L.lotStatus(item, l, now(), state.data.settings);
          return el("li", s === "hold" ? { class: "held" } : null, el("b", { text: fmtNum(l.quantity) }), l.expires ? ` ${dateWords(item, l.expires)}, ${relDays(L.daysUntil(l.expires, now()))}` : " with no date", s === "hold" ? badge(s) : null, ["expired", "hold"].includes(s) ? el("button", { type: "button", class: "danger small", text: "Throw out", onclick: () => throwOutLot(item, l) }) : null, ...(s === "hold" ? holds.about(item, l.expires, l.quantity) : []));
        }),
        ...holds.empty(item)
      ),
      holds.box(item),
      el("div", { class: "itemactions" }, to("receive", "Food in", "in"), to("handout", "Hand out", "out"), to("count", "Count", "count"), to("discard", "Throw out", "toss")),
      row && row.forecast.weeks >= 3 ? movement(row) : null,
      rank ? el("div", { class: "ranked" }, window.PantryPlanScreen.rankBadge(item), el("span", { class: "meta", text: rank.why })) : null,
      el("dl", { class: "facts" }, ...facts.map(([k, v]) => el("div", null, el("dt", { text: k }), el("dd", { text: v })))),
      events.length ? el("details", null, el("summary", { text: `History (${events.length})` }), el("ul", { class: "history" }, ...events.slice(0, 15).map(historyRow))) : null,
      el("div", { class: "actions sheet-actions" }, el("button", { type: "button", class: "primary", id: "edit-item", text: "Edit item", onclick: () => openForm(item) }))
    );
  }

  /** With `hold`, the date can't be changed, because a new date would take the food off hold. */
  function lotRow(lot, { focus, hold } = {}) {
    const n = $("#lot-rows").children.length + 1;
    const row = el(
      "div",
      { class: "lotrow" },
      el("label", null, "How many", el("input", { type: "number", min: "0", step: "any", inputmode: "decimal", class: "lot-qty", value: lot.quantity === "" ? "" : String(lot.quantity) })),
      el("label", null, "Date on package", el("input", { type: "date", class: "lot-date", value: lot.expires, disabled: !!hold })),
      hold ? badge("hold") : n > 1 ? el("button", { type: "button", class: "iconbtn", "aria-label": `Remove date ${n}`, onclick: () => row.remove() }, icon("close")) : null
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
    const label = src.nutrition || {};
    for (const k of ["satFat", "sodium", "sugar"]) f[k].value = label[k] ?? "";
    f.kind.value = label.kind || "";
    f.sugarIs.value = label.sugarIs || "added";
    f.whole.checked = !!label.whole;
    $("#item-label").open = false;
    showRank();
    $("#item-extra").open = false;
    $("#lot-rows").replaceChildren();
    if (lots.length) lots.forEach((l) => lotRow(l, { hold: L.holdOf(item, l.expires) }));
    else lotRow({ quantity: item ? 0 : "", expires: "" });
    openDialog(itemDialog);
    itemDialog.scrollTop = 0;
    f.name.focus();
  }
  $("#label-kind").replaceChildren(el("option", { value: "", text: "Go by its category" }), ...Object.entries(N.KINDS).map(([k, v]) => el("option", { value: k, text: v.label })));
  const typedLabel = () => {
    const f = form.elements;
    return { kind: f.kind.value, satFat: f.satFat.value, sodium: f.sodium.value, sugar: f.sugar.value, sugarIs: f.sugarIs.value, whole: f.whole.checked };
  };
  /** Show the rank while the numbers are being typed. */
  function showRank() {
    const item = { category: form.elements.category.value, nutrition: N.clean(typedLabel()) };
    const r = N.rank(item);
    fill($("#label-rank"), r ? [window.PantryPlanScreen.rankBadge(item), ` ${r.why}`] : N.kindOf(item) === "none" ? "This category isn't ranked." : "Fill in all three numbers to see the rank.");
  }
  form.addEventListener("input", showRank);
  form.addEventListener("change", showRank);

  $("#add-lot").addEventListener("click", () => lotRow({ quantity: "", expires: "" }, { focus: true }));
  itemDialog.addEventListener("close", () => {
    holds.stopEditing();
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
    raw.nutrition = typedLabel();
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
    const base = L.withHolds({ ...item, ...kept }, existing?.holds);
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

  // ---------- home, plan and reports ----------
  const screenTools = {
    data: () => state.data,
    now,
    todayStr,
    plan,
    act,
    commit,
    go,
    goLogItem,
    openItem: (id) => openItem(id),
    throwOutLot,
    activity,
    historyRow,
    nudges: renderNudges,
    named: (transactions) => team.named(transactions),
  };
  const home = window.PantryHomeScreen.create(screenTools);
  const planScreen = window.PantryPlanScreen.create(screenTools);
  const reports = window.PantryReportsScreen.create(screenTools);
  const assistant = window.PantryAssistantScreen.create({
    ...screenTools,
    here: () => current === "assistant" && !document.querySelector("dialog[open]"),
    fillDelivery(lines, dropped) {
      log.fill("receive", lines, dropped);
      go("receive");
    },
  });

  // ---------- donations ----------
  $("#audience-select").replaceChildren(...Object.entries(L.AUDIENCES).map(([k, a]) => el("option", { value: k, text: a.label })));
  const donationForm = $("#donation-form");
  const currentNeeds = () => P.needs(plan(), state.data.settings);
  function draftOptions() {
    const s = state.data.settings;
    return {
      pantryName: s.pantryName || "our food pantry",
      contactName: s.contactName,
      contactInfo: s.contactInfo,
      audience: donationForm.elements.audience.value,
      dropOff: donationForm.elements.dropOff.value.trim(),
      amounts: donationForm.elements.amounts.checked,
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
        el("div", { class: "meta", text: n.items.map((i) => `${i.name}: ${amount(i.short, i.unit)}${i.days === null ? ` (have ${fmtNum(i.have)}, target ${fmtNum(i.par)})` : i.days < 1 ? " (out)" : ` (${plural(i.days, "day")} left)`}`).join(" · ") }),
      ],
      "Nothing is running short right now."
    );
    $("#ai-letter").hidden = !assistant.on();
    $("#copy-prompt").hidden = assistant.on();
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
  $("#ai-letter").addEventListener("click", async () => {
    const box = $("#draft");
    const button = $("#ai-letter");
    const draft = box.value;
    button.disabled = true;
    flash($("#copy-status"), "Rewriting…");
    try {
      const r = await assistant.letter(L.buildClaudePrompt(currentNeeds(), draft, draftOptions()), draft);
      // Someone may have kept typing while they waited. Their words win.
      if (box.value === draft) box.value = r.text;
      flash($("#copy-status"), box.value === r.text ? r.note : "You changed the draft while waiting, so it was left as it is.");
    } catch (e) {
      flash($("#copy-status"), e.message, "error");
    } finally {
      button.disabled = false;
    }
  });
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
          const refused = [];
          for (const imp of items) {
            const existing = state.data.items.find((i) => i.id === imp.id);
            const stock = existing || { quantity: 0, lots: [], expires: "", countedAt: "", barcodes: [] };
            const base = L.withHolds({ ...imp, quantity: stock.quantity, lots: stock.lots, expires: stock.expires, countedAt: stock.countedAt }, stock.holds);
            if (!imp.barcodes.length) base.barcodes = stock.barcodes;
            if (stock.nutrition) base.nutrition = stock.nutrition; // spreadsheets don't carry label numbers
            next = next.some((i) => i.id === base.id) ? next.map((i) => (i.id === base.id ? base : i)) : [...next, base];
            const r = G.setLots(next, base.id, imp.lots, "Spreadsheet import", now());
            if (r.errors.length) {
              refused.push(imp.name);
              continue;
            }
            next = r.items;
            if (r.transaction) txs.push(r.transaction);
            // A file can put food on hold, but only a person can take it off.
            for (const h of (imp.holds || []).filter((x) => !L.holdOf(base, x.expires))) {
              const on = G.setHold(next, { itemId: base.id, dates: [h.expires], why: h.why, note: h.note }, now());
              next = on.items;
              txs.push(...on.transactions);
            }
          }
          const odd = refused.length ? ` The amounts of ${refused.join(", ")} stayed as they were, because the file moves food on hold to another date.` : "";
          const ok = act((d) => {
            d.items = next;
            d.transactions = [...d.transactions, ...txs];
            d.bags = S.normalizeBags(d.bags, next);
          }, `Imported ${plural(items.length, "item")}.`);
          report.textContent = ok ? `Imported ${plural(items.length, "item")}.` + odd + skipped : "Nothing was imported. See the message at the top of the page.";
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
    }, "This pantry is made up, so try anything.", () => setTimeout(fillSettings));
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
    dress();
    if (current === "home") home.render();
    else if (current === "plan") planScreen.render();
    else if (current === "assistant") assistant.render();
    else if (current === "log") log.render();
    else if (current === "inventory") renderInventory();
    else if (current === "reports") {
      reports.render();
      renderHistory();
    } else if (current === "donations") renderDonations(false);
    else if (current === "settings") renderBagList();
    else if (current === "setup") setup.render();
    else if (current === "team") teamScreen.render();
    if (shut()) return;
    $("#location-list").replaceChildren(...[...new Set(state.data.items.map((i) => i.location).filter(Boolean))].sort().map((x) => el("option", { value: x })));
    renderItem();
  }

  // ---------- start ----------
  loadState();
  // Nothing of theirs is here, so there is nothing to read first.
  if (moved && !state.data.items.length && !state.readOnly && navigator.onLine) return location.replace(newAddress + location.hash);
  fillSettings();
  team.dropOld();
  // A shared computer signs out when the browser is closed. This mark goes away when that happens.
  let closed = false;
  try {
    closed = !sessionStorage.getItem("pantry.open");
    sessionStorage.setItem("pantry.open", "1");
  } catch {
    // without storage nothing was kept anyway
  }
  teamScreen.start(closed);
  // A link from an email. Like an invite, its code is taken out of the address bar right away.
  const asked = new URLSearchParams(location.search);
  if (asked.has("oobCode") && team.available) {
    history.replaceState(null, "", location.pathname + "#team");
    teamScreen.openMail(asked.get("mode") || "", asked.get("oobCode")).then(() => show("team"));
  }
  // The browser would otherwise come back to the old scroll position before the page is drawn.
  if (location.hash) show(location.hash.slice(1));
  else show("home");
  if (moved) {
    $("#moved").hidden = false;
    $("#moved-link").href = newAddress;
    $("#moved-backup").addEventListener("click", () => exportBackup());
  }

  // Works without a connection after the first visit (needs https or localhost).
  if ("serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") {
    navigator.serviceWorker.register(scriptUrl("sw.js")).catch(() => {});
  }
})();
