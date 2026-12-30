// Guards against shipping half an update: the version is written in several files.
const test = require("node:test");
const assert = require("node:assert/strict");
const { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");

const read = (f) => readFileSync(join(__dirname, "..", f), "utf8");
const VERSION = JSON.parse(read("package.json")).version;

test("every file agrees on the version", () => {
  assert.match(read("sw.js"), new RegExp(`const VERSION = "${VERSION}"`));
  const tags = [...(read("index.html") + read("404.html")).matchAll(/(?:src|href)="([\w./-]+\.(?:js|css))(\?v=[^"]*)?"/g)];
  assert.ok(tags.length > 8);
  for (const [, file, v] of tags) assert.equal(v, `?v=${VERSION}`, file);
  // People read it to whoever helps them, and it leads to what changed in the version they are using.
  const [, shown] = read("index.html").match(/<a href="https:\/\/github\.com\/[\w-]+\/[\w-]+\/blob\/main\/CHANGELOG\.md"[^>]*>Version ([^<]+)<\/a>/);
  assert.equal(shown, VERSION);
  assert.equal(read("CHANGELOG.md").match(/^## (\S+)/m)[1], VERSION, "the newest version comes first in the changelog");
});

test("links from the page to files in this repository lead somewhere", () => {
  const files = [...read("index.html").matchAll(/https:\/\/github\.com\/[\w-]+\/[\w-]+\/blob\/main\/([^"#]+)/g)].map((m) => m[1]);
  assert.ok(files.length > 0);
  for (const f of files) assert.ok(existsSync(join(__dirname, "..", f)), f);
});

test("the offline copy includes every file the page uses", () => {
  const sw = read("sw.js");
  const listed = [...sw.slice(sw.indexOf("const FILES"), sw.indexOf("const TYPES")).matchAll(/"([\w./-]+)": "[0-9a-f]{64}"/g)].map((m) => m[1]);
  assert.ok(listed.length > 30);
  for (const f of listed) assert.ok(existsSync(join(__dirname, "..", f)), `${f} exists`);
  const used = [...read("index.html").matchAll(/(?:src|href)="([\w./-]+\.(?:js|css|png|webmanifest))/g)].map((m) => m[1]);
  for (const f of used) assert.ok(listed.includes(f), `${f} is saved for offline use`);
});

test("no script uses a regular expression that older iPhones can't load", () => {
  // Before iOS 16.4 a lookbehind is a syntax error, which would stop the whole file.
  for (const [, file] of read("index.html").matchAll(/src="([\w-]+\.js)/g)) assert.doesNotMatch(read(file), /\(\?<[=!]/, file);
});

const config = {};
require("node:vm").runInNewContext(read("team-config.js"), { self: config });
const { projectId, apiKey, home } = config.PantryTeamConfig;
const csp = read("index.html").match(/content="(default-src [^"]*)"/)[1];
const { hosting } = JSON.parse(read("firebase.json"));
const sent = Object.fromEntries(hosting.headers.find((r) => r.source === "**").headers.map((h) => [h.key, h.value]));

test("the page can only talk to the addresses it needs", () => {
  const { ACCOUNTS, TOKENS, LEAKS } = require("../auth.js");
  const { HOST } = require("../cloud.js");
  const allowed = csp.match(/connect-src ([^;]*);/)[1].split(" ");
  assert.deepEqual(allowed, ["'self'", "https://api.anthropic.com/v1/messages", "https://api.anthropic.com/v1/models/", `${HOST}/v1/projects/${projectId}/`, `${ACCOUNTS}/v1/`, `${ACCOUNTS}/v2/accounts/`, `${TOKENS}/v1/token`, LEAKS]);
  assert.ok(projectId && apiKey);
});

test("the page's rules shut everything off first, and allow nothing written into the page", () => {
  const rules = Object.fromEntries(csp.split(";").map((r) => r.trim().split(/\s+(.*)/s).slice(0, 2)));
  assert.equal(rules["default-src"], "'none'");
  assert.equal(rules["script-src"], "'self'");
  assert.equal(rules["style-src"], "'self'");
  for (const r of ["base-uri", "form-action"]) assert.equal(rules[r], "'none'");
  assert.equal(rules["require-trusted-types-for"], "'script'");
  assert.equal(rules["trusted-types"], "pantry-files", "one policy, and no way to add another");
  assert.doesNotMatch(csp, /unsafe|data:|blob:|\*|http:/);
  // Nothing in the page would need them either.
  assert.doesNotMatch(read("index.html"), /<script(?![^>]*src=)|\son\w+=|\sstyle=|javascript:/i);
});

test("the real site sends the same rules as a header, with the ones only a header can carry", () => {
  assert.equal(sent["Content-Security-Policy"], `${csp}; frame-ancestors 'none'`);
  assert.equal(sent["X-Frame-Options"], "DENY");
  assert.equal(sent["X-Content-Type-Options"], "nosniff");
  assert.equal(sent["Referrer-Policy"], "no-referrer");
  assert.equal(sent["Cross-Origin-Opener-Policy"], "same-origin");
  assert.match(sent["Permissions-Policy"], /camera=\(self\).*microphone=\(\)/);
  assert.match(sent["Permissions-Policy"], /geolocation=\(\)/);
});

test("only the site's own files are published, and all of them exist", async () => {
  const { FILES } = await import("../scripts/site.mjs");
  for (const f of FILES) assert.ok(existsSync(join(__dirname, "..", f)), f);
  for (const f of FILES) assert.doesNotMatch(f, /test|emulator|scripts|package|\.md$|\.rules$|firebase|\.git|env/i);
});

test("half an update can't be published: every file has to be the one whose fingerprint is in sw.js", async (t) => {
  const { FILES } = await import("../scripts/site.mjs");
  const dir = mkdtempSync(join(tmpdir(), "pantry-build-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const f of [...FILES, "package.json", "firebase.json", "scripts/site.mjs", "scripts/seal.mjs", "scripts/build-site.mjs"]) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    copyFileSync(join(__dirname, "..", f), join(dir, f));
  }
  const build = () => spawnSync(process.execPath, [join(dir, "scripts/build-site.mjs")], { encoding: "utf8" });
  const good = build();
  assert.equal(good.status, 0, good.stderr);
  for (const f of FILES) assert.ok(existsSync(join(dir, "dist", f)), f);
  appendFileSync(join(dir, "app.js"), "// one more line\n");
  const bad = build();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /npm run seal/);
  assert.ok(!existsSync(join(dir, "dist")), "and nothing is left lying around to publish");
});

test("the site's address is the same everywhere it is written", () => {
  assert.equal(home, `https://${hosting.site}.web.app/`);
  for (const f of ["index.html", ".well-known/security.txt", "README.md"]) {
    const found = [...read(f).matchAll(/https:\/\/([\w-]+)\.web\.app/g)].map((m) => m[1]);
    assert.ok(found.length, f);
    for (const name of found) assert.equal(name, hosting.site, f);
  }
});

test("the contact for security reports hasn't expired", () => {
  const until = new Date(read(".well-known/security.txt").match(/^Expires: (.*)$/m)[1]);
  assert.ok(until - Date.now() > 30 * 86400000, "renew it in .well-known/security.txt");
});

test("nothing in GitHub's automatic checks can change underneath, or change the repository", () => {
  const { readdirSync } = require("node:fs");
  const files = readdirSync(join(__dirname, "../.github/workflows"));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const text = read(`.github/workflows/${f}`);
    for (const [, action] of text.matchAll(/uses: (\S+)/g)) assert.match(action, /@[0-9a-f]{40}$/, `${f}: ${action} is pinned to one exact version`);
    assert.match(text, /^permissions:\n {2}contents: read$/m, f);
    assert.doesNotMatch(text, /secrets\.|pull_request_target|contents: write|\$\{\{ *github\.(event|head_ref)/, f);
    assert.equal(text.match(/actions\/checkout@/g).length, text.match(/persist-credentials: false/g).length, f);
  }
});

/** The file, the package it was made from, and the fingerprint of the file. */
const BUNDLED = [
  ["vendor/anthropic-sdk.min.js", "@anthropic-ai/sdk", "1.25.0", "e419944d1b57065cded54bd16b26c533e1f870e2c11bfe3d308f15c7b3002d66"],
  ["vendor/zxing.min.js", "@zxing/library", "0.21.3", "d7cc8f69dd70bdcf3ac00c9ae572bf2acb9f4132ba379c72df842e4db918652d"],
];
test("the code from other people is exactly what was checked in", () => {
  // Anyone can rebuild these files from the versions named in DECISIONS.md and compare.
  const { createHash } = require("node:crypto");
  for (const [file, , , sum] of BUNDLED) {
    const body = readFileSync(join(__dirname, "..", file));
    assert.equal(createHash("sha256").update(body).digest("hex"), sum, file);
    assert.doesNotMatch(body.toString("utf8"), /\beval\(|new Function\(/, `${file} runs under the page's security policy`);
  }
});

test("a weakness that becomes known in a bundled library is noticed, though npm can't see inside the files", () => {
  // The list has to name the versions that are really in the files, or the wrong ones are looked up.
  assert.deepEqual(JSON.parse(read("vendor/package.json")).dependencies, Object.fromEntries(BUNDLED.map(([, name, version]) => [name, version])));
  const locked = JSON.parse(read("vendor/package-lock.json")).packages;
  for (const [, name, version] of BUNDLED) assert.equal(locked[`node_modules/${name}`].version, version, name);
  // Looked up on every change, and every day in between.
  for (const f of ["test.yml", "live.yml"]) assert.match(read(`.github/workflows/${f}`), /^ +- run: npm audit --prefix vendor$/m, f);
});
