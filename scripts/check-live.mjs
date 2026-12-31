// Is the live site exactly this code, with its protections on?
//
// Compares every published file, byte for byte, with the ones here, checks the
// headers sent with them, and asks Google for things a stranger must not get.
// It only reads, signs in as nobody, and needs no password or key. GitHub runs it
// every day (.github/workflows/live.yml), and anyone can run it: npm run check:live
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILES, ROOT, headersFor } from "./site.mjs";

globalThis.self = globalThis;
await import("../team-config.js");
const { projectId, apiKey, home } = globalThis.PantryTeamConfig;
const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) problems.push(what);
};
/** A page a moment after it was published can still be the old one, so ask past any copies kept on the way. */
const get = (url, headers) => fetch(url, { headers: { "cache-control": "no-cache", ...headers }, redirect: "manual", signal: AbortSignal.timeout(20000) });

const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const front = await get(home);
const html = await front.text();
const live = /\?v=([\w.-]+)/.exec(html)?.[1];

// ---------- a new version that isn't published yet ----------
// Versions are merged first and published by hand. In between, the live site has to be exactly the one before, which that version's own check can tell.
const PATIENCE = 3; // days
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** The last commit on main that was the live version, and how many days ago a newer one came. */
function released() {
  try {
    let next = null;
    for (const commit of git("rev-list", "--first-parent", "origin/main").split("\n")) {
      if (JSON.parse(git("show", `${commit}:package.json`)).version === live) return { commit, days: next ? (Date.now() / 1000 - Number(git("show", "-s", "--format=%ct", next))) / 86400 : 0 };
      next = commit;
    }
  } catch {
    // There's no git here, or not the whole history.
  }
  return null;
}
const before = live === version ? null : released();
if (before) {
  const late = before.days > PATIENCE;
  if (late) check(false, `version ${live} is live, and a newer one has been ready for ${Math.floor(before.days)} days. To publish it, run scripts/firebase-setup.sh again`);
  else console.log(`note version ${version} waits to be published. Until then, the live site should be version ${live} as it was released:`);
  const copy = mkdtempSync(join(tmpdir(), "released-"));
  git("worktree", "add", "--detach", copy, before.commit);
  const { status } = spawnSync(process.execPath, [...process.execArgv, join(copy, "scripts/check-live.mjs")], { stdio: "inherit" });
  git("worktree", "remove", "--force", copy);
  process.exit(late ? 1 : status ?? 1);
}

// ---------- the files ----------
check(live === version, live === version ? `version ${version} is live` : `version ${live} is live, and this code is version ${version}. To publish it, run scripts/firebase-setup.sh again`);
let same = 0;
const wrongHeaders = new Set();
const addresses = [["", "index.html"], ...FILES.map((f) => [f, f])]; // the page has two
for (const [path, f] of addresses) {
  const r = await get(home + path);
  const body = Buffer.from(await r.arrayBuffer());
  if (r.status === 200 && body.equals(readFileSync(join(ROOT, f)))) same += 1;
  else check(false, `${f} differs from the one here (status ${r.status}, ${body.length} bytes)`);
  for (const [name, value] of Object.entries(headersFor(`/${f}`))) if (r.headers.get(name) !== value) wrongHeaders.add(`${name} on ${f}: ${r.headers.get(name)}`);
}
check(same === addresses.length, `${same} of ${addresses.length} addresses give exactly the file in this repository`);
check(!wrongHeaders.size, wrongHeaders.size ? `headers are missing or changed: ${[...wrongHeaders].slice(0, 5).join("; ")}` : "every file is sent with its protective headers");
check(/max-age=\d{7,}/.test(front.headers.get("strict-transport-security") || ""), "browsers are told to use only encrypted connections");
check(!front.headers.get("set-cookie"), "no cookies");
const plain = await get(home.replace("https:", "http:")).catch(() => null);
check(plain?.status === 301 && plain.headers.get("location")?.startsWith("https://"), "an unencrypted visit is sent to the encrypted address");
for (const f of ["package.json", "firestore.rules", "firebase.json", ".git/config", "emulator/helpers.mjs", "README.md"]) check((await get(home + f)).status === 404, `${f} isn't published`);

// ---------- the page's links to GitHub ----------
// Version 4.0.1 was published before the security design it points to was on GitHub.
const links = [...new Set([...html.matchAll(/href="(https:\/\/github\.com\/[^"]+)"/g)].map((m) => m[1]))];
const statuses = await Promise.all(links.map(async (link) => (await get(link)).status));
const lost = links.filter((_, i) => statuses[i] === 404);
const unsure = statuses.filter((s) => s >= 400 && s !== 404).length;
for (const link of lost) check(false, `the page links to something that isn't there: ${link}`);
if (unsure) console.log(`note couldn't look at ${unsure} of the page's links to GitHub, which may be busy`);
else if (!lost.length) check(true, `the page's ${links.length} links to GitHub lead somewhere`);

// ---------- what a stranger gets from Google ----------
const site = { referer: home };
const store = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
for (const path of ["/pantries", "/people", "/approved", "/pantries/x/members", "/pantries/x/changes", "/approved/someone@example.org"]) {
  check((await get(`${store}${path}?key=${apiKey}`, site)).status === 403, `a stranger can't read ${path}`);
}
const accounts = "https://identitytoolkit.googleapis.com";
/** Google's own page, which links in emails lead to first. It uses the site's key too. */
const page = `https://${projectId}.firebaseapp.com/`;
const policy = (referer) => get(`${accounts}/v2/passwordPolicy?key=${apiKey}`, { referer });
const rules = await (await policy(home)).json();
check(rules.enforcementState === "ENFORCE" && rules.customStrengthOptions?.minPasswordLength === 30, "Google refuses any password this site didn't scramble first");
check((await policy("https://example.org/")).status === 403, "the site's key doesn't work for another site");
check((await policy(page)).status === 200, "the site's key works on Google's page for links in emails");
const { authorizedDomains = [] } = await (await get(`${accounts}/v1/projects?key=${apiKey}`, site)).json();
check(authorizedDomains.length > 0 && authorizedDomains.every((d) => [home, page].includes(`https://${d}/`)), "links in emails can only lead to this site, or to that page");

console.log(problems.length ? `\n${problems.length} problem${problems.length > 1 ? "s" : ""} at ${home}` : `\nAll good at ${home}`);
process.exitCode = problems.length ? 1 : 0;
