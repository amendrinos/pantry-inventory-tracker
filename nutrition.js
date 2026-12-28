/*
 * Pantry Inventory Tracker: nutrition ranks for donated food.
 *
 * Follows "Healthy Eating Research Nutrition Guidelines for the Charitable Food
 * System" (2020), the ranking Feeding America adopted. A volunteer copies three
 * numbers from the Nutrition Facts label; the food gets the rank of its worst
 * number. Foods without label numbers are left unranked, never guessed.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PantryNutrition = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const RANKS = {
    often: { label: "Choose often", order: 0 },
    sometimes: { label: "Choose sometimes", order: 1 },
    rarely: { label: "Choose rarely", order: 2 },
  };

  // For each nutrient: the most that still counts as "often", and as "sometimes".
  // Saturated fat and sugar in grams, sodium in milligrams, per serving.
  // For fruit, vegetables and grains any saturated fat over 2 g is "sometimes" (the guide's *** note).
  const ANY = Infinity;
  const KINDS = {
    produce: { label: "Fruit or vegetables (also 100% juice)", satFat: [2, ANY], sodium: [230, 479], added: [0, 11], total: [12, 23] },
    grains: { label: "Grains (bread, rice, pasta, cereal)", satFat: [2, ANY], sodium: [230, 479], added: [6, 11], total: [6, 11], whole: "often" },
    protein: { label: "Protein (meat, eggs, beans, nuts)", satFat: [2, 4.5], sodium: [230, 479], added: [6, 11], total: [6, 11] },
    dairy: { label: "Dairy (milk, cheese, yogurt)", satFat: [3, 6], sodium: [230, 479], added: [0, 11], total: [12, 23] },
    drinks: { label: "Drinks (not milk or 100% juice)", satFat: [0, 0], sodium: [0, 140], added: [0, 11], total: [0, 11] },
    mixed: { label: "Meals (soup, stew, frozen meals)", satFat: [3, 6], sodium: [480, 599], added: [6, 11], total: [6, 11] },
    snacks: { label: "Packaged snacks", satFat: [-1, 2], sodium: [-1, 140], added: [-1, 6], total: [-1, 6], whole: "sometimes" },
    dessert: { label: "Dessert or sweets" },
    none: { label: "Not ranked (oil, spices, baby food, not food)" },
  };

  const DEFAULT_KIND = {
    "Canned vegetables": "produce",
    "Canned fruit": "produce",
    "Fresh produce": "produce",
    "Canned protein": "protein",
    "Beans & legumes": "protein",
    "Grains & pasta": "grains",
    "Cereal & breakfast": "grains",
    "Soups & meals": "mixed",
    Frozen: "mixed",
    "Dairy & eggs": "dairy",
    Snacks: "snacks",
    Beverages: "drinks",
  };

  const amount = (v) => {
    const s = String(v ?? "").trim();
    const n = Number(s);
    return s !== "" && Number.isFinite(n) && n >= 0 && n <= 5000 ? n : null;
  };

  /** Label numbers from a form, a file or another device. null unless there is something worth keeping. */
  function clean(raw) {
    if (!raw || typeof raw !== "object") return null;
    const kind = Object.prototype.hasOwnProperty.call(KINDS, raw.kind) ? raw.kind : "";
    const [satFat, sodium, sugar] = [amount(raw.satFat), amount(raw.sodium), amount(raw.sugar)];
    if (!kind && satFat === null && sodium === null && sugar === null) return null;
    return { kind, satFat, sodium, sugar, sugarIs: raw.sugarIs === "total" ? "total" : "added", whole: raw.whole === true };
  }

  const kindOf = (item) => item.nutrition?.kind || DEFAULT_KIND[item.category] || "none";

  /** { rank, why } or null when the food can't be ranked from what is known. */
  function rank(item) {
    const kind = kindOf(item);
    const k = KINDS[kind];
    if (kind === "none") return null;
    if (kind === "dessert") return { rank: "rarely", why: "All desserts are ranked choose rarely." };
    const n = item.nutrition;
    if (!n || n.satFat === null || n.sodium === null || n.sugar === null) {
      // Fresh produce comes without a label, and has no added sugar or salt to count.
      return item.category === "Fresh produce" && kind === "produce" ? { rank: "often", why: "Fresh fruit and vegetables have no added sugar or salt." } : null;
    }
    const level = (v, [often, sometimes]) => (v <= often ? 0 : v <= sometimes ? 1 : 2);
    const parts = [
      ["saturated fat", level(n.satFat, k.satFat), `${n.satFat} g`],
      ["sodium", level(n.sodium, k.sodium), `${n.sodium} mg`],
      [`${n.sugarIs} sugar`, level(n.sugar, k[n.sugarIs]), `${n.sugar} g`],
    ];
    if (k.whole && !n.whole) parts.push(["no whole grain first", k.whole === "often" ? 1 : 2, ""]);
    const worst = Math.max(...parts.map((p) => p[1]));
    const name = ["often", "sometimes", "rarely"][worst];
    const because = parts.filter((p) => p[1] === worst && worst > 0).map((p) => (p[2] ? `${p[0]} ${p[2]}` : p[0]));
    return { rank: name, why: worst ? `Because of ${because.join(" and ")} per serving.` : "Low in saturated fat, sodium and sugar." };
  }

  return { RANKS, KINDS, DEFAULT_KIND, clean, kindOf, rank };
});
