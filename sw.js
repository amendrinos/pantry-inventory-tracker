/*
 * Pantry Inventory Tracker: works without a connection.
 *
 * Keeps a copy of the app's own files. While online the newest version always
 * wins, so an update shows on the next visit; without a connection, or on a very
 * slow one, the saved copy is used. It only ever fetches this app's own files,
 * and it never sees the inventory, which stays in the page's storage.
 */
const VERSION = "4.0.0";
const CACHE = `pantry-app-${VERSION}`;
const v = `?v=${VERSION}`;
const FILES = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "fonts/bricolage-grotesque.woff2",
  "fonts/figtree.woff2",
  ...["styles.css", "nutrition.js", "logic.js", "ledger.js", "forecast.js", "plan.js", "storage.js", "catalog.js", "quicklog.js", "sample-data.js", "setup.js", "sync.js", "vault.js", "keychain.js", "auth.js", "cloud.js", "team-config.js", "team.js", "ui.js", "charts.js", "scan.js", "log-screen.js", "setup-screen.js", "team-screen.js", "assistant.js", "assistant-screen.js", "home-screen.js", "plan-screen.js", "reports-screen.js", "app.js", "vendor/zxing.min.js"].map((f) => f + v),
];
const SLOW_MS = 4000;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "no-cache" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("pantry-app-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function fresh(request) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
  // Links from emails and invites have one-time codes in them, so the page is saved under its plain address.
  const name = request.mode === "navigate" ? request.url.split(/[?#]/)[0] : request;
  const network = fetch(request).then((r) => {
    if (r.ok) cache.put(name, r.clone());
    return r;
  });
  if (!saved) return network;
  const slow = new Promise((ok) => setTimeout(() => ok(saved), SLOW_MS));
  return Promise.race([network.catch(() => saved), slow]);
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.href.startsWith(self.registration.scope)) return;
  // Files with a version in the address never change, so the saved copy is as good as new.
  if (url.search === v) e.respondWith(caches.match(e.request).then((r) => r || fresh(e.request)));
  else e.respondWith(fresh(e.request));
});
