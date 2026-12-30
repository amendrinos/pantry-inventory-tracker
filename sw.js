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
const VERSION = "4.1.0";
const CACHE = "pantry-app-4.1.0-ddab0e7000cf";
const FILES = {
  "index.html": "90e6aebb43355d2339a178deea59e82648fc52775dce682c47814dc8e23e1f25",
  "manifest.webmanifest": "8049f56219cd57bc0c9e0dfce2399546ba1dd4f139ea959b19659141d78ffc86",
  "icons/icon-192.png": "8b40bf521b5f600393694feef1e36343d3c65005ff366db19e41234748760be5",
  "icons/icon-180.png": "8f9f45d9d5ea5f38f6d382f19614557432a95ff1395bb6c511006def119abe1d",
  "styles.css": "ea14222a799e9f1ff6ff4c63a1ba871a0c777a545c182d977c7093cae8e530ee",
  "nutrition.js": "d78f6f256127fa366c2753a1be7e31158634fe8405e3e520285daa8a764ad3ce",
  "logic.js": "824a512bf1dd2722c725ae3505714683e8bb3abb5fb9e0d7296da16ea68a9608",
  "ledger.js": "6110f30a68588badd0d27bb49ae49947d3d7f575c6e7bd6ca31e956662ea9122",
  "forecast.js": "e11ca4f9fbcd33228fa0610ea9dd20177f1b7cba9e099ec064fd9e74828c07c4",
  "plan.js": "f424a9d998a817652f58d6c84804a9e1c639cb898e091f2ed8b4a0cc8e56fed3",
  "storage.js": "cd6f42dd4e622ad0f5e4dbf79979b36e2e3ba3900e2f6faa7fbff4b9d50cf0f5",
  "catalog.js": "cf07c86ea5849307b857747f08423df60690398419bf3436acb5d66ccfbe1a9e",
  "quicklog.js": "bf35704c29eb9bf994b47eae99f1298712c252ecf64ef90f902939dd2dee8c53",
  "sample-data.js": "22c40a957a3a3bfae7ffbf0a70a65bfb31cf7401412a6ba8b7b7650676012597",
  "setup.js": "789205d218eac848304edcabdfe4f37d80b333fb8bbb087f6e218781eff92ce8",
  "sync.js": "fc97b2a4afee7f210693687550bc80045b666ca76b562d71ce8f8ae5cc9b3da0",
  "vault.js": "e1f79d129e5e24f3c87a3e76da33f1ea6320687fb8024d217e592cc2a61c7962",
  "keychain.js": "39a749ffd4732062086879156bb3a9f301d84ba83b622d477a37994747a04b03",
  "auth.js": "a21bc12f9f35ec188f11f6050c2818d0a3b531078e4913600ac8abeb60f30d59",
  "cloud.js": "4d9b8ebfd4ba76dc992745c3c51a740bdde626dad5320739592ca29b86e84b77",
  "team-config.js": "af93928396496249a9261919179baefd38b61afedd1aa231e80a8a689efaa5a7",
  "team.js": "374ad5a86837a79a3a8dff4b7d63bef38e943d92d0e47c06446e6cdb38f72d46",
  "ui.js": "2ce6200ff51c7b7ef83058a9a4d3d64b28a5f0fc0bae707fb334359ef5aa1ce5",
  "hold-screen.js": "94426a593cdb93ba4aeadb99c2e1e0933908daa23f3f946c64597b175b9c5c1f",
  "backup-screen.js": "8eefbe6c6ae06ffae3036e36081cc4e2cef11b54081f327a068d927e9b865049",
  "charts.js": "b33263b731be60fb5574630b054701b49d4a2cc0b59f50b97f89c412d6f4ae92",
  "scan.js": "2ad6ab7a80ef05b357f5f65ea50d647f515c51af16ebd5c09cafe085c28a8891",
  "log-screen.js": "5cedafa3e7d02d9353c3a8558b1107c1a324e8d9e6f10affe3c927630633da39",
  "setup-screen.js": "51c6a1459dc100bf1b08e34d9da4bb7787c29eb3e6e34a3a43f515d940b303fd",
  "team-screen.js": "e80f51008cc8453b085a6a7fa4d41b622601e21f974f78a0946c5c55c2656890",
  "assistant.js": "9d290a60988d6439020975834905da344b6ee61c8d9a2ba4631bc0623b925b45",
  "assistant-screen.js": "6f0ffdc66dc52aa9c28d40637d045af2a0ffa0db467d605449065ce0235227f7",
  "home-screen.js": "f0cf0fdcc9945cb2e6dd2097a3ae9020d3b9de4a482b0c14c467a093f58f849b",
  "plan-screen.js": "2d4b9d7e82334e758329c587892ab4c26ca3e54c8c72027c53e9b95e7b01ad61",
  "reports-screen.js": "db6553178e7a9be6481be20dcfb7a8d8043db095b84c00a08dc055d054ab68ea",
  "app.js": "cf1f65dabf11d04782e0bab595fa844472e36430ef6fcd6edc5f2826a4c876f1",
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
