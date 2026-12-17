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
  const SCHEMA_VERSION = 2;
  const KEY = "pantry.data.v2";
  const LEGACY_ITEMS = "pantry.items.v1";
  const LEGACY_SETTINGS = "pantry.settings.v1";
  const MAX_ITEMS = 5000;
  const MAX_TRANSACTIONS = 50000;
  const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

  const DEFAULT_SETTINGS = {
    pantryName: "",
    contactName: "",
    contactInfo: "",
    lastBackupAt: "",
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
      lowStockRatio: Number.isFinite(ratio) && ratio >= 0.05 && ratio <= 1 ? ratio : DEFAULT_SETTINGS.lowStockRatio,
      lastBackupAt: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(r.lastBackupAt || "")) ? r.lastBackupAt : "",
    };
  }

  function emptyData() {
    return { schemaVersion: SCHEMA_VERSION, items: [], transactions: [], settings: normalizeSettings({}) };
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
      data: { schemaVersion: SCHEMA_VERSION, items, transactions, settings: normalizeSettings(src.settings) },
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
        return { ...normalizeData(current), migrated: false, readOnly: false, raw };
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

    /** Save. Returns { ok, error } instead of throwing (e.g. storage full). */
    function save(data) {
      try {
        const raw = JSON.stringify({ ...data, schemaVersion: SCHEMA_VERSION });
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
    return { load, save, peek, KEY };
  }

  function makeBackup(data, now) {
    return JSON.stringify(
      {
        app: APP_ID,
        schemaVersion: SCHEMA_VERSION,
        exportedAt: (now || new Date()).toISOString(),
        items: data.items,
        transactions: data.transactions,
        settings: data.settings,
      },
      null,
      2
    );
  }

  /** Parse a backup file's text. Returns { data, warnings, error }. */
  function readBackup(text) {
    if (typeof text !== "string" || text.length > MAX_BACKUP_BYTES) {
      return { data: null, warnings: [], error: "That file is too large to be a backup from this app." };
    }
    const raw = parseJSON(text);
    if (!raw || typeof raw !== "object" || raw.app !== APP_ID) {
      return { data: null, warnings: [], error: "That file isn't a backup from this app." };
    }
    if (Number(raw.schemaVersion) > SCHEMA_VERSION) {
      return { data: null, warnings: [], error: "That backup is from a newer version of the app. Update the app first." };
    }
    const { data, warnings } = normalizeData(raw);
    return { data, warnings, error: "" };
  }

  return {
    MAX_ITEMS,
    APP_ID,
    SCHEMA_VERSION,
    KEY,
    LEGACY_ITEMS,
    LEGACY_SETTINGS,
    MAX_BACKUP_BYTES,
    normalizeSettings,
    normalizeData,
    emptyData,
    createStore,
    makeBackup,
    readBackup,
  };
});
