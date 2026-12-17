/*
 * Pantry Inventory Tracker: stock movements and reports.
 *
 * Every change to a quantity is a transaction with a signed `delta`
 * (see DECISIONS.md D5). Functions here are pure: they take the current
 * items/transactions and return new arrays, never mutating their inputs.
 * No transaction ever holds information about the people served (D2).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./logic.js"));
  } else {
    root.PantryLedger = factory(root.PantryLogic);
  }
})(typeof self !== "undefined" ? self : this, function (L) {
  "use strict";

  const TYPES = {
    receive: { label: "Received", sign: 1 },
    distribute: { label: "Handed out", sign: -1 },
    discard: { label: "Discarded", sign: -1 },
    adjust: { label: "Count correction", sign: 0 },
  };

  const SOURCES = [
    "Food bank",
    "Grocery rescue",
    "Food drive",
    "Individual donor",
    "Purchased",
    "Other",
  ];

  const DISCARD_REASONS = ["Past use-by date", "Spoiled or damaged", "Recalled", "Other"];

  const MAX_HOUSEHOLD = 30;
  const MAX_NOTE = 200;

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function todayStr(now) {
    return L.formatDate(now || new Date());
  }

  function validDate(dateStr, now) {
    const d = L.parseDate(dateStr);
    if (!d) return false;
    // Allow back-dating, but not more than a day into the future.
    return L.daysUntil(dateStr, now || new Date()) <= 1;
  }

  function makeTransaction(item, fields, now) {
    const delta = round2(fields.delta);
    const lbs =
      fields.lbs != null && fields.lbs !== ""
        ? round2(Math.abs(Number(fields.lbs)))
        : round2(Math.abs(delta) * (item.lbsPerUnit || 0));
    return {
      id: "t" + L.makeId().slice(1),
      date: fields.date || todayStr(now),
      recordedAt: (now || new Date()).toISOString(),
      type: fields.type,
      itemId: item.id,
      itemName: item.name,
      category: item.category,
      unit: item.unit,
      delta,
      lbs,
      source: fields.type === "receive" ? fields.source || "Other" : "",
      reason: fields.type === "discard" ? fields.reason || "Other" : "",
      visitId: fields.visitId || "",
      householdSize: fields.householdSize || 0,
      note: String(fields.note || "").trim().slice(0, MAX_NOTE),
    };
  }

  /**
   * Record one stock movement for one item.
   * input: { type, itemId, quantity (positive; for "adjust" the new counted total),
   *          lbs?, source?, reason?, note?, date? }
   * Returns { items, transaction, errors }. On error, items is unchanged.
   */
  function recordMovement(items, input, now) {
    const errors = [];
    const type = input.type;
    if (!TYPES[type] || type === "distribute") {
      // Hand-outs go through recordVisit so they are grouped by household visit.
      errors.push("unknown movement type");
      return { items, transaction: null, errors };
    }
    const item = items.find((i) => i.id === input.itemId);
    if (!item) errors.push("item not found");

    const qty = round2(L.toNumber(input.quantity, NaN));
    if (!Number.isFinite(qty) || qty < 0 || qty > 1e6) errors.push("quantity must be a number from 0 to 1,000,000");
    else if (type !== "adjust" && qty === 0) errors.push("quantity must be at least 0.01");

    if (input.lbs != null && input.lbs !== "") {
      const lbs = Number(input.lbs);
      if (!Number.isFinite(lbs) || lbs < 0 || lbs > 1e6) errors.push("pounds must be a number from 0 to 1,000,000");
    }
    const date = input.date || todayStr(now);
    if (!validDate(date, now)) errors.push("date must be a real date, not in the future");
    if (type === "receive" && input.source && !SOURCES.includes(input.source)) errors.push("unknown source");
    if (type === "discard" && input.reason && !DISCARD_REASONS.includes(input.reason)) errors.push("unknown reason");
    if (errors.length) return { items, transaction: null, errors };

    let delta;
    if (type === "receive") delta = qty;
    else if (type === "discard") {
      if (qty > item.quantity) {
        return { items, transaction: null, errors: [`only ${item.quantity} ${item.unit} on hand`] };
      }
      delta = -qty;
    } else {
      delta = qty - item.quantity; // adjust: set to counted total
      if (delta === 0) return { items, transaction: null, errors: ["count matches what is recorded; nothing to change"] };
    }

    const transaction = makeTransaction(item, { ...input, type, delta, date }, now);
    const updated = items.map((i) => (i.id === item.id ? { ...i, quantity: round2(i.quantity + delta) } : i));
    return { items: updated, transaction, errors: [] };
  }

  /**
   * Record one household visit: several items handed out together.
   * input: { lines: [{ itemId, quantity }], householdSize?, date?, note? }
   * All lines are validated before anything changes (all or nothing).
   * Returns { items, transactions, errors }.
   */
  function recordVisit(items, input, now) {
    const errors = [];
    const lines = (input.lines || []).filter((l) => L.toNumber(l.quantity, 0) !== 0);
    if (!lines.length) errors.push("add at least one item to hand out");

    const size = input.householdSize === "" || input.householdSize == null ? 0 : Number(input.householdSize);
    if (!Number.isInteger(size) || size < 0 || size > MAX_HOUSEHOLD) {
      errors.push(`people in household must be a whole number up to ${MAX_HOUSEHOLD}, or left blank`);
    }
    const date = input.date || todayStr(now);
    if (!validDate(date, now)) errors.push("date must be a real date, not in the future");

    // Sum per item so two lines for the same item can't overdraw stock.
    const wanted = new Map();
    for (const line of lines) {
      const qty = round2(L.toNumber(line.quantity, NaN));
      if (!Number.isFinite(qty) || qty <= 0 || qty > 1e6) {
        errors.push("each quantity must be a number of at least 0.01");
        continue;
      }
      wanted.set(line.itemId, round2((wanted.get(line.itemId) || 0) + qty));
    }
    for (const [itemId, qty] of wanted) {
      const item = items.find((i) => i.id === itemId);
      if (!item) errors.push("an item in this visit no longer exists");
      else if (qty > item.quantity) errors.push(`${item.name}: only ${item.quantity} ${item.unit} on hand`);
      else if (L.expiryStatus(item, L.parseDate(date) || now || new Date()) === "expired") {
        errors.push(`${item.name} is past its use-by date and can't be handed out`);
      }
    }
    if (errors.length) return { items, transactions: [], errors };

    const visitId = "v" + L.makeId().slice(1);
    const transactions = [];
    let updated = items;
    for (const [itemId, qty] of wanted) {
      const item = updated.find((i) => i.id === itemId);
      transactions.push(
        makeTransaction(item, { type: "distribute", delta: -qty, date, visitId, householdSize: size, note: input.note }, now)
      );
      updated = updated.map((i) => (i.id === itemId ? { ...i, quantity: round2(i.quantity - qty) } : i));
    }
    return { items: updated, transactions, errors: [] };
  }

  /**
   * Items a volunteer can hand out, first-expiring-first-out.
   * Excludes empty stock and anything past a use-by date.
   */
  function pickList(items, now) {
    return L.sortByExpiry(items).filter(
      (i) => i.quantity > 0 && L.expiryStatus(i, now || new Date()) !== "expired"
    );
  }

  function inRange(t, from, to) {
    return (!from || t.date >= from) && (!to || t.date <= to);
  }

  function addTo(map, key, qty, lbs) {
    const e = map.get(key) || { key, quantity: 0, lbs: 0, count: 0 };
    e.quantity = round2(e.quantity + qty);
    e.lbs = round2(e.lbs + lbs);
    e.count += 1;
    map.set(key, e);
  }

  function sorted(map) {
    return [...map.values()].sort((a, b) => b.lbs - a.lbs || b.quantity - a.quantity || a.key.localeCompare(b.key));
  }

  /** Monday of the week containing the date string, as YYYY-MM-DD. */
  function weekStart(dateStr) {
    const d = L.parseDate(dateStr);
    const offset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - offset);
    return L.formatDate(d);
  }

  /**
   * Totals for a date range (inclusive, YYYY-MM-DD strings, either optional).
   * Households = number of visits; people = sum of household sizes given.
   */
  function buildActivityReport(transactions, range) {
    const { from, to } = range || {};
    const out = {
      from: from || "",
      to: to || "",
      received: { quantity: 0, lbs: 0, bySource: new Map(), byCategory: new Map() },
      distributed: { quantity: 0, lbs: 0, byCategory: new Map(), visits: 0, people: 0, visitsWithSize: 0 },
      discarded: { quantity: 0, lbs: 0, byReason: new Map(), byCategory: new Map() },
      adjustments: { count: 0, net: 0 },
      weekly: new Map(),
      transactionCount: 0,
    };
    const visits = new Map();
    for (const t of transactions) {
      if (!inRange(t, from, to)) continue;
      out.transactionCount += 1;
      const qty = Math.abs(t.delta);
      if (t.type === "receive") {
        out.received.quantity = round2(out.received.quantity + qty);
        out.received.lbs = round2(out.received.lbs + t.lbs);
        addTo(out.received.bySource, t.source || "Other", qty, t.lbs);
        addTo(out.received.byCategory, t.category, qty, t.lbs);
      } else if (t.type === "distribute") {
        out.distributed.quantity = round2(out.distributed.quantity + qty);
        out.distributed.lbs = round2(out.distributed.lbs + t.lbs);
        addTo(out.distributed.byCategory, t.category, qty, t.lbs);
        if (t.visitId && !visits.has(t.visitId)) visits.set(t.visitId, t.householdSize || 0);
        const w = weekStart(t.date);
        const wk = out.weekly.get(w) || { week: w, quantity: 0, lbs: 0, visits: new Set() };
        wk.quantity = round2(wk.quantity + qty);
        wk.lbs = round2(wk.lbs + t.lbs);
        if (t.visitId) wk.visits.add(t.visitId);
        out.weekly.set(w, wk);
      } else if (t.type === "discard") {
        out.discarded.quantity = round2(out.discarded.quantity + qty);
        out.discarded.lbs = round2(out.discarded.lbs + t.lbs);
        addTo(out.discarded.byReason, t.reason || "Other", qty, t.lbs);
        addTo(out.discarded.byCategory, t.category, qty, t.lbs);
      } else if (t.type === "adjust") {
        out.adjustments.count += 1;
        out.adjustments.net = round2(out.adjustments.net + t.delta);
      }
    }
    out.distributed.visits = visits.size;
    for (const size of visits.values()) {
      if (size > 0) {
        out.distributed.people += size;
        out.distributed.visitsWithSize += 1;
      }
    }
    return {
      ...out,
      received: { ...out.received, bySource: sorted(out.received.bySource), byCategory: sorted(out.received.byCategory) },
      distributed: { ...out.distributed, byCategory: sorted(out.distributed.byCategory) },
      discarded: {
        ...out.discarded,
        byReason: sorted(out.discarded.byReason),
        byCategory: sorted(out.discarded.byCategory),
      },
      weekly: [...out.weekly.values()]
        .map((w) => ({ week: w.week, quantity: w.quantity, lbs: w.lbs, visits: w.visits.size }))
        .sort((a, b) => a.week.localeCompare(b.week)),
    };
  }

  const TX_COLUMNS = [
    "date",
    "type",
    "itemName",
    "category",
    "delta",
    "unit",
    "lbs",
    "source",
    "reason",
    "visitId",
    "householdSize",
    "note",
    "recordedAt",
  ];

  function transactionsToCSV(transactions, range) {
    const { from, to } = range || {};
    const rows = transactions
      .filter((t) => inRange(t, from, to))
      .sort((a, b) => a.date.localeCompare(b.date) || a.recordedAt.localeCompare(b.recordedAt));
    const lines = [TX_COLUMNS.join(",")];
    for (const t of rows) {
      lines.push(TX_COLUMNS.map((c) => L.csvEscape(c === "type" ? TYPES[t.type]?.label || t.type : t[c])).join(","));
    }
    return lines.join("\r\n") + "\r\n";
  }

  /** Validate a transaction read from a backup. Returns the cleaned object or null. */
  function normalizeTransaction(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!Object.prototype.hasOwnProperty.call(TYPES, raw.type)) return null;
    if (typeof raw.date !== "string" || !L.parseDate(raw.date.trim())) return null;
    const delta = Number(raw.delta);
    const lbs = Number(raw.lbs || 0);
    if (typeof raw.delta !== "number" && typeof raw.delta !== "string") return null;
    if (!Number.isFinite(delta) || Math.abs(delta) > 1e6 || round2(delta) === 0) return null;
    // The sign must match the type, or undo would move stock the wrong way.
    if (raw.type === "receive" && delta < 0) return null;
    if ((raw.type === "distribute" || raw.type === "discard") && delta > 0) return null;
    if (!Number.isFinite(lbs) || lbs < 0 || lbs > 1e6) return null;
    const size = Number(raw.householdSize || 0);
    const str = (v, n) => String(v ?? "").slice(0, n);
    return {
      id: str(raw.id, 40) || "t" + L.makeId().slice(1),
      date: raw.date.trim(),
      recordedAt: typeof raw.recordedAt === "string" ? raw.recordedAt.slice(0, 40) : "",
      type: raw.type,
      itemId: str(raw.itemId, 40),
      itemName: str(raw.itemName, 120),
      category: L.CATEGORIES.includes(raw.category) ? raw.category : "Other",
      unit: str(raw.unit, 30),
      delta: round2(delta),
      lbs: round2(lbs),
      source: raw.type === "receive" && SOURCES.includes(raw.source) ? raw.source : raw.type === "receive" ? "Other" : "",
      reason:
        raw.type === "discard" && DISCARD_REASONS.includes(raw.reason) ? raw.reason : raw.type === "discard" ? "Other" : "",
      visitId: str(raw.visitId, 40),
      householdSize: Number.isInteger(size) && size >= 0 && size <= MAX_HOUSEHOLD ? size : 0,
      note: str(raw.note, MAX_NOTE),
    };
  }

  /** Remove a whole visit (undo a mistake): puts its items back on the shelf. */
  function undoVisit(items, transactions, visitId) {
    if (!visitId) return { items, transactions, errors: ["visit not found"] };
    const txs = transactions.filter((t) => t.visitId === visitId && t.type === "distribute");
    if (!txs.length) return { items, transactions, errors: ["visit not found"] };
    let updated = items;
    for (const t of txs) {
      updated = updated.map((i) => (i.id === t.itemId ? { ...i, quantity: round2(i.quantity - t.delta) } : i));
    }
    return {
      items: updated,
      transactions: transactions.filter((t) => !(t.visitId === visitId && t.type === "distribute")),
      errors: [],
    };
  }

  /**
   * Undo one receive / discard / count-correction entry. Visits are undone
   * whole with undoVisit. Fails if the stock it added has already been used.
   */
  function undoTransaction(items, transactions, txId) {
    const t = transactions.find((x) => x.id === txId);
    if (!t) return { items, transactions, errors: ["entry not found"] };
    if (t.type === "distribute" && t.visitId) return undoVisit(items, transactions, t.visitId);
    const item = items.find((i) => i.id === t.itemId);
    let updated = items;
    if (item) {
      const next = round2(item.quantity - t.delta);
      if (next < 0) {
        return { items, transactions, errors: [`can't undo: only ${item.quantity} ${item.unit} of ${item.name} left`] };
      }
      updated = items.map((i) => (i.id === item.id ? { ...i, quantity: next } : i));
    }
    return { items: updated, transactions: transactions.filter((x) => x.id !== txId), errors: [] };
  }

  return {
    undoTransaction,
    TYPES,
    SOURCES,
    DISCARD_REASONS,
    MAX_HOUSEHOLD,
    recordMovement,
    recordVisit,
    pickList,
    weekStart,
    buildActivityReport,
    transactionsToCSV,
    normalizeTransaction,
    undoVisit,
  };
});
