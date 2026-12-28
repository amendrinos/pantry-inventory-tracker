// Tiny static file server for local use and end-to-end tests. No dependencies.
// Usage: node scripts/serve.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};
// Only the files the app needs are served (no package.json, tests, .git).
const ALLOWED = new Set([
  "/index.html", "/styles.css", "/manifest.webmanifest", "/sw.js",
  "/nutrition.js", "/logic.js", "/ledger.js", "/forecast.js", "/plan.js", "/storage.js", "/catalog.js", "/quicklog.js", "/sample-data.js",
  "/setup.js", "/sync.js", "/vault.js", "/auth.js", "/cloud.js", "/team-config.js", "/team.js", "/ui.js", "/charts.js", "/scan.js", "/log-screen.js", "/setup-screen.js", "/team-screen.js", "/assistant.js", "/assistant-screen.js", "/home-screen.js", "/plan-screen.js", "/reports-screen.js", "/app.js", "/vendor/zxing.min.js", "/vendor/anthropic-sdk.min.js",
  "/fonts/bricolage-grotesque.woff2", "/fonts/figtree.woff2",
  "/icons/icon-180.png", "/icons/icon-192.png", "/icons/icon-512.png",
  "/docs/screenshot-phone.png", "/docs/screenshot-inventory.png", "/docs/screenshot-reports.png",
  "/sample-data/sample-inventory.csv",
]);

/** `change(path, text)` can alter a file on its way out, which the team tests use to point the app at the emulators. */
export function startServer(port = 0, change = null) {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (path === "/") path = "/index.html";
      const file = normalize(join(ROOT, path));
      if (!ALLOWED.has(path) || !file.startsWith(ROOT + sep) || req.method !== "GET") {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
        return;
      }
      let body = await readFile(file);
      if (change && [".html", ".js"].includes(extname(file))) body = change(path, body.toString("utf8"));
      res.writeHead(200, {
        "content-type": TYPES[extname(file)] || "application/octet-stream",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "x-frame-options": "DENY",
        "cache-control": "no-store",
      });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || Number(process.env.PORT) || 8000;
  startServer(port).then(() => console.log(`Pantry Inventory Tracker: http://localhost:${port}`));
}
