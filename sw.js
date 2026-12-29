/*
 * Pantry Inventory Tracker: works without a connection.
 *
 * Keeps a copy of the app's own files. While online the newest version always
 * wins, so an update shows on the next visit; without a connection, or on a very
 * slow one, the saved copy is used. It only ever fetches this app's own files,
 * and it never sees the inventory, which stays in the page's storage.
 *
 * Any script on a page can write to what its browser has saved. So a saved file is
 * only used if its fingerprint is the one below, checked every time, and it always
 * comes with the site's protective headers. If bad code ever got onto the page
 * once, it couldn't use the offline copy to stay.
 */
// ---------- Written by `npm run seal`. Run that after changing any file ----------
const VERSION = "4.0.0";
const CACHE = "pantry-app-4.0.0-b1f3470bb2cc";
const FILES = {
  "index.html": "9c67fab9e20df23cdf794caa57633539b72f4f8f8248c45cf5c23570ce66965c",
  "manifest.webmanifest": "8049f56219cd57bc0c9e0dfce2399546ba1dd4f139ea959b19659141d78ffc86",
  "icons/icon-192.png": "8b40bf521b5f600393694feef1e36343d3c65005ff366db19e41234748760be5",
  "icons/icon-180.png": "8f9f45d9d5ea5f38f6d382f19614557432a95ff1395bb6c511006def119abe1d",
  "styles.css": "9faa3861b776b503f2b788895d87e34420da20f804850d1f2c0e73c0f1d6fda1",
  "nutrition.js": "d78f6f256127fa366c2753a1be7e31158634fe8405e3e520285daa8a764ad3ce",
  "logic.js": "3bd575866897b7ff7078ced787009e987f0d7dbc327dc7fe7d9586d7a2a44084",
  "ledger.js": "47d8edf5bab14ea38b97765aa612d5b6150f3be857319bf7b8ad5e9e0711142b",
  "forecast.js": "227b7d274cd9783928f77d24399cc94e330ed21a1552172b34f280db1c036abe",
  "plan.js": "6b80a8a909ec39127907ee7b037f9a07f93cfe7e42d199e7cd0820f104998d6a",
  "storage.js": "eca2b06984c78e8dd1620099c880f7c162fe41216ff5cd07815fc87c871d903b",
  "catalog.js": "cf07c86ea5849307b857747f08423df60690398419bf3436acb5d66ccfbe1a9e",
  "quicklog.js": "bf35704c29eb9bf994b47eae99f1298712c252ecf64ef90f902939dd2dee8c53",
  "sample-data.js": "22c40a957a3a3bfae7ffbf0a70a65bfb31cf7401412a6ba8b7b7650676012597",
  "setup.js": "789205d218eac848304edcabdfe4f37d80b333fb8bbb087f6e218781eff92ce8",
  "sync.js": "610f515ab9f1350f3813b053046fe7b4aaa330c3501d9d3f42e1d75143d8c110",
  "vault.js": "c7d4e9f76bc7e39559a4d14aa407c744440bbeed86201efbf1aede6125623106",
  "keychain.js": "39a749ffd4732062086879156bb3a9f301d84ba83b622d477a37994747a04b03",
  "auth.js": "8c9f66c633c933cdce17a73e779ce389e7fd47e6ede42d41f8dcc634255eec16",
  "cloud.js": "904371884e5e9cc4e5cca3301de358ae54f9939dd1b7ed988777e5e40481df5d",
  "team-config.js": "af93928396496249a9261919179baefd38b61afedd1aa231e80a8a689efaa5a7",
  "team.js": "92988b591bee2873beba95d5984f742f537223290d0b56c20f6763b7af818098",
  "ui.js": "3fd417e2671dbf03570131563b90f5e1e53d24c43eee4a89e0d37d8d918d60a6",
  "charts.js": "0d96e050c12ff0d068c6146e1f7eba950a5ad03bb42f198873655bcfc1c3777b",
  "scan.js": "2ad6ab7a80ef05b357f5f65ea50d647f515c51af16ebd5c09cafe085c28a8891",
  "log-screen.js": "6c0b55ff2902d76f8c4bd062e73edef075c752d28cce0ba085043fd897b88f75",
  "setup-screen.js": "51c6a1459dc100bf1b08e34d9da4bb7787c29eb3e6e34a3a43f515d940b303fd",
  "team-screen.js": "08cac705996baf9c614109cc3d778535bac7567561937b191b08281a5baa4110",
  "assistant.js": "96bf4bb839e9fbb4480192fc5f7ef7f0da7899936c25a0b47b137150e50bc1c6",
  "assistant-screen.js": "ee86cdbd97761e97c6adcb1da9248a4ece66b5662883cf4e7efe15e1c3c168f3",
  "home-screen.js": "08562386d52ff6776fa80d111e738df0a35e99fb2a04987afe902625c473115a",
  "plan-screen.js": "7c980a3eb04cf3f12b5ec3f9d9fced730cb05954173ca67b31259ffd28d968a2",
  "reports-screen.js": "1f53f19d149014da70e29be36c770d7756f4474b3577691cfc521fb38b5c424b",
  "app.js": "646f39707b3fad3b788df6ad01dab9d477644b7e2ad7d3cfd4374e0dd21ad9b6",
  "icons/icon-512.png": "c190d1c5d8e4e884f86bee01aaed971903bf358aab07502977740fed1ac424ad",
  "fonts/bricolage-grotesque.woff2": "d76a8e27a4f094d9323282fab39d9a7bd73f9e25cca8ea96e7aa06a142318c73",
  "fonts/figtree.woff2": "85d7f36bea5381fb9d47b8bf214dcac04a358c7f8676cb186cf0ecbc4ca3968f",
  "vendor/zxing.min.js": "d7cc8f69dd70bdcf3ac00c9ae572bf2acb9f4132ba379c72df842e4db918652d"
};
const TYPES = {
  "html": "text/html; charset=utf-8",
  "webmanifest": "application/manifest+json",
  "png": "image/png",
  "css": "text/css; charset=utf-8",
  "js": "text/javascript; charset=utf-8",
  "woff2": "font/woff2"
};
const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self' https://api.anthropic.com/v1/messages https://api.anthropic.com/v1/models/ https://firestore.googleapis.com/v1/projects/pantry-tracker-eb8da/ https://identitytoolkit.googleapis.com/v1/ https://identitytoolkit.googleapis.com/v2/accounts/ https://securetoken.googleapis.com/v1/token https://api.pwnedpasswords.com/range/; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types pantry-files; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(self), clipboard-write=(self), accelerometer=(), autoplay=(), browsing-topics=(), display-capture=(), encrypted-media=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), xr-spatial-tracking=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-cache"
};
// ---------- End of that ----------
const SLOW_MS = 4000;
const HOME = self.registration.scope;

/** Which of the files above an address stands for, or "" if it isn't one of them. */
function fileAt({ url, method, mode }) {
  if (method !== "GET" || !url.startsWith(HOME)) return "";
  const { search } = new URL(url);
  const file = url.slice(HOME.length).split(/[?#]/)[0] || "index.html";
  if (!Object.prototype.hasOwnProperty.call(FILES, file)) return "";
  // Links from emails and invites have codes behind the address of the page. For any other file, another version is another file.
  return mode === "navigate" || !search || search === `?v=${VERSION}` ? file : "";
}

/** This file with the site's own headers, or null if it isn't exactly what it should be. */
async function checked(file, response) {
  const body = await response.arrayBuffer();
  const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (b) => b.toString(16).padStart(2, "0")).join("");
  return sum === FILES[file] ? new Response(body, { headers: { ...HEADERS, "content-type": TYPES[file.split(".").pop()] } }) : null;
}
async function saved(file) {
  const cache = await caches.open(CACHE);
  const found = await cache.match(HOME + file);
  const copy = found && (await checked(file, found));
  if (found && !copy) await cache.delete(HOME + file);
  return copy || null;
}
/** Save a file that came from the network, if it's the right one. Always under its plain address, without any codes. */
async function keep(file, response) {
  const copy = await checked(file, response);
  if (copy) await (await caches.open(CACHE)).put(HOME + file, copy);
  return !!copy;
}
async function ask(request, file) {
  const r = await fetch(request);
  await keep(file, r.clone()).catch(() => {}); // a full disk is no reason to show nothing
  return r;
}

/** The page itself: the newest there is, because it decides which other files are used. */
async function page(request, file) {
  const copy = await saved(file);
  if (!copy) return ask(request, file);
  const network = ask(request, file).then(
    (r) => (r.status >= 500 || r.status === 429 ? copy : r),
    () => copy
  );
  return Promise.race([network, new Promise((ok) => setTimeout(() => ok(copy), SLOW_MS))]);
}
/** Anything else belongs to this version, so the saved copy is as good as new. */
const part = async (request, file) => (await saved(file)) || ask(request, file);

async function install() {
  await Promise.all(
    Object.keys(FILES).map(async (file) => {
      const response = await fetch(new Request(HOME + file, { cache: "no-cache" }));
      if (!(await keep(file, response))) throw new Error(`${file} isn't the one that belongs to this version.`);
    })
  );
  await self.skipWaiting();
}
async function activate() {
  const old = (await caches.keys()).filter((k) => k.startsWith("pantry-app-") && k !== CACHE);
  await Promise.all(old.map((k) => caches.delete(k)));
  await self.clients.claim();
}
self.addEventListener("install", (e) => e.waitUntil(install()));
self.addEventListener("activate", (e) => e.waitUntil(activate()));
self.addEventListener("fetch", (e) => {
  const file = fileAt(e.request);
  if (file) e.respondWith(file === "index.html" ? page(e.request, file) : part(e.request, file));
});
