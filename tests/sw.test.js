// The offline copy, run outside a browser with stand-ins for its storage and the network.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const ROOT = join(__dirname, "..");
const HOME = "https://pantry.example/app/";
const read = (f) => readFileSync(join(ROOT, f));
const { version } = JSON.parse(read("package.json"));

/** The browser's side: saved copies, and a network that a test can cut, slow down or change. */
function browser({ files = {} } = {}) {
  const stores = new Map();
  const me = { stores, files, online: true, wait: 0, status: 200, asked: [], full: false, done: [] };
  const address = (r) => new URL(typeof r === "string" ? r : r.url, HOME + "sw.js").href;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        match: async (r) => store.get(address(r))?.clone(),
        put: async (r, response) => {
          if (me.full) throw new Error("QuotaExceededError");
          store.set(address(r), new Response(await response.arrayBuffer(), { headers: response.headers }));
        },
        delete: async (r) => store.delete(address(r)),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const fetch = async (r) => {
    const url = new URL(address(r));
    me.asked.push(url.href);
    me.how = r.cache;
    if (me.wait) await new Promise((ok) => setTimeout(ok, me.wait));
    if (!me.online) throw new TypeError("no connection");
    const path = url.pathname.slice("/app/".length) || "index.html";
    return new Response(me.files[path] ?? read(path), { status: me.status });
  };
  const on = {};
  const did = (what) => async () => void me.done.push(what);
  const self = { registration: { scope: HOME }, clients: { claim: did("claim") }, skipWaiting: did("skipWaiting"), addEventListener: (type, fn) => (on[type] = fn) };
  // The app's patience ends halfway through a slow answer, and never with a quick one.
  const soon = (fn) => setTimeout(fn, me.wait ? me.wait / 2 : 60000).unref();
  vm.runInNewContext(read("sw.js").toString("utf8"), { self, caches, fetch, Request, Response, URL, Uint8Array, crypto: globalThis.crypto, setTimeout: soon });
  const run = async (type) => {
    let work;
    on[type]({ waitUntil: (p) => (work = p) });
    await work;
  };
  me.install = () => run("install");
  me.activate = () => run("activate");
  /** What the page gets for an address, or undefined if the browser is left to ask for it itself. */
  me.get = async (path, mode = "no-cors", method = "GET") => {
    let answer;
    on.fetch({ request: { url: new URL(path, HOME).href, method, mode }, respondWith: (p) => (answer = p) });
    return answer;
  };
  me.kept = () => [...stores.values()].flatMap((s) => [...s.keys()]);
  return me;
}
const text = async (r) => Buffer.from(await r.arrayBuffer()).toString("utf8");
/** Compares without assert.equal, which can need gigabytes to show how two long texts differ. */
const isFile = async (r, file, why = "") => assert.ok(Buffer.from(await r.arrayBuffer()).equals(read(file)), `this isn't ${file}. ${why}`);
const app = `app.js?v=${version}`;
const evil = (type = "text/javascript") => new Response("alert('mine now')", { headers: { "content-type": type } });
/** What bad code could do if it ever ran on the page. */
const plant = async (b) => {
  for (const store of b.stores.values()) for (const k of store.keys()) store.set(k, evil());
};

test("the offline copy lists the fingerprint of every file as it is now, and the site's own headers", async () => {
  const { seal } = await import("../scripts/seal.mjs");
  assert.ok(read("sw.js").toString("utf8") === seal(), "sw.js is out of date. Run: npm run seal");
  const { FILES, HEADERS } = vm.runInNewContext(`${read("sw.js")};({ FILES, HEADERS })`, { self: { registration: {}, addEventListener() {} } });
  for (const [file, sum] of Object.entries(FILES)) assert.equal(sum, createHash("sha256").update(read(file)).digest("hex"), file);
  const sent = JSON.parse(read("firebase.json")).hosting.headers[0].headers;
  assert.deepEqual({ ...HEADERS }, Object.fromEntries(sent.map((h) => [h.key.toLowerCase(), h.value])));
});

test("without a connection the app comes from the saved copy, with its protective headers", async () => {
  const b = browser();
  await b.install();
  b.online = false;
  for (const [path, mode] of [["", "navigate"], ["index.html", "navigate"], ["?mode=verifyEmail&oobCode=secret", "navigate"]]) {
    const r = await b.get(path, mode);
    await isFile(r, "index.html");
    assert.equal(r.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(r.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  }
  const script = await b.get(app);
  await isFile(script, "app.js");
  assert.equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.ok((await b.get("vendor/zxing.min.js?v=" + version)).ok, "the barcode reader too");
});

test("bad code that ran on the page once can't stay in the saved copy", async () => {
  const b = browser();
  await b.install();
  await plant(b);
  await isFile(await b.get(app), "app.js", "It should have been asked for again.");
  b.asked = [];
  await isFile(await b.get(app), "app.js");
  assert.deepEqual(b.asked, [], "and the right one is saved in its place");
  b.online = false;
  await assert.rejects(b.get("", "navigate"), TypeError, "without a connection, no page is better than theirs");
  await assert.rejects(b.get("team.js?v=" + version), TypeError);
  assert.deepEqual(b.kept().filter((k) => /index\.html|team\.js/.test(k)), [], "and the bad ones are thrown away");
  b.online = true;
  b.full = true;
  assert.ok((await b.get("team.js?v=" + version)).ok, "a full disk doesn't get in the way");
});

test("the newest page is shown, but only files that belong together are saved", async () => {
  const b = browser();
  await b.install();
  b.files["index.html"] = "<p>version 5</p>";
  assert.equal(await text(await b.get("", "navigate")), "<p>version 5</p>");
  b.online = false;
  await isFile(await b.get("", "navigate"), "index.html");
  // An update that is only half there isn't installed, so the one before stays in use.
  const next = browser({ files: { "team.js": "half an update" } });
  await assert.rejects(next.install(), /team\.js/);
});

test("a slow or broken server doesn't keep anyone waiting", async () => {
  const b = browser();
  await b.install();
  b.wait = 40;
  b.files["index.html"] = "<p>late</p>";
  await isFile(await b.get("", "navigate"), "index.html");
  b.wait = 0;
  b.status = 503;
  assert.equal((await b.get("", "navigate")).status, 200);
  b.status = 404;
  assert.equal((await b.get("", "navigate")).status, 404, "but if the site is gone, that is shown");
});

test("codes in links are never saved, and requests that aren't for the app's own files are left alone", async () => {
  const b = browser();
  await b.install();
  await b.get("?mode=resetPassword&oobCode=secret", "navigate");
  await b.get("index.html?oobCode=secret", "navigate");
  assert.ok(b.kept().length > 30);
  assert.deepEqual(b.kept().filter((k) => /[?#]/.test(k)), []);
  const lookalike = `${HOME.replace("pantry", "notour")}app.js`;
  for (const other of ["https://firestore.googleapis.com/v1/x", lookalike, "../other-project/", "404.html", "app.js?v=9.9.9", "constructor"]) assert.ok((await b.get(other)) === undefined, other);
  assert.ok((await b.get(app, "cors", "POST")) === undefined, "sending something");
});

test("the last version's files go once this one is in use", async () => {
  const b = browser();
  b.stores.set("pantry-app-3.0.0", new Map());
  b.stores.set("someone-else", new Map());
  await b.install();
  assert.equal(b.how, "no-cache", "what the browser has lying around isn't good enough for an update");
  await b.activate();
  assert.deepEqual(b.done, ["skipWaiting", "claim"], "in use right away, not only after every tab was closed");
  const names = [...b.stores.keys()];
  assert.equal(names.length, 2);
  assert.ok(names.includes("someone-else"));
  assert.match(names.find((n) => n !== "someone-else"), new RegExp(`^pantry-app-${version}-[0-9a-f]{12}$`), "a changed file means a new copy, even under the same version");
});
