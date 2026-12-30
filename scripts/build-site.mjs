// Puts the website's files in dist/, ready to publish. Firebase runs this before
// every deploy (see firebase.json), so nothing else in the repository can end up online.
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { seal } from "./seal.mjs";
import { FILES, ROOT, site } from "./site.mjs";

const out = join(ROOT, "dist");
await rm(out, { recursive: true, force: true });
// Phones only accept files whose fingerprint is in sw.js, so publishing others would break the update for everyone.
if ((await readFile(join(ROOT, "sw.js"), "utf8")) !== seal()) {
  console.error("Not published: a file was changed after sw.js was written. Run: npm run seal");
  process.exit(1);
}
for (const f of FILES) {
  await mkdir(dirname(join(out, f)), { recursive: true });
  await cp(join(ROOT, f), join(out, f));
}
console.log(`${FILES.length} files ready in dist/ for ${site}.web.app`);
