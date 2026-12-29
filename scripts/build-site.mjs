// Puts the website's files in dist/, ready to publish. Firebase runs this before
// every deploy (see firebase.json), so nothing else in the repository can end up online.
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FILES, ROOT, site } from "./site.mjs";

const out = join(ROOT, "dist");
await rm(out, { recursive: true, force: true });
for (const f of FILES) {
  await mkdir(dirname(join(out, f)), { recursive: true });
  await cp(join(ROOT, f), join(out, f));
}
console.log(`${FILES.length} files ready in dist/ for ${site}.web.app`);
