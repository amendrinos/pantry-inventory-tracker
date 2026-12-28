/*
 * Pantry Inventory Tracker: the setup questionnaire's rules.
 *
 * Turns a pantry's answers into items with targets, a standard bag and the
 * pantry's details, and into plain text they can choose to send to whoever is
 * helping them. No page access here, so all of it can be tested in Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./logic.js"), require("./storage.js"), require("./catalog.js"), require("./quicklog.js"), require("./sample-data.js"));
  } else {
    root.PantrySetup = factory(root.PantryLogic, root.PantryStorage, root.PantryCatalog, root.PantryQuickLog, root.PantrySampleData);
  }
})(typeof self !== "undefined" ? self : this, function (L, S, CATALOG, Q, sampleData) {
  "use strict";

  /** How the pantry works today. Only for whoever helps them; the tracker itself doesn't use these. */
  const QUESTIONS = [
    {
      key: "tracking",
      many: true,
      ask: "How do you keep track of food now?",
      options: { paper: "On paper", sheet: "In a spreadsheet", program: "In another program", eye: "By eye or from memory" },
    },
    { key: "who", ask: "Who will log food in and out?", options: { one: "One person", few: "A few regular people", shift: "Whoever is on shift" } },
    { key: "devices", many: true, ask: "What will they use to do it?", options: { phone: "A phone", tablet: "A tablet", computer: "A computer" } },
    {
      key: "reports",
      many: true,
      ask: "What do you have to report to a food bank or funder?",
      options: { pounds: "Pounds in and out", households: "Households served", people: "People served", none: "Nothing", unsure: "Not sure" },
    },
    {
      key: "pastDate",
      ask: "What do you do with food past its best-by date?",
      options: { check: "Hand it out if it looks fine", guide: "Follow our food bank's guide", toss: "Throw it out", unsure: "It depends, or not sure" },
    },
  ];
  const WEEKS = [1, 2, 3, 4, 6, 8];
  const STEP_COUNT = 6;
  const MAX_FOODS = 300;
  const BAG_ID = "setup-bag"; // so that answering again updates the same bag

  const key = (name) => String(name).trim().toLowerCase();
  const byName = new Map(CATALOG.map((c) => [key(c.name), c]));

  /** A number typed into a box: "" when blank or not usable. */
  function amount(v) {
    const text = String(v ?? "").trim();
    const n = Number(text);
    return text !== "" && Number.isFinite(n) && n >= 0 && n <= 1e6 ? String(L.round2(n)) : "";
  }
  function amounts(raw) {
    const out = {};
    for (const [name, v] of Object.entries(raw && typeof raw === "object" ? raw : {}).slice(0, 5000)) out[key(name).slice(0, 120)] = amount(v);
    return out;
  }

  /** Clean answers from storage. Unknown choices and odd values are dropped. */
  function normalizeAnswers(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
    const out = {
      step: Math.min(STEP_COUNT - 1, Math.max(0, Math.floor(Number(r.step)) || 0)),
      done: r.done === true,
      pantryName: str(r.pantryName, 80),
      contactName: str(r.contactName, 80),
      contactInfo: str(r.contactInfo, 120),
      hardest: str(r.hardest, 500),
      foods: [...new Set((Array.isArray(r.foods) ? r.foods : []).filter((n) => typeof n === "string" && byName.has(key(n))).map((n) => byName.get(key(n)).name))],
      otherFoods: str(r.otherFoods, 4000),
      bag: Object.assign(Object.create(null), amounts(r.bag)),
      households: amount(r.households),
      weeks: WEEKS.includes(Number(r.weeks)) ? Number(r.weeks) : 2,
      targets: Object.assign(Object.create(null), amounts(r.targets)),
    };
    for (const q of QUESTIONS) {
      const known = Object.keys(q.options);
      out[q.key] = q.many ? known.filter((k) => Array.isArray(r[q.key]) && r[q.key].includes(k)) : known.includes(r[q.key]) ? r[q.key] : "";
    }
    return out;
  }

  // ---------- sample data ----------
  let sampleNames = null;
  /** True for an untouched item from the sample data. A pantry's own items never match. */
  function isSample(item) {
    if (!/^s\d+$/.test(item.id)) return false;
    sampleNames ??= new Map(sampleData.items(new Date()).map((i) => [i.id, i.name]));
    return sampleNames.get(item.id) === item.name;
  }
  const hasSample = (data) => data.items.some(isSample);

  /** The same data with everything that came from the sample taken out. */
  function withoutSample(data) {
    const gone = new Set(data.items.filter(isSample).map((i) => i.id));
    if (!gone.size) return data;
    const items = data.items.filter((i) => !gone.has(i.id));
    return {
      ...data,
      items,
      transactions: data.transactions.filter((t) => !gone.has(t.itemId)),
      bags: S.normalizeBags(data.bags, items),
      settings: data.settings.pantryName === "Sample Community Pantry" ? { ...data.settings, pantryName: "" } : data.settings,
    };
  }

  // ---------- from answers to a tracker ----------

  /** Names typed under "anything else", one per line or separated by commas. */
  const otherNames = (text) =>
    String(text)
      .split(/[\n;]|,(?![^(]*\))/)
      .map((s) => s.replace(/^[\s*•-]+/, "").trim())
      .filter(Boolean);

  /** Every food the pantry has or picked, each once: { name, unit, category, have } */
  function foodList(answers, items) {
    const out = new Map();
    for (const i of items) out.set(key(i.name), { ...i, have: true });
    const add = (food) => {
      if (food.name && !out.has(key(food.name)) && out.size < items.length + MAX_FOODS) out.set(key(food.name), { ...food, have: false });
    };
    for (const n of answers.foods) add(byName.get(key(n)));
    for (const n of otherNames(answers.otherFoods)) add(byName.get(key(n)) || Q.suggestItem(n));
    return [...out.values()].sort((a, b) => L.CATEGORIES.indexOf(a.category) - L.CATEGORIES.indexOf(b.category) || a.name.localeCompare(b.name));
  }

  const inBag = (answers, food) => Number(amount(answers.bag[key(food.name)])) || 0;

  /** The usual bag, times households a week, times weeks to keep on hand. 0 when there's nothing to go on. */
  function suggestedTarget(answers, food) {
    return Math.ceil(inBag(answers, food) * (Number(amount(answers.households)) || 0) * answers.weeks);
  }
  /** What the target box shows: their own number, or the suggestion, or what the item already has. */
  function targetFor(answers, food) {
    const own = answers.targets[key(food.name)];
    if (own !== undefined) return amount(own);
    const n = suggestedTarget(answers, food) || food.par || 0;
    return n ? String(n) : "";
  }

  /** The pantry's data with the answers applied. Existing stock and history are never touched. */
  function applySetup(answers, data) {
    const base = withoutSample(data);
    const foods = foodList(answers, base.items);
    const items = base.items.map((i) => {
      const t = targetFor(answers, i);
      return t === "" && answers.targets[key(i.name)] === undefined ? i : { ...i, par: Number(t) || 0 };
    });
    const added = foods
      .filter((f) => !f.have)
      .map((f) => L.normalizeItem({ ...f, id: "", par: Number(targetFor(answers, f)) || 0, quantity: 0, uncounted: true }))
      .filter((r) => !r.errors.length)
      .map((r) => r.item);
    items.push(...added);
    const ids = new Map(items.map((i) => [key(i.name), i.id]));
    const lines = foods.map((f) => ({ itemId: ids.get(key(f.name)), quantity: inBag(answers, f) })).filter((l) => l.itemId && l.quantity > 0);
    const others = base.bags.filter((b) => b.id !== BAG_ID);
    const taken = others.some((b) => key(b.name) === "standard bag");
    const bags = lines.length ? S.normalizeBags([{ id: BAG_ID, name: taken ? "Usual bag" : "Standard bag", lines }, ...others], items) : base.bags;
    const settings = S.normalizeSettings({
      ...base.settings,
      pantryName: answers.pantryName.trim() || base.settings.pantryName,
      contactName: answers.contactName.trim() || base.settings.contactName,
      contactInfo: answers.contactInfo.trim() || base.settings.contactInfo,
      coverWeeks: amount(answers.households) ? answers.weeks : base.settings.coverWeeks,
    });
    return { data: { ...base, items, bags, settings }, added: added.length };
  }

  /** What each answer means in words, for the summary and the copy they can send. */
  function summary(answers, items) {
    const foods = foodList(answers, items);
    const list = (rows) => rows.filter(Boolean).join(", ");
    const rows = [
      { step: 0, label: "Pantry", text: answers.pantryName.trim() },
      { step: 0, label: "Contact", text: list([answers.contactName.trim(), answers.contactInfo.trim()]) },
      ...QUESTIONS.map((q) => ({ step: 1, label: q.ask, text: list([answers[q.key]].flat().map((k) => q.options[k])) })),
      { step: 1, label: "What's hardest about it now?", text: answers.hardest.trim() },
      { step: 2, label: `Foods (${foods.length})`, text: list(foods.map((f) => f.name)) },
      { step: 3, label: "A usual bag", text: list(foods.map((f) => inBag(answers, f) && `${inBag(answers, f)} ${f.name}`)) },
      { step: 4, label: "Households in a usual week", text: amount(answers.households) },
      { step: 4, label: "Weeks of food to keep on hand", text: amount(answers.households) ? String(answers.weeks) : "" },
      { step: 4, label: "Targets", text: list(foods.map((f) => Number(targetFor(answers, f)) > 0 && `${f.name} ${targetFor(answers, f)}`)) },
    ];
    return rows;
  }

  function answersText(answers, items) {
    const lines = summary(answers, items).map((r) => `${r.label}${/\?$/.test(r.label) ? "" : ":"} ${r.text || "(left blank)"}`);
    return ["Pantry setup answers", "", ...lines].join("\n");
  }

  return { QUESTIONS, WEEKS, STEP_COUNT, BAG_ID, key, normalizeAnswers, isSample, hasSample, withoutSample, foodList, inBag, suggestedTarget, targetFor, applySetup, summary, answersText };
});
