/*
 * Pantry Inventory Tracker: core logic.
 *
 * Pure functions only (no DOM, no storage), so the same file runs in the
 * browser and under `node --test`. Everything the app decides, such as what
 * is expiring, what is running low and what goes in a donation request, lives here.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./nutrition.js"));
  } else {
    root.PantryLogic = factory(root.PantryNutrition);
  }
})(typeof self !== "undefined" ? self : this, function (Nutrition) {
  "use strict";

  const DAY_MS = 24 * 60 * 60 * 1000;

  const CATEGORIES = [
    "Canned vegetables",
    "Canned fruit",
    "Canned protein",
    "Grains & pasta",
    "Cereal & breakfast",
    "Beans & legumes",
    "Soups & meals",
    "Baby & infant",
    "Dairy & eggs",
    "Fresh produce",
    "Frozen",
    "Snacks",
    "Beverages",
    "Hygiene & household",
    "Other",
  ];

  // Baby food and these share a category.
  const NOT_FOOD = /\b(diapers?|napp(y|ies)|wipes|pull-?ups)\b/i;
  /** Whether an item, or an entry about one, is something to eat. Only food counts as meals. */
  const isFood = (x) => x.category !== "Hygiene & household" && !NOT_FOOD.test(x.name || x.itemName || "");

  // Column order for CSV import/export.
  const CSV_COLUMNS = [
    "id",
    "name",
    "category",
    "quantity",
    "unit",
    "par",
    "expires",
    "dateType",
    "location",
    "notes",
    "lbsPerUnit",
    "barcodes",
    "onHold",
  ];

  const DEFAULT_SETTINGS = {
    soonDays: 7, // "Distribute first": expires within this many days
    watchDays: 30, // "Watch": expires within this many days
    lowStockRatio: 0.5, // low when quantity is under this share of par
  };

  // ---------- dates ----------

  /** Parse "YYYY-MM-DD" as a local calendar date. Returns null if invalid. */
  function parseDate(value) {
    if (!value) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (
      d.getFullYear() !== Number(m[1]) ||
      d.getMonth() !== Number(m[2]) - 1 ||
      d.getDate() !== Number(m[3])
    ) {
      return null; // e.g. 2026-02-31
    }
    return d;
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function formatDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  /** Whole days from `today` until the date string. Negative if past. */
  function daysUntil(dateStr, today) {
    const d = parseDate(dateStr);
    if (!d) return null;
    return Math.round((d - startOfDay(today)) / DAY_MS);
  }

  /** Last day of a month, for packages stamped with only a month and year. */
  function endOfMonth(year, month) {
    return formatDate(new Date(year, month, 0));
  }

  // ---------- package dates (lots) ----------
  //
  // One item can sit on the shelf with several package dates: 20 cans of corn
  // that expire in January and 40 that expire next year. Each date is a "lot":
  // { expires: "YYYY-MM-DD" or "", quantity }. item.quantity is always the sum
  // of the lots and item.expires is always the earliest date still in stock.

  const MAX_LOTS = 60;

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /** Merge lots with the same date, drop empty ones, earliest date first, undated last. */
  function cleanLots(raw) {
    const byDate = new Map();
    for (const l of Array.isArray(raw) ? raw : []) {
      if (!l || typeof l !== "object") continue;
      const q = round2(Number(l.quantity));
      if (!Number.isFinite(q) || q <= 0 || q > 1e6) continue;
      const date = String(l.expires ?? "").trim();
      const key = parseDate(date) ? date : "";
      byDate.set(key, round2((byDate.get(key) || 0) + q));
    }
    const lots = [...byDate.entries()]
      .map(([expires, quantity]) => ({ expires, quantity }))
      .sort((a, b) => (a.expires && b.expires ? a.expires.localeCompare(b.expires) : a.expires ? -1 : b.expires ? 1 : 0));
    // Past the limit, the latest dates join the last one kept, so no stock is ever dropped.
    for (const l of lots.splice(MAX_LOTS)) lots[MAX_LOTS - 1].quantity = round2(lots[MAX_LOTS - 1].quantity + l.quantity);
    return lots;
  }

  /** The item's lots. Works for plain objects that only have quantity + expires. */
  function lotsOf(item) {
    if (Array.isArray(item.lots) && item.lots.length) return item.lots;
    return item.quantity > 0 ? [{ expires: item.expires || "", quantity: item.quantity }] : [];
  }

  /** Return a copy of the item holding these lots, with quantity and expires kept in step. */
  function withLots(item, lots) {
    const clean = cleanLots(lots);
    return {
      ...item,
      lots: clean,
      quantity: round2(clean.reduce((n, l) => n + l.quantity, 0)),
      expires: clean.length ? clean[0].expires : "",
      uncounted: false,
    };
  }

  /** Take `qty` from lots in order, only from lots `allow` accepts. */
  function takeFromLots(lots, qty, allow) {
    const taken = [];
    const rest = [];
    let left = round2(qty);
    for (const l of lots) {
      if (left > 0 && (!allow || allow(l))) {
        const n = Math.min(l.quantity, left);
        left = round2(left - n);
        taken.push({ expires: l.expires, quantity: n });
        if (l.quantity - n > 0) rest.push({ expires: l.expires, quantity: round2(l.quantity - n) });
      } else rest.push(l);
    }
    return { taken, rest, left };
  }

  // ---------- food that can't be handed out ----------

  /** Past a use-by date: must not be handed out. */
  function lotExpired(item, lot, today) {
    const days = daysUntil(lot.expires, today);
    return item.dateType === "use-by" && days !== null && days < 0;
  }

  // Why food can be on hold. The first is what a recall notice asks for.
  const HOLD_REASONS = ["Recalled", "May be spoiled or damaged", "Other"];
  const MAX_HOLD_NOTE = 200;

  /**
   * The package dates of an item that are on hold, as [{ expires, why, note, since }], one for each date.
   * A hold belongs to the date and not to the packages, so more food with that date is on hold as well,
   * and it lasts until someone ends it, even if there is none left.
   */
  function cleanHolds(raw) {
    const byDate = new Map();
    for (const h of Array.isArray(raw) ? raw.slice(0, 400) : []) {
      if (!h || typeof h !== "object") continue;
      const expires = String(h.expires ?? "").trim();
      if ((expires && !parseDate(expires)) || byDate.has(expires)) continue;
      byDate.set(expires, {
        expires,
        why: HOLD_REASONS.includes(h.why) ? h.why : "Other",
        note: String(h.note ?? "").trim().slice(0, MAX_HOLD_NOTE),
        since: parseDate(h.since) ? String(h.since).trim() : "",
      });
    }
    return [...byDate.values()].sort((a, b) => (a.expires && b.expires ? a.expires.localeCompare(b.expires) : a.expires ? -1 : 1));
  }

  /** A copy of the item with these holds. An item without any has no list at all. */
  function withHolds(item, holds) {
    const { holds: before, ...rest } = item;
    const clean = cleanHolds(holds);
    return clean.length ? { ...rest, holds: clean } : before ? rest : item;
  }

  /** Why food is on hold, as the start of a sentence: "Recalled, lot 4412", or "" when nothing was filled in. */
  const holdReason = (hold) => [hold.why === "Other" ? "" : hold.why, (hold.note || "").replace(/[.\s]+$/, "")].filter(Boolean).join(", ");

  /** The hold on a package date ("" for food without one), or null. */
  function holdOf(item, expires) {
    return item.holds?.find((h) => h.expires === (expires || "")) || null;
  }

  /** Whether food from this lot may be handed out. Everything that offers or counts on food asks this. */
  function canHandOut(item, lot, today) {
    return !lotExpired(item, lot, today) && !holdOf(item, lot.expires);
  }

  /** How many can be handed out: everything except what is on hold or past a use-by date. */
  function usableQuantity(item, today) {
    return round2(lotsOf(item).reduce((n, l) => n + (canHandOut(item, l, today) ? l.quantity : 0), 0));
  }

  /** What is there but can't be handed out, as { hold, expired }. Food that is both counts as on hold. */
  function heldBack(item, today) {
    const out = { hold: 0, expired: 0 };
    for (const l of lotsOf(item)) {
      const why = holdOf(item, l.expires) ? "hold" : lotExpired(item, l, today) ? "expired" : "";
      if (why) out[why] = round2(out[why] + l.quantity);
    }
    return out;
  }

  /** Why fewer can be handed out than there are, such as "4 more are on hold.", or "". */
  function whyFewer(item, today) {
    const { hold, expired } = heldBack(item, today);
    const say = (n, one, many) => (n ? [`${n} more ${n === 1 ? `is ${one}` : `are ${many}`}`] : []);
    const parts = [...say(hold, "on hold", "on hold"), ...say(expired, "past its use-by date", "past their use-by date")];
    return parts.length ? `${parts.join(" and ")}.` : "";
  }

  // ---------- items ----------

  // What pantries count in. A unit that isn't here is written the way it was typed.
  const PLURALS = new Set(
    ("bags bars blocks bottles boxes bricks bunches canisters cans cartons cases containers crates cups dozens gallons heads items jars jugs kits lbs loaves " +
      "logs meals packages packets packs pairs pieces pouches pounds quarts rolls sacks servings sets sheets sleeves sticks trays tubes tubs units visits").split(" ")
  );
  /** The unit that goes with a number: "can" for 1, otherwise "cans". */
  function unitFor(n, unit) {
    const word = String(unit).match(/[a-z]+$/i)?.[0] || "";
    if (n !== 1 || !PLURALS.has(word.toLowerCase())) return unit;
    if (/loaves$/i.test(word)) return `${unit.slice(0, -3)}f`;
    return unit.slice(0, /(x|ch)es$/i.test(word) ? -2 : -1);
  }

  /**
   * One spelling per barcode. The same package can scan as a 12-digit UPC-A or
   * as a 13-digit EAN with a leading zero, so leading zeros are dropped.
   */
  function cleanBarcode(value) {
    const digits = String(value ?? "").replace(/[\s-]/g, "");
    if (!/^\d{6,14}$/.test(digits)) return "";
    return digits.replace(/^0+/, "");
  }

  function cleanBarcodes(value) {
    const list = Array.isArray(value) ? value : String(value ?? "").split(/[\s,;|]+/);
    return [...new Set(list.map(cleanBarcode).filter(Boolean))].slice(0, 30);
  }

  function toNumber(value, fallback) {
    const n = Number(String(value ?? "").trim());
    return Number.isFinite(n) && String(value ?? "").trim() !== "" ? n : fallback;
  }

  function makeId() {
    return "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  /**
   * An id from a file or another device, or "" if it can't be one. Names that every JavaScript object
   * already has, such as "constructor", are refused: looking one up would find something else.
   */
  function cleanId(raw) {
    const id = String(raw ?? "").slice(0, 40);
    return id in Object.prototype ? "" : id;
  }

  /**
   * Clean up one item from a form or CSV row. Returns { item, errors }.
   * Never throws, so a bad CSV row can be reported instead of crashing.
   */
  function normalizeItem(raw) {
    const errors = [];
    const name = String(raw.name ?? "").trim().slice(0, 120);
    if (!name) errors.push("name is required");

    // Lots win over a separate quantity, so the two can never disagree.
    const givenLots = cleanLots(raw.lots);
    const quantity = givenLots.length
      ? round2(givenLots.reduce((n, l) => n + l.quantity, 0))
      : round2(toNumber(raw.quantity, NaN));
    if (!Number.isFinite(quantity) || quantity < 0 || quantity > 1e6) {
      errors.push("quantity must be a number from 0 to 1,000,000");
    }

    const par = toNumber(raw.par, 0);
    if (!Number.isFinite(par) || par < 0 || par > 1e6) errors.push("par must be a number from 0 to 1,000,000");

    const lbsPerUnit = toNumber(raw.lbsPerUnit, 0);
    if (!Number.isFinite(lbsPerUnit) || lbsPerUnit < 0 || lbsPerUnit > 2000) {
      errors.push("pounds per unit must be between 0 and 2000");
    }

    const expires = String(raw.expires ?? "").trim();
    if (expires && !parseDate(expires)) {
      errors.push(`expires "${expires}" is not a valid YYYY-MM-DD date`);
    }

    const category = CATEGORIES.includes(String(raw.category ?? "").trim())
      ? String(raw.category).trim()
      : "Other";

    const dateType =
      String(raw.dateType ?? "").trim().toLowerCase() === "use-by" ? "use-by" : "best-by";

    const safeQty = Number.isFinite(quantity) ? Math.min(Math.max(0, quantity), 1e6) : 0;
    const lots = givenLots.length ? givenLots : cleanLots([{ expires, quantity: safeQty }]);
    const item = {
      id: cleanId(String(raw.id ?? "").trim()) || makeId(),
      name,
      category,
      quantity: safeQty,
      unit: String(raw.unit ?? "").trim().slice(0, 30) || "units",
      par: Number.isFinite(par) ? Math.min(Math.max(0, par), 1e6) : 0,
      expires: lots.length ? lots[0].expires : "",
      lots,
      dateType,
      location: String(raw.location ?? "").trim().slice(0, 60),
      notes: String(raw.notes ?? "").trim().slice(0, 300),
      lbsPerUnit: Number.isFinite(lbsPerUnit) && lbsPerUnit > 0 ? Math.min(lbsPerUnit, 2000) : 0,
      barcodes: cleanBarcodes(raw.barcodes),
      countedAt: parseDate(raw.countedAt) ? String(raw.countedAt).trim() : "",
      // Added from the setup list and not counted yet, so "out of stock" would be a guess.
      uncounted: raw.uncounted === true && lots.length === 0,
    };
    // Numbers from the Nutrition Facts label, only when someone has entered them.
    const nutrition = Nutrition.clean(raw.nutrition);
    if (nutrition) item.nutrition = nutrition;
    const holds = cleanHolds(raw.holds);
    if (holds.length) item.holds = holds;
    return { item, errors };
  }

  // ---------- flags ----------

  /**
   * Expiry status for one item:
   *   "expired"  past a use-by date: pull it, do not distribute
   *   "past-best-by" past a best-by date: check quality / your food bank's policy
   *   "soon"     within settings.soonDays: distribute first
   *   "watch"    within settings.watchDays
   *   "ok"       further out
   *   "none"     no date recorded
   */
  function expiryStatus(item, today, settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    if (item.quantity <= 0) return "none";
    const days = daysUntil(item.expires, today);
    if (days === null) return "none";
    if (days < 0) return item.dateType === "use-by" ? "expired" : "past-best-by";
    if (days <= s.soonDays) return "soon";
    if (days <= s.watchDays) return "watch";
    return "ok";
  }

  /** Status of one lot, using the item's date type. "hold" comes before anything about its date. */
  function lotStatus(item, lot, today, settings) {
    if (lot.quantity > 0 && holdOf(item, lot.expires)) return "hold";
    return expiryStatus({ quantity: lot.quantity, expires: lot.expires, dateType: item.dateType }, today, settings);
  }

  /** The first lot that can be handed out, or null. */
  function nextLot(item, today) {
    return lotsOf(item).find((l) => canHandOut(item, l, today)) || null;
  }

  /**
   * One entry per lot that needs attention, most urgent first:
   * [{ item, lot, status, days }] with status hold / expired / past-best-by / soon / watch.
   */
  function dateAlerts(items, today, settings) {
    const rank = { hold: 0, expired: 1, "past-best-by": 2, soon: 3, watch: 4 };
    const out = [];
    for (const item of items) {
      for (const lot of lotsOf(item)) {
        const status = lotStatus(item, lot, today, settings);
        if (status in rank) out.push({ item, lot, status, days: daysUntil(lot.expires, today) });
      }
    }
    return out.sort((a, b) => rank[a.status] - rank[b.status] || a.days - b.days || a.item.name.localeCompare(b.item.name));
  }

  /** Stock status against the par (target) level: "uncounted" | "out" | "low" | "ok" | "no-par". */
  function stockStatus(item, settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    if (item.uncounted) return "uncounted";
    if (item.quantity <= 0) return "out";
    if (!item.par) return "no-par";
    if (item.quantity < item.par * s.lowStockRatio) return "low";
    return "ok";
  }

  /** First-expiring-first-out order. Undated items go last. */
  function sortByExpiry(items) {
    return [...items].sort((a, b) => {
      const da = parseDate(a.expires);
      const db = parseDate(b.expires);
      if (da && db) return da - db;
      if (da) return -1;
      if (db) return 1;
      return a.name.localeCompare(b.name);
    });
  }

  /** Everything the dashboard needs, in one pass. */
  function buildReport(items, today, settings) {
    const report = {
      total: items.length,
      hold: [],
      expired: [],
      pastBestBy: [],
      soon: [],
      watch: [],
      out: [],
      low: [],
    };
    for (const item of sortByExpiry(items)) {
      // An item with several package dates can need attention for more than one reason.
      const seen = new Set(lotsOf(item).map((l) => lotStatus(item, l, today, settings)));
      if (seen.has("hold")) report.hold.push(item);
      if (seen.has("expired")) report.expired.push(item);
      if (seen.has("past-best-by")) report.pastBestBy.push(item);
      if (seen.has("soon")) report.soon.push(item);
      if (seen.has("watch")) report.watch.push(item);

      const st = stockStatus(item, settings);
      if (st === "out") report.out.push(item);
      else if (st === "low") report.low.push(item);
    }
    return report;
  }

  // ---------- needs & donation requests ----------

  /**
   * What the pantry is short on, grouped by category. Usable stock excludes
   * items past a use-by date, because they can't be handed out.
   * Returns [{ category, items: [{name, unit, have, par, short}], shortTotal, priority }]
   * sorted most-urgent first.
   */
  function needsList(items, today, settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const byCategory = new Map();
    for (const item of items) {
      if (!item.par || item.uncounted) continue;
      const usable = usableQuantity(item, today);
      if (usable >= item.par) continue;
      const short = round2(item.par - usable);
      const entry = byCategory.get(item.category) || {
        category: item.category,
        items: [],
        shortTotal: 0,
        priority: "medium",
      };
      entry.items.push({ name: item.name, unit: item.unit, have: usable, par: item.par, short });
      entry.shortTotal += short;
      if (usable === 0 || usable < item.par * s.lowStockRatio) entry.priority = "high";
      byCategory.set(item.category, entry);
    }
    const rank = { high: 0, medium: 1 };
    return [...byCategory.values()].sort(
      (a, b) => rank[a.priority] - rank[b.priority] || b.shortTotal - a.shortTotal
    );
  }

  const AUDIENCES = {
    grocery: {
      label: "Local grocery store or business",
      greeting: "Dear Community Giving Team,",
      ask:
        "We are reaching out to ask whether your store could support our neighbors with a donation of the items below, or with surplus stock you would otherwise discard. We can arrange pickup at a time that works for you.",
    },
    faith: {
      label: "Church or faith community",
      greeting: "Dear Friends,",
      ask:
        "We would be grateful if your congregation would consider holding a food drive for the items below. Even a few bags make a real difference on our shelves.",
    },
    school: {
      label: "School, club or campus group",
      greeting: "Hello,",
      ask:
        "We are looking for groups to run a collection drive for the items below. It is a simple service project, and we are happy to provide a flyer and drop-off details.",
    },
    public: {
      label: "Public post (social media / newsletter)",
      greeting: "Neighbors,",
      ask: "Our shelves are running low. If you can, please drop off any of the items below.",
    },
  };

  /**
   * Draft a donation request from the needs list. This is a deterministic
   * template so it works offline and never sends data anywhere.
   * The "Polish with Claude" prompt below is the AI-assisted step.
   */
  function draftDonationRequest(needs, options) {
    const o = {
      pantryName: "our food pantry",
      contactName: "",
      contactInfo: "",
      dropOff: "",
      audience: "grocery",
      maxItemsPerCategory: 3,
      maxCategories: 6,
      amounts: false, // say how many of each
      ...options,
    };
    const aud = AUDIENCES[o.audience] || AUDIENCES.grocery;
    if (!needs.length) {
      return "Good news: nothing is below its target level right now, so there is no donation request to draft.";
    }

    const lines = [];
    const isPublic = o.audience === "public";
    if (!isPublic) {
      lines.push(`Subject: Donation request from ${o.pantryName}`, "");
    }
    lines.push(aud.greeting, "");
    lines.push(
      `${isPublic ? "" : `I'm writing on behalf of ${o.pantryName}. `}${aud.ask}`.trim(),
      ""
    );
    lines.push("Our most-needed items right now:");
    for (const need of needs.slice(0, o.maxCategories)) {
      const top = need.items
        .slice()
        .sort((a, b) => b.short - a.short)
        .slice(0, o.maxItemsPerCategory)
        .map((i) => (o.amounts ? `${i.name} (about ${Math.ceil(i.short).toLocaleString()} ${unitFor(Math.ceil(i.short), i.unit)})` : i.name))
        .join(", ");
      const flag = need.priority === "high" ? " (urgent)" : "";
      lines.push(`- ${need.category}${flag}: ${top}`);
    }
    if (needs.length > o.maxCategories) {
      lines.push("- Other pantry staples are always welcome");
    }
    lines.push("");
    if (o.dropOff) lines.push(`Drop-off: ${o.dropOff}`, "");
    lines.push("Thank you for helping us keep food on our neighbors' tables.", "");
    if (!isPublic) {
      lines.push("Sincerely,");
      if (o.contactName) lines.push(o.contactName);
      lines.push(o.pantryName);
      if (o.contactInfo) lines.push(o.contactInfo);
    } else if (o.contactInfo) {
      lines.push(`Questions? ${o.contactInfo}`);
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /**
   * Build a prompt a volunteer can paste into Claude to polish the draft.
   * It carries only inventory needs and the pantry's public details,
   * never client (recipient) information.
   */
  function buildClaudePrompt(needs, draft, options) {
    const o = { pantryName: "our food pantry", audience: "grocery", ...options };
    const aud = AUDIENCES[o.audience] || AUDIENCES.grocery;
    const needLines = needs
      .map(
        (n) =>
          `- ${n.category} [${n.priority}]: ` +
          n.items.map((i) => `${i.name} (have ${i.have}, target ${i.par} ${unitFor(i.par, i.unit)})`).join("; ")
      )
      .join("\n");
    return [
      `I volunteer at ${o.pantryName}, a community food pantry. Please improve the donation request below.`,
      "",
      `Audience: ${aud.label}.`,
      "Goals: warm and specific, under 200 words, lead with the most urgent needs, one clear ask, plain language.",
      "Do not invent facts such as numbers of families served, dates or partnerships. If something would help that I haven't given you, put it in [brackets] for me to fill in.",
      "",
      "Current shortfalls from our inventory tracker:",
      needLines || "- (none)",
      "",
      "Draft:",
      "---",
      draft,
      "---",
    ].join("\n");
  }

  // ---------- CSV ----------

  /** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const s = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQuotes) {
        if (c === '"') {
          if (s[i + 1] === '"') {
            field += '"';
            i++;
          } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && s[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else field += c;
    }
    if (field !== "" || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter((r) => r.some((f) => f.trim() !== ""));
  }

  const itemKey = (i) => `${i.name.trim().toLowerCase()}|${i.unit.trim().toLowerCase()}`;

  /** The hold in a spreadsheet row. Any word puts the food on hold except a plain no, so a typing mistake lets nothing through. */
  function holdFromCSV({ onHold, expires }) {
    const words = String(onHold ?? "").trim();
    if (/^(no|n|none|false|0|-)?$/i.test(words)) return [];
    const [first, ...more] = words.split(":");
    const why = HOLD_REASONS.find((r) => r.toLowerCase() === first.trim().toLowerCase());
    return [{ expires, why, note: why ? more.join(":") : /^(yes|y|x|true|1)$/i.test(words) ? "" : words }];
  }

  /**
   * Turn CSV text into items. Header names are matched case-insensitively.
   * Rows with the same id (or, without ids, the same name and unit) are the
   * same item with several package dates, so their quantities are combined.
   * Returns { items, errors: ["row 3: ..."] }. Items that had no id in the file
   * have `noId: true` so the caller can match them to existing items by name.
   */
  function itemsFromCSV(text) {
    const rows = parseCSV(text);
    if (!rows.length) return { items: [], errors: ["file is empty"] };
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idx = {};
    for (const col of CSV_COLUMNS) idx[col] = header.indexOf(col.toLowerCase());
    if (idx.name === -1 || idx.quantity === -1) {
      return { items: [], errors: ['header must include at least "name" and "quantity"'] };
    }
    const found = new Map();
    const errors = [];
    rows.slice(1).forEach((r, n) => {
      const raw = {};
      for (const col of CSV_COLUMNS) if (idx[col] !== -1) raw[col] = csvPlain(r[idx[col]]);
      const { item: read, errors: errs } = normalizeItem(raw);
      if (errs.length) return errors.push(`row ${n + 2}: ${errs.join("; ")}`);
      const item = withHolds(read, holdFromCSV(raw));
      const hasId = cleanId(String(raw.id ?? "").trim()) !== "";
      const key = hasId ? "id:" + item.id : "name:" + itemKey(item);
      const first = found.get(key);
      if (first) {
        const merged = withHolds(withLots(first.item, [...first.item.lots, ...item.lots]), [...(first.item.holds || []), ...(item.holds || [])]);
        merged.barcodes = cleanBarcodes([...first.item.barcodes, ...item.barcodes]);
        found.set(key, { ...first, item: merged });
      } else found.set(key, { item, noId: !hasId });
    });
    return { items: [...found.values()].map((f) => (f.noId ? { ...f.item, noId: true } : f.item)), errors };
  }

  /**
   * Excel and others run a cell as a formula if it starts with one of these signs (CSV injection). A cell
   * can also start after a semicolon or a tab, depending on the country, so every such place gets a quote mark.
   */
  function csvEscape(value) {
    let v = String(value ?? "");
    if (!/^-?\d+(\.\d+)?$/.test(v)) v = v.replace(/(^|[;,\t\r\n])(?='*[=+\-@＝＋－＠])/g, "$1'");
    return /[",;\t\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }
  /** Take those quote marks off again. */
  const csvPlain = (v) => v?.replace(/(^|[;,\t\r\n])'(?='*[=+\-@＝＋－＠])/g, "$1");

  function toCSV(items) {
    const lines = [CSV_COLUMNS.join(",")];
    for (const item of items) {
      // One row per package date, all with the same id. A date on hold is listed even if there is none left.
      const lots = lotsOf(item);
      const none = (item.holds || []).filter((h) => !lots.some((l) => l.expires === h.expires)).map((h) => ({ expires: h.expires, quantity: 0 }));
      const rows = [...lots, ...none];
      for (const lot of rows.length ? rows : [{ expires: "", quantity: 0 }]) {
        const hold = holdOf(item, lot.expires);
        const row = { ...item, ...lot, barcodes: (item.barcodes || []).join(" "), onHold: hold ? [hold.why, hold.note].filter(Boolean).join(": ") : "" };
        lines.push(CSV_COLUMNS.map((c) => csvEscape(row[c])).join(","));
      }
    }
    return lines.join("\r\n") + "\r\n";
  }

  return {
    round2,
    endOfMonth,
    cleanLots,
    lotsOf,
    withLots,
    takeFromLots,
    lotExpired,
    HOLD_REASONS,
    MAX_HOLD_NOTE,
    withHolds,
    holdOf,
    holdReason,
    canHandOut,
    heldBack,
    whyFewer,
    lotStatus,
    usableQuantity,
    nextLot,
    dateAlerts,
    cleanBarcode,
    cleanBarcodes,
    itemKey,
    unitFor,
    isFood,
    toNumber,
    makeId,
    cleanId,
    csvEscape,
    CATEGORIES,
    CSV_COLUMNS,
    DEFAULT_SETTINGS,
    AUDIENCES,
    parseDate,
    formatDate,
    daysUntil,
    normalizeItem,
    expiryStatus,
    stockStatus,
    sortByExpiry,
    buildReport,
    needsList,
    draftDonationRequest,
    buildClaudePrompt,
    parseCSV,
    itemsFromCSV,
    toCSV,
  };
});
