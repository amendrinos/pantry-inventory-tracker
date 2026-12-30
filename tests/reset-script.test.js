// The script for someone who lost their authenticator app, run for real against a pretend Google.
// emulator/reset.test.mjs runs it against Google's own emulator as well.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "..");
const { PantryTeamConfig: config } = (require("../team-config.js"), globalThis);
const NEEDED = ["scripts/reset-two-step.sh", "scripts/google.sh", "team-config.js"];
const ANA = { localId: "ana1", email: "ana@example.org", lastLoginAt: String(Date.UTC(2026, 11, 29, 18)), mfaInfo: [{ mfaEnrollmentId: "f1", enrolledAt: "2026-11-02T15:04:05Z", totpInfo: {} }] };
const BEN = { localId: "ben1", email: "ben@example.org" };

const COMMON = `#!${process.execPath}
const fs = require("fs");
const g = JSON.parse(fs.readFileSync(process.env.PRETEND));
const args = process.argv.slice(2);
const save = () => fs.writeFileSync(process.env.PRETEND, JSON.stringify(g));
const no = (why) => { save(); console.error(why); process.exit(1); };
`;
const FAKES = {
  gcloud: `
if (args.join(" ") === "auth print-access-token") console.log(g.token);
else if (args.join(" ").startsWith("config get-value account")) console.log("sam@example.org");
else no("unknown: " + args.join(" "));`,
  curl: `
const url = args.find((a) => a.startsWith("https://"));
if (fs.readFileSync(0, "utf8").trim() !== "Authorization: Bearer " + g.token) no("not signed in");
if (args.join(" ").includes(g.token)) no("the token is showing");
const refuse = (message) => { save(); console.log(JSON.stringify({ error: { message } })); process.exit(22); };
const at = "https://identitytoolkit.googleapis.com/v1/projects/${config.projectId}/accounts:";
if (!url.startsWith(at) || !args.includes("POST")) refuse("not found");
const what = url.slice(at.length);
const body = JSON.parse(args[args.indexOf("--data") + 1]);
g.asked.push([what, body]);
if (g.refuse === what) refuse("PERMISSION_DENIED");
if (what === "lookup") {
  const users = g.users.filter((u) => body.email.includes(u.email));
  console.log(JSON.stringify({ kind: "x", ...(users.length ? { users } : {}) }));
} else if (what === "update") {
  const u = g.users.find((x) => x.localId === body.localId);
  if (body.mfa && !g.deaf) delete u.mfaInfo;
  if (body.validSince) u.validSince = String(body.validSince);
  console.log(JSON.stringify({ localId: u.localId, email: u.email }));
} else refuse("not found");
save();`,
};

/** Run the script with these lines typed. */
function run(typed, more = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pantry-reset-"));
  try {
    for (const f of NEEDED) {
      mkdirSync(dirname(join(dir, "copy", f)), { recursive: true });
      copyFileSync(join(ROOT, f), join(dir, "copy", f));
    }
    for (const [name, body] of Object.entries(FAKES)) writeFileSync(join(dir, name), COMMON + body, { mode: 0o755 });
    const state = join(dir, "state.json");
    writeFileSync(state, JSON.stringify({ token: "ya29.secret", users: [ANA, BEN], asked: [], refuse: "", deaf: false, ...more }));
    const r = spawnSync("bash", [join(dir, "copy/scripts/reset-two-step.sh")], { encoding: "utf8", timeout: 30000, input: typed.map((l) => l + "\n").join(""), env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PRETEND: state } });
    const google = JSON.parse(readFileSync(state, "utf8"));
    return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr, google, changes: google.asked.filter(([what]) => what === "update").map(([, body]) => body) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("typing the email twice turns two-step sign-in off for that account, and ends its sign-ins everywhere", () => {
  const before = Math.floor(Date.now() / 1000);
  const r = run([" Ana@Example.org ", "ana@example.org"]);
  assert.equal(r.status, 0, r.all);
  assert.equal(r.changes.length, 1);
  const { validSince, ...rest } = r.changes[0];
  assert.deepEqual(rest, { localId: "ana1", mfa: {} }, "nothing else about the account changes");
  assert.ok(validSince >= before && validSince <= Date.now() / 1000 + 1, String(validSince));
  assert.deepEqual(r.google.users.map((u) => !!u.mfaInfo), [false, false]);
  assert.match(r.out, /November 2, 2026/, "how long they've had it");
  assert.match(r.out, /✓ Two-step sign-in is off for ana@example\.org/);
  assert.match(r.out, /sign in with their password/);
});

test("before anything changes, it says to make sure who is asking", () => {
  const r = run(["ana@example.org", ""]);
  assert.match(r.out, /knows their password[\s\S]*Call them[\s\S]*type the email address again/i);
  assert.match(r.out, /Nothing was changed/);
  assert.equal(r.status, 0);
  assert.deepEqual(r.changes, []);
});

test("a different address the second time changes nothing", () => {
  const r = run(["ana@example.org", "ben@example.org"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /isn't the same address\. Nothing was changed/);
  assert.deepEqual(r.changes, []);
});

test("closing the window halfway changes nothing", () => {
  for (const typed of [[], ["ana@example.org"]]) assert.deepEqual(run(typed).changes, []);
});

test("an account that doesn't exist, or doesn't use two-step sign-in, is left alone", () => {
  const nobody = run(["cy@example.org", "cy@example.org"]);
  assert.match(nobody.err, /Nobody has an account with cy@example\.org/);
  const without = run(["ben@example.org", "ben@example.org"]);
  assert.match(without.err, /ben@example\.org doesn't use two-step sign-in/);
  const typo = run(["ana"]);
  assert.match(typo.err, /isn't an email address/);
  assert.deepEqual(typo.google.asked, []);
  for (const r of [nobody, without, typo]) assert.deepEqual([r.status, r.changes], [1, []]);
});

test("strange characters stay inside the email address", () => {
  const odd = `a"],"localId":["ben1$(touch /tmp/oops)\`id\`'@example.org`;
  const r = run([odd]);
  assert.deepEqual(r.google.asked, [["lookup", { email: [odd.toLowerCase().replaceAll(" ", "")] }]]);
});

test("Google refuses: it says why, and doesn't claim that it worked", () => {
  const read = run(["ana@example.org", "ana@example.org"], { refuse: "lookup" });
  assert.match(read.err, /Google said: PERMISSION_DENIED[\s\S]*couldn't look up/);
  const write = run(["ana@example.org", "ana@example.org"], { refuse: "update" });
  assert.match(write.err, /Google said: PERMISSION_DENIED[\s\S]*Nothing was changed/);
  const deaf = run(["ana@example.org", "ana@example.org"], { deaf: true });
  assert.match(deaf.err, /still on/);
  for (const r of [read, write, deaf]) {
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.all, /✓/);
  }
});

test("the owner's sign-in never shows up on the screen", () => {
  assert.doesNotMatch(run(["ana@example.org", "ana@example.org"]).all, /ya29/);
});
