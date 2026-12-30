/*
 * Pantry Inventory Tracker: combining changes from several devices.
 *
 * Each save becomes a small "patch" that says what changed. Every device ends
 * up with the same inventory once it has the same patches, whatever order they
 * arrive in and however often, so phones can work offline and catch up later:
 *
 *   - Food in, hand-outs and throw-outs are added and subtracted, so two
 *     visits logged at the same moment both count.
 *   - A shelf count is the truth at the moment it was saved. Movements logged
 *     before it are already part of what was seen on the shelf; later ones
 *     still apply.
 *   - For names, targets, bags and settings, the latest change wins.
 *   - So it does for food on hold, separately for each package date. Two
 *     people who put different dates on hold both get their way.
 *
 * It also keeps track of who did what. Every entry says whose account sent it, an
 * undone entry stays on record with who undid it, and stock that changes without
 * an entry to explain it is listed too. An altered copy of the app can change the
 * shared inventory, as anyone on the team can, but not without its name on it.
 *
 * No page or network access here, so all of it can be tested in Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"), require("./ledger.js"), require("./storage.js"));
  else root.PantrySync = factory(root.PantryLogic, root.PantryLedger, root.PantryStorage);
})(typeof self !== "undefined" ? self : this, function (L, G, S) {
  "use strict";

  // 2: items can carry nutrition label numbers, and settings the weeks to plan for (app version 3.0.0).
  // 3: food can be on hold (4.1.0).
  // A phone that only knows an older version asks for a reload, so nothing is quietly dropped or handed out.
  const PATCH_VERSION = 3;
  const FIELDS = ["name", "category", "unit", "par", "dateType", "location", "notes", "lbsPerUnit", "barcodes", "countedAt", "uncounted", "nutrition"];
  // lastBackupAt stays on each device: a backup saved on one phone isn't on the others.
  const SHARED_SETTINGS = ["pantryName", "contactName", "contactInfo", "soonDays", "watchDays", "lowStockRatio", "coverWeeks"];
  const STAMP = /^[0-9a-z]{9}-[0-9a-z]{3}-[0-9a-z]{6}$/;
  const LAST_MS = 4102444800000; // the year 2100: later than this is a broken clock
  const isStamp = (s) => typeof s === "string" && STAMP.test(s) && parseInt(s.slice(0, 9), 36) <= LAST_MS;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isId = (id) => typeof id === "string" && id !== "" && L.cleanId(id) === id;
  const DAY = 86400000;
  const LATE = 10 * 60000; // how far clocks may differ
  const KEPT = 500; // of the undone entries, and of the changes without an entry, that stay on each device
  const bare = (o) => Object.assign(Object.create(null), o);

  // ---------- names ----------
  /** A person's name, without anything that could make it look like something else, such as characters that don't show. */
  const cleanName = (s) =>
    String(s ?? "").replace(/[\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu, "").replace(/[\s\p{Cc}]+/gu, " ").normalize("NFC").trim().slice(0, 40).trim();
  const plainName = (s) => cleanName(s).normalize("NFKC").toLowerCase();
  const sameName = (a, b) => plainName(a) === plainName(b);
  /**
   * Someone's name as the team sees it. People who share one are told apart by the start of their account's
   * number. The app always sends a name along, but an altered one could leave it out: then it's `email` if known.
   */
  function nameIn(doc, id, email) {
    if (!id) return "";
    if (!has(doc.people, id)) return email || `Someone without a name (${id.slice(0, 4)})`;
    const name = doc.people[id].v;
    const twin = Object.entries(doc.people).some(([other, p]) => other !== id && sameName(p.v, name));
    return twin ? `${name} (${id.slice(0, 4)})` : name;
  }

  // ---------- time ----------

  /** A sortable stamp: milliseconds, a counter for the same millisecond, and the device. */
  function makeStamp(ms, count, device) {
    return `${Math.min(LAST_MS, Math.max(0, Math.floor(ms))).toString(36).padStart(9, "0")}-${count.toString(36).padStart(3, "0")}-${device}`;
  }
  /** The next stamp, always later than `last` even if this device's clock is behind. */
  function nextStamp(last, now, device) {
    const [ms, count] = isStamp(last) ? [parseInt(last.slice(0, 9), 36), parseInt(last.slice(10, 13), 36)] : [0, -1];
    if (now > ms) return makeStamp(now, 0, device);
    return count < 46655 ? makeStamp(ms, count + 1, device) : makeStamp(ms + 1, 0, device);
  }

  /** When a stamp was made, in milliseconds. */
  const timeOf = (stamp) => parseInt(stamp.slice(0, 9), 36);

  // ---------- the shared record ----------

  /**
   * items: id -> { add, del, v: values, f: field stamps, h: { package date: { at, v: hold or null } },
   *   count: { at, lots }, deltas: { stamp: lots } }
   * bags and settings: key -> { at, v }.   people: account id -> { at, v: name }
   * gone: id -> { del, back, by, tx } for undone history entries. `by` undid it, `tx` is what it said, and
   *   `back` is set when the undo was itself undone. `copy` means tx came from whoever brought it back.
   * odd: stamp -> { by, items } for stock changes that no entry explains: see leftOver(). `freed` in it is
   *   item id -> package dates that were taken off hold without an entry.
   */
  const emptyDoc = () => ({ items: {}, bags: {}, settings: {}, gone: {}, people: {}, odd: {}, last: "" });

  const pairs = (lots) => lots.map((l) => [l.expires, l.quantity]);
  const total = (lots) => L.round2(lots.reduce((n, [, q]) => n + q, 0));

  /** Stock by package date before anything negative is evened out. */
  function rawLots(entry) {
    const sum = new Map(entry.count ? entry.count.lots : []);
    for (const lots of Object.values(entry.deltas)) for (const [d, q] of lots) sum.set(d, L.round2((sum.get(d) || 0) + q));
    return sum;
  }

  /** What is on the shelf. If two people handed out the same cans, the shortfall comes from the next dates. */
  function shelfLots(entry) {
    const sum = rawLots(entry);
    let short = 0;
    for (const q of sum.values()) if (q < 0) short = L.round2(short - q);
    const lots = L.cleanLots([...sum].map(([expires, quantity]) => ({ expires, quantity })));
    // What is on hold has been set aside, so it can't be what was handed out twice.
    return short ? L.takeFromLots(lots, short, (l) => !entry.h[l.expires]?.v).rest : lots;
  }
  const holdsOf = (entry) => Object.entries(entry.h).filter(([, x]) => x.v).map(([expires, x]) => ({ ...x.v, expires }));

  /** The app's data as this record describes it. */
  function toData(doc, transactions, local) {
    const items = Object.entries(doc.items)
      .filter(([, e]) => e.add > e.del)
      .sort(([a, x], [b, y]) => (x.add < y.add ? -1 : x.add > y.add ? 1 : a < b ? -1 : 1))
      .map(([id, e]) => L.normalizeItem({ ...e.v, id, quantity: 0, lots: shelfLots(e), holds: holdsOf(e) }))
      .filter((r) => !r.errors.length)
      .map((r) => r.item);
    const bags = Object.entries(doc.bags)
      .filter(([, b]) => b.v)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, b]) => ({ ...b.v, id }));
    const settings = { ...local };
    for (const [k, s] of Object.entries(doc.settings)) settings[k] = s.v;
    return { schemaVersion: S.SCHEMA_VERSION, items, transactions, bags: S.normalizeBags(bags, items), settings: S.normalizeSettings(settings) };
  }

  // ---------- patches ----------

  /** An item's holds by package date, without repeating the date. */
  const holdsByDate = (item) => new Map((item.holds || []).map(({ expires, ...hold }) => [expires, hold]));

  /**
   * What changed between two versions of the data. Returns null if nothing did.
   * With `doc`, stock changes also settle any shortfall that was being hidden.
   */
  function diff(before, after, doc) {
    const p = { v: PATCH_VERSION, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} };
    const old = new Map(before.items.map((i) => [i.id, i]));
    const now = new Map(after.items.map((i) => [i.id, i]));
    const oldTx = new Map(before.transactions.map((t) => [t.id, t]));
    const newTx = new Set(after.transactions.map((t) => t.id));
    p.tx = after.transactions.filter((t) => !oldTx.has(t.id));
    p.txDel = [...oldTx.keys()].filter((id) => !newTx.has(id));
    p.txBack = doc ? p.tx.map((t) => t.id).filter((id) => has(doc.gone, id)) : [];
    const counted = new Set(p.tx.filter((t) => t.type === "adjust").map((t) => t.itemId));

    for (const [id, item] of now) {
      const was = old.get(id);
      const e = {};
      if (!was) {
        e.add = 1;
        e.set = {};
        for (const f of FIELDS) if (item[f] !== undefined) e.set[f] = item[f];
        e.count = pairs(L.lotsOf(item));
        if (item.holds) e.hold = Object.fromEntries(holdsByDate(item));
      } else if (was !== item) {
        const set = {};
        for (const f of FIELDS) if (!same(was[f], item[f])) set[f] = item[f] ?? null; // null clears it on the other devices too
        if (Object.keys(set).length) e.set = set;
        const [holds, wasHolds] = [holdsByDate(item), holdsByDate(was)];
        const hold = [...new Set([...wasHolds.keys(), ...holds.keys()])].filter((d) => !same(holds.get(d), wasHolds.get(d)));
        if (hold.length) e.hold = Object.fromEntries(hold.map((d) => [d, holds.get(d) || null]));
        const lots = new Map(pairs(L.lotsOf(item)));
        const wasLots = new Map(pairs(L.lotsOf(was)));
        if (counted.has(id) || (has(set, "countedAt") && item.countedAt)) e.count = [...lots];
        else if (!same([...lots], [...wasLots])) {
          const from = doc && has(doc.items, id) ? rawLots(doc.items[id]) : wasLots;
          e.delta = [...new Set([...from.keys(), ...lots.keys()])].map((d) => [d, L.round2((lots.get(d) || 0) - (from.get(d) || 0))]).filter(([, q]) => q !== 0);
        }
      }
      if (Object.keys(e).length) p.items[id] = e;
    }
    for (const id of old.keys()) if (!now.has(id)) p.items[id] = { del: 1 };

    const oldBags = new Map(before.bags.map((b) => [b.id, b]));
    const newBags = new Map(after.bags.map((b) => [b.id, b]));
    const bag = (b) => ({ name: b.name, lines: b.lines });
    for (const [id, b] of newBags) if (!oldBags.has(id) || !same(bag(oldBags.get(id)), bag(b))) p.bags[id] = bag(b);
    for (const id of oldBags.keys()) if (!newBags.has(id)) p.bags[id] = null;
    for (const k of SHARED_SETTINGS) if (!same(before.settings[k], after.settings[k])) p.settings[k] = after.settings[k];

    const empty = !Object.keys(p.items).length && !p.tx.length && !p.txDel.length && !Object.keys(p.bags).length && !Object.keys(p.settings).length;
    return empty ? null : p;
  }

  /**
   * The change that takes `after` back to `before`, for Undo. Stock is put back as
   * a difference, never as a count, so anything others logged meanwhile stays.
   */
  function inverse(before, after, doc) {
    const p = diff(after, before);
    if (!p) return null;
    const now = new Map(after.items.map((i) => [i.id, i]));
    const was = new Map(before.items.map((i) => [i.id, i]));
    for (const [id, e] of Object.entries(p.items)) {
      if (e.add || e.del) continue;
      delete e.count;
      const lots = new Map(pairs(L.lotsOf(was.get(id))));
      const from = new Map(pairs(L.lotsOf(now.get(id))));
      e.delta = [...new Set([...from.keys(), ...lots.keys()])].map((d) => [d, L.round2((lots.get(d) || 0) - (from.get(d) || 0))]).filter(([, q]) => q !== 0);
      if (!e.delta.length) delete e.delta;
    }
    p.txBack = p.tx.map((t) => t.id).filter((id) => has(doc.gone, id));
    return p;
  }

  const cleanPairs = (raw, signed) =>
    (Array.isArray(raw) ? raw.slice(0, 400) : [])
      .filter((x) => Array.isArray(x) && typeof x[0] === "string" && (x[0] === "" || L.parseDate(x[0])) && Number.isFinite(x[1]) && Math.abs(x[1]) <= 1e6 && (signed ? x[1] !== 0 : x[1] > 0))
      .map(([d, q]) => [String(d), L.round2(q)]);

  const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  /** Words, numbers, yes or no, or nothing. The app never puts anything else in a single field. */
  const simple = (v) => v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v);
  const flat = (o) => Object.fromEntries(Object.entries(isObject(o) ? o : {}).filter(([, v]) => simple(v)));
  const flatList = (list) => (Array.isArray(list) ? list.slice(0, 400).filter(isObject).map(flat) : []);

  /** What a patch says about holds: package date -> the hold, or null to end it. */
  function cleanHold(raw) {
    const out = {};
    for (const [expires, h] of Object.entries(raw).slice(0, 400)) {
      if (expires && !L.parseDate(expires)) continue;
      if (h === null) out[expires] = null;
      else if (isObject(h)) for (const [d, hold] of holdsByDate(L.withHolds({}, [{ ...flat(h), expires }]))) out[d] = hold;
    }
    return out;
  }

  /**
   * A patch from another device, with anything malformed dropped. Null if it can't be used at all.
   * `by` is the account the storage service says it came from, never what the patch claims, and `t`
   * is when the service received it. A change from the future is refused, because it would win over
   * everything that others do until then. Whatever is in there, this never throws, and neither does
   * using it: one bad change would otherwise stop everyone's app.
   */
  function cleanPatch(raw, by, t) {
    try {
      const p = readPatch(raw, by, t);
      if (p) {
        const r = apply(emptyDoc(), [], [p]);
        toData(r.doc, r.transactions, {});
      }
      return p;
    } catch {
      return null;
    }
  }
  function readPatch(raw, by, t) {
    if (!isObject(raw) || !Number.isInteger(raw.v) || raw.v < 1 || raw.v > PATCH_VERSION || !isStamp(raw.at)) return null;
    if (t !== undefined && timeOf(raw.at) > t + LATE) return null;
    const entries = (o) => Object.entries(isObject(o) ? o : {}).filter(([k, v]) => isId(k) && v !== undefined);
    const p = { v: PATCH_VERSION, at: raw.at, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {}, by: String(by || "") };
    if (t) p.t = t;
    if (raw.start) p.start = 1;
    if (typeof raw.who === "string" && cleanName(raw.who)) p.who = cleanName(raw.who);
    for (const [id, e] of entries(raw.items)) {
      if (!e || typeof e !== "object") continue;
      const out = {};
      if (e.add) out.add = 1;
      if (e.del) out.del = 1;
      if (e.set && typeof e.set === "object") {
        out.set = {};
        for (const f of FIELDS) {
          if (!has(e.set, f)) continue;
          const v = e.set[f];
          if (simple(v)) out.set[f] = v;
          else if (f === "nutrition" && isObject(v)) out.set[f] = flat(v);
          else if (f === "barcodes" && Array.isArray(v)) out.set[f] = v.filter(simple);
        }
      }
      if (Array.isArray(e.count) || e.add) out.count = cleanPairs(e.count, false);
      if (e.delta) out.delta = cleanPairs(e.delta, true);
      if (isObject(e.hold)) out.hold = cleanHold(e.hold);
      p.items[id] = out;
    }
    p.tx = (Array.isArray(raw.tx) ? raw.tx : [])
      .filter((x) => isObject(x) && isId(x.id) && (!x.itemId || isId(x.itemId)))
      .map((x) => G.normalizeTransaction({ ...flat(x), lots: flatList(x.lots) }))
      .filter(Boolean);
    for (const k of ["txDel", "txBack"]) p[k] = (Array.isArray(raw[k]) ? raw[k] : []).filter(isId);
    for (const [id, b] of entries(raw.bags)) p.bags[id] = isObject(b) ? { name: simple(b.name) ? b.name : "", lines: flatList(b.lines) } : null;
    for (const [k, v] of entries(raw.settings)) if (SHARED_SETTINGS.includes(k) && simple(v)) p.settings[k] = v;
    return p;
  }

  const undone = (g) => !!g && g.del > g.back;

  /** An entry as it goes into the history. What it says about itself is kept, and what others rely on is filled in here. */
  function enter(t, p) {
    const made = timeOf(p.at);
    const entry = { ...t };
    for (const k of ["by", "before", "sent", "to"]) delete entry[k];
    // Who logged it comes from the storage service, never from the patch itself.
    if (p.by) entry.by = p.by;
    // Brought in when sharing began, so `by` is who brought it. Nobody can check who wrote it.
    if (p.start) entry.before = 1;
    // It can't be from the future, or it would stay at the top of the history.
    const written = Date.parse(t.recordedAt);
    if (!(written <= made + LATE)) entry.recordedAt = new Date(made).toISOString();
    if (t.date > new Date(made + 2 * DAY).toISOString().slice(0, 10)) entry.date = new Date(made).toISOString().slice(0, 10);
    if (!p.start && p.t - written > DAY) entry.sent = p.t;
    // What a shelf count came to, from the stock itself instead of the entry's word for it.
    const { count } = p.items[t.itemId] || {};
    if (count && t.type === "adjust" && !p.start && Math.abs(made - written) < DAY) entry.to = total(count);
    return entry;
  }

  /**
   * What a change did to an item's stock that the entries beside it don't account for, or null.
   * `said` is what those entries add up to. { count } is a shelf count without an entry, usually
   * because it matched. { change } can be honest too: when two people have handed out the same cans,
   * the next delivery evens that out.
   */
  function leftOver(c, said, start) {
    if (c.del) return { remove: 1 };
    if (c.count) {
      const count = total(c.count);
      if (c.add) return start || count !== (said || 0) ? { add: count } : null;
      return said === undefined ? { count } : null;
    }
    const change = L.round2(total(c.delta || []) - (said || 0));
    return change ? { change } : null;
  }

  /**
   * Add patches to a record. Applying one twice, or late, changes nothing it shouldn't.
   * Returns { doc, transactions } without touching what was passed in.
   */
  function apply(doc, transactions, patches) {
    const next = { items: bare(doc.items), bags: bare(doc.bags), settings: bare(doc.settings), gone: bare(doc.gone), people: bare(doc.people), odd: bare(doc.odd), last: doc.last };
    // Every entry there is, undone or not.
    const all = new Map(transactions.map((t) => [t.id, t]));
    for (const [id, g] of Object.entries(next.gone)) if (g.tx) all.set(id, g.tx);
    let touched = false;
    const copied = new Set();
    for (const p of patches) {
      const at = p.at;
      if (at > next.last) next.last = at;
      if (p.by && p.who && at > (next.people[p.by]?.at || "")) next.people[p.by] = { at, v: p.who };
      if (p.tx.length || p.txDel.length || p.txBack.length) touched = true;

      // What the entries in this patch, and the ones it undoes, say happened to each item's stock.
      const said = new Map();
      const say = (id, q) => said.set(id, L.round2((said.get(id) || 0) + q));
      const again = new Set(p.txBack);
      const freed = new Map(); // item id -> dates that were taken off hold, less those that an entry explains
      if (!p.start) for (const [id, c] of Object.entries(p.items)) if (c.hold) freed.set(id, new Set(Object.keys(c.hold).filter((d) => !c.hold[d])));
      const explain = (t) => t.lots.forEach((l) => freed.get(t.itemId)?.delete(l.expires));
      for (const t of p.tx) {
        if (t.type === "release") explain(t);
        if (!G.isHold(t)) say(t.itemId, ((again.has(t.id) && all.get(t.id)) || t).delta);
      }
      const notYet = []; // undone here, but this device hasn't seen the entry itself
      for (const id of p.txDel) {
        const t = all.get(id);
        if (!t) notYet.push(id);
        else if (t.type === "hold") explain(t);
        else if (!G.isHold(t)) say(t.itemId, -t.delta);
      }
      const odd = {};
      for (const [id, c] of Object.entries(p.items)) {
        if (!copied.has(id)) {
          const e = next.items[id] || { add: "", del: "", v: {}, f: {}, h: {}, count: null, deltas: {} };
          next.items[id] = { ...e, v: { ...e.v }, f: { ...e.f }, h: { ...e.h }, deltas: { ...e.deltas } };
          copied.add(id);
        }
        const e = next.items[id];
        if (c.add && at > e.add) e.add = at;
        if (c.del && at > e.del) e.del = at;
        for (const [f, v] of Object.entries(c.set || {})) {
          if (at > (e.f[f] || "")) {
            e.v[f] = v;
            e.f[f] = at;
          }
        }
        for (const [d, v] of Object.entries(c.hold || {})) if (at > (e.h[d]?.at || "")) e.h[d] = { at, v };
        if (c.count && (!e.count || at > e.count.at)) {
          e.count = { at, lots: c.count };
          for (const d of Object.keys(e.deltas)) if (d <= at) delete e.deltas[d];
        }
        if (c.delta && c.delta.length && (!e.count || at > e.count.at)) e.deltas[at] = c.delta;
        const left = leftOver(c, said.get(id), p.start);
        if (left || (c.count && notYet.length)) odd[id] = left || { fine: 1 };
      }
      if (!p.start) for (const [id, q] of said) if (q && !p.items[id]) odd[id] = { change: -q };
      const sent = p.t - timeOf(at) > DAY ? { sent: p.t } : {};
      const free = Object.fromEntries([...freed].filter(([, dates]) => dates.size).map(([id, dates]) => [id, [...dates]]));
      if (Object.keys(odd).length || notYet.length || Object.keys(free).length) {
        const o = next.odd[at];
        next.odd[at] = { by: p.by || "", ...(p.start ? { start: 1 } : {}), ...(notYet.length ? { undo: notYet } : {}), ...sent, items: { ...o?.items, ...odd }, ...withFreed({ ...o?.freed, ...free }) };
      }
      for (const id of p.txDel) {
        const g = next.gone[id] || { del: "", back: "" };
        if (at > g.del) next.gone[id] = { del: at, back: g.back, by: p.by || "", ...sent, ...(g.copy ? { copy: 1 } : {}) };
      }
      for (const id of p.txBack) {
        const g = next.gone[id] || { del: "", back: "" };
        if (at > g.back) next.gone[id] = { ...g, back: at };
      }
      for (const t of p.tx) {
        // The first version of an entry is the one that counts. Whoever brings an undone one back sends a
        // copy of it, which is only used until the real one is here.
        const g = next.gone[t.id];
        const copy = again.has(t.id);
        if (all.has(t.id) && (copy || !g?.copy)) continue;
        all.set(t.id, enter(t, p));
        if (!g) continue;
        const { copy: was, ...rest } = g;
        if (copy || was) next.gone[t.id] = copy ? { ...rest, copy: 1 } : rest;
      }
      for (const [id, v] of Object.entries(p.bags)) if (at > (next.bags[id]?.at || "")) next.bags[id] = { at, v };
      for (const [k, v] of Object.entries(p.settings)) if (at > (next.settings[k]?.at || "")) next.settings[k] = { at, v };
    }
    if (!touched) return { doc: trim(next), transactions };
    for (const [id, { tx, ...g }] of Object.entries(next.gone)) {
      if (undone(g) && all.has(id)) next.gone[id] = { ...g, tx: all.get(id) };
      else if (tx) next.gone[id] = g;
    }
    // An undo can arrive before the entry it takes back. Now that there are more of them, look again.
    for (const [at, o] of Object.entries(next.odd)) {
      if (!o.undo?.some((id) => all.has(id))) continue;
      const items = { ...o.items };
      const freed = { ...o.freed };
      const undo = o.undo.filter((id) => {
        const t = all.get(id);
        if (!t) return true;
        if (G.isHold(t)) {
          if (t.type === "hold" && has(freed, t.itemId)) freed[t.itemId] = freed[t.itemId].filter((d) => d !== t.lots[0].expires);
          return false;
        }
        const { change } = items[t.itemId] || { change: 0 };
        if (change !== undefined) items[t.itemId] = { change: L.round2(change + t.delta) };
        return false;
      });
      const { freed: was, ...rest } = o;
      next.odd[at] = { ...rest, items, undo, ...(was ? withFreed(freed) : {}) };
      if (!undo.length) delete next.odd[at].undo;
    }
    const live = [...all.values()].filter((t) => !undone(next.gone[t.id]));
    live.sort((a, b) => (a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { doc: trim(next), transactions: live };
  }

  /** What was taken off hold without an entry, as part of a record in `odd`: nothing if there is none. */
  function withFreed(freed) {
    const left = Object.entries(freed).filter(([, dates]) => dates.length);
    return left.length ? { freed: Object.fromEntries(left) } : {};
  }

  /** Drop what turned out to be explained, and the oldest of what is only kept for looking back. */
  function trim(doc) {
    for (const [at, o] of Object.entries(doc.odd)) {
      if (o.undo) continue;
      const items = Object.fromEntries(Object.entries(o.items).filter(([, x]) => x.change !== 0 && !x.fine));
      if (!Object.keys(items).length && !o.freed) delete doc.odd[at];
      else doc.odd[at] = { ...o, items };
    }
    for (const at of Object.keys(doc.odd).sort().slice(0, -KEPT)) delete doc.odd[at];
    const kept = Object.entries(doc.gone).filter(([, g]) => g.tx);
    kept.sort(([, a], [, b]) => (a.del < b.del ? -1 : 1));
    for (const [id, { tx, ...g }] of kept.slice(0, -KEPT)) if (tx) doc.gone[id] = g;
    return doc;
  }

  /**
   * What the history shows besides its entries, newest first:
   * undone: [{ entry, by, at, sent }] and other: [{ by, at, sent, start, items: [{ id, name, unit, kind, quantity }] }]
   * An item that was taken off hold without an entry has kind "release", and `dates`.
   */
  function trail(doc) {
    const latest = (a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0);
    const plain = ({ key, ...rest }) => (key ? rest : rest);
    const undoneOnes = Object.entries(doc.gone)
      .filter(([, g]) => g.tx)
      .map(([id, g]) => ({ key: g.del + id, entry: g.tx, by: g.by || "", at: timeOf(g.del), sent: g.sent }));
    // Stock of an item that had been removed by then doesn't matter to anyone.
    const removed = (e, at) => !!e && !!e.del && e.del < at && !(e.add > e.del && e.add < at);
    const about = (id) => ({ id, name: String(doc.items[id]?.v.name || "An item"), unit: String(doc.items[id]?.v.unit || "") });
    const others = Object.entries(doc.odd).map(([at, o]) => ({
      key: at,
      by: o.by,
      at: timeOf(at),
      sent: o.sent,
      start: !!o.start,
      items: [
        ...Object.entries(o.items)
          .filter(([id, x]) => x.change !== 0 && !x.fine && !(x.change && removed(doc.items[id], at)))
          .map(([id, x]) => {
            const [kind] = Object.keys(x);
            return { ...about(id), kind, quantity: kind === "remove" ? undefined : x[kind] };
          }),
        ...Object.entries(o.freed || {}).map(([id, dates]) => ({ ...about(id), kind: "release", quantity: undefined, dates })),
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    }));
    return { undone: undoneOnes.sort(latest).map(plain), other: others.filter((o) => o.items.length).sort(latest).map(plain) };
  }

  /** Swap account ids for people's names, for files and for when sharing ends. */
  function withNames(transactions, doc) {
    const names = new Map([...new Set(transactions.map((t) => t.by))].map((id) => [id, nameIn(doc, id)]));
    return transactions.map((t) => (t.by ? { ...t, by: names.get(t.by) } : t));
  }

  /** Cut a patch into parts of roughly `max` characters each, so a big inventory can be sent in pieces. */
  function split(patch, max) {
    const parts = [];
    const same = Object.fromEntries(["v", "at", "by", "who", "start"].filter((k) => patch[k]).map((k) => [k, patch[k]]));
    const fresh = () => ({ ...same, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {} });
    let part = fresh();
    let size = 0;
    const room = (n) => {
      if (size && size + n > max) {
        parts.push(part);
        part = fresh();
        size = 0;
      }
      size += n;
    };
    // Settings first, so a device that is joining can show the pantry's name.
    room(JSON.stringify(patch.settings).length);
    part.settings = patch.settings;
    const back = new Set(patch.txBack);
    const length = (t) => JSON.stringify(t).length + 1;
    const put = (t) => {
      part.tx.push(t);
      if (back.has(t.id)) part.txBack.push(t.id);
    };
    const entries = new Map();
    for (const t of patch.tx) entries.set(t.itemId, [...(entries.get(t.itemId) || []), t]);
    // An item goes together with its own entries if they fit, because they explain each other.
    for (const [id, e] of Object.entries(patch.items)) {
      const own = entries.get(id) || [];
      const alone = JSON.stringify(e).length + 50;
      const together = own.reduce((n, t) => n + length(t), alone);
      room(together <= max ? together : alone);
      part.items[id] = e;
      if (together > max) continue;
      own.forEach(put);
      entries.delete(id);
    }
    for (const [id, b] of Object.entries(patch.bags)) (room(JSON.stringify(b).length + 50), (part.bags[id] = b));
    for (const id of patch.txDel) (room(45), part.txDel.push(id));
    for (const t of [...entries.values()].flat()) (room(length(t)), put(t));
    parts.push(part);
    return parts;
  }

  /** Clean a record read from storage. */
  function cleanDoc(raw) {
    const out = emptyDoc();
    if (!raw || typeof raw !== "object") return out;
    const obj = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});
    const byId = (o) => Object.entries(obj(o)).filter(([id]) => isId(id));
    for (const [id, e] of byId(raw.items)) {
      if (!e || typeof e !== "object") continue;
      const deltas = {};
      for (const [at, lots] of Object.entries(obj(e.deltas))) if (isStamp(at)) deltas[at] = cleanPairs(lots, true);
      out.items[id] = {
        add: isStamp(e.add) ? e.add : "",
        del: isStamp(e.del) ? e.del : "",
        v: obj(e.v),
        f: obj(e.f),
        h: Object.fromEntries(
          Object.entries(obj(e.h))
            .filter(([d, x]) => (!d || L.parseDate(d)) && isObject(x) && isStamp(x.at) && (x.v === null || isObject(x.v)))
            .map(([d, x]) => [d, { at: x.at, v: x.v && cleanHold({ [d]: x.v })[d] }])
        ),
        count: e.count && isStamp(e.count.at) ? { at: e.count.at, lots: cleanPairs(e.count.lots, false) } : null,
        deltas,
      };
    }
    for (const k of ["bags", "settings"]) for (const [id, x] of byId(raw[k])) if (x && isStamp(x.at)) out[k][id] = { at: x.at, v: x.v ?? null };
    for (const [id, x] of Object.entries(obj(raw.people))) if (x && isStamp(x.at) && cleanName(x.v)) out.people[id] = { at: x.at, v: cleanName(x.v) };
    const sent = (x) => (Number.isFinite(x.sent) ? { sent: x.sent } : {});
    const ids = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === "string") : []);
    for (const [id, g] of byId(raw.gone)) {
      if (!isObject(g)) continue;
      const tx = g.tx ? G.normalizeTransaction(g.tx) : null;
      out.gone[id] = { del: isStamp(g.del) ? g.del : "", back: isStamp(g.back) ? g.back : "", ...(typeof g.by === "string" ? { by: g.by } : {}), ...sent(g), ...(g.copy ? { copy: 1 } : {}), ...(tx ? { tx } : {}) };
    }
    for (const [at, o] of Object.entries(obj(raw.odd))) {
      if (!isStamp(at) || !isObject(o)) continue;
      const items = {};
      for (const [id, x] of byId(o.items)) {
        const kind = ["count", "change", "add", "remove", "fine"].find((k) => Number.isFinite(x?.[k]));
        if (kind) items[id] = { [kind]: x[kind] };
      }
      const undo = ids(o.undo);
      const freed = Object.fromEntries(byId(o.freed).map(([id, dates]) => [id, ids(dates).filter((d) => !d || L.parseDate(d))]));
      out.odd[at] = { by: String(o.by || ""), ...(o.start ? { start: 1 } : {}), ...(undo.length ? { undo } : {}), ...sent(o), items, ...withFreed(freed) };
    }
    out.last = isStamp(raw.last) ? raw.last : "";
    return out;
  }

  return { PATCH_VERSION, LATE, emptyDoc, cleanDoc, nextStamp, timeOf, diff, inverse, apply, trail, toData, cleanName, sameName, nameIn, withNames, cleanPatch, split };
});
