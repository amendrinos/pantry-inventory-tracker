// The setup script, run for real against a pretend Google.
//
// Fake `gcloud`, `firebase`, `curl` and `npm` keep the state of a made-up project
// in a file and refuse whatever they are told to refuse. Nothing leaves this computer.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "..");
const VERSION = require("../package.json").version;
const { PantryTeamConfig: config } = (require("../team-config.js"), globalThis);
const SITE = "foodpantrytracker";
const CONSOLE = `https://console.firebase.google.com/project/${config.projectId}/authentication`;

/** What every fake starts with: the state, a list of calls, and a way to refuse. */
const COMMON = `#!${process.execPath}
const fs = require("fs");
const file = process.env.PRETEND;
const g = JSON.parse(fs.readFileSync(file));
const args = process.argv.slice(2);
const line = args.join(" ");
g.calls.push(require("path").basename(process.argv[1]) + " " + line);
const save = () => fs.writeFileSync(file, JSON.stringify(g));
const no = (why) => { save(); console.error(why); process.exit(1); };
const refused = g.refuse.find((r) => line.includes(r));
`;
const FAKES = {
  gcloud: `
if (refused) no("ERROR: refused");
if (line === "auth print-access-token") console.log(g.token);
else if (line.startsWith("config get-value account")) console.log("Sam@Example.org");
else if (line.startsWith("projects describe")) { if (!g.projects.includes(args[2])) no("not found"); console.log(args[2]); }
else if (line.startsWith("projects list")) console.log(g.projects.join("\\n"));
else if (line.startsWith("services enable apikeys.googleapis.com")) g.keysOn = true;
else if (line.startsWith("services api-keys lookup")) { if (!g.keysOn) no("API Keys API has not been used"); console.log("projects/1/locations/global/keys/abc"); }
else no("unknown: " + line);
save();`,
  firebase: `
if (args[0] === "--version") { console.log(g.cli); process.exit(0); }
const ours = process.argv[1].includes("/tools/firebase/");
if (!line.includes("--project " + g.project)) no("wrong project");
if (ours && g.stranger) no("Error: Failed to authenticate, have you run firebase login?");
if (refused) no("Error: refused");
if (args[0] === "deploy") {
  const what = args[args.indexOf("--only") + 1];
  if (what === "hosting") {
    if (!g.sites.includes("${SITE}")) no("Error: no site");
    if (g.slow-- > 0) no("Error: Requested entity was not found.");
    g.live = true;
  }
  g.deployed.push(what);
  g.tool = ours ? "ours" : "Google's";
} else if (args[0] === "apps:list") console.log(JSON.stringify({ status: "success", result: [{ appId: "1:1:web:1" }] }));
else if (args[0] === "apps:sdkconfig") console.log(JSON.stringify({ status: "success", result: { sdkConfig: { projectId: g.project, apiKey: g.apiKey } } }));
else if (args[0] === "hosting:sites:list") console.log(JSON.stringify({ status: "success", result: { sites: g.sites.map((s) => ({ name: "projects/1/sites/" + s, defaultUrl: "https://" + s + ".web.app" })) } }));
else if (args[0] === "hosting:sites:create") { if (g.taken) no("Error: Invalid name: \`" + args[1] + "\` is already reserved by another project"); g.sites.push(args[1]); }
else no("unknown: " + line);
save();`,
  curl: `
const url = args.find((a) => a.startsWith("https://"));
if (url.startsWith("https://${SITE}.web.app/")) {
  if (!g.live || g.cold-- > 0) { save(); process.exit(22); }
  save();
  console.log("HTTP/2 200\\r\\ncontent-security-policy: default-src 'none'; script-src 'self'\\r\\n\\r\\n<script src=\\"app.js?v=" + g.version + "\\"></script>");
  process.exit(0);
}
if (fs.readFileSync(0, "utf8").trim() !== "Authorization: Bearer " + g.token) no("not signed in");
if (line.includes(g.token)) no("the token is showing");
if (!line.includes("X-Goog-User-Project: " + g.project)) no("no project");
if (refused) { save(); console.log(JSON.stringify({ error: { message: "Not allowed: " + refused } })); process.exit(22); }
const { hostname, pathname, searchParams } = new URL(url);
const refuse = (message) => { save(); console.log(JSON.stringify({ error: { message } })); process.exit(22); };
if (hostname === "apikeys.googleapis.com") {
  if (!g.keysOn || pathname !== "/v2/projects/1/locations/global/keys/abc") refuse("not found");
  if (args.includes("PATCH")) {
    // A key that was used lately is only changed when asked for in so many words.
    if (searchParams.get("checkExistingUsage") !== "SKIP") refuse("API key has recent usage");
    if (searchParams.get("updateMask") !== "restrictions") refuse("what should change?");
    g.next = JSON.parse(args[args.indexOf("--data") + 1]).restrictions;
    console.log(JSON.stringify({ name: "operations/akmf.1", done: false }));
  } else {
    // The change shows up a moment later.
    if (g.next && g.keySlow-- <= 0) g.key = g.next;
    console.log(JSON.stringify({ name: pathname.slice(4), displayName: "Browser key", restrictions: g.key }));
  }
} else if (args.includes("PATCH")) {
  const body = JSON.parse(args[args.indexOf("--data") + 1]);
  const mask = (searchParams.get("updateMask") || "").split(".");
  if (mask[0] === "mfa" && !g.upgraded) refuse("OPERATION_NOT_ALLOWED : TOTP");
  if (pathname.endsWith("/config")) {
    let to = g.config, from = body;
    for (const p of mask.slice(0, -1)) { to = to[p] = to[p] || {}; from = from[p]; }
    to[mask.at(-1)] = from[mask.at(-1)];
  } else g.stored[decodeURIComponent(pathname)] = body;
  console.log("{}");
} else console.log(JSON.stringify(g.config));
save();`,
  // Fetches the Firebase tool that was tested with the tracker.
  npm: `
if (refused) no("npm error EINTEGRITY sha512 integrity checksum failed");
if (args[0] !== "ci" || !args.includes("--ignore-scripts")) no("only the parts named in the lockfile, and none of their scripts");
const tool = args[args.indexOf("--prefix") + 1];
if (!fs.existsSync(tool + "/package-lock.json")) no("no lockfile");
const bin = tool + "/node_modules/.bin";
fs.mkdirSync(bin, { recursive: true });
fs.copyFileSync(process.argv[1].replace(/npm$/, "firebase"), bin + "/firebase");
save();`,
};
FAKES.npx = `no("npx fetches parts whose fingerprints nobody checks");`;
/** What the script reads. It runs on a copy, so nothing lands in this folder. */
const NEEDED = ["scripts/firebase-setup.sh", "scripts/google.sh", "package.json", "firebase.json", "team-config.js", "tools/firebase/package.json", "tools/firebase/package-lock.json"];

function pretend(more) {
  const dir = mkdtempSync(join(tmpdir(), "pantry-setup-"));
  for (const f of NEEDED) {
    mkdirSync(dirname(join(dir, "copy", f)), { recursive: true });
    copyFileSync(join(ROOT, f), join(dir, "copy", f));
  }
  for (const [name, body] of Object.entries(FAKES)) writeFileSync(join(dir, name), COMMON + body, { mode: 0o755 });
  const state = join(dir, "state.json");
  const g = {
    ...{ token: "ya29.secret", project: config.projectId, projects: [config.projectId], apiKey: config.apiKey, cli: "15.40.0", version: VERSION },
    ...{ sites: [config.projectId], deployed: [], stored: {}, calls: [], refuse: [], slow: 0, cold: 0, keySlow: 0, upgraded: true, live: false },
    config: { signIn: { email: { enabled: true, passwordRequired: true } }, authorizedDomains: ["localhost", `${config.projectId}.web.app`], notification: { sendEmail: { method: "DEFAULT" } }, subtype: "FIREBASE_AUTH" },
    ...more,
  };
  writeFileSync(state, JSON.stringify(g));
  return {
    run(...args) {
      const r = spawnSync("bash", [join(dir, "copy/scripts/firebase-setup.sh"), ...args], { encoding: "utf8", timeout: 60000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PRETEND: state, PANTRY_WAIT: "0" } });
      return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr, google: JSON.parse(readFileSync(state, "utf8")) };
    },
    refuse: (...what) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), refuse: what })),
    done: () => rmSync(dir, { recursive: true }),
  };
}
const list = (out) => [...out.matchAll(/^ {2}([✓✗]) (.*)$/gm)].map((m) => m[1] + " " + m[2]);
/** What Google said about each step that is still open, under that step in the final list. */
const reasons = (out) => [...out.matchAll(/^ {2}✗ .*\n {4}(.*)$/gm)].map((m) => m[1]);
/** Google's own page, which links in emails lead to first. It uses the site's key too. */
const PAGE = `${config.projectId}.firebaseapp.com`;

test("the first run publishes the site and tightens every setting, and a second run is harmless", (t) => {
  const p = pretend({ slow: 2, cold: 3, keySlow: 2 });
  t.after(p.done);
  const first = p.run();
  assert.equal(first.status, 0, first.all);
  assert.deepEqual(first.google.deployed, ["firestore:rules,auth", "hosting"]);
  assert.deepEqual(first.google.sites, [config.projectId, SITE]);
  assert.deepEqual(first.google.config, {
    signIn: { email: { enabled: true, passwordRequired: false } },
    authorizedDomains: [`${SITE}.web.app`, PAGE],
    notification: { sendEmail: { method: "DEFAULT", callbackUri: config.home } },
    subtype: "FIREBASE_AUTH",
    emailPrivacyConfig: { enableImprovedEmailPrivacy: true },
    passwordPolicyConfig: { passwordPolicyEnforcementState: "ENFORCE", passwordPolicyVersions: [{ customStrengthOptions: { minPasswordLength: 30 } }] },
    mfa: { providerConfigs: [{ state: "ENABLED", totpProviderConfig: { adjacentIntervals: 1 } }] },
  });
  assert.deepEqual(first.google.stored, {
    [`/v1/projects/${config.projectId}/databases/(default)/documents/approved/sam@example.org`]: { fields: {} },
    [`/v1/projects/${config.projectId}/databases/(default)`]: { deleteProtectionState: "DELETE_PROTECTION_ENABLED" },
  });
  assert.deepEqual(first.google.key, {
    browserKeyRestrictions: { allowedReferrers: [`${SITE}.web.app`, `${SITE}.web.app/*`, PAGE, `${PAGE}/*`] },
    apiTargets: ["identitytoolkit", "securetoken", "firestore"].map((s) => ({ service: `${s}.googleapis.com` })),
  });
  assert.equal(list(first.out).filter((l) => l.startsWith("✓")).length, 11);
  assert.ok(list(first.out).includes("✓ Links in emails open your site"));
  assert.deepEqual(list(first.out).filter((l) => l.startsWith("✗")), []);
  assert.match(first.out, /All set\. Send Claude a picture/);

  const second = p.run();
  assert.equal(second.status, 0, second.all);
  assert.deepEqual(list(second.out), list(first.out));
  assert.equal(second.google.calls.filter((c) => c.includes("sites:create")).length, 1, "the address is only asked for once");
  assert.deepEqual(second.google.config, first.google.config);
  assert.equal(second.google.calls.filter((c) => /delete|destroy|disable|billing/i.test(c) && !c.includes("deleteProtection")).length, 0);
});

test("the sign-in token never shows up on the screen", (t) => {
  const p = pretend();
  t.after(p.done);
  const { all } = p.run();
  assert.doesNotMatch(all, /ya29/);
});

test("the address is taken: it says so, and changes nothing else", (t) => {
  const p = pretend({ taken: true });
  t.after(p.done);
  const r = p.run();
  assert.equal(r.status, 1);
  assert.match(r.err, /already reserved[\s\S]*wouldn't give out the address https:\/\/foodpantrytracker\.web\.app/);
  assert.deepEqual(r.google.deployed, ["firestore:rules,auth"]);
  assert.equal(r.google.config.authorizedDomains.length, 2);
});

test("two-step sign-in needs a free upgrade first: it says where to tap, and does the rest", (t) => {
  const p = pretend({ upgraded: false });
  t.after(p.done);
  const r = p.run();
  assert.equal(r.status, 0, r.all);
  const left = list(r.out).filter((l) => l.startsWith("✗"));
  assert.equal(left.length, 1);
  assert.match(left[0], /tap Upgrade \(it's free\), then paste the same line here again/);
  assert.ok(left[0].includes(`${CONSOLE}/settings`));
  assert.match(r.out, /Almost there/);
});

test("Google doesn't let every project send people straight to its site from an email: that's fine, and isn't put on the list to do", (t) => {
  const p = pretend();
  t.after(p.done);
  p.refuse("callbackUri");
  const r = p.run();
  assert.ok(list(r.out).includes("✓ Links in emails open a page of Google's first, and that leads to your site"));
  assert.match(r.out, /All set\. Send Claude a picture/);
  assert.doesNotMatch(r.all, /Google said/, "nothing to worry about");
});

test("anything Google refuses is listed with what to do and why, and the other steps still happen", (t) => {
  const p = pretend();
  t.after(p.done);
  p.refuse("signIn.email", "deleteProtectionState", "updateMask=restrictions");
  const r = p.run();
  assert.equal(r.status, 0, r.all);
  const left = list(r.out).filter((l) => l.startsWith("✗"));
  assert.deepEqual(left.map((l) => l.split(/[.:]/)[0]), ["✗ Resetting a forgotten password", "✗ Protecting the database from being deleted", "✗ Tying the key to this site"]);
  assert.ok(left[0].includes(`${CONSOLE}/providers`) && /Email link/.test(left[0]));
  for (const l of left.slice(1)) assert.match(l, /paste the same line here again/);
  assert.deepEqual(reasons(r.out), ["signIn.email", "deleteProtectionState", "updateMask=restrictions"].map((what) => `Google said: Not allowed: ${what}`));
  assert.equal(r.google.config.passwordPolicyConfig.passwordPolicyEnforcementState, "ENFORCE");
  assert.ok(r.google.live);
});

test("a key that Google hasn't really tied to the site is not called tied", (t) => {
  const p = pretend({ keySlow: 99 });
  t.after(p.done);
  const left = list(p.run().out).filter((l) => l.startsWith("✗"));
  assert.deepEqual(left.map((l) => l.split(/[.:]/)[0]), ["✗ Tying the key to this site"]);
});

test("nobody is approved without saying so, and the list says what to do about it", (t) => {
  const p = pretend();
  t.after(p.done);
  p.refuse("/approved/");
  const left = list(p.run().out).filter((l) => l.startsWith("✗"));
  assert.equal(left.length, 1);
  assert.match(left[0], /^✗ Approving sam@example\.org: paste the same line here again/);
});

test("a site that never comes up is not called live", (t) => {
  const p = pretend({ cold: 99 });
  t.after(p.done);
  const r = p.run();
  assert.match(list(r.out).at(-1), /^✗ Opening the site: it was published/);
  assert.match(r.out, /Almost there/);
});

test("publishing keeps failing: it gives up and says why", (t) => {
  const p = pretend({ slow: 99 });
  t.after(p.done);
  const r = p.run();
  assert.equal(r.status, 1);
  assert.match(r.err, /couldn't publish the site/);
  assert.equal(r.google.calls.filter((c) => c.includes("deploy --only hosting")).length, 4);
});

test("another project: it stops before publishing and says what to put in team-config.js", (t) => {
  const p = pretend({ project: "pantry-of-mine", projects: ["pantry-of-mine"], apiKey: "AIzaOther" });
  t.after(p.done);
  const r = p.run();
  assert.equal(r.status, 1);
  assert.match(r.err, /projectId: pantry-of-mine\napiKey: AIzaOther/);
  assert.deepEqual(r.google.deployed, ["firestore:rules,auth"]);
});

test("it publishes with the tool that was tested, and checks the fingerprint of every part", (t) => {
  const p = pretend();
  t.after(p.done);
  const r = p.run();
  assert.equal(r.google.tool, "ours");
  assert.equal(r.google.calls.filter((c) => c.startsWith("npm ")).length, 1);
});

test("if the tool that was tested can't sign in there, the one that Google installed is used", (t) => {
  const p = pretend({ stranger: true });
  t.after(p.done);
  const r = p.run();
  assert.equal(r.status, 0, r.all);
  assert.equal(r.google.tool, "Google's");
  assert.match(r.err, /Failed to authenticate/);
  assert.match(r.out, /this uses the one that Google installed here, version 15\.40\.0/);
});

test("a tool with a part that isn't the expected one is never run: Google's own is used, or none", (t) => {
  const p = pretend({ cli: "15.10.0" });
  t.after(p.done);
  p.refuse("--ignore-scripts");
  const r = p.run();
  assert.match(r.err, /EINTEGRITY/);
  assert.equal(r.status, 0, r.all);
  assert.equal(r.google.tool, "Google's");
  assert.match(r.out, /All set/);

  const old = pretend({ cli: "15.9.0" });
  t.after(old.done);
  old.refuse("--ignore-scripts");
  const none = old.run();
  assert.equal(none.status, 1);
  assert.match(none.err, /couldn't fetch the publishing tool/);
  assert.deepEqual(none.google.deployed, []);
});

test("more than one project could be meant: it asks which", (t) => {
  const p = pretend({ projects: ["pantry-a", "pantry-b"], project: "pantry-b", apiKey: "AIzaOther" });
  t.after(p.done);
  assert.match(p.run().err, /more than one project matches[\s\S]*pantry-a\npantry-b/);
  assert.match(p.run("pantry-b").err, /projectId: pantry-b/);
});
