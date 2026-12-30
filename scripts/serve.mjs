// Tiny static file server for local use and end-to-end tests. No dependencies.
// It sends the same files and headers as the real site: see site.mjs.
// Usage: node scripts/serve.mjs [port]
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { seal } from "./seal.mjs";
import { FILES, ROOT, TYPES, headersFor } from "./site.mjs";

const ALLOWED = new Set(FILES.map((f) => "/" + f));

/** `change(path, text)` can alter a file or the "csp" on its way out, which the team tests use to point the app at the emulators. */
export function startServer(port = 0, change = null) {
  const contents = (file) => {
    const body = readFileSync(join(ROOT, file));
    return change && [".html", ".js"].includes(extname(file)) ? Buffer.from(change(file, body.toString("utf8"))) : body;
  };
  const headers = (file) => {
    const out = headersFor(file);
    if (change) out["content-security-policy"] = change("csp", out["content-security-policy"]);
    return out;
  };
  const server = createServer((req, res) => {
    try {
      let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (path === "/") path = "/index.html";
      const known = ALLOWED.has(path) && req.method === "GET";
      const file = known ? path : "/404.html";
      // Files that were changed on the way out have other fingerprints.
      const body = change && file === "/sw.js" ? seal((f) => contents(`/${f}`), headers("/index.html")) : contents(file);
      res.writeHead(known ? 200 : 404, { ...headers(file), "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(body);
    } catch {
      res.writeHead(400).end();
    }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || Number(process.env.PORT) || 8000;
  startServer(port).then(() => console.log(`Pantry Inventory Tracker: http://localhost:${port}`));
}
