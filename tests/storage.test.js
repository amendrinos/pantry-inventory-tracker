const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../storage.js");

function fakeBackend(initial, { failOnSet } = {}) {
  const m = new Map(Object.entries(initial || {}));
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      if (failOnSet) {
        const e = new Error("full");
        e.name = "QuotaExceededError";
        throw e;
      }
      m.set(k, String(v));
    },
    removeItem: (k) => m.delete(k),
  };
}

test("empty storage loads empty data", () => {
  const { data, warnings, migrated } = S.createStore(fakeBackend()).load();
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.transactions, []);
  assert.equal(data.schemaVersion, S.SCHEMA_VERSION);
  assert.deepEqual(warnings, []);
  assert.equal(migrated, false);
});

test("v1 data is migrated to v2 and old keys removed after saving", () => {
  const backend = fakeBackend({
    [S.LEGACY_ITEMS]: JSON.stringify([{ id: "a", name: "Rice", quantity: 4, category: "Grains & pasta" }]),
    [S.LEGACY_SETTINGS]: JSON.stringify({ pantryName: "Test Pantry", soonDays: 5 }),
  });
  const { data, migrated } = S.createStore(backend).load();
  assert.equal(migrated, true);
  assert.equal(data.items[0].name, "Rice");
  assert.equal(data.settings.pantryName, "Test Pantry");
  assert.equal(data.settings.soonDays, 5);
  assert.ok(backend.m.has(S.KEY));
  assert.ok(!backend.m.has(S.LEGACY_ITEMS));
  assert.ok(!backend.m.has(S.LEGACY_SETTINGS));
});

test("migration keeps old keys if the new save fails", () => {
  const backend = fakeBackend({ [S.LEGACY_ITEMS]: JSON.stringify([{ name: "Rice", quantity: 1 }]) }, { failOnSet: true });
  S.createStore(backend).load();
  assert.ok(backend.m.has(S.LEGACY_ITEMS));
});

test("save reports a full-storage error instead of throwing", () => {
  const r = S.createStore(fakeBackend({}, { failOnSet: true })).save(S.emptyData());
  assert.equal(r.ok, false);
  assert.match(r.error, /storage is full/);
});

test("corrupt or tampered storage is cleaned on load", () => {
  const backend = fakeBackend({
    [S.KEY]: JSON.stringify({
      schemaVersion: 2,
      items: [{ id: "a", name: "Rice", quantity: 1 }, { id: "a", name: "Beans", quantity: 2 }, { name: "", quantity: 1 }, "junk"],
      transactions: [{ type: "receive", date: "2027-01-01", delta: 1 }, { type: "x" }],
      settings: { soonDays: 999, watchDays: -5, lowStockRatio: 7, pantryName: "x".repeat(500) },
    }),
  });
  const { data, warnings } = S.createStore(backend).load();
  assert.equal(data.items.length, 2);
  assert.notEqual(data.items[0].id, data.items[1].id, "duplicate ids are fixed");
  assert.equal(data.transactions.length, 1);
  assert.equal(data.settings.soonDays, 60);
  assert.equal(data.settings.watchDays, 60);
  assert.equal(data.settings.lowStockRatio, 0.5);
  assert.equal(data.settings.pantryName.length, 80);
  assert.equal(warnings.length, 2);
});

test("unreadable storage is set aside, not overwritten", () => {
  const backend = fakeBackend({ [S.KEY]: "{not json" });
  const store = S.createStore(backend);
  const r = store.load();
  assert.deepEqual(r.data.items, []);
  assert.equal(r.readOnly, true);
  assert.match(r.warnings[0], /could not be read/);
  assert.equal(backend.m.get(S.KEY + ".unreadable"), "{not json");
  assert.equal(backend.m.get(S.KEY), "{not json");
});

test("save returns the saved text so other-tab changes can be detected", () => {
  const backend = fakeBackend();
  const store = S.createStore(backend);
  const r = store.save(S.emptyData());
  assert.equal(r.raw, store.peek());
});

test("data from a newer app version opens read-only", () => {
  const r = S.createStore(fakeBackend({ [S.KEY]: JSON.stringify({ schemaVersion: 99, items: [] }) })).load();
  assert.equal(r.readOnly, true);
  assert.match(r.warnings[0], /newer version/);
});

test("backups round-trip and reject foreign or oversized files", () => {
  const data = S.normalizeData({
    items: [{ id: "a", name: "Rice", quantity: 3 }],
    transactions: [{ type: "receive", date: "2027-01-01", delta: 3, itemId: "a", itemName: "Rice" }],
    settings: { pantryName: "P" },
  }).data;
  const text = S.makeBackup(data, new Date(2027, 0, 1));
  const back = S.readBackup(text);
  assert.equal(back.error, "");
  assert.deepEqual(back.data, data);

  assert.match(S.readBackup("{}").error, /isn't a backup/);
  assert.match(S.readBackup("not json").error, /isn't a backup/);
  assert.match(S.readBackup(JSON.stringify({ app: S.APP_ID, schemaVersion: S.SCHEMA_VERSION + 1 })).error, /newer version/);
  assert.match(S.readBackup("x".repeat(S.MAX_BACKUP_BYTES + 1)).error, /too large/);
});

test("backup contains no unexpected fields", () => {
  const parsed = JSON.parse(S.makeBackup(S.emptyData()));
  assert.deepEqual(Object.keys(parsed).sort(), ["app", "bags", "exportedAt", "items", "schemaVersion", "settings", "transactions"]);
});
