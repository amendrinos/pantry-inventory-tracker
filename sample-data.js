/*
 * Sample inventory for demos. Dates are generated relative to today so the
 * dashboard always shows a realistic mix of flags. Fictional data.
 */
(function (root) {
  "use strict";
  function offset(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
  }
  root.PantrySample = function () {
    return [
      { id: "s1", name: "Canned green beans", category: "Canned vegetables", quantity: 64, unit: "cans", par: 80, expires: offset(240), dateType: "best-by", location: "Shelf A1", notes: "" },
      { id: "s2", name: "Canned corn", category: "Canned vegetables", quantity: 12, unit: "cans", par: 80, expires: offset(25), dateType: "best-by", location: "Shelf A1", notes: "" },
      { id: "s3", name: "Peanut butter (16 oz)", category: "Canned protein", quantity: 6, unit: "jars", par: 40, expires: offset(120), dateType: "best-by", location: "Shelf B2", notes: "Top request" },
      { id: "s4", name: "Canned tuna", category: "Canned protein", quantity: 0, unit: "cans", par: 60, expires: "", dateType: "best-by", location: "Shelf B2", notes: "" },
      { id: "s5", name: "Canned chicken", category: "Canned protein", quantity: 22, unit: "cans", par: 40, expires: offset(3), dateType: "best-by", location: "Shelf B3", notes: "" },
      { id: "s6", name: "White rice (2 lb)", category: "Grains & pasta", quantity: 30, unit: "bags", par: 40, expires: offset(300), dateType: "best-by", location: "Shelf C1", notes: "" },
      { id: "s7", name: "Spaghetti (1 lb)", category: "Grains & pasta", quantity: 48, unit: "boxes", par: 40, expires: offset(-12), dateType: "best-by", location: "Shelf C2", notes: "Still fine per food bank guidance; check boxes" },
      { id: "s8", name: "Oatmeal", category: "Cereal & breakfast", quantity: 9, unit: "canisters", par: 30, expires: offset(60), dateType: "best-by", location: "Shelf C3", notes: "" },
      { id: "s9", name: "Black beans (dry, 1 lb)", category: "Beans & legumes", quantity: 25, unit: "bags", par: 30, expires: offset(400), dateType: "best-by", location: "Shelf D1", notes: "" },
      { id: "s10", name: "Chicken noodle soup", category: "Soups & meals", quantity: 35, unit: "cans", par: 50, expires: offset(14), dateType: "best-by", location: "Shelf D2", notes: "" },
      { id: "s11", name: "Infant formula", category: "Baby & infant", quantity: 4, unit: "cans", par: 20, expires: offset(-2), dateType: "use-by", location: "Office cabinet", notes: "Do not distribute after use-by" },
      { id: "s12", name: "Diapers size 4", category: "Baby & infant", quantity: 3, unit: "packs", par: 15, expires: "", dateType: "best-by", location: "Office cabinet", notes: "" },
      { id: "s13", name: "Milk (shelf-stable)", category: "Dairy & eggs", quantity: 18, unit: "cartons", par: 24, expires: offset(6), dateType: "use-by", location: "Shelf E1", notes: "" },
      { id: "s14", name: "Apples", category: "Fresh produce", quantity: 40, unit: "lbs", par: 0, expires: offset(4), dateType: "use-by", location: "Cooler", notes: "Grocery rescue pickup" },
      { id: "s15", name: "Toothpaste", category: "Hygiene & household", quantity: 11, unit: "tubes", par: 30, expires: "", dateType: "best-by", location: "Shelf F1", notes: "" },
    ];
  };
})(typeof self !== "undefined" ? self : this);
