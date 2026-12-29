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
 *
 * No page or network access here, so all of it can be tested in Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"), require("./ledger.js"), require("./storage.js"));
  else root.PantrySync = factory(root.PantryLogic, root.PantryLedger, root.PantryStorage);
})(typeof self !== "undefined" ? self : this, function (L, G, S) {
  "use strict";

  // 2: items can carry nutrition label numbers, and settings the weeks to plan for (app version 3.0.0).
  // A phone that only knows an older version asks for a reload, so nothing is quietly dropped.
  const PATCH_VERSION = 2;
  const FIELDS = ["name", "category", "unit", "par", "dateType", "location", "notes", "lbsPerUnit", "barcodes", "countedAt", "uncounted", "nutrition"];
  // lastBackupAt stays on each device: a backup saved on one phone isn't on the others.
  const SHARED_SETTINGS = ["pantryName", "contactName", "contactInfo", "soonDays", "watchDays", "lowStockRatio", "coverWeeks"];
  const STAMP = /^[0-9a-z]{9}-[0-9a-z]{3}-[0-9a-z]{6}$/;
  const LAST_MS = 4102444800000; // the year 2100: later than this is a broken clock
  const isStamp = (s) => typeof s === "string" && STAMP.test(s) && parseInt(s.slice(0, 9), 36) <= LAST_MS;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const bare = (o) => Object.assign(Object.create(null), o);

  // ---------- names ----------
  /** A person's name, without anything that could make it look like something else, such as invisible characters. */
  const cleanName = (s) => String(s ?? "").replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, "").normalize("NFC").trim().slice(0, 40).trim();
  const plainName = (s) => cleanName(s).normalize("NFKC").toLowerCase();
  const sameName = (a, b) => plainName(a) === plainName(b);
  /** Someone's name as the team sees it. People who share one are told apart by the start of their account's number. */
  function nameIn(doc, id) {
    if (!has(doc.people, id)) return "";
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

  // ---------- the shared record ----------

  /**
   * items: id -> { add, del, v: values, f: field stamps, count: { at, lots }, deltas: { stamp: lots } }
   * bags and settings: key -> { at, v }.   gone: id -> { del, back } for undone history
   * entries; `back` is set when the undo was itself undone.   people: account id -> { at, v: name }
   */
  const emptyDoc = () => ({ items: {}, bags: {}, settings: {}, gone: {}, people: {}, last: "" });

  const pairs = (lots) => lots.map((l) => [l.expires, l.quantity]);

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
    return short ? L.takeFromLots(lots, short).rest : lots;
  }

  /** The app's data as this record describes it. */
  function toData(doc, transactions, local) {
    const items = Object.entries(doc.items)
      .filter(([, e]) => e.add > e.del)
      .sort(([a, x], [b, y]) => (x.add < y.add ? -1 : x.add > y.add ? 1 : a < b ? -1 : 1))
      .map(([id, e]) => L.normalizeItem({ ...e.v, id, quantity: 0, lots: shelfLots(e) }))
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
      } else if (was !== item) {
        const set = {};
        for (const f of FIELDS) if (!same(was[f], item[f])) set[f] = item[f] ?? null; // null clears it on the other devices too
        if (Object.keys(set).length) e.set = set;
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
      .filter((x) => Array.isArray(x) && (x[0] === "" || L.parseDate(x[0])) && Number.isFinite(x[1]) && Math.abs(x[1]) <= 1e6 && (signed ? x[1] !== 0 : x[1] > 0))
      .map(([d, q]) => [String(d), L.round2(q)]);

  /** True for a patch written by a newer version of the app than this one. */
  const isNewer = (raw) => !!raw && typeof raw === "object" && Number(raw.v) > PATCH_VERSION;

  /**
   * A patch from another device, with anything malformed dropped. Null if it can't be used at all.
   * `by` is the account the storage service says it came from, never what the patch claims.
   */
  function cleanPatch(raw, by) {
    if (!raw || typeof raw !== "object" || !(raw.v >= 1 && raw.v <= PATCH_VERSION) || !isStamp(raw.at)) return null;
    const entries = (o) => Object.entries(o && typeof o === "object" && !Array.isArray(o) ? o : {}).filter(([k, v]) => k.length <= 40 && k !== "__proto__" && v !== undefined);
    const p = { v: PATCH_VERSION, at: raw.at, items: {}, tx: [], txDel: [], txBack: [], bags: {}, settings: {}, by: String(by || "") };
    if (raw.start) p.start = 1;
    if (typeof raw.who === "string" && cleanName(raw.who)) p.who = cleanName(raw.who);
    for (const [id, e] of entries(raw.items)) {
      if (!id || !e || typeof e !== "object") continue;
      const out = {};
      if (e.add) out.add = 1;
      if (e.del) out.del = 1;
      if (e.set && typeof e.set === "object") {
        out.set = {};
        for (const f of FIELDS) if (has(e.set, f)) out.set[f] = e.set[f];
      }
      if (e.count) out.count = cleanPairs(e.count, false);
      if (e.delta) out.delta = cleanPairs(e.delta, true);
      p.items[id] = out;
    }
    p.tx = (Array.isArray(raw.tx) ? raw.tx : []).filter((t) => t && t.id).map(G.normalizeTransaction).filter(Boolean);
    for (const k of ["txDel", "txBack"]) p[k] = (Array.isArray(raw[k]) ? raw[k] : []).filter((id) => typeof id === "string" && id && id.length <= 40);
    for (const [id, b] of entries(raw.bags)) if (id) p.bags[id] = b && typeof b === "object" ? { name: b.name, lines: b.lines } : null;
    for (const [k, v] of entries(raw.settings)) if (SHARED_SETTINGS.includes(k)) p.settings[k] = v;
    return p;
  }

  const undone = (g) => !!g && g.del > g.back;

  /**
   * Add patches to a record. Applying one twice, or late, changes nothing it shouldn't.
   * Returns { doc, transactions } without touching what was passed in.
   */
  function apply(doc, transactions, patches) {
    const next = { items: bare(doc.items), bags: bare(doc.bags), settings: bare(doc.settings), gone: bare(doc.gone), people: bare(doc.people), last: doc.last };
    const known = new Set(transactions.map((t) => t.id));
    const added = [];
    let removed = false;
    const copied = new Set();
    for (const p of patches) {
      const at = p.at;
      if (at > next.last) next.last = at;
      if (p.by && p.who && at > (next.people[p.by]?.at || "")) next.people[p.by] = { at, v: p.who };
      for (const [id, c] of Object.entries(p.items)) {
        if (!copied.has(id)) {
          const e = next.items[id] || { add: "", del: "", v: {}, f: {}, count: null, deltas: {} };
          next.items[id] = { ...e, v: { ...e.v }, f: { ...e.f }, deltas: { ...e.deltas } };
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
        if (c.count && (!e.count || at > e.count.at)) {
          e.count = { at, lots: c.count };
          for (const d of Object.keys(e.deltas)) if (d <= at) delete e.deltas[d];
        }
        if (c.delta && c.delta.length && (!e.count || at > e.count.at)) e.deltas[at] = c.delta;
      }
      for (const [ids, k] of [[p.txDel, "del"], [p.txBack, "back"]]) {
        for (const id of ids) {
          const g = next.gone[id] || { del: "", back: "" };
          if (at > g[k]) next.gone[id] = { ...g, [k]: at };
          removed = true;
        }
      }
      for (const t of p.tx) {
        if (known.has(t.id) || undone(next.gone[t.id])) continue;
        known.add(t.id);
        // Who logged it comes from the storage service, never from the patch itself.
        // Nobody is named on history from before sharing began.
        const entry = { ...t };
        delete entry.by;
        if (p.by && !p.start) entry.by = p.by;
        added.push(entry);
      }
      for (const [id, v] of Object.entries(p.bags)) if (at > (next.bags[id]?.at || "")) next.bags[id] = { at, v };
      for (const [k, v] of Object.entries(p.settings)) if (at > (next.settings[k]?.at || "")) next.settings[k] = { at, v };
    }
    let all = added.length ? [...transactions, ...added] : transactions;
    if (removed || added.length) {
      all = all.filter((t) => !undone(next.gone[t.id]));
      all.sort((a, b) => (a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    return { doc: next, transactions: all };
  }

  /** Swap account ids for people's names, for files and for when sharing ends. */
  function withNames(transactions, doc) {
    const names = new Map(Object.keys(doc.people).map((id) => [id, nameIn(doc, id)]));
    return transactions.map((t) => (names.has(t.by) ? { ...t, by: names.get(t.by) } : t));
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
    for (const [id, e] of Object.entries(patch.items)) (room(JSON.stringify(e).length + 50), (part.items[id] = e));
    for (const [id, b] of Object.entries(patch.bags)) (room(JSON.stringify(b).length + 50), (part.bags[id] = b));
    for (const id of patch.txDel) (room(45), part.txDel.push(id));
    const back = new Set(patch.txBack);
    for (const t of patch.tx) {
      room(JSON.stringify(t).length + 1);
      part.tx.push(t);
      if (back.has(t.id)) part.txBack.push(t.id);
    }
    parts.push(part);
    return parts;
  }

  /** Clean a record read from storage. */
  function cleanDoc(raw) {
    const out = emptyDoc();
    if (!raw || typeof raw !== "object") return out;
    const obj = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});
    for (const [id, e] of Object.entries(obj(raw.items))) {
      if (!e || typeof e !== "object") continue;
      const deltas = {};
      for (const [at, lots] of Object.entries(obj(e.deltas))) if (isStamp(at)) deltas[at] = cleanPairs(lots, true);
      out.items[id] = {
        add: isStamp(e.add) ? e.add : "",
        del: isStamp(e.del) ? e.del : "",
        v: obj(e.v),
        f: obj(e.f),
        count: e.count && isStamp(e.count.at) ? { at: e.count.at, lots: cleanPairs(e.count.lots, false) } : null,
        deltas,
      };
    }
    for (const k of ["bags", "settings"]) for (const [id, x] of Object.entries(obj(raw[k]))) if (x && isStamp(x.at)) out[k][id] = { at: x.at, v: x.v ?? null };
    for (const [id, x] of Object.entries(obj(raw.people))) if (x && isStamp(x.at) && cleanName(x.v)) out.people[id] = { at: x.at, v: cleanName(x.v) };
    for (const [id, g] of Object.entries(obj(raw.gone))) if (g) out.gone[id] = { del: isStamp(g.del) ? g.del : "", back: isStamp(g.back) ? g.back : "" };
    out.last = isStamp(raw.last) ? raw.last : "";
    return out;
  }

  return { PATCH_VERSION, emptyDoc, cleanDoc, nextStamp, diff, inverse, isNewer, apply, toData, cleanName, sameName, nameIn, withNames, cleanPatch, split };
});
