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
    // These two move nothing: they say which food may not be handed out for now.
    hold: { label: "Put on hold", sign: 0 },
    release: { label: "Taken off hold", sign: 0 },
  };
  const isHold = (t) => t.type === "hold" || t.type === "release";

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

  const round2 = L.round2;

  function todayStr(now) {
    return L.formatDate(now || new Date());
  }

  function validDate(dateStr, now) {
    const d = L.parseDate(dateStr);
    if (!d) return false;
    // Allow back-dating, but not more than a day into the future.
    return L.daysUntil(dateStr, now || new Date()) <= 1;
  }

  /** `fields.lots` is [{ expires, delta }]: which package dates the change touched. `held` is how many a hold is about. */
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
      reason: fields.type === "discard" || fields.type === "hold" ? fields.reason || "Other" : "",
      lots: fields.lots || [],
      visitId: fields.visitId || "",
      groupId: fields.groupId || "",
      householdSize: fields.householdSize || 0,
      note: String(fields.note || "").trim().slice(0, MAX_NOTE),
      ...(isHold(fields) ? { held: fields.held } : {}),
    };
  }

  /** Take food that isn't on hold first. What is on hold has been set aside, so it isn't what went missing. */
  function takeFreeFirst(item, lots, qty) {
    const free = L.takeFromLots(lots, qty, (l) => !L.holdOf(item, l.expires));
    const held = L.takeFromLots(free.rest, free.left);
    return { taken: [...free.taken, ...held.taken], rest: held.rest, left: held.left };
  }

  /**
   * Record one stock movement for one item.
   * input: { type, itemId, quantity (positive; for "adjust" the new counted total),
   *          expires? (receive: date on the package; discard: only from that date),
   *          lbs?, source?, reason?, note?, date?, groupId? }
   * Returns { items, transaction, errors }. On error, items is unchanged.
   */
  function recordMovement(items, input, now) {
    const errors = [];
    const type = input.type;
    if (!TYPES[type] || type === "distribute" || isHold(input)) {
      // Hand-outs go through recordVisit so they are grouped by household visit, and holds through setHold.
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

    const lots = L.lotsOf(item);
    let next;
    let changes;
    if (type === "receive") {
      const expires = String(input.expires || "").trim();
      if (expires && !L.parseDate(expires)) return { items, transaction: null, errors: ["the package date isn't a real date"] };
      if (round2(item.quantity + qty) > 1e6) return { items, transaction: null, errors: ["that would be more than 1,000,000 on hand"] };
      next = [...lots, { expires, quantity: qty }];
      changes = [{ expires, delta: qty }];
    } else if (type === "discard") {
      const only = input.expires;
      const allow = only == null ? null : (l) => l.expires === only;
      const available = allow ? round2(lots.filter(allow).reduce((n, l) => n + l.quantity, 0)) : item.quantity;
      if (qty > available) {
        return { items, transaction: null, errors: [`only ${available} ${L.unitFor(available, item.unit)} on hand${only ? ` dated ${only}` : ""}`] };
      }
      const r = L.takeFromLots(lots, qty, allow); // earliest date first
      next = r.rest;
      changes = r.taken.map((t) => ({ expires: t.expires, delta: -t.quantity }));
    } else {
      const diff = round2(qty - item.quantity); // adjust: set to counted total
      if (diff === 0) return { items, transaction: null, errors: ["count matches what is recorded; nothing to change"] };
      const free = lots.filter((l) => !L.holdOf(item, l.expires));
      if (diff < 0) {
        const r = takeFreeFirst(item, lots, -diff);
        next = r.rest;
        changes = r.taken.map((t) => ({ expires: t.expires, delta: -t.quantity }));
      } else {
        // Extra stock found while counting has no date of its own. Give it the
        // earliest date still good, so it is used early rather than forgotten.
        // If all there is is on hold, the extra can't be told apart from it.
        const today = now || new Date();
        const home = free.find((l) => l.expires && L.daysUntil(l.expires, today) >= 0) || free[free.length - 1] || lots[lots.length - 1] || { expires: "" };
        next = [...lots, { expires: home.expires, quantity: diff }];
        changes = [{ expires: home.expires, delta: diff }];
      }
    }

    const delta = round2(changes.reduce((n, c) => n + c.delta, 0));
    const transaction = makeTransaction(item, { ...input, type, delta, date, lots: changes }, now);
    const updated = items.map((i) => {
      if (i.id !== item.id) return i;
      const moved = L.withLots(i, next);
      return type === "adjust" ? { ...moved, countedAt: date } : moved;
    });
    return { items: updated, transaction, errors: [] };
  }

  /**
   * Record many movements of one type together: a whole delivery, a shelf
   * count, or a clear-out. All or nothing, and undone together (groupId).
   * input: { type, lines: [{ itemId, quantity, expires?, lbs? }], source?, reason?, note?, date? }
   * For "adjust", lines that match the record are only marked as counted.
   * Returns { items, transactions, errors, unchanged }.
   */
  function recordBatch(items, input, now) {
    const lines = (input.lines || []).filter((l) => String(l.quantity ?? "").trim() !== "");
    if (!lines.length) return { items, transactions: [], errors: ["nothing entered yet"], unchanged: 0 };
    const errors = [];
    const transactions = [];
    const groupId = "g" + L.makeId().slice(1);
    const date = input.date || todayStr(now);
    let updated = items;
    let unchanged = 0;
    for (const line of lines) {
      const item = updated.find((i) => i.id === line.itemId);
      if (!item) {
        errors.push("an item in this list no longer exists");
        continue;
      }
      const qty = round2(L.toNumber(line.quantity, NaN));
      if (input.type === "adjust" && qty === item.quantity && validDate(date, now)) {
        unchanged += 1;
        updated = updated.map((i) => (i.id === item.id ? { ...i, countedAt: date, uncounted: false } : i));
        continue;
      }
      // Food on hold goes out for the reason it was on hold, whatever was picked for the rest.
      const hold = input.type === "discard" && line.expires != null ? L.holdOf(item, line.expires) : null;
      const reason = hold && hold.why !== "Other" ? discardReason(hold) : input.reason;
      const r = recordMovement(updated, { ...line, type: input.type, source: input.source, reason, note: input.note, date, groupId }, now);
      if (r.errors.length) errors.push(...r.errors.map((e) => `${item.name}: ${e}`));
      else {
        updated = r.items;
        transactions.push(r.transaction);
      }
    }
    if (errors.length) return { items, transactions: [], errors, unchanged: 0 };
    return { items: updated, transactions, errors: [], unchanged };
  }

  /**
   * Set exactly what is on the shelf for each package date (the edit form).
   * A changed total is a count correction in the history; a corrected date
   * alone isn't a stock movement, so it leaves no entry.
   * Returns { items, transaction or null, errors }.
   */
  function setLots(items, itemId, lots, note, now) {
    const item = items.find((i) => i.id === itemId);
    if (!item) return { items, transaction: null, errors: ["item not found"] };
    const before = new Map(L.lotsOf(item).map((l) => [l.expires, l.quantity]));
    const next = L.withLots(item, lots);
    if (next.quantity > 1e6) return { items, transaction: null, errors: ["quantity must be a number from 0 to 1,000,000"] };
    const after = new Map(next.lots.map((l) => [l.expires, l.quantity]));
    const changes = [];
    for (const expires of new Set([...before.keys(), ...after.keys()])) {
      const d = round2((after.get(expires) || 0) - (before.get(expires) || 0));
      if (d !== 0) changes.push({ expires, delta: d });
    }
    // A new date would quietly take food off hold.
    const held = (c) => L.holdOf(item, c.expires);
    if (changes.some((c) => c.delta < 0 && held(c)) && changes.some((c) => c.delta > 0 && !held(c))) {
      return { items, transaction: null, errors: ["some of this food is on hold. Throw that out or take it off hold first, then change the other dates"] };
    }
    const delta = round2(next.quantity - item.quantity);
    const date = todayStr(now);
    const transaction = delta === 0 ? null : makeTransaction(item, { type: "adjust", delta, date, lots: changes, note }, now);
    const saved = transaction ? { ...next, countedAt: date } : next;
    return { items: items.map((i) => (i.id === itemId ? saved : i)), transaction, errors: [] };
  }

  /**
   * Put package dates of one item on hold, so the food stays in the stock but can't be handed out.
   * input: { itemId, dates: ["YYYY-MM-DD", or "" for food without a date], why, note? }
   * Returns { items, transactions, errors }, with one entry for each date, saved as one event.
   */
  const setHold = (items, input, now) => changeHolds(items, input, now, "hold");
  /** Take package dates off hold. input: { itemId, dates, note? } */
  const endHold = (items, input, now) => changeHolds(items, input, now, "release");

  /** Why food that was on hold is thrown out, in the words the reports use. */
  const discardReason = (hold) => ({ Recalled: "Recalled", "May be spoiled or damaged": "Spoiled or damaged" })[hold.why] || "Other";

  /**
   * For a recall: when food with these package dates came in and went out, so a pantry can judge whether to warn people.
   * `unknown` is how many of the item were handed out by entries that don't say which date they took.
   */
  function traceDates(transactions, itemId, dates) {
    const start = () => ({ quantity: 0, from: "", to: "" });
    const out = { in: { ...start(), sources: [] }, out: { ...start(), visits: 0 }, unknown: 0 };
    const visits = new Set();
    for (const t of transactions) {
      const side = t.itemId === itemId && { receive: out.in, distribute: out.out }[t.type];
      if (!side) continue;
      if (!t.lots.length && side === out.out) out.unknown = round2(out.unknown - t.delta);
      const lots = t.lots.filter((l) => dates.includes(l.expires));
      if (!lots.length) continue;
      side.quantity = round2(lots.reduce((n, l) => n + Math.abs(l.delta), side.quantity));
      if (!side.from || t.date < side.from) side.from = t.date;
      if (t.date > side.to) side.to = t.date;
      if (side === out.out) visits.add(t.visitId || t.id);
      else if (!side.sources.includes(t.source)) side.sources.push(t.source);
    }
    out.out.visits = visits.size;
    return out;
  }

  function changeHolds(items, input, now, type) {
    const fail = (error) => ({ items, transactions: [], errors: [error] });
    const item = items.find((i) => i.id === input.itemId);
    if (!item) return fail("item not found");
    const dates = [...new Set(input.dates || [])];
    if (!dates.length) return fail("choose which date it is about");
    const on = type === "hold";
    if (on && !L.HOLD_REASONS.includes(input.why)) return fail("unknown reason");
    for (const d of dates) {
      if (typeof d !== "string" || (d && !L.parseDate(d))) return fail("the package date isn't a real date");
      if (!!L.holdOf(item, d) === on) return fail(`${item.name} ${d ? `dated ${d}` : "without a date"} ${on ? "is already on hold" : "isn't on hold"}`);
    }
    const groupId = "g" + L.makeId().slice(1);
    const note = String(input.note || "").trim().slice(0, L.MAX_HOLD_NOTE);
    const amount = new Map(L.lotsOf(item).map((l) => [l.expires, l.quantity]));
    const transactions = dates.map((d) =>
      makeTransaction(item, { type, delta: 0, held: amount.get(d) || 0, lots: [{ expires: d, delta: 0 }], reason: input.why, note, groupId }, now)
    );
    const kept = (item.holds || []).filter((h) => !dates.includes(h.expires));
    const added = on ? dates.map((d) => ({ expires: d, why: input.why, note, since: todayStr(now) })) : [];
    return { items: items.map((i) => (i === item ? L.withHolds(i, [...kept, ...added]) : i)), transactions, errors: [] };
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
    const when = L.parseDate(date) || now || new Date();
    for (const [itemId, qty] of wanted) {
      const item = items.find((i) => i.id === itemId);
      if (!item) {
        errors.push("an item in this visit no longer exists");
        continue;
      }
      const usable = L.usableQuantity(item, when);
      const { hold, expired } = L.heldBack(item, when);
      const why = [hold ? "on hold" : "", expired ? "past its use-by date" : ""].filter(Boolean).join(" or ");
      if (why && usable === 0) errors.push(`${item.name} is ${why} and can't be handed out`);
      else if (qty > usable) errors.push(why ? `${item.name}: only ${usable} ${L.unitFor(usable, item.unit)} can be handed out. ${L.whyFewer(item, when)}` : `${item.name}: only ${usable} ${L.unitFor(usable, item.unit)} on hand`);
    }
    if (errors.length) return { items, transactions: [], errors };

    const visitId = "v" + L.makeId().slice(1);
    const transactions = [];
    let updated = items;
    for (const [itemId, qty] of wanted) {
      const item = updated.find((i) => i.id === itemId);
      // Earliest package date first, never from a lot that is on hold or past its use-by date.
      const r = L.takeFromLots(L.lotsOf(item), qty, (l) => L.canHandOut(item, l, when));
      const lots = r.taken.map((t) => ({ expires: t.expires, delta: -t.quantity }));
      transactions.push(
        makeTransaction(item, { type: "distribute", delta: -qty, date, visitId, householdSize: size, note: input.note, lots }, now)
      );
      updated = updated.map((i) => (i.id === itemId ? L.withLots(i, r.rest) : i));
    }
    return { items: updated, transactions, errors: [] };
  }

  /**
   * Items a volunteer can hand out, first-expiring-first-out.
   * Excludes empty stock and anything on hold or past a use-by date.
   */
  function pickList(items, now) {
    const when = now || new Date();
    const first = new Map(items.map((i) => [i.id, L.nextLot(i, when)]));
    return L.sortByExpiry(items.filter((i) => first.get(i.id)).map((i) => ({ ...i, expires: first.get(i.id).expires }))).map((i) =>
      items.find((x) => x.id === i.id)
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
   * A visit is one hand-out, so a household that comes twice counts twice. People = sum of household sizes given.
   */
  function buildActivityReport(transactions, range) {
    const { from, to } = range || {};
    const out = {
      from: from || "",
      to: to || "",
      received: { quantity: 0, lbs: 0, bySource: new Map(), byCategory: new Map() },
      distributed: { quantity: 0, lbs: 0, foodLbs: 0, byCategory: new Map(), visits: 0, people: 0, visitsWithSize: 0 },
      discarded: { quantity: 0, lbs: 0, byReason: new Map(), byCategory: new Map() },
      adjustments: { count: 0, net: 0 },
      weekly: new Map(),
      transactionCount: 0,
    };
    const visits = new Map();
    for (const t of transactions) {
      if (!inRange(t, from, to) || isHold(t)) continue;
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
        if (L.isFood(t)) out.distributed.foodLbs = round2(out.distributed.foodLbs + t.lbs); // what meals are worked out from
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
    "packageDates",
    "recordedAt",
  ];

  function transactionsToCSV(transactions, range) {
    const { from, to } = range || {};
    const rows = transactions
      .filter((t) => inRange(t, from, to))
      .sort((a, b) => a.date.localeCompare(b.date) || a.recordedAt.localeCompare(b.recordedAt));
    const columns = rows.some((t) => t.by) ? [...TX_COLUMNS, "by"] : TX_COLUMNS;
    const lines = [columns.map((c) => (c === "by" ? "loggedBy" : c)).join(",")];
    for (const t of rows) {
      const own = {
        ...t,
        type: TYPES[t.type]?.label || t.type,
        packageDates: (t.lots || []).map((l) => `${l.expires || "no date"}: ${Math.abs(l.delta) || t.held || 0}`).join("; "),
        by: t.by && t.before ? `Brought in by ${t.by}` : t.by,
      };
      lines.push(columns.map((c) => L.csvEscape(own[c])).join(","));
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
    if (!Number.isFinite(delta) || Math.abs(delta) > 1e6) return null;
    if (isHold(raw)) return holdEntry(raw, delta);
    if (round2(delta) === 0) return null;
    // The sign must match the type, or undo would move stock the wrong way.
    if (raw.type === "receive" && delta < 0) return null;
    if ((raw.type === "distribute" || raw.type === "discard") && delta > 0) return null;
    if (!Number.isFinite(lbs) || lbs < 0 || lbs > 1e6) return null;
    const size = Number(raw.householdSize || 0);
    // Package dates are kept only if they add up to the entry's own total.
    const lots = (Array.isArray(raw.lots) ? raw.lots.slice(0, 100) : [])
      .filter((l) => l && typeof l === "object" && (l.expires === "" || L.parseDate(l.expires)))
      .map((l) => ({ expires: String(l.expires).trim(), delta: round2(Number(l.delta)) }))
      .filter((l) => Number.isFinite(l.delta) && l.delta !== 0 && Math.abs(l.delta) <= 1e6);
    const lotsAddUp = round2(lots.reduce((n, l) => n + l.delta, 0)) === round2(delta);
    return {
      ...entryBase(raw),
      delta: round2(delta),
      lbs: round2(lbs),
      source: raw.type === "receive" && SOURCES.includes(raw.source) ? raw.source : raw.type === "receive" ? "Other" : "",
      reason:
        raw.type === "discard" && DISCARD_REASONS.includes(raw.reason) ? raw.reason : raw.type === "discard" ? "Other" : "",
      lots: lotsAddUp ? lots : [],
      visitId: str(raw.visitId, 40),
      groupId: str(raw.groupId, 40),
      householdSize: Number.isInteger(size) && size >= 0 && size <= MAX_HOUSEHOLD ? size : 0,
      note: str(raw.note, MAX_NOTE),
      ...(raw.type === "adjust" && Number.isFinite(raw.to) && raw.to >= 0 ? { to: round2(raw.to) } : {}), // what the count came to
      ...entrySender(raw),
    };
  }

  const str = (v, n) => String(v ?? "").slice(0, n);
  const entryBase = (raw) => ({
    id: L.cleanId(raw.id) || "t" + L.makeId().slice(1),
    date: raw.date.trim(),
    recordedAt: typeof raw.recordedAt === "string" ? raw.recordedAt.slice(0, 40) : "",
    type: raw.type,
    itemId: L.cleanId(raw.itemId),
    itemName: str(raw.itemName, 120),
    category: L.CATEGORIES.includes(raw.category) ? raw.category : "Other",
    unit: str(raw.unit, 30),
  });
  /** When a team shares the inventory: see enter() in sync.js. */
  const entrySender = (raw) => ({
    ...(raw.by ? { by: str(raw.by, 60) } : {}), // who logged it
    ...(raw.before ? { before: 1 } : {}), // or brought it in, when sharing began
    ...(Number.isFinite(raw.sent) && raw.sent > 0 ? { sent: raw.sent } : {}), // when it arrived, if that was long after
  });

  /** An entry about a hold is about one package date, and moves nothing. */
  function holdEntry(raw, delta) {
    const [lot] = Array.isArray(raw.lots) ? raw.lots : [];
    const expires = String(lot?.expires ?? "?").trim();
    if (delta !== 0 || !Number.isFinite(raw.held) || raw.held < 0 || raw.held > 1e6 || (expires && !L.parseDate(expires))) return null;
    return {
      ...entryBase(raw),
      delta: 0,
      lbs: 0,
      source: "",
      reason: raw.type === "release" ? "" : L.HOLD_REASONS.includes(raw.reason) ? raw.reason : "Other",
      lots: [{ expires, delta: 0 }],
      visitId: "",
      groupId: str(raw.groupId, 40),
      householdSize: 0,
      note: str(raw.note, MAX_NOTE),
      held: round2(raw.held),
      ...entrySender(raw),
    };
  }

  /** The item as it would be without this entry, or null if that stock is gone. */
  function reverseEntry(item, t) {
    let lots = L.lotsOf(item);
    // Entries from before package dates were tracked have no lots of their own.
    const changes = t.lots && t.lots.length ? t.lots : [{ expires: t.delta < 0 ? (lots[0] ? lots[0].expires : "") : null, delta: t.delta }];
    for (const c of changes) if (c.delta < 0) lots = [...lots, { expires: c.expires, quantity: -c.delta }];
    lots = L.cleanLots(lots);
    for (const c of changes) {
      if (c.delta <= 0) continue;
      const same = L.takeFromLots(lots, c.delta, (l) => l.expires === c.expires);
      // Some of that date was already used: take the rest from the latest dates.
      const rest = takeFreeFirst(item, [...same.rest].reverse(), same.left);
      if (rest.left > 0) return null;
      lots = L.cleanLots(rest.rest);
    }
    return L.withLots(item, lots);
  }

  /** Undo a set of entries together. Nothing changes unless all of them can be undone. */
  function undoEntries(items, transactions, txs) {
    let updated = items;
    for (const t of [...txs].reverse()) {
      const item = updated.find((i) => i.id === t.itemId);
      if (!item) continue; // the item was removed since; only the history entry goes
      const next = reverseEntry(item, t);
      if (!next) return { items, transactions, errors: [`can't undo: only ${item.quantity} ${L.unitFor(item.quantity, item.unit)} of ${item.name} left`] };
      updated = updated.map((i) => (i.id === item.id ? next : i));
    }
    const gone = new Set(txs);
    return { items: updated, transactions: transactions.filter((t) => !gone.has(t)), errors: [] };
  }

  /** Remove a whole visit (undo a mistake): puts its items back on the shelf. */
  function undoVisit(items, transactions, visitId) {
    const txs = visitId ? transactions.filter((t) => t.visitId === visitId && t.type === "distribute") : [];
    if (!txs.length) return { items, transactions, errors: ["visit not found"] };
    return undoEntries(items, transactions, txs);
  }

  /**
   * Undo an entry together with everything saved with it: the whole visit,
   * delivery, clear-out or count. Fails if the stock it added is already used.
   */
  function undoTransaction(items, transactions, txId) {
    const t = transactions.find((x) => x.id === txId);
    if (!t) return { items, transactions, errors: ["entry not found"] };
    if (isHold(t)) return { items, transactions, errors: ["a hold can't be undone here. Open the item to change it"] };
    if (t.type === "distribute" && t.visitId) return undoVisit(items, transactions, t.visitId);
    const txs = t.groupId ? transactions.filter((x) => x.groupId === t.groupId && x.type === t.type) : [t];
    return undoEntries(items, transactions, txs);
  }

  /**
   * History as people think of it: one event per visit, delivery, clear-out or
   * count, newest first. [{ id, type, date, recordedAt, entries, quantity, lbs }]
   */
  function groupHistory(transactions) {
    const events = new Map();
    for (const t of transactions) {
      const key = t.type === "distribute" && t.visitId ? "v:" + t.visitId : t.groupId ? `g:${t.type}:${t.groupId}` : "t:" + t.id;
      const e = events.get(key) || { id: t.id, type: t.type, date: t.date, recordedAt: t.recordedAt, entries: [], quantity: 0, lbs: 0 };
      e.entries.push(t);
      e.quantity = round2(e.quantity + t.delta);
      e.lbs = round2(e.lbs + t.lbs);
      events.set(key, e);
    }
    return [...events.values()].sort((a, b) => b.date.localeCompare(a.date) || b.recordedAt.localeCompare(a.recordedAt));
  }

  /**
   * Everything to show in a history, newest first: [{ date, recordedAt, event, undone, other }].
   * `event` is one of groupHistory's. With `undone` { by, sent } it was taken back on that date.
   * `other` { by, sent, start, items } is a change to the stock that has no entry. A team's `trail` has
   * those two: see trail() in sync.js. type: a kind of entry, or "other" for only what isn't in the history itself.
   */
  function activity(transactions, trail, { type, itemId } = {}) {
    const fits = (t) => (!type || type === "other" || t.type === type || (type === "hold" && isHold(t))) && (!itemId || t.itemId === itemId);
    const on = (at) => ({ date: todayStr(new Date(at)), recordedAt: new Date(at).toISOString() });
    const rows = type === "other" ? [] : groupHistory(transactions.filter(fits)).map((event) => ({ date: event.date, recordedAt: event.recordedAt, event }));
    const together = new Map(); // entries undone in one go
    for (const u of trail.undone.filter((x) => fits(x.entry))) {
      const key = `${u.at}|${u.by}`;
      together.set(key, { ...u, entries: [...(together.get(key)?.entries || []), u.entry] });
    }
    for (const { by, at, sent, entries } of together.values()) for (const event of groupHistory(entries)) rows.push({ ...on(at), event, undone: { by, sent } });
    if (!type || type === "other") {
      for (const { by, at, sent, start, items } of trail.other) {
        const shown = itemId ? items.filter((i) => i.id === itemId) : items;
        if (shown.length) rows.push({ ...on(at), other: { by, sent, start, items: shown } });
      }
    }
    return rows.sort((a, b) => b.date.localeCompare(a.date) || b.recordedAt.localeCompare(a.recordedAt));
  }

  return {
    recordBatch,
    setLots,
    groupHistory,
    activity,
    undoTransaction,
    TYPES,
    SOURCES,
    DISCARD_REASONS,
    MAX_HOUSEHOLD,
    isHold,
    setHold,
    endHold,
    discardReason,
    traceDates,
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
