// Writes into sw.js which files the offline copy keeps, their fingerprints (SHA-256), and the
// headers they are shown with. Run it after changing any file of the site: npm run seal
// A test fails if that was forgotten, so what is published always fits together.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES, ROOT, TYPES, headersFor } from "./site.mjs";

/** Files of the site that nobody needs without a connection. sw.js itself is always asked for fresh, by the browser. */
const ONLINE = ["404.html", "sw.js", "icons/share.png", "vendor/anthropic-sdk.min.js", "sample-data/sample-inventory.csv", ".well-known/security.txt"];
const PART = /(\/\/ -+ Written by `npm run seal`.*\n)[\s\S]*?(\/\/ -+ End of that -+\n)/;

const here = (file) => readFileSync(join(ROOT, file));
const sum = (body) => createHash("sha256").update(body).digest("hex");

/** The text of sw.js for these files. The team tests give their own `read` and `headers`, because they change some on the way out. */
export function seal(read = here, headers = headersFor("/index.html")) {
  const { version } = JSON.parse(here("package.json"));
  const files = Object.fromEntries(FILES.filter((f) => !ONLINE.includes(f)).map((f) => [f, sum(read(f))]));
  const types = Object.fromEntries([...new Set(Object.keys(files).map(extname))].map((e) => [e.slice(1), TYPES[e]]));
  const show = (o) => JSON.stringify(o, null, 2);
  const lines = [`const VERSION = "${version}";`, `const CACHE = "pantry-app-${version}-${sum(show([files, types, headers])).slice(0, 12)}";`, `const FILES = ${show(files)};`, `const TYPES = ${show(types)};`, `const HEADERS = ${show(headers)};`];
  const text = here("sw.js").toString("utf8");
  if (!PART.test(text)) throw new Error("sw.js has no place for the list");
  return text.replace(PART, (_, start, end) => `${start}${lines.join("\n")}\n${end}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(ROOT, "sw.js"), seal());
  console.log("sw.js is up to date.");
}
