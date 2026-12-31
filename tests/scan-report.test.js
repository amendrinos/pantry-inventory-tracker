// GitHub's code scanner lists what it finds on a page that only the owner can open. The report that is
// tested here says in the open how much it found, and fails if any of it is in the site itself.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

/** What the report says when the scanner left these files. A list stands for a normal file, with one finding in each of the places it names. */
function report(files, why = "push") {
  const dir = mkdtempSync(join(tmpdir(), "scan-"));
  try {
    for (const [name, found] of Object.entries(files)) {
      const results = Array.isArray(found) && found.map((uri) => ({ ruleId: "js/xss", message: { text: "how to use it" }, locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 3 } } }] }));
      writeFileSync(join(dir, name), results ? JSON.stringify({ version: "2.1.0", runs: [{ results }] }) : found);
    }
    return spawnSync("node", ["scripts/scan-report.mjs", dir], { cwd: join(__dirname, ".."), encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: why } });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("the scan's report says how much was found, and fails if any of it is in the site itself", () => {
  const none = report({ "javascript.sarif": [] });
  assert.match(none.stdout, /^In the site itself: 0\. In its tests and tools: 0\.$/m);
  assert.equal(none.status, 0);

  const tool = report({ "javascript.sarif": ["emulator/mutate-rules.mjs"] });
  assert.match(tool.stdout, /^In the site itself: 0\. In its tests and tools: 1\.$/m);
  assert.equal(tool.status, 0);

  const site = report({ "javascript.sarif": ["team.js", "tests/auth.test.js"], "html.sarif": ["index.html"] });
  assert.match(site.stdout, /^In the site itself: 2\. In its tests and tools: 1\.$/m);
  assert.equal(site.status, 1);
  // Everyone can read this report. A weakness that isn't fixed yet is only for the owner's eyes.
  assert.doesNotMatch(site.stdout + site.stderr, /team\.js|index\.html|js\/xss|how to use it/);
});

test("the report on a pull request doesn't pass for one on the whole site", () => {
  // There, GitHub's scanner only lists what is about the lines that change.
  const none = report({ "javascript.sarif": [] }, "pull_request");
  assert.match(none.stdout, /^In what this pull request changes: 0 in the site itself, 0 in its tests and tools\.$/m);
  assert.doesNotMatch(none.stdout, /^In the site itself/m);
  assert.equal(none.status, 0);
  assert.equal(report({ "javascript.sarif": ["team.js"] }, "pull_request").status, 1);
});

test("a scan that left no report, or half of one, doesn't pass as clean", () => {
  for (const files of [{}, { "notes.txt": "nothing" }, { "javascript.sarif": "{" }, { "javascript.sarif": '{"runs":[]}' }, { "javascript.sarif": '{"runs":[{}]}' }]) {
    const r = report(files);
    assert.match(r.stderr, /^The scanner left no complete report\.$/m, JSON.stringify(files));
    assert.equal(r.status, 1);
  }
});
