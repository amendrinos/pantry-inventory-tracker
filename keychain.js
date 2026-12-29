/*
 * Pantry Inventory Tracker: where this browser keeps someone signed in.
 *
 * One record in IndexedDB, which can hold a private key the page is able to use
 * but not read. So even a script that got into the page couldn't carry the key
 * away. If the browser blocks storage, the record lasts until the page closes.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryKeychain = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const DB = "pantry-keychain";
  const STORE = "kept";
  const ME = "me";

  function inMemory() {
    let kept = null;
    return { get: async () => kept, set: async (v) => void (kept = v), clear: async () => void (kept = null) };
  }

  function open() {
    return new Promise((ok, fail) => {
      const r = root.indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
      r.onblocked = () => fail(new Error("blocked"));
    });
  }

  /** { get(), set(record), clear() } */
  function browser() {
    const spare = inMemory();
    async function use(mode, act) {
      const db = await open();
      try {
        return await new Promise((ok, fail) => {
          const t = db.transaction(STORE, mode);
          const r = act(t.objectStore(STORE));
          t.oncomplete = () => ok(r.result);
          t.onerror = t.onabort = () => fail(t.error || new Error("not saved"));
        });
      } finally {
        db.close();
      }
    }
    return {
      get: () => use("readonly", (s) => s.get(ME)).then((v) => v || spare.get(), () => spare.get()),
      async set(v) {
        await spare.set(v);
        await use("readwrite", (s) => s.put(v, ME)).catch(() => {});
      },
      async clear() {
        await spare.clear();
        await use("readwrite", (s) => s.delete(ME)).catch(() => {});
      },
    };
  }

  return { inMemory, browser };
});
