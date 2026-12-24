/*
 * Pantry Inventory Tracker: turning plain words into a list.
 *
 * "40 cans green beans, 12 peanut butter, 2 cases of 24 corn exp Jan 2028"
 * becomes lines with a quantity, an item and a package date. It works on typed,
 * pasted or dictated text, runs entirely on the device, and never saves
 * anything itself: the result always goes on a list the volunteer reviews.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./logic.js"), require("./catalog.js"));
  } else {
    root.PantryQuickLog = factory(root.PantryLogic, root.PantryCatalog);
  }
})(typeof self !== "undefined" ? self : this, function (L, CATALOG) {
  "use strict";

  const MAX_TEXT = 10000;
  const NUMBER_WORDS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  // Words that count things. "40 cans of corn" is 40, and the unit is cans.
  const UNITS = {
    can: "cans", jar: "jars", box: "boxes", bag: "bags", pack: "packs", package: "packs", pkg: "packs", carton: "cartons",
    bottle: "bottles", canister: "canisters", tube: "tubes", loaf: "loaves", unit: "units", item: "units", bar: "bars",
    roll: "rolls", jug: "jugs", case: "cases", head: "heads", bunch: "bunches", cup: "cups", lb: "lbs", pound: "lbs",
    flat: "flats", tray: "trays", crate: "crates", container: "containers", piece: "units",
  };
  const BULK_UNITS = new Set(["cases", "flats", "trays", "crates", "lbs"]);
  const CASE_WORDS = new Set(["case", "box", "pack", "package", "flat", "tray", "crate", "carton"]);
  // A number before one of these is a package size ("16 oz"), not a count.
  const SIZE_UNITS = new Set(["oz", "ounce", "g", "gram", "kg", "ml", "liter", "litre", "l", "gal", "gallon", "ct", "count", "inch", "percent", "%"]);
  const LIGHT_WORDS = new Set(["canned", "can", "dry", "dried", "fresh", "frozen", "of", "the", "and", "or", "with", "size", "oz", "lb", "pack"]);
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  /** Rough singular: beans > bean, peaches > peach, berries > berry. */
  function singular(w) {
    if (w.length <= 3) return w === "lbs" ? "lb" : w;
    if (w === "loaves") return "loaf";
    if (/ies$/.test(w)) return w.slice(0, -3) + "y";
    if (/(ch|sh|x|ss|to)es$/.test(w)) return w.slice(0, -2);
    if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }

  function nameTokens(text) {
    return String(text)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/(\d)\.(\d)/g, "$1_$2")
      .split(/[^a-z0-9_]+/)
      .filter(Boolean)
      .map(singular);
  }

  /** True if two words differ by at most one typed letter. */
  function oneTypo(a, b) {
    if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    const restA = a.slice(i + (a.length >= b.length ? 1 : 0));
    const restB = b.slice(i + (b.length >= a.length ? 1 : 0));
    if (restA === restB) return true;
    // swapped neighbours: "cron" for "corn"
    return a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }

  const weight = (w) => (LIGHT_WORDS.has(w) || /^[\d_]+$/.test(w) ? 0.3 : 1);

  /** How well typed words fit a name, 0 to 1. Every typed word counts more than extra words in the name. */
  function matchScore(query, name) {
    const q = Array.isArray(query) ? query : nameTokens(query);
    const n = nameTokens(name);
    if (!q.length || !n.length) return 0;
    const used = new Set();
    let hit = 0;
    let hitName = 0;
    for (const w of q) {
      let best = 0;
      let at = -1;
      n.forEach((x, i) => {
        if (used.has(i)) return;
        const s = x === w ? 1 : w.length >= 3 && x.startsWith(w) ? 0.85 : oneTypo(w, x) ? 0.75 : 0;
        if (s > best) {
          best = s;
          at = i;
        }
      });
      if (at >= 0) {
        used.add(at);
        hit += best * weight(w);
        hitName += best * weight(n[at]);
      }
    }
    const total = (list) => list.reduce((s, w) => s + weight(w), 0);
    return 0.75 * (hit / total(q)) + 0.25 * (hitName / total(n));
  }

  /** Best matches for some words: [{ item, score }], best first. */
  function findMatches(query, items, limit) {
    const q = nameTokens(query);
    return items
      .map((item) => ({ item, score: matchScore(q, item.name) }))
      .filter((m) => m.score >= 0.5)
      .sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length)
      .slice(0, limit || 5);
  }

  function capitalize(text) {
    const t = text.trim();
    return t ? t[0].toUpperCase() + t.slice(1) : t;
  }

  /** Net weight in pounds from a size written in a name: "(15 oz)" or "5 lb". 0 if there is none. */
  function poundsInName(name) {
    const m = /(\d+(?:\.\d+)?)\s*-?\s*(oz|ounces?|lbs?|pounds?)\b/i.exec(name);
    if (!m) return 0;
    const n = Number(m[1]);
    return L.round2(/^o/i.test(m[2]) ? n / 16 : n);
  }

  /** Details for an item that isn't in the inventory yet, from the common foods list where possible. */
  function suggestItem(name, unit) {
    const best = findMatches(name, CATALOG, 1)[0];
    const close = best && best.score >= 0.62 ? best.item : null;
    // The typed name is kept. A weight is only copied when the unit agrees.
    const u = unit || (close ? close.unit : "units");
    let lbs = 0;
    if (u === "lbs") lbs = 1;
    else if (poundsInName(name)) lbs = poundsInName(name);
    else if (close && close.unit === u && !/\d/.test(name)) lbs = close.lbsPerUnit;
    return {
      name: capitalize(name).slice(0, 120),
      category: close ? close.category : "Other",
      unit: u,
      dateType: close ? close.dateType : "best-by",
      lbsPerUnit: lbs,
    };
  }

  // ---------- dates ----------

  /** Month/day without a year means the next time that day comes round. */
  function nextOccurrence(month, day, today) {
    for (const y of [today.getFullYear(), today.getFullYear() + 1]) {
      const s = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      // A month's grace, so something that expired last week isn't read as next year.
      if (L.parseDate(s) && L.daysUntil(s, today) >= -31) return s;
    }
    return "";
  }
  const fullYear = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  function iso(y, m, d) {
    const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return L.parseDate(s) ? s : "";
  }

  /** Read one date as people write them on packages. US month/day order. "" if unreadable. */
  function readDate(text, today) {
    const t = String(text).trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1");
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
    if (m) return iso(m[1], m[2], m[3]);
    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(t);
    if (m) return iso(fullYear(m[3]), m[1], m[2]);
    m = /^(\d{1,2})[/-](\d{4})$/.exec(t);
    if (m) return m[1] >= 1 && m[1] <= 12 ? L.endOfMonth(Number(m[2]), Number(m[1])) : "";
    m = /^(\d{1,2})[/-](\d{1,2})$/.exec(t);
    if (m) {
      // "1/28" can't be told apart from January 2028, so only a real future day counts.
      return m[1] >= 1 && m[1] <= 12 ? nextOccurrence(Number(m[1]), Number(m[2]), today) : "";
    }
    m = /^([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/.exec(t);
    if (m && MONTHS[m[1]]) return L.endOfMonth(Number(m[2]), MONTHS[m[1]]);
    m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(t);
    if (m && MONTHS[m[1]]) return m[3] ? iso(m[3], MONTHS[m[1]], m[2]) : nextOccurrence(MONTHS[m[1]], Number(m[2]), today);
    return "";
  }

  const MONTH_RE = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  const DATE_RE = [
    "\\d{4}-\\d{1,2}-\\d{1,2}",
    "\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}",
    "\\d{1,2}[/-]\\d{4}",
    "\\d{1,2}/\\d{1,2}",
    `${MONTH_RE},?\\s+\\d{4}`,
    `${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?`,
  ].join("|");
  const LEAD_RE = "(?:exp(?:ires?|iring|iry|iration)?|best(?:\\s+(?:by|before))?|use\\s+by|sell\\s+by|bb|good\\s+(?:until|til|till|through)|dated)";
  // Year must not swallow a count: "exp Jan 2028 12 corn".
  const LED_DATE = new RegExp(`[([]?\\b${LEAD_RE}\\.?:?(?:\\s+(?:date|on|by|in))?\\s*(${DATE_RE})(?![\\d/])[)\\]]?`, "gi");
  // No lookbehind here: iPhones before iOS 16.4 refuse to load a script that has one.
  const BARE_DATE = /(^|[^\d/-])(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2}))(?![\d/])/g;

  // ---------- numbers ----------

  const bare = (w) => singular(w.toLowerCase().replace(/[.:]+$/, ""));

  /** Read a count at the start of words[i...]. Returns { value, next } or null. */
  function readNumber(words, i) {
    const w = (words[i] || "").toLowerCase().replace(/[:]+$/, "");
    if (!w) return null;
    const x = /^x?(\d+(?:\.\d+)?)x?$/.exec(w);
    if (x) {
      if ((words[i + 1] || "").toLowerCase() === "dozen") return { value: Number(x[1]) * 12, next: i + 2 };
      return { value: Number(x[1]), next: i + 1 };
    }
    if (w === "a" || w === "an") {
      const n = (words[i + 1] || "").toLowerCase();
      if (n === "dozen") return { value: 12, next: i + 2 };
      if (n === "hundred") return { value: 100, next: i + 2 };
      if (n === "couple") return { value: 2, next: words[i + 2]?.toLowerCase() === "of" ? i + 3 : i + 2 };
      return { value: 1, next: i + 1, weak: true };
    }
    if (w === "dozen") return { value: 12, next: i + 1 };
    let total = 0;
    let used = 0;
    for (let k = i; k < words.length; k++) {
      const parts = words[k].toLowerCase().split("-");
      if (parts.every((p) => p in NUMBER_WORDS)) {
        const v = parts.reduce((s, p) => s + NUMBER_WORDS[p], 0);
        // "twenty five" adds up; "five six" is two different numbers.
        if (used && !(total % 100 === 0 || (total % 10 === 0 && total % 100 >= 20 && v < 10))) break;
        total += v;
      } else if (parts.length === 1 && parts[0] === "hundred" && used) total *= 100;
      else if (parts.length === 1 && parts[0] === "dozen" && used) total *= 12;
      else break;
      used += 1;
    }
    return used ? { value: total, next: i + used } : null;
  }

  // ---------- parsing ----------

  /** Split run-on dictation: "40 cans corn 12 peanut butter" is two lines. */
  function splitRunOn(words) {
    const out = [];
    let cur = [];
    let hasName = false;
    const startsWithCount = readNumber(words, 0) !== null;
    for (let i = 0; i < words.length; i++) {
      const n = readNumber(words, i);
      const prev = cur.length ? bare(cur[cur.length - 1]) : "";
      if (n && !n.weak && startsWithCount && hasName && !["size", "of", "stage", "step", "#", "no", "number"].includes(prev)) {
        const after = bare(words[n.next] || "");
        const sized = SIZE_UNITS.has(after) || (after === "lb" && UNITS[bare(words[n.next + 1] || "")]);
        if (!sized && n.next < words.length) {
          out.push(cur);
          cur = [];
          hasName = false;
        }
      }
      if (n && !n.weak) {
        cur.push(...words.slice(i, n.next));
        i = n.next - 1;
        continue;
      }
      const b = bare(words[i]);
      if (!UNITS[b] && b !== "of" && words[i][0] !== "\u0001") hasName = true;
      cur.push(words[i]);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /** One line's words into { quantity, unit, name, counted }. */
  function readLine(words) {
    let quantity = 1;
    let counted = false;
    let unit = "";
    let i = 0;
    const first = readNumber(words, 0);
    if (first) {
      const after = bare(words[first.next] || "");
      const pkg = UNITS[bare(words[first.next + 1] || "")];
      const isSize = SIZE_UNITS.has(after) || (after === "lb" && pkg);
      if (!isSize) {
        quantity = first.value;
        counted = !first.weak;
        i = first.next;
        if (UNITS[after]) {
          unit = UNITS[after];
          i += 1;
          const isOf = (words[i] || "").toLowerCase() === "of";
          const inner = readNumber(words, isOf ? i + 1 : i);
          // "3 cases of 24 corn" or "3 cases (24) corn"
          if (CASE_WORDS.has(after) && isOf && inner && !inner.weak && !SIZE_UNITS.has(bare(words[inner.next] || ""))) {
            quantity *= inner.value;
            i = inner.next;
            unit = "";
            if (UNITS[bare(words[i] || "")]) unit = UNITS[bare(words[i++])];
          }
          counted = true;
          if ((words[i] || "").toLowerCase() === "of") i += 1;
        }
      }
    }
    let rest = words.slice(i);
    if (!first) {
      // "corn 12", "corn x12", "corn: 12 cans"
      let end = rest.length;
      let u = "";
      if (end > 1 && UNITS[bare(rest[end - 1])]) u = UNITS[bare(rest[--end])];
      const w = end > 0 ? rest[end - 1].toLowerCase() : "";
      const m = /^[x×]?(\d+(?:\.\d+)?)$/.exec(w);
      const before = end > 1 ? bare(rest[end - 2]) : "";
      if (m && end > 1 && !["size", "stage", "#", "no", "number"].includes(before)) {
        quantity = Number(m[1]);
        counted = true;
        unit = u;
        rest = rest.slice(0, end - 1);
        while (rest.length && /^[x×=:–-]$/i.test(rest[rest.length - 1])) rest.pop();
      }
    }
    // "3 5 lb bags of flour" is 3 bags of an item called "flour (5 lb)".
    const size = /^(\d+(?:\.\d+)?)[ -]?(oz|lb)s?\.? (\S+)(?: of)? (.+)$/i.exec(rest.join(" "));
    if (size && UNITS[bare(size[3])]) {
      unit = UNITS[bare(size[3])];
      rest = [`${size[4]} (${size[1]} ${size[2].toLowerCase()})`];
    }
    // "2 dozen eggs" is two cartons.
    if (/\bdozen\b/i.test(words.join(" ")) && /^eggs?$/i.test(rest.join(" "))) {
      quantity /= 12;
      unit = "cartons";
    }
    const name = rest.join(" ").replace(/^[\s:=–-]+|[\s:=.!–-]+$/g, "").trim();
    return { quantity: L.round2(quantity), unit, name, counted };
  }

  /**
   * Read a typed, pasted or dictated list.
   * Returns { lines, dropped } where each line is
   * { text, quantity, counted, unit, expires, badDate, name, itemId, unitClash, unsure, suggestion }.
   *   itemId      the matching inventory item, or "" if there isn't one
   *   unsure      true if another item fits almost as well
   *   suggestion  details for a new item when nothing matched
   */
  function parseList(text, items, today) {
    const now = today || new Date();
    const dates = [];
    const mark = (d) => {
      dates.push(d);
      return ` \u0001${dates.length - 1} `;
    };
    const prepared = String(text)
      .slice(0, MAX_TEXT)
      .split("\u0001")
      .join(" ")
      // After "exp", an impossible date (2/30) is taken out and reported, not put in the name.
      .replace(LED_DATE, (whole, found) => mark(readDate(found, now) || "bad"))
      .replace(BARE_DATE, (whole, lead, found) => (readDate(found, now) ? lead + mark(readDate(found, now)) : whole))
      .replace(/(\d),(\d{3})(?!\d)/g, "$1$2");
    const chunks = prepared.split(/[\n\r;,•]+|\.\s+(?=[A-Z0-9])/);
    const lines = [];
    const dropped = [];
    for (const chunk of chunks) {
      const cleaned = chunk.replace(/^\s*(?:[-*]\s+|\d+[.)]\s+(?=\d))/, "").trim();
      if (!cleaned) continue;
      // "and" separates lines only when a count follows, so "mac and cheese" stays whole.
      const pieces = [];
      let cur = [];
      const words = cleaned.split(/\s+/);
      words.forEach((w, i) => {
        if (/^(and|plus|then|&|\+)$/i.test(w) && readNumber(words, i + 1) && !(cur.length === 0)) {
          pieces.push(cur);
          cur = [];
        } else if (!(cur.length === 0 && /^(and|plus|then|also|&|\+)$/i.test(w))) cur.push(w);
      });
      pieces.push(cur);
      for (const piece of pieces) {
        for (const part of splitRunOn(piece)) {
          const found = part.filter((w) => w[0] === "\u0001").map((w) => dates[Number(w.slice(1))])[0] || "";
          const expires = found === "bad" ? "" : found;
          const plain = part.filter((w) => w[0] !== "\u0001");
          const original = plain.join(" ");
          const line = readLine(plain);
          if (!line.name) {
            // A date said after a comma belongs to the line before it.
            if (expires && !plain.length && lines.length && !lines[lines.length - 1].expires) lines[lines.length - 1].expires = expires;
            else if (original) dropped.push(original);
            continue;
          }
          const matches = findMatches(line.name, items, 3);
          const best = matches[0] && matches[0].score >= 0.62 ? matches[0] : null;
          lines.push({
            text: original,
            quantity: line.quantity,
            counted: line.counted,
            unit: line.unit,
            expires,
            badDate: found === "bad",
            name: line.name,
            itemId: best ? best.item.id : "",
            // "2 cases" of something counted in cans needs a person to say how many cans.
            unitClash: !!best && BULK_UNITS.has(line.unit) && line.unit !== best.item.unit.toLowerCase(),
            unsure: !!best && (best.score < 0.8 || (matches[1] ? best.score - matches[1].score < 0.06 : false)),
            suggestion: best ? null : suggestItem(line.name, line.unit),
          });
        }
      }
    }
    return { lines, dropped };
  }

  return { parseList, readDate, findMatches, matchScore, suggestItem, poundsInName };
});
