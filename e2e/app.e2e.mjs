// End-to-end tests: drive the real page in headless Chromium.
// Run with: npm run test:e2e   (needs `npx playwright install chromium` once)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startServer } from "../scripts/serve.mjs";

let server;
let browser;
let base;

before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function freshPage(opts = {}) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 900 }, ...opts });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push("console: " + m.text());
  });
  page.on("dialog", (d) => {
    problems.push("unexpected dialog: " + d.message());
    d.dismiss();
  });
  await page.goto(base);
  return { page, context, problems };
}

async function addItem(page, fields) {
  await page.click("[data-tab=inventory]");
  for (const [name, value] of Object.entries(fields)) {
    const loc = page.locator(`#item-form [name=${name}]`);
    if ((await loc.evaluate((n) => n.tagName)) === "SELECT") await loc.selectOption(value);
    else await loc.fill(String(value));
  }
  await page.click("#save-btn");
}

test("empty app shows getting started and no errors", async () => {
  const { page, context, problems } = await freshPage();
  assert.equal(await page.isVisible("#getting-started"), true);
  assert.equal(await page.textContent("#summary-cards .card .num"), "0");
  assert.deepEqual(problems, []);
  await context.close();
});

test("full workflow: add, receive, hand out, discard, report, undo", async () => {
  const { page, context, problems } = await freshPage();

  await addItem(page, { name: "Rice", quantity: 10, par: 20, unit: "bags", lbsPerUnit: 2, category: "Grains & pasta" });
  assert.match(await page.textContent("#form-status"), /Added Rice/);
  await addItem(page, { name: "Tuna", quantity: 0, par: 10, unit: "cans", category: "Canned protein" });

  // Receive a donation
  await page.click("[data-tab=stock]");
  await page.selectOption("#move-item", { label: "Tuna (0 cans)" });
  await page.fill("#move-form [name=quantity]", "12");
  await page.selectOption("#move-source", "Food drive");
  await page.click("#move-form button[type=submit]");
  assert.match(await page.textContent("#move-status"), /received 12 cans of Tuna/);

  // Hand out to a household
  await page.click("[data-tab=handout]");
  const rows = await page.locator("#visit-body tr strong").allTextContents();
  assert.deepEqual(rows.sort(), ["Rice", "Tuna"]);
  await page.locator("#visit-body input[data-item]").nth(0).fill("2");
  await page.locator("#visit-body input[data-item]").nth(1).fill("3");
  await page.fill("#visit-form [name=householdSize]", "4");
  await page.click("#visit-form button[type=submit]");
  assert.match(await page.textContent("#visit-status"), /Visit recorded: 2 items/);

  // Over-drawing is refused and nothing changes
  await page.locator("#visit-body input[data-item]").nth(0).fill("999");
  await page.click("#visit-form button[type=submit]");
  assert.match(await page.textContent("#visit-status"), /Not saved: .*only/);

  // Discard
  await page.click("[data-tab=stock]");
  await page.check("#move-form input[value=discard]");
  await page.selectOption("#move-item", { label: "Rice (8 bags)" });
  await page.fill("#move-form [name=quantity]", "1");
  await page.selectOption("#move-reason", "Spoiled or damaged");
  await page.click("#move-form button[type=submit]");
  assert.match(await page.textContent("#move-status"), /discarded 1 bags of Rice/);

  // Report
  await page.click("[data-tab=reports]");
  const cards = await page.locator("#report-cards .card").allTextContents();
  assert.ok(cards.some((c) => /^1Household visits/.test(c)), cards.join("|"));
  assert.ok(cards.some((c) => /^4People/.test(c)), cards.join("|"));
  assert.ok(cards.some((c) => /^5Items handed out · 4 lbs/.test(c)), cards.join("|"));
  assert.ok(cards.some((c) => /^1Items thrown out · 2 lbs/.test(c)), cards.join("|"));
  assert.equal(await page.locator("#weekly-chart svg .bar").count() >= 1, true);
  assert.match(await page.textContent("#by-source"), /Food drive/);

  // Export history CSV
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#export-history")]);
  const path = await dl.path();
  const { readFile } = await import("node:fs/promises");
  const csv = await readFile(path, "utf8");
  assert.match(csv, /Handed out,Rice/);
  assert.match(csv, /Received,Tuna/);

  // Undo the visit (two clicks) puts stock back
  await page.click("[data-tab=stock]");
  const undo = page.locator("#history-body button", { hasText: "Undo visit" }).first();
  await undo.click();
  await page.locator("#history-body button", { hasText: "Confirm undo" }).first().click();
  await page.click("[data-tab=inventory]");
  assert.match(await page.textContent("#inventory-body"), /12 cans/);
  assert.match(await page.textContent("#inventory-body"), /9 bags/);

  // Data survives a reload
  await page.reload();
  await page.click("[data-tab=inventory]");
  assert.equal(await page.locator("#inventory-body tr").count(), 2);
  assert.deepEqual(problems, []);
  await context.close();
});

test("untrusted text renders as text, not HTML", async () => {
  const { page, context, problems } = await freshPage();
  let alerted = false;
  page.on("dialog", () => (alerted = true));
  await addItem(page, { name: '<img src=x onerror="alert(1)">', quantity: 1 });
  assert.match(await page.textContent("#inventory-body"), /<img src=x/);
  assert.equal(await page.locator("#inventory-body img").count(), 0);
  assert.equal(alerted, false);
  assert.deepEqual(problems, []);
  await context.close();
});

test("CSP blocks network requests from the page", async () => {
  const { page, context } = await freshPage();
  const result = await page.evaluate(async () => {
    let violation = "";
    document.addEventListener("securitypolicyviolation", (e) => (violation = e.violatedDirective));
    let failed = false;
    try {
      await fetch("https://example.com/");
    } catch {
      failed = true;
    }
    await new Promise((r) => setTimeout(r, 50));
    return { failed, violation };
  });
  assert.equal(result.failed, true);
  assert.equal(result.violation, "connect-src", "blocked by the Content Security Policy, not by the network");
  await context.close();
});

test("backup export and restore round-trips, and restore needs confirmation", async () => {
  const { page, context, problems } = await freshPage();
  await page.click("[data-tab=settings]");
  await page.click("#load-sample");
  await page.click("[data-tab=settings]");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#export-backup")]);
  const backupPath = await dl.path();
  assert.match(await page.textContent("#last-backup"), /Last backup exported/);

  await page.click("#clear-all");
  await page.click("#clear-all");
  await page.click("[data-tab=dashboard]");
  assert.equal(await page.textContent("#summary-cards .card .num"), "0");

  await page.click("[data-tab=settings]");
  await page.setInputFiles("#import-backup", backupPath);
  await page.waitForSelector("#confirm-restore");
  await page.click("[data-tab=dashboard]");
  assert.equal(await page.textContent("#summary-cards .card .num"), "0", "nothing restored before confirming");
  await page.click("[data-tab=settings]");
  await page.click("#confirm-restore");
  assert.match(await page.textContent("#backup-status"), /Restored 15 items/);

  // A foreign file is rejected
  const dir = await mkdtemp(join(tmpdir(), "pantry-"));
  const bad = join(dir, "bad.json");
  await writeFile(bad, JSON.stringify({ hello: "world" }));
  await page.setInputFiles("#import-backup", bad);
  await page.waitForFunction(() => /isn't a backup/.test(document.querySelector("#backup-status").textContent));
  assert.deepEqual(problems, []);
  await context.close();
});

test("CSV import reports bad rows", async () => {
  const { page, context, problems } = await freshPage();
  const dir = await mkdtemp(join(tmpdir(), "pantry-"));
  const file = join(dir, "items.csv");
  await writeFile(file, "name,quantity,expires\nBeans,4,2030-01-01\n,3,\nCorn,lots,\n");
  await page.click("[data-tab=settings]");
  await page.setInputFiles("#import-csv", file);
  await page.waitForSelector("#confirm-import");
  assert.match(await page.textContent("#import-report"), /Ready to import 1 item/);
  assert.match(await page.textContent("#import-report"), /Skipped 2 rows/);
  await page.click("#confirm-import");
  assert.match(await page.textContent("#import-report"), /Imported 1 item\./);
  // The starting quantity is in the history as a count correction.
  await page.click("[data-tab=stock]");
  assert.match(await page.textContent("#history-body"), /Spreadsheet import/);

  // A file with no valid rows never empties the inventory, even in Replace mode.
  const empty = join(dir, "empty.csv");
  await writeFile(empty, "foo,bar\n1,2\n");
  await page.click("[data-tab=settings]");
  await page.selectOption("#import-mode", "replace");
  await page.setInputFiles("#import-csv", empty);
  await page.waitForFunction(() => /Nothing was imported/.test(document.querySelector("#import-report").textContent));
  assert.equal(await page.locator("#confirm-import").count(), 0);
  await page.click("[data-tab=inventory]");
  assert.equal(await page.locator("#inventory-body tr").count(), 1);
  assert.deepEqual(problems, []);
  await context.close();
});

test("v1 data from the first release is migrated", async () => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("pantry.items.v1", JSON.stringify([{ id: "old1", name: "Old soup", quantity: 7, category: "Soups & meals" }]));
      localStorage.setItem("pantry.settings.v1", JSON.stringify({ pantryName: "Legacy Pantry" }));
    }
  });
  const page = await context.newPage();
  await page.goto(base);
  assert.match(await page.textContent("#pantry-title"), /Legacy Pantry/);
  assert.match(await page.textContent("#banner"), /upgraded/);
  await page.click("[data-tab=inventory]");
  assert.match(await page.textContent("#inventory-body"), /Old soup/);
  const keys = await page.evaluate(() => Object.keys(localStorage).sort());
  assert.deepEqual(keys, ["pantry.data.v2"]);
  await context.close();
});

test("donation draft and phone layout work with sample data", async () => {
  const { page, context, problems } = await freshPage({ viewport: { width: 390, height: 844 } });
  await page.click("[data-tab=settings]");
  await page.click("#load-sample");
  await page.click("[data-tab=donations]");
  const draft = await page.inputValue("#draft");
  assert.match(draft, /Subject: Donation request from Sample Community Pantry/);
  assert.match(draft, /\(urgent\)/);
  for (const tab of ["dashboard", "handout", "stock", "inventory", "reports", "donations", "settings"]) {
    await page.click(`[data-tab=${tab}]`);
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll(".panel:not([hidden]) .box, .panel:not([hidden]) .tablewrap, .panel:not([hidden]) table")].filter((b) => b.scrollWidth > b.clientWidth + 1).length
    );
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `no page-level horizontal scrolling on a phone (${tab})`);
    assert.equal(wide, 0, `no clipped boxes on a phone (${tab})`);
  }
  assert.deepEqual(problems, []);
  await context.close();
});

test("editing an item doesn't undo stock moved since the form was opened", async () => {
  const { page, context, problems } = await freshPage();
  await addItem(page, { name: "Beans", quantity: 10, par: 5 });
  await page.click("#inventory-body button:has-text('Edit')");
  // Meanwhile a household takes 3.
  await page.click("[data-tab=handout]");
  await page.locator("#visit-body input[data-item]").first().fill("3");
  await page.click("#visit-form button[type=submit]");
  // Back to the open edit: rename only.
  await page.click("[data-tab=inventory]");
  await page.fill("#item-form [name=name]", "Black beans");
  await page.click("#save-btn");
  assert.match(await page.textContent("#inventory-body"), /Black beans/);
  assert.match(await page.textContent("#inventory-body"), /7 units/);
  assert.deepEqual(problems, []);
  await context.close();
});

test("a change saved in another tab is not overwritten", async () => {
  const { page, context, problems } = await freshPage();
  await addItem(page, { name: "Rice", quantity: 5 });
  const other = await context.newPage();
  await other.goto(base + "#inventory");
  await other.click("#inventory-body button:has-text('Remove')");
  await other.click("#inventory-body button:has-text('Confirm')");
  // First tab tries to add an item using its stale copy.
  await page.evaluate(() => window.dispatchEvent(new Event("noop")));
  await addItem(page, { name: "Pasta", quantity: 2 });
  const names = await page.locator("#inventory-body tr strong").allTextContents();
  assert.ok(!names.includes("Rice"), "the other tab's removal survives: " + names.join(","));
  assert.deepEqual(problems, []);
  await context.close();
});

test("keyboard users can reach the file pickers", async () => {
  const { page, context } = await freshPage();
  await page.click("[data-tab=settings]");
  await page.focus("#import-backup");
  assert.equal(await page.evaluate(() => document.activeElement.id), "import-backup");
  await context.close();
});
