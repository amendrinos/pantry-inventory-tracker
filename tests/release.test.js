// Guards against shipping half an update: the version is written in several files.
const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (f) => readFileSync(join(__dirname, "..", f), "utf8");
const VERSION = JSON.parse(read("package.json")).version;

test("every file agrees on the version", () => {
  assert.match(read("sw.js"), new RegExp(`const VERSION = "${VERSION}"`));
  assert.match(read("scan.js"), new RegExp(`const VERSION = "${VERSION}"`));
  const tags = [...read("index.html").matchAll(/(?:src|href)="([\w./-]+\.(?:js|css))(\?v=[^"]*)?"/g)];
  assert.ok(tags.length > 8);
  for (const [, file, v] of tags) assert.equal(v, `?v=${VERSION}`, file);
});

test("the offline copy includes every file the page uses", () => {
  const sw = read("sw.js");
  const listed = [...sw.slice(sw.indexOf("const FILES"), sw.indexOf("];")).matchAll(/"([\w./-]+\.\w+)"/g)].map((m) => m[1]);
  for (const f of listed) assert.ok(existsSync(join(__dirname, "..", f)), `${f} exists`);
  const used = [...read("index.html").matchAll(/(?:src|href)="([\w./-]+\.(?:js|css|png|webmanifest))/g)].map((m) => m[1]);
  for (const f of used) assert.ok(listed.includes(f), `${f} is saved for offline use`);
});

test("no script uses a regular expression that older iPhones can't load", () => {
  // Before iOS 16.4 a lookbehind is a syntax error, which would stop the whole file.
  for (const [, file] of read("index.html").matchAll(/src="([\w-]+\.js)/g)) assert.doesNotMatch(read(file), /\(\?<[=!]/, file);
});

test("the page can only talk to Claude, and to Google's three addresses if sharing is on", () => {
  const config = {};
  require("node:vm").runInNewContext(read("team-config.js"), { self: config });
  const { projectId, apiKey } = config.PantryTeamConfig;
  assert.equal(!projectId, !apiKey, "both filled in, or neither");
  const csp = read("index.html").match(/content="(default-src [^"]*)"/)[1];
  const allowed = csp.match(/connect-src ([^;]*);/)[1];
  const { ACCOUNTS, TOKENS } = require("../auth.js");
  const { HOST } = require("../cloud.js");
  assert.equal(allowed, ["https://api.anthropic.com", ...(projectId ? [HOST, ACCOUNTS, TOKENS] : [])].join(" "));
});
