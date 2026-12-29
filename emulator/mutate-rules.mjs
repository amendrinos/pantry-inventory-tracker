// Does a test notice if one condition goes missing from the access rules?
//
// Takes every condition in firestore.rules in turn, replaces it with `true`, and
// runs the access tests against the weakened rules. A condition whose absence no
// test notices is either untested or not needed, so each one is printed.
//
// Some things are checked in two places on purpose, so that one mistake isn't
// enough. Those only show when both are gone. So each condition that wasn't noticed
// is removed again together with each other one that says the same, and passes if a
// test then fails that the other one's absence alone doesn't fail.
//
//   npm run test:mutations            all of them, a few at a time
//   npm run test:mutations -- 40 60   only those starting on lines 40 to 60
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { cpus } from "node:os";

const host = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
// It hands out weakened rules, so it may only ever talk to an emulator on this computer.
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) throw new Error(`${host} isn't on this computer`);
const STORE = `http://${host}`;
const text = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
// Comments and quoted text can hold anything, so blank them out for finding conditions. Positions stay the same.
const plain = text.replace(/\/\/.*|'[^']*'/g, (m) => (m.startsWith("'") ? "'" + "_".repeat(m.length - 2) + "'" : " ".repeat(m.length)));

/** Where `op` stands in plain[from, to) outside any brackets. */
function outside(op, from, to) {
  const found = [];
  let depth = 0;
  for (let i = from; i < to; i++) {
    if ("([{".includes(plain[i])) depth += 1;
    else if (")]}".includes(plain[i])) depth -= 1;
    else if (!depth && plain.startsWith(op, i)) {
      found.push(i);
      i += op.length - 1;
    }
  }
  return found;
}
const conditions = new Map();
function look(from, to) {
  while (/\s/.test(plain[from])) from += 1;
  while (/\s/.test(plain[to - 1])) to -= 1;
  // Brackets around the whole thing
  if (plain[from] === "(") {
    let depth = 0;
    let i = from;
    do depth += plain[i] === "(" ? 1 : plain[i] === ")" ? -1 : 0;
    while (depth && ++i < to);
    if (i === to - 1) {
      conditions.set(`${from}`, [from, to]);
      return look(from + 1, to - 1);
    }
  }
  const [ask] = outside(" ? ", from, to);
  if (ask) {
    const [other] = outside(" : ", ask, to);
    look(from, ask);
    look(ask + 3, other);
    return look(other + 3, to);
  }
  for (const op of ["||", "&&"]) {
    const at = outside(op, from, to);
    if (!at.length) continue;
    const edges = [from, ...at.flatMap((i) => [i, i + 2]), to];
    for (let i = 0; i < edges.length; i += 2) look(edges[i], edges[i + 1]);
    return undefined;
  }
  conditions.set(`${from}`, [from, to]);
  return undefined;
}
for (const m of plain.matchAll(/(?:: if|\breturn)\s([^;]*);/g)) {
  const from = m.index + m[0].length - 1 - m[1].length;
  // These give back a path or a value, not a yes or no.
  if (/^\s*(\/databases|get\(|resource\.data|request\.resource\.data)/.test(m[1])) continue;
  look(from, from + m[1].length);
}
const lineOf = (i) => text.slice(0, i).split("\n").length;
const [first, last] = process.argv.slice(2).map(Number);
const every = [...conditions.values()].map(([from, to]) => ({ from, to, line: lineOf(from), what: text.slice(from, to).replace(/\s+/g, " ") }));
const todo = every.filter((c) => !first || (c.line >= first && c.line <= last));

async function load(project, content) {
  const r = await fetch(`${STORE}/emulator/v1/projects/${project}:securityRules`, { method: "PUT", body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content }] } }) });
  if (!r.ok) throw new Error(await r.text());
}
const TESTS = ["emulator/rules-exact.test.mjs", "emulator/rules.test.mjs"];
/** Run one file of access tests on one copy of the project. Resolves to the names of the tests that failed. */
const run = (project, file) =>
  new Promise((done) => {
    const p = spawn(process.execPath, ["--test", "--test-reporter=tap", file], { env: { ...process.env, PANTRY_PROJECT: project } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => done([...out.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1])));
  });
/** The second file only runs when the first one noticed nothing, unless every failure is wanted. */
const failures = async (project, all) => {
  const failed = [];
  for (const file of TESTS) if (all || !failed.length) failed.push(...(await run(project, file)));
  return failed;
};
/** The rules with some conditions replaced by `true`. */
const without = (...gone) => gone.sort((a, b) => b.from - a.from).reduce((rules, c) => rules.slice(0, c.from) + "true" + rules.slice(c.to), text);

const missed = [];
let twice = 0;
/** The other place that checks the same thing as `c`, if a test shows that both matter. */
async function partner(project, c) {
  for (const other of every.filter((o) => o.what === c.what && o !== c)) {
    await load(project, without(other));
    const alone = await failures(project, true);
    await load(project, without(other, c));
    if ((await failures(project, true)).some((name) => !alone.includes(name))) return other;
  }
  return null;
}
let next = 0;
async function worker(n) {
  const project = `demo-mutant-${n}`;
  await load(project, text);
  const broken = await failures(project);
  if (broken.length) throw new Error(`the tests fail before anything is changed: ${broken.join("; ")}`);
  while (next < todo.length) {
    const c = todo[next++];
    const name = `line ${c.line}: ${c.what.slice(0, 110)}`;
    await load(project, without(c));
    const failed = await failures(project);
    const other = failed.length ? null : await partner(project, c);
    if (other) twice += 1;
    else if (!failed.length) missed.push(c);
    console.log(failed.length ? `ok ${name}  [${failed.length}]` : other ? `twice ${name}  [also on line ${other.line}]` : `MISSED ${name}`);
  }
}
const started = Date.now();
await Promise.all(Array.from({ length: Math.max(1, Math.min(6, cpus().length - 1)) }, (_, i) => worker(i)));
const noticed = todo.length - missed.length - twice;
console.log(`\n${todo.length} conditions removed one at a time: ${noticed} noticed by a test, ${twice} checked in a second place too, ${missed.length} not noticed. ${Math.round((Date.now() - started) / 1000)} s`);
process.exitCode = missed.length ? 1 : 0;
