/*
 * Pantry Inventory Tracker: persistence, schema migration and backups.
 *
 * `createStore(backend)` takes anything with getItem/setItem/removeItem
 * (window.localStorage in the browser, a Map-backed fake in tests).
 * Everything read from storage or a backup file is re-validated, because
 * both can be edited outside the app.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./logic.js"), require("./ledger.js"));
  } else {
    root.PantryStorage = factory(root.PantryLogic, root.PantryLedger);
  }
})(typeof self !== "undefined" ? self : this, function (L, G) {
  "use strict";

  const APP_ID = "pantry-inventory-tracker";
  // Version 3 lets an item hold several package dates and adds standard bags.
  // Version 2 data is upgraded as it is read. The storage key keeps its name.
  // Version 4 lets food be on hold. An app that doesn't know that would hand it out, so it must refuse the data.
  const SCHEMA_VERSION = 4;
  const KEY = "pantry.data.v2";
  const DRAFT_KEY = "pantry.draft.v1"; // an unfinished list on the Log screen
  const SETUP_KEY = "pantry.setup.v1"; // answers to the setup questionnaire
  const TEAM_KEY = "pantry.team.v2"; // who is signed in here. Keys are in keychain.js, never in this
  const OLD_TEAM_KEY = "pantry.team.v1"; // before version 4, this held the pantry's key as text
  const LEGACY_ITEMS = "pantry.items.v1";
  const LEGACY_SETTINGS = "pantry.settings.v1";
  const MAX_ITEMS = 5000;
  const MAX_TRANSACTIONS = 50000;
  const MAX_BAGS = 20;
  const MAX_BAG_LINES = 200;
  const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

  const DEFAULT_SETTINGS = {
    pantryName: "",
    contactName: "",
    contactInfo: "",
    lastBackupAt: "",
    coverWeeks: 4, // weeks of food the plan tries to keep on hand
    ...L.DEFAULT_SETTINGS,
  };

  function clampInt(v, lo, hi, d) {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  }

  function normalizeSettings(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const str = (v, n) => String(v ?? "").trim().slice(0, n);
    const soonDays = clampInt(r.soonDays, 1, 60, DEFAULT_SETTINGS.soonDays);
    const ratio = Number(r.lowStockRatio);
    return {
      pantryName: str(r.pantryName, 80),
      contactName: str(r.contactName, 80),
      contactInfo: str(r.contactInfo, 120),
      soonDays,
      watchDays: Math.max(soonDays, clampInt(r.watchDays, 1, 365, DEFAULT_SETTINGS.watchDays)),
      coverWeeks: clampInt(r.coverWeeks ?? undefined, 1, 12, DEFAULT_SETTINGS.coverWeeks),
      lowStockRatio: Number.isFinite(ratio) && ratio >= 0.05 && ratio <= 1 ? ratio : DEFAULT_SETTINGS.lowStockRatio,
      lastBackupAt: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(r.lastBackupAt || "")) ? r.lastBackupAt : "",
    };
  }

  function emptyData() {
    return { schemaVersion: SCHEMA_VERSION, items: [], transactions: [], bags: [], settings: normalizeSettings({}) };
  }

  /** Standard bags: a named list of items and quantities to hand out together. */
  function normalizeBags(raw, items) {
    const known = new Set(items.map((i) => i.id));
    const bags = [];
    for (const r of Array.isArray(raw) ? raw.slice(0, MAX_BAGS) : []) {
      if (!r || typeof r !== "object") continue;
      const name = String(r.name ?? "").trim().slice(0, 40);
      const lines = (Array.isArray(r.lines) ? r.lines.slice(0, MAX_BAG_LINES) : [])
        .map((l) => ({ itemId: String(l?.itemId ?? ""), quantity: L.round2(Number(l?.quantity)) }))
        .filter((l) => known.has(l.itemId) && l.quantity > 0 && l.quantity <= 1e6);
      if (name && lines.length) bags.push({ id: L.cleanId(r.id) || "b" + L.makeId().slice(1), name, lines });
    }
    return bags;
  }

  /**
   * An unfinished list from the Log screen, kept so a locked phone or a reload
   * doesn't lose a half-entered delivery. Anything odd is dropped.
   */
  function normalizeDraft(raw) {
    const str = (v, n) => String(v ?? "").slice(0, n);
    const out = {};
    for (const mode of ["receive", "handout", "discard", "count"]) {
      const c = raw && typeof raw === "object" && raw[mode] && typeof raw[mode] === "object" ? raw[mode] : {};
      const newItems = {};
      for (const r of (Array.isArray(c.newItems) ? c.newItems : Object.values(c.newItems || {})).slice(0, 500)) {
        if (!r || typeof r !== "object") continue;
        const { item, errors } = L.normalizeItem({ ...r, quantity: 0, lots: [] });
        if (!errors.length) newItems[item.id] = item;
      }
      out[mode] = {
        lines: (Array.isArray(c.lines) ? c.lines.slice(0, MAX_ITEMS) : [])
          .filter((l) => l && typeof l === "object" && l.itemId)
          .map((l) => ({
            key: str(l.key, 90),
            itemId: str(l.itemId, 40),
            quantity: str(l.quantity, 12),
            expires: l.expires === "" || L.parseDate(l.expires) ? str(l.expires, 10) : "",
            lbs: str(l.lbs, 12),
            ...(typeof l.at === "string" && l.at ? { at: str(l.at, 24) } : {}), // when this shelf was counted
          })),
        newItems,
        date: L.parseDate(c.date) ? str(c.date, 10) : "",
        source: G.SOURCES.includes(c.source) ? c.source : "",
        reason: G.DISCARD_REASONS.includes(c.reason) ? c.reason : "",
        note: str(c.note, 200),
        people: str(c.people, 2),
      };
    }
    return out;
  }

  /**
   * Validate and clean a whole data object (from storage or a backup).
   * Returns { data, warnings }. Bad entries are dropped and counted, never fatal.
   */
  function normalizeData(raw) {
    const warnings = [];
    const src = raw && typeof raw === "object" ? raw : {};
    const items = [];
    const seen = new Set();
    for (const r of Array.isArray(src.items) ? src.items.slice(0, MAX_ITEMS) : []) {
      if (!r || typeof r !== "object") continue;
      const { item, errors } = L.normalizeItem(r);
      if (errors.length) {
        warnings.push(`skipped item "${String(r.name ?? "").slice(0, 40)}": ${errors.join("; ")}`);
        continue;
      }
      if (seen.has(item.id)) item.id = L.makeId();
      seen.add(item.id);
      items.push(item);
    }
    const transactions = [];
    let badTx = 0;
    for (const r of Array.isArray(src.transactions) ? src.transactions.slice(-MAX_TRANSACTIONS) : []) {
      const t = G.normalizeTransaction(r);
      if (t) transactions.push(t);
      else badTx += 1;
    }
    if (badTx) warnings.push(`skipped ${badTx} unreadable history entr${badTx === 1 ? "y" : "ies"}`);
    if (Array.isArray(src.items) && src.items.length > MAX_ITEMS) warnings.push(`only the first ${MAX_ITEMS} items were kept`);
    return {
      data: {
        schemaVersion: SCHEMA_VERSION,
        items,
        transactions,
        bags: normalizeBags(src.bags, items),
        settings: normalizeSettings(src.settings),
      },
      warnings,
    };
  }

  function parseJSON(text) {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  function createStore(backend) {
    /** Load data, migrating v1 keys if needed. Returns { data, warnings, migrated }. */
    function load() {
      const raw = backend.getItem(KEY);
      const current = parseJSON(raw);
      if (raw != null && (!current || typeof current !== "object" || Array.isArray(current))) {
        // Keep the unreadable text so it can be recovered, and don't overwrite it.
        const quarantine = `${KEY}.unreadable`;
        try {
          if (backend.getItem(quarantine) == null) backend.setItem(quarantine, raw);
        } catch {
          // storage full: the original key is still untouched
        }
        return {
          data: emptyData(),
          warnings: [
            "The saved data in this browser could not be read, so it was set aside and editing is paused. Restore a backup, or use Delete all data to start fresh.",
          ],
          migrated: false,
          readOnly: true,
          raw,
        };
      }
      if (current && typeof current === "object") {
        if (current.schemaVersion > SCHEMA_VERSION) {
          return {
            data: emptyData(),
            warnings: ["This data was saved by a newer version of the app. Update the app before editing, or you may lose data."],
            migrated: false,
            readOnly: true,
            raw,
          };
        }
        return { ...normalizeData(current), shared: current.shared || null, migrated: false, readOnly: false, raw };
      }
      const legacyItems = parseJSON(backend.getItem(LEGACY_ITEMS));
      const legacySettings = parseJSON(backend.getItem(LEGACY_SETTINGS));
      if (legacyItems || legacySettings) {
        const { data, warnings } = normalizeData({ items: legacyItems, settings: legacySettings, transactions: [] });
        const saved = save(data);
        if (saved.ok) {
          backend.removeItem(LEGACY_ITEMS);
          backend.removeItem(LEGACY_SETTINGS);
        }
        return { data, warnings, migrated: true, readOnly: false, raw: saved.ok ? saved.raw : null };
      }
      return { data: emptyData(), warnings: [], migrated: false, readOnly: false, raw: null };
    }

    /**
     * Save. Returns { ok, error } instead of throwing (e.g. storage full).
     * `shared` is what team.js keeps to combine changes with other devices. It is
     * saved in the same write as the data, so the two can never disagree.
     */
    function save(data, shared) {
      try {
        const raw = JSON.stringify({ ...data, schemaVersion: SCHEMA_VERSION, ...(shared ? { shared } : {}) });
        backend.setItem(KEY, raw);
        return { ok: true, error: "", raw };
      } catch (e) {
        const full = e && (e.name === "QuotaExceededError" || e.code === 22);
        return {
          ok: false,
          error: full
            ? "This browser's storage is full. Export a backup, then delete old history to free space."
            : "Could not save. Your browser may be blocking storage (for example in private browsing).",
        };
      }
    }

    /** The raw saved text, to detect changes made by another tab. */
    const peek = () => backend.getItem(KEY);

    /** The unfinished Log list. Losing it is an annoyance, so failures stay quiet. */
    const loadDraft = () => normalizeDraft(parseJSON(backend.getItem(DRAFT_KEY)));
    function saveDraft(draft) {
      try {
        const empty = !draft || Object.values(draft).every((c) => !c.lines.length);
        if (empty) backend.removeItem(DRAFT_KEY);
        else backend.setItem(DRAFT_KEY, JSON.stringify(draft));
        return true;
      } catch {
        return false;
      }
    }

    /** Setup answers, exactly as saved. setup.js cleans them. */
    const loadSetup = () => parseJSON(backend.getItem(SETUP_KEY));
    function saveSetup(answers) {
      try {
        if (answers) backend.setItem(SETUP_KEY, JSON.stringify(answers));
        else backend.removeItem(SETUP_KEY);
        return true;
      } catch {
        return false;
      }
    }
    /** Who is signed in on this device. Never part of a backup. */
    const loadTeam = () => parseJSON(backend.getItem(TEAM_KEY));
    function saveTeam(team) {
      if (team) backend.setItem(TEAM_KEY, JSON.stringify(team));
      else backend.removeItem(TEAM_KEY);
    }
    /** Deletes a sign-in left by an older version. True if there was one. */
    function dropOldTeam() {
      const had = backend.getItem(OLD_TEAM_KEY) !== null;
      if (had) backend.removeItem(OLD_TEAM_KEY);
      return had;
    }
    return { load, save, peek, loadDraft, saveDraft, loadSetup, saveSetup, loadTeam, saveTeam, dropOldTeam, KEY };
  }

  // ---------- backup files ----------
  const outside = (now) => ({ app: APP_ID, schemaVersion: SCHEMA_VERSION, exportedAt: (now || new Date()).toISOString() });
  const inside = (data) => ({ items: data.items, transactions: data.transactions, bags: data.bags, settings: data.settings });
  /** A backup that anyone who has the file can read. */
  const makeBackup = (data, now) => JSON.stringify({ ...outside(now), ...inside(data) }, null, 2);
  /**
   * A backup that only opens with a password. The outside says what the file is and when it was made, and carries
   * the version, so that an app from before this doesn't take it for an empty inventory. `home` is the site's address.
   */
  async function lockBackup(vault, data, now, password, home) {
    const label = outside(now);
    return JSON.stringify(
      {
        ...label,
        about: `A locked backup from Pantry Inventory Tracker. To open it, choose Restore a backup at ${home}#settings and type its password. Nobody can open it without that.`,
        locked: 1,
        ...(await vault.lockFile(password, label.exportedAt, { ...label, ...inside(data) })),
      },
      null,
      2
    );
  }

  const DAMAGED = "That backup is damaged. Try another copy of it.";
  const noBackup = (error) => ({ data: null, warnings: [], error });
  /** Parse a backup file's text: { data, warnings, error }. If it takes a password there is `locked`, for openBackup(), and no data yet. */
  function readBackup(text) {
    if (typeof text !== "string" || text.length > MAX_BACKUP_BYTES) return noBackup("That file is too large to be a backup from this app.");
    const raw = parseJSON(text);
    if (!raw || typeof raw !== "object" || raw.app !== APP_ID) return noBackup("That file isn't a backup from this app.");
    if (Number(raw.schemaVersion) > SCHEMA_VERSION || Number(raw.locked) > 1) return noBackup("That backup is from a newer version of the app. Update the app first.");
    if (!raw.locked) {
      try {
        return { ...normalizeData(raw), error: "" };
      } catch {
        return noBackup(DAMAGED);
      }
    }
    const whole = /^[\w-]{22}$/.test(raw.salt) && /^[\w-]{40,}$/.test(raw.box) && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(raw.exportedAt);
    return whole ? { ...noBackup(""), locked: { at: raw.exportedAt, salt: raw.salt, box: raw.box } } : noBackup(DAMAGED);
  }
  /** Open a locked backup: { data, warnings, error }. */
  async function openBackup(vault, locked, password) {
    let raw;
    try {
      raw = await vault.openFile(password, locked.at, locked);
    } catch {
      return noBackup("That password doesn't open this file. If you're sure it's right, the file was changed or damaged.");
    }
    return raw?.locked ? noBackup(DAMAGED) : readBackup(JSON.stringify(raw));
  }

  return {
    MAX_ITEMS,
    APP_ID,
    SCHEMA_VERSION,
    KEY,
    DRAFT_KEY,
    SETUP_KEY,
    TEAM_KEY,
    MAX_BAGS,
    normalizeBags,
    normalizeDraft,
    LEGACY_ITEMS,
    LEGACY_SETTINGS,
    MAX_BACKUP_BYTES,
    normalizeSettings,
    normalizeData,
    emptyData,
    createStore,
    makeBackup,
    lockBackup,
    readBackup,
    openBackup,
  };
});
