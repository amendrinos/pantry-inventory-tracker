// What makes up the website: its files, and the headers sent with them. One list
// for the local server, the tests and the real site, so what is tested is what is published.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (f) => readFileSync(resolve(ROOT, f), "utf8");

const page = read("index.html");
const named = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
/** Every file the site needs, by path. Anything else in the repository stays out. */
export const FILES = [
  ...new Set([
    "index.html",
    "404.html",
    "sw.js",
    ...named(page, /(?:src|href)="([\w./-]+\.(?:js|css|png|webmanifest))/g),
    "icons/icon-512.png",
    "icons/share.png",
    "fonts/bricolage-grotesque.woff2",
    "fonts/figtree.woff2",
    "vendor/zxing.min.js",
    "vendor/anthropic-sdk.min.js",
    "sample-data/sample-inventory.csv",
    ".well-known/security.txt",
  ]),
];

export const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".csv": "text/csv; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const { hosting } = JSON.parse(read("firebase.json"));
export const { site } = hosting;
/** The headers the real site sends with a file. Later rules win, as they do there. */
export function headersFor(path) {
  const out = {};
  for (const rule of hosting.headers) if (rule.source === "**" || rule.source === path) for (const h of rule.headers) out[h.key.toLowerCase()] = h.value;
  return out;
}
