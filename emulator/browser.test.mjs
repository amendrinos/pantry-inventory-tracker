// Several people in real browsers sharing pantries through Google's emulators,
// under the same page rules and headers as the real site.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { teamServer } from "./server.mjs";
import { codeFor, standIn } from "./stand-in.mjs";
import { PASSWORD, approve, emailed, freshEmail } from "./helpers.mjs";

const ZXing = createRequire(import.meta.url)("../vendor/zxing.min.js");
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
let google;
let server;
let browser;
let base;
before(async () => {
  google = await standIn();
  server = await teamServer(google.config);
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
  google?.close();
});

async function open(context, url = base) {
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    // A refused request (a removed person, a wrong password) is logged by the browser itself.
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push("console: " + m.text());
  });
  await page.goto(url);
  return { page, context, problems };
}
/** Someone with a browser of their own. With `sends`, it can hand things to other apps, as phones can. */
async function person({ sends, ...opts } = {}, url = base) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true, ...opts });
  context.setDefaultTimeout(15000);
  if (sends) {
    await context.addInitScript(() => {
      window.sent = [];
      navigator.share = async (x) => void window.sent.push(x);
    });
  }
  return open(context, url);
}
const done = async (...people) => {
  for (const p of people) assert.deepEqual(p.problems, []);
  await Promise.all(people.map((p) => p.context.close()));
};
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("pantry.data.v2")));
async function go(page, name) {
  await page.evaluate((h) => (location.hash = h), name);
  await page.waitForSelector(`#${name === "handout" ? "log" : name}:not([hidden])`);
}
/** Stock of an item as this device has it saved. */
const stock = async (page, name) => (await saved(page))?.items.find((i) => i.name === name)?.quantity;
async function until(what, check, ms = 25000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last === true) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`waited for: ${what} (last: ${JSON.stringify(last)})`);
}
/** Wait for something on the page, and say what was there instead if it never comes. */
const see = (page, what, check, arg, timeout = 15000) =>
  page.waitForFunction(check, arg, { timeout }).catch(async () => {
    const shown = await page.evaluate(() => ["#team-chip", "#banner:not([hidden])", "#toast", "#team-h", "#team-status", "#team-body"].map((s) => `${s}: ${document.querySelector(s)?.textContent.trim().slice(0, 200) || ""}`).join("\n"));
    assert.fail(`waited for: ${what}\n${shown}`);
  });
const chip = (page, text) => see(page, `"${text}" at the top`, (t) => document.querySelector("#team-chip span")?.textContent === t && !document.querySelector("#team-chip").hidden, text, 25000);
const title = (page, text) => see(page, text, (t) => document.querySelector("#team-h").textContent === t && !document.querySelector("#team").hidden, text);
const says = (page, where, text) => see(page, `${text} in ${where}`, ([w, t]) => new RegExp(t).test(document.querySelector(w)?.textContent || ""), [where, text.source]);
const press = async (page, target) => {
  const b = typeof target === "string" ? page.locator(target) : target;
  await b.click();
};
/** Buttons for things that can't be undone need a second press. */
const twice = async (page, target) => {
  await press(page, target);
  await press(page, target);
};

async function addItem(page, name, quantity) {
  await go(page, "inventory");
  await page.click("#add-item");
  await page.fill("#item-form [name=name]", name);
  await page.fill("#lot-rows .lot-qty", String(quantity));
  await page.click("#save-btn");
  await page.waitForSelector("#item-dialog:not([open])", { state: "attached" });
}
async function handOut(page, name, n) {
  await go(page, "handout");
  const row = page.locator("#log-rows .row", { has: page.locator(".row-text", { hasText: name }) });
  await row.locator(".stepper input").fill(String(n));
  await page.click("#log-save");
  await says(page, "#toast", /Visit saved/);
}
/** The newest email of one kind, once it is there: { link, code }. The link opens a page of Google's first, as on the real site. */
async function mailed(email, kind) {
  let found = null;
  await until(`an email to ${email}`, async () => !!(found = await emailed(email, kind).catch(() => null)));
  return found;
}
/** Open the link in the confirmation email: in another tab of the same browser, or on another device. */
async function confirm(who, context = who.context) {
  const tab = await open(context, (await mailed(who.email, "VERIFY_EMAIL")).link);
  await see(tab.page, "Google's page leading back to the tracker", () => !document.querySelector("#team").hidden && !/Check your email|Join this pantry/.test(document.querySelector("#team-h").textContent));
  // In the same browser that tab goes straight on. Any other browser still shows its own account, or none.
  if (context === who.context) assert.notEqual(await tab.page.textContent("#team-h"), "Sign in");
  assert.deepEqual(tab.problems, []);
  await tab.page.close();
}
async function createAccount(who, name) {
  const { page } = who;
  who.email = freshEmail(name.toLowerCase());
  await page.fill("#team-body [name=name]", name);
  await page.fill("#team-body [name=email]", who.email);
  await page.fill("#team-body [name=password]", PASSWORD);
  await page.click("#team-body button[type=submit]");
  await title(page, "Check your email");
}
async function signIn(page, email, password = PASSWORD, more) {
  await page.fill("#team-body [name=email]", email);
  await page.fill("#team-body [name=password]", password);
  if (more) await more();
  await page.click("#team-body button[type=submit]");
}
/** Sign in as someone, with the code from their authenticator app if they use one. */
async function signInAs(page, who, password, more) {
  await signIn(page, who.email, password, more);
  if (who.key) await typeSecond(page, who.key);
}
async function typeSecond(page, key) {
  await title(page, "Enter your code");
  await page.fill("#team-body [name=code]", codeFor(key));
  await page.click("#team-body button[type=submit]");
}
/** The box that asks whether it's really them, before anything about who has access changes. */
async function prove(page, who, password = PASSWORD) {
  await page.fill("#prove-dialog [name=password]", password);
  await page.click("#prove-dialog button[type=submit]");
  if (!who.key) return;
  await page.fill("#prove-dialog [name=code]", codeFor(who.key));
  await page.click("#prove-dialog button[type=submit]");
}
/** Set up two-step sign-in on the screen. Returns the key, which is what an authenticator app holds. */
async function secondStep(page, where) {
  await page.click(`${where} #team-second`);
  const key = (await page.textContent(`${where} .setup-key`)).replace(/\s/g, "");
  await page.fill(`${where} [name=code]`, codeFor(key));
  await page.click(`${where} button[type=submit]`);
  await says(page, "#team-you", /Two-step sign-in is on/);
  return key;
}
/** Ana sets up a pantry on a laptop and starts sharing, all through the screen. */
async function coordinator() {
  const ana = await person();
  const { page } = ana;
  await addItem(page, "Rice", 20);
  await addItem(page, "Beans", 30);
  await chip(page, "Sign in");
  await page.click("#team-chip");
  await title(page, "Sign in");
  await page.click("#team-switch");
  await createAccount(ana, "Ana");
  await page.click("#team-confirmed");
  await says(page, "#team-status", /Not confirmed yet/);
  await confirm(ana);
  // The first tab moves on by itself, and says what is still needed.
  await says(page, "#team-begin", /isn't approved yet/);
  await page.click("#team-approved");
  await says(page, "#team-begin .status", /Not yet/);
  await approve(ana.email);
  await page.click("#team-approved");
  await says(page, "#team-begin", /^First, set up two-step sign-in/);
  assert.equal(await page.locator("#team-start").count(), 0);
  ana.key = await secondStep(page, "#team-begin");
  await page.click("#team-start");
  await page.click("#team-new-invite");
  await chip(page, "Up to date");
  await ana.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  ana.link = await copied(page, "#team-invite-body button:has-text('Copy invite')", /http\S+#join=\S+/);
  return ana;
}
/** What a button copies. Every window of the browser shares one clipboard, so tests that run side by side take turns. */
let clipboard = Promise.resolve();
function copied(page, button, what) {
  const turn = clipboard.then(async () => {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.click(button);
    let found = null;
    await until("the copied text", async () => !!(found = (await page.evaluate(() => navigator.clipboard.readText())).match(what)));
    return found[0];
  });
  clipboard = turn.catch(() => {});
  return turn;
}
/** Someone opens the link, makes an account and asks to join. */
async function asker(link, name, opts = PHONE) {
  const p = await person(opts, link);
  await title(p.page, "You're invited to a pantry");
  assert.equal(await p.page.evaluate(() => location.hash), "#team", "the code is taken out of the address bar");
  await createAccount(p, name);
  // Many people read their email somewhere else, so this page has to be told.
  const elsewhere = await browser.newContext();
  await confirm(p, elsewhere);
  await elsewhere.close();
  await p.page.click("#team-confirmed");
  await title(p.page, "Waiting for a coordinator");
  return p;
}
/** The newcomer reads out the code on their screen, and the coordinator types it beside their email. */
async function typeCode(page, who, change = (code) => code) {
  const code = who.page.locator("#team-code", { hasText: /^\d{4} \d{4} \d{4}$/ });
  await code.waitFor();
  const row = page.locator("#team-asked li", { hasText: who.email });
  await row.locator("input").waitFor({ timeout: 25000 }); // the coordinator's page looks every 12 seconds or so
  await row.locator("input").fill(change(await code.textContent()));
  await row.getByRole("button", { name: "Approve" }).click();
}
async function letIn(ana, who) {
  await typeCode(ana.page, who);
  await says(ana.page, "#toast", /is in\./);
  await chip(who.page, "Up to date");
}
/** Cut one device's connection to Google, and bring it back. The page itself stays. */
const GOOGLE = (url) => url.port !== String(server.address().port);
const cutOff = (who) => who.context.route(GOOGLE, (r) => r.abort());
const reconnect = (who) => who.context.unroute(GOOGLE);
/** What a camera reads from a drawn QR code: from its light and dark squares alone. */
function readQr(d) {
  const dark = [...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const size = (Math.max(...dark.flat()) + 9) * 4;
  const light = new Uint8ClampedArray(size * size).fill(255);
  for (const [x, y] of dark) for (let i = 0; i < 16; i++) light[((y + 4) * 4 + (i >> 2)) * size + (x + 4) * 4 + (i & 3)] = 0;
  return new ZXing.QRCodeReader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(light, size, size)))).getText();
}
async function volunteer(ana, name) {
  const p = await asker(ana.link, name);
  await letIn(ana, p);
  return p;
}

describe("sharing in real browsers", { concurrency: 3 }, () => {
  test("a coordinator shares, a volunteer asks and is let in, and both stay in step", async () => {
    const ana = await coordinator();
    const ben = await asker(ana.link, "Ben");
    assert.equal((await saved(ben.page))?.items.length || 0, 0, "nothing to see before being let in");
    await chip(ana.page, "1 request");
    await go(ana.page, "home");
    await says(ana.page, "#nudges", /1 person is asking to join/);
    await go(ana.page, "team");
    // Someone who isn't the person Ana is talking to has another code.
    await typeCode(ana.page, ben, (code) => code.replace(/\d$/, (d) => (Number(d) + 1) % 10));
    await says(ana.page, "#team-asked", /doesn't match/);
    assert.equal((await saved(ben.page))?.items.length || 0, 0);
    await letIn(ana, ben);
    assert.equal(await stock(ben.page, "Rice"), 20);
    await says(ana.page, "#team-people", /Ben Volunteer/);

    // At the same moment, each hands out rice.
    await Promise.all([handOut(ana.page, "Rice", 2), handOut(ben.page, "Rice", 3)]);
    await until("both see 15 rice", async () => ((await stock(ana.page, "Rice")) === 15 && (await stock(ben.page, "Rice")) === 15) || [await stock(ana.page, "Rice"), await stock(ben.page, "Rice")]);
    await go(ana.page, "home");
    await says(ana.page, "#recent-list", /by Ben/);
    await says(ana.page, "#recent-list", /by Ana/);

    // Ben's phone loses signal, keeps working, and catches up.
    await ben.context.setOffline(true);
    await handOut(ben.page, "Beans", 4);
    await chip(ben.page, "Offline, 1 to send");
    assert.equal(await stock(ana.page, "Beans"), 30);
    await ben.context.setOffline(false);
    await until("Ana sees 26 beans", async () => (await stock(ana.page, "Beans")) === 26);
    await chip(ben.page, "Up to date");

    // Undo on Ana's laptop, after a change from Ben has arrived, leaves Ben's alone.
    await handOut(ana.page, "Beans", 10);
    await ana.page.hover("#toast"); // the message with Undo stays while it's pointed at
    await handOut(ben.page, "Beans", 1);
    await until("Ana sees 15 beans", async () => (await stock(ana.page, "Beans")) === 15);
    await ana.page.click("#toast-undo");
    await until("both see 25 beans", async () => (await stock(ana.page, "Beans")) === 25 && (await stock(ben.page, "Beans")) === 25);
    await done(ana, ben);
  });

  test("the history shows what a volunteer undid, counted or removed, and nobody can take that away", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    await handOut(ana.page, "Rice", 6);
    await until("Ben sees 14 rice", async () => (await stock(ben.page, "Rice")) === 14);
    await go(ben.page, "reports");
    assert.equal(await ben.page.locator("#history-type option[value=other]").count(), 1);
    await ben.page.locator("#history-list").getByRole("button", { name: /^Undo: Handed out, Rice/ }).click();
    await go(ben.page, "inventory");
    await ben.page.locator(".itemrow", { hasText: "Beans" }).click();
    await ben.page.click("#edit-item");
    await ben.page.click("#remove-item");
    await until("Ana sees 20 rice and no beans", async () => (await stock(ana.page, "Rice")) === 20 && (await stock(ana.page, "Beans")) === undefined);

    await go(ana.page, "home");
    await says(ana.page, "#recent-list", /Undone handed out, Rice, −6/);
    await go(ana.page, "reports");
    const row = (title) => ana.page.locator("#history-list > li", { has: ana.page.locator("strong", { hasText: title }) });
    await row("Undone").waitFor();
    assert.match(await row("Undone").textContent(), /Undone handed out, Rice, −6 .* by Ben · logged .* by Ana$/);
    assert.equal(await row("Undone").getByRole("button").count(), 0);
    assert.match(await row("Item removed").textContent(), /Item removed Beans.* by Ben$/);
    assert.match(await row("Brought in").textContent(), /Brought in 2 items.* when sharing began · by Ana/);
    assert.equal(await ana.page.isVisible("#history-hint"), false);
    await ana.page.selectOption("#history-type", "other");
    await says(ana.page, "#history-hint", /without an entry/);
    assert.equal(await ana.page.locator("#history-list > li").count(), 3);
    await ana.page.selectOption("#history-type", "receive");
    await says(ana.page, "#history-list", /Nothing recorded yet/);

    // The item's own page has it too, and it's all still there after a reload.
    await ana.page.reload();
    await go(ana.page, "inventory");
    await ana.page.locator(".itemrow", { hasText: "Rice" }).click();
    await ana.page.click("#item-view summary:has-text('History (3)')");
    await says(ana.page, "#item-view .history", /Undone handed out/);
    await done(ana, ben);
  });

  test("a reload stays signed in, and nothing a script or a backup file could read opens the pantry", async () => {
    const ana = await coordinator();
    await ana.page.reload();
    await chip(ana.page, "Up to date");
    // Everything a script on the page can reach in this browser's storage.
    const found = await ana.page.evaluate(async () => {
      const db = await new Promise((ok, fail) => {
        const r = indexedDB.open("pantry-keychain");
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
      const kept = await new Promise((ok) => (db.transaction("kept").objectStore("kept").get("me").onsuccess = (e) => ok(e.target.result)));
      const out = await crypto.subtle.exportKey("pkcs8", kept.priv).then(() => "copied", (e) => e.name);
      return { text: JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + document.cookie, fields: Object.keys(kept).sort(), extractable: kept.priv.extractable, out };
    });
    assert.deepEqual(found.fields, ["home", "priv", "pub", "refreshToken", "uid"]);
    assert.deepEqual([found.extractable, found.out], [false, "InvalidAccessError"]);
    for (const s of [PASSWORD, "refreshToken", '"priv"', "root", "secret"]) assert.ok(!found.text.includes(s), s);
    await go(ana.page, "settings");
    await ana.page.click("#export-backup");
    await press(ana.page, "#backup-plain");
    const [file] = await Promise.all([ana.page.waitForEvent("download"), press(ana.page, "#backup-plain")]);
    const backup = await readFile(await file.path(), "utf8");
    const { uid, space } = await ana.page.evaluate(() => JSON.parse(localStorage.getItem("pantry.team.v2")));
    for (const s of [uid, space, ana.email]) assert.ok(!backup.includes(s), s);
    assert.ok(backup.includes('"Rice"'));
    await done(ana);
  });

  test("email, password and a code open the pantry on another phone, and signing out clears it", async () => {
    const ana = await coordinator();
    const phone = await person(PHONE);
    await phone.page.click("#team-chip");
    await signIn(phone.page, ana.email, "not my password at all");
    await says(phone.page, "#team-body", /don't match/);
    await signInAs(phone.page, ana);
    await chip(phone.page, "Up to date");
    assert.equal(await stock(phone.page, "Rice"), 20);
    assert.match(await phone.page.textContent("#team-more"), /Invite people/, "still the coordinator here");
    await phone.page.click("#team-record summary");
    await says(phone.page, "#team-record", /Ana signed in on a new device/);

    await phone.page.click("#team-leave summary");
    await twice(phone.page, "#team-sign-out");
    await phone.page.waitForSelector("#banner:not([hidden])");
    const left = await phone.page.evaluate(async () => {
      const db = await new Promise((ok) => (indexedDB.open("pantry-keychain").onsuccess = (e) => ok(e.target.result)));
      const kept = await new Promise((ok) => (db.transaction("kept").objectStore("kept").count().onsuccess = (e) => ok(e.target.result)));
      return { text: JSON.stringify(localStorage), kept };
    });
    assert.ok(!left.text.includes("Rice"));
    assert.equal(left.kept, 0);
    await chip(phone.page, "Sign in");
    await done(ana, phone);
  });

  test("the coordinator removes someone: their phone is cleared, and the old link is dead", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    // After a reload, changing who has access takes the password again.
    await ana.page.reload();
    await chip(ana.page, "Up to date");
    const row = ana.page.locator("#team-people li", { hasText: ben.email });
    const remove = row.locator("button.danger");
    assert.equal(await remove.getAttribute("aria-label"), "Remove Ben");
    await press(ana.page, remove);
    assert.equal(await remove.getAttribute("aria-label"), "Press again: Remove Ben", "a screen reader says what the button shows");
    await press(ana.page, remove);
    assert.equal(await remove.getAttribute("aria-label"), "Remove Ben");
    await ana.page.waitForSelector("#prove-dialog[open]");
    await ana.page.fill("#prove-dialog [name=password]", "not the right password");
    await ana.page.click("#prove-dialog button[type=submit]");
    await says(ana.page, "#prove-dialog", /don't match/);
    await ana.page.keyboard.press("Escape");
    await says(ana.page, "#team-people-status", /password/);
    assert.equal(await stock(ben.page, "Rice"), 20, "nothing happened");
    await twice(ana.page, row.locator("button.danger"));
    await prove(ana.page, ana);
    await says(ana.page, "#toast", /was removed, and the pantry has a new lock/);
    await ben.page.waitForSelector("#banner:not([hidden])", { timeout: 25000 });
    assert.match(await ben.page.textContent("#banner"), /no longer on this pantry's team/);
    assert.equal((await saved(ben.page)).items.length, 0);
    assert.equal(await ben.page.evaluate(() => localStorage.getItem("pantry.team.v2")), null);
    // The link Ben used is dead now, for anyone.
    const cy = await person(PHONE, ana.link);
    await createAccount(cy, "Cy");
    await confirm(cy, ana.context);
    await cy.page.click("#team-confirmed");
    await says(cy.page, "#team-status", /expired or was cancelled/);
    await done(ana, ben, cy);
  });

  test("someone with their own list is warned before opening the pantry replaces it", async () => {
    const ana = await coordinator();
    const dee = await person();
    await addItem(dee.page, "My own soup", 3);
    await dee.page.goto(ana.link);
    await title(dee.page, "You're invited to a pantry");
    await createAccount(dee, "Dee");
    await confirm(dee);
    await title(dee.page, "Waiting for a coordinator");
    await typeCode(ana.page, dee);
    await title(dee.page, "Open your pantry's inventory");
    assert.match(await dee.page.textContent("#team-body"), /already has 1 item of its own/);
    assert.equal(await stock(dee.page, "My own soup"), 3);
    await twice(dee.page, "#team-open");
    await chip(dee.page, "Up to date");
    assert.equal(await stock(dee.page, "My own soup"), undefined);
    assert.equal(await stock(dee.page, "Rice"), 20);
    // Two tabs of one browser agree too, without either being told to start over.
    const tab = await open(dee.context);
    await handOut(tab.page, "Rice", 1);
    await until("the first tab sees it", async () => (await dee.page.evaluate(() => document.querySelector("#banner").hidden)) && (await stock(dee.page, "Rice")) === 19);
    await until("Ana sees it", async () => (await stock(ana.page, "Rice")) === 19);
    await done(ana, dee);
  });

  test("someone turned away sees nothing", async () => {
    const ana = await coordinator();
    const eve = await asker(ana.link, "Eve");
    const row = ana.page.locator("#team-asked li", { hasText: eve.email });
    await twice(ana.page, row.locator("button:last-child"));
    await says(ana.page, "#toast", /was turned away/);
    await says(eve.page, "#banner", /wasn't approved/);
    assert.equal((await saved(eve.page))?.items.length || 0, 0);
    await done(ana, eve);
  });

  test("two-step sign-in is set up from the screen, and then the password alone isn't enough", async () => {
    const ana = await person({}, base + "#team");
    const { page } = ana;
    await page.click("#team-switch");
    await createAccount(ana, "Ana");
    await approve(ana.email);
    await confirm(ana);
    await page.click("#team-begin #team-second");
    await page.waitForSelector("#team-begin .qr");
    const key = (await page.textContent("#team-begin .setup-key")).replace(/\s/g, "");
    assert.ok((await page.locator("#team-begin .setup-key").boundingBox()).height < 60, "the key is readable, on one or two lines");
    assert.match(await page.getAttribute("#team-begin a", "href"), new RegExp(`^otpauth://totp/.*secret=${key}`));
    await says(page, "#team-begin .steps", /Google then emails you.*its link turns it off again/);
    await page.fill("#team-begin [name=code]", "000000");
    await page.click("#team-begin button[type=submit]");
    await says(page, "#team-begin", /code isn't right/);
    await page.fill("#team-begin [name=code]", codeFor(key));
    await page.click("#team-begin button[type=submit]");
    await says(page, "#team-you", /Two-step sign-in is on/);
    assert.equal(await page.evaluate(() => document.activeElement.id), "team-h", "someone using a keyboard or a screen reader goes on from the top");
    ana.key = key;
    await page.click("#team-start");
    await page.click("#team-new-invite");
    await ana.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    ana.link = await copied(page, "#team-invite-body button:has-text('Copy invite')", /http\S+#join=\S+/);

    const phone = await person(PHONE, base + "#team");
    await signIn(phone.page, ana.email);
    await title(phone.page, "Enter your code");
    assert.equal(await phone.page.evaluate(() => localStorage.getItem("pantry.team.v2")), null, "nothing is kept before the code");
    await phone.page.fill("#team-body [name=code]", "123456");
    await phone.page.click("#team-body button[type=submit]");
    await says(phone.page, "#team-body", /code isn't right/);
    await phone.page.click("summary:has-text('I don\\'t have my codes any more')");
    await says(phone.page, "#team-body", /the person who runs this site/);
    await typeSecond(phone.page, key);
    await chip(phone.page, "Up to date");

    // Confirming it's you takes both steps as well.
    const ben = await asker(ana.link, "Ben");
    await phone.page.reload();
    await typeCode(phone.page, ben);
    await prove(phone.page, ana);
    await says(phone.page, "#toast", /is in\./);
    await chip(ben.page, "Up to date");
    await done(ana, phone, ben);
  });

  test("someone made a coordinator is asked to set up two-step sign-in, and can't manage anyone before that", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    await says(ana.page, "#team-people", /Ben Volunteer/);
    await says(ana.page, "#team-only", /You're the only coordinator/);
    const lead = ana.page.locator("#team-people li", { hasText: ben.email }).locator("button").first(); // its words change to "Press again"
    assert.equal(await lead.getAttribute("aria-label"), "Make coordinator: Ben", "each person's button has their name");
    await twice(ana.page, lead);
    await says(ana.page, "#toast", /Ben is now a coordinator/);
    await says(ana.page, "#team-people", /Ben Coordinator/);
    assert.equal(await ana.page.isVisible("#team-only"), false);

    await ben.page.goto("about:blank");
    await ben.page.goto(base);
    await says(ben.page, "#nudges", /two-step sign-in/);
    await handOut(ben.page, "Rice", 1);
    await go(ben.page, "team");
    await says(ben.page, "#team-second-box h2", /^Coordinators need two-step sign-in$/);
    assert.deepEqual([await ben.page.locator("#team-invite").count(), await ben.page.locator("#team-people").count(), await ben.page.locator("#team-second").count()], [0, 0, 1]);
    // It was a while ago that he typed his password.
    await ben.page.click("#team-second");
    await prove(ben.page, ben);
    await ben.page.waitForSelector("#team-second-box .setup-key");
    const key = (await ben.page.textContent("#team-second-box .setup-key")).replace(/\s/g, "");
    // On his laptop he has already set it up, so there he only needs to type a code.
    const laptop = await person({}, base + "#team");
    await signIn(laptop.page, ben.email);
    await chip(laptop.page, "Up to date");
    await ben.page.fill("#team-second-box [name=code]", codeFor(key));
    await ben.page.click("#team-second-box button[type=submit]");
    await says(ben.page, "#team-people", /Ana Coordinator/);
    // He can do what coordinators do now: cancel Ana's invite link and make another.
    await twice(ben.page, "#team-invite-body button.link");
    await ben.page.click("#team-new-invite");
    await says(ben.page, "#team-invite-body", /This link works until/);
    await go(ben.page, "home");
    assert.doesNotMatch(await ben.page.textContent("#nudges"), /two-step/);
    await laptop.page.click("#team-second");
    await says(laptop.page, "#prove-dialog", /already uses two-step sign-in/);
    await prove(laptop.page, { key });
    await says(laptop.page, "#team-people", /Ana Coordinator/);
    await done(ana, ben, laptop);
  });

  test("a forgotten password is reset from the email, and only a device that was signed in gets back in", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    const next = "a new password for ben";
    // Someone who got into Ben's email, on their own computer.
    const thief = await person({}, base + "#team");
    await thief.page.click("text=Forgot your password?");
    await says(thief.page, "#team-body .status", /Enter your email first/);
    await thief.page.fill("#team-body [name=email]", ben.email);
    await thief.page.click("text=Forgot your password?");
    await title(thief.page, "Check your email");
    assert.equal(await thief.page.textContent("#team-chip"), "Sign in", "the button at the top keeps its label");
    for (const part of [ben.email, "noreply@demo-pantry.firebaseapp.com"]) assert.ok((await thief.page.textContent("#team-body")).includes(part), part);
    await thief.page.goto((await mailed(ben.email, "EMAIL_SIGNIN")).link);
    await title(thief.page, "Set a new password");
    assert.deepEqual([thief.page.url(), await thief.page.inputValue("#team-body [name=email]")], [base + "#team", ""], "the code is out of the address bar, and the link doesn't say whose it is");
    await signIn(thief.page, "someone.else@example.org", "the thief's own password");
    await says(thief.page, "#team-body .status", /sent to a different email address/);
    await signIn(thief.page, ben.email, "too short");
    await says(thief.page, "#team-body .status", /at least 15/);
    await signIn(thief.page, ben.email, "the thief's own password");
    await says(thief.page, "#banner", /old key can't be opened/);
    assert.equal((await saved(thief.page))?.items.length || 0, 0);
    await title(thief.page, "Share this inventory");
    await says(thief.page, "#team-begin", /isn't approved yet/);
    assert.doesNotMatch(await thief.page.textContent("#team"), /Ben/, "not even Ben's name is known here");

    // Google cancels Ben's own sign-in with that. (Its emulator doesn't, so this page says it.)
    // He keeps the tracker in a window of its own, so he pastes the link there.
    const cancelled = { status: 400, headers: { "access-control-allow-origin": "*" }, json: { error: { code: 400, message: "TOKEN_EXPIRED" } } };
    await ben.page.route("**/v1/token?*", (route) => route.fulfill(cancelled));
    await ben.page.goto("about:blank");
    await ben.page.goto(base + "#team");
    await title(ben.page, "Please sign in again");
    await ben.page.unroute("**/v1/token?*");
    await ben.page.click("text=Forgot your password?");
    await title(ben.page, "Check your email");
    await ben.page.fill("#team-body [name=link]", "see you on Tuesday");
    await ben.page.click("#team-body button[type=submit]");
    await says(ben.page, "#team-body .status", /isn't the link from the email/);
    await ben.page.fill("#team-body [name=link]", (await mailed(ben.email, "EMAIL_SIGNIN")).link);
    await ben.page.click("#team-body button[type=submit]");
    await title(ben.page, "Set a new password");
    assert.equal(await ben.page.inputValue("#team-body [name=email]"), ben.email);
    await signIn(ben.page, ben.email, next);
    await chip(ben.page, "Up to date");
    await handOut(ben.page, "Rice", 1);
    await chip(ben.page, "Up to date");
    const phone = await person(PHONE, base + "#team");
    await signIn(phone.page, ben.email, next);
    await chip(phone.page, "Up to date");
    await until("what Ben handed out, on his other phone", async () => (await stock(phone.page, "Rice")) === 19);
    await done(ana, ben, thief, phone);
  });

  test("whoever resets a volunteer's password on another computer sees nothing until the coordinator says yes again", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    await done(ben); // his phone is gone
    const other = await person({}, base + "#team");
    other.email = ben.email;
    await other.page.fill("#team-body [name=email]", ben.email);
    await other.page.click("text=Forgot your password?");
    await title(other.page, "Check your email");
    await other.page.goto((await mailed(ben.email, "EMAIL_SIGNIN")).link);
    await title(other.page, "Set a new password");
    await signIn(other.page, ben.email, "a new password for ben");
    await says(other.page, "#banner", /ask a coordinator for a new invite link/);
    await title(other.page, "Share this inventory");
    assert.equal((await saved(other.page))?.items.length || 0, 0);
    // The way back in is the same as the first time.
    await other.page.goto("about:blank");
    await other.page.goto(ana.link);
    await title(other.page, "Join this pantry");
    await other.page.fill("#team-body [name=name]", "Ben");
    await other.page.click("#team-ask");
    await title(other.page, "Waiting for a coordinator");
    assert.equal((await saved(other.page))?.items.length || 0, 0);
    await letIn(ana, other);
    assert.equal(await stock(other.page, "Rice"), 20);
    await done(ana, other);
  });

  test("when Google has no links left for the day, the page says to copy the one it did send, and takes it", async () => {
    const dee = await person(PHONE, base + "#team");
    await dee.page.click("#team-switch");
    await createAccount(dee, "Dee");
    await confirm(dee);
    await dee.page.click("#team-leave summary");
    await twice(dee.page, "#team-sign-out");
    await title(dee.page, "Sign in");
    google.spent.add(dee.email);
    await dee.page.fill("#team-body [name=email]", dee.email);
    await dee.page.click("text=Forgot your password?");
    await title(dee.page, "Check your email");
    await says(dee.page, "#team-body", /has an account.*Don't open it/);
    await dee.page.click("text=Back to signing in");
    await title(dee.page, "Sign in");
    assert.equal(await dee.page.inputValue("#team-body [name=email]"), dee.email);
    await dee.page.click("text=Forgot your password?");
    await title(dee.page, "Check your email");
    await dee.page.fill("#team-body [name=link]", ` Follow this link: ${(await mailed(dee.email, "PASSWORD_RESET")).link} `);
    await dee.page.click("#team-body button[type=submit]");
    await title(dee.page, "Set a new password");
    assert.ok((await dee.page.textContent("#team-body")).includes(dee.email));
    await dee.page.fill("#team-body [name=password]", "a new password for dee");
    await dee.page.click("#team-body button[type=submit]");
    await title(dee.page, "Share this inventory");
    await done(dee);
  });

  test("a new password from an email needs the code too, once two-step sign-in is on", async () => {
    const eve = await person({}, base + "#team");
    await eve.page.click("#team-switch");
    await createAccount(eve, "Eve");
    await confirm(eve);
    await title(eve.page, "Share this inventory");
    // Nobody has approved her yet, and she can set it up meanwhile.
    const key = await secondStep(eve.page, "#team-begin");
    await says(eve.page, "#team-begin", /isn't approved yet/);

    const phone = await person(PHONE, base + "#team");
    await phone.page.fill("#team-body [name=email]", eve.email);
    await phone.page.click("text=Forgot your password?");
    await title(phone.page, "Check your email");
    await phone.page.goto((await mailed(eve.email, "EMAIL_SIGNIN")).link);
    await title(phone.page, "Set a new password");
    await signInAs(phone.page, { email: eve.email, key }, "a new password for eve");
    await title(phone.page, "Share this inventory");
    await done(eve, phone);
  });

  test("a phone whose sign-in was cancelled shows nothing until the new password is typed", async () => {
    const ana = await coordinator();
    const phone = await person(PHONE, base + "#team");
    await signInAs(phone.page, ana);
    await chip(phone.page, "Up to date");
    const next = "a new password for ana";
    await ana.page.waitForTimeout(1100); // Google counts sign-ins by the second
    await ana.page.click("#team-you summary:has-text('Change your password')");
    await ana.page.fill("#team-password [name=password]", next);
    await ana.page.click("#team-password button[type=submit]");
    await says(ana.page, "#toast", /Your password was changed/);
    // Google's emulator gives a sign-in that doesn't count as two-step after that, so she types a code.
    await typeSecond(ana.page, ana.key);
    await says(ana.page, "#team-people", /Ana/);
    // The phone was in someone's pocket. Whatever screen they open, there is only the question for the password.
    await phone.page.goto("about:blank");
    await phone.page.goto(base);
    await title(phone.page, "Please sign in again");
    for (const screen of ["home", "inventory", "reports", "settings", "handout"]) {
      await phone.page.evaluate((h) => (location.hash = h), screen);
      await phone.page.waitForTimeout(100);
      assert.equal(await phone.page.isVisible("#team"), true, screen);
      assert.doesNotMatch(await phone.page.innerText("body"), /Rice|Beans/, screen);
    }
    assert.equal(await phone.page.isVisible("nav"), false);
    await phone.page.reload();
    await title(phone.page, "Please sign in again");
    await phone.page.fill("#team-body [name=password]", next);
    await phone.page.click("#team-body button[type=submit]");
    await typeSecond(phone.page, ana.key);
    await chip(phone.page, "Up to date");
    await go(phone.page, "inventory");
    await says(phone.page, "#inventory", /Rice/);
    await done(ana, phone);
  });

  test("when a volunteer leaves, the coordinator changes the lock with one press", async () => {
    const ana = await coordinator();
    const ben = await volunteer(ana, "Ben");
    await ben.page.click("#team-leave summary");
    await twice(ben.page, "#team-quit");
    await says(ben.page, "#banner", /You left/);
    await ana.page.goto("about:blank");
    await ana.page.goto(base);
    await says(ana.page, "#nudges", /still has a copy/);
    await go(ana.page, "team");
    await ana.page.click("#team-lock button");
    await prove(ana.page, ana);
    await ana.page.waitForSelector("#team-lock", { state: "hidden" });
    await ana.page.click("#team-record summary");
    await says(ana.page, "#team-record", /Ana changed the lock after someone left/);
    await done(ana, ben);
  });

  test("a leaked password is refused, and a link that opens the site itself waits for a press and works once", async () => {
    const p = await person({}, base + "#team");
    await p.page.click("#team-switch");
    const email = freshEmail("dee");
    await p.page.fill("#team-body [name=name]", "Dee");
    await signIn(p.page, email, "iloveyou princess monkey");
    await says(p.page, "#team-body .status", /leaked/);
    await p.page.click("[aria-label='Show password']");
    assert.equal(await p.page.getAttribute("#team-body [name=password]", "type"), "text");
    await p.page.fill("#team-body [name=password]", PASSWORD);
    await p.page.click("#team-body button[type=submit]");
    await title(p.page, "Check your email");
    // Where Google lets the owner of a project choose where links go, they skip its page.
    const link = `${base}?mode=verifyEmail&oobCode=${(await mailed(email, "VERIFY_EMAIL")).code}&apiKey=k&lang=en`;
    const tab = await open(p.context, link);
    await title(tab.page, "Confirm your email");
    assert.equal(tab.page.url(), base + "#team", "the code is taken out of the address bar");
    await tab.page.click("#team-mail");
    await says(tab.page, "#toast", /Email confirmed/);
    await title(tab.page, "Share this inventory");
    await title(p.page, "Share this inventory");
    await tab.page.close();
    const again = await open(p.context, link);
    await again.page.click("#team-mail");
    await says(again.page, "#team-status", /expired or was already used/);
    // An account with nothing in it can be deleted from the screen.
    await again.page.close();
    await p.page.click("#team-leave summary");
    await twice(p.page, "#team-delete");
    await title(p.page, "Sign in");
    await signIn(p.page, email);
    await says(p.page, "#team-body .status", /don't match/);
    await done(p, again);
  });

  test("a shared computer signs itself out when nobody uses it, and when the browser is closed", async () => {
    const ana = await coordinator();
    const desk = await person();
    await desk.page.clock.install();
    await desk.page.goto(base + "#team");
    const shared = () => desk.page.check("#team-body [name=borrowed]");
    await signInAs(desk.page, ana, PASSWORD, shared);
    await chip(desk.page, "Up to date");
    await desk.page.clock.fastForward("20:00");
    await desk.page.mouse.click(5, 5);
    await desk.page.clock.fastForward("28:30");
    await says(desk.page, "#banner", /signs out in about a minute/);
    await desk.page.mouse.click(5, 5);
    await desk.page.waitForSelector("#banner", { state: "hidden" });
    await desk.page.clock.fastForward("02:00");
    assert.equal(await stock(desk.page, "Rice"), 20, "a tap was enough to stay");
    await desk.page.clock.fastForward("31:00");
    await says(desk.page, "#banner", /nobody had used for a while/);
    assert.equal((await saved(desk.page)).items.length, 0);

    // Signed in again, and then the browser is closed without signing out.
    await signInAs(desk.page, ana, PASSWORD, shared);
    await chip(desk.page, "Up to date");
    await desk.page.close();
    const later = await desk.context.newPage(); // a new window has no memory of the old one
    await later.clock.install({ time: Date.now() + 4 * 60 * 60000 });
    await later.goto(base);
    await says(later, "#banner", /nobody had used for a while/);
    assert.equal((await saved(later)).items.length, 0);
    await done(ana, desk);
  });

  test("stopping for everyone deletes the online copy and leaves the inventory here", async () => {
    const ana = await coordinator();
    await ana.page.click("#team-leave summary");
    await twice(ana.page, "#team-stop");
    await says(ana.page, "#banner", /online copy was deleted/);
    assert.equal(await stock(ana.page, "Rice"), 20);
    await chip(ana.page, "Sign in");
    await done(ana);
  });

  test("a page left open while the site was updated says to reload, and what was logged on it arrives after that", async () => {
    const ana = await coordinator();
    const ben = await asker(ana.link, "Ben", { ...PHONE, serviceWorkers: "block" });
    await letIn(ana, ben);
    // The site now has another version, and Google's rules no longer take what this one sends.
    const [newer, refused] = [`${base}index.html`, /:commit/];
    await ben.context.route(refused, (r) => r.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", message: "Missing or insufficient permissions." } }) }));
    await handOut(ben.page, "Rice", 1);
    await chip(ben.page, "Not syncing");
    await ben.context.route(newer, async (r) => r.fulfill({ contentType: "text/html", body: (await readFile("index.html", "utf8")).replace(/\?v=[\w.-]+/g, "?v=99.0.0") }));
    await ben.page.click("#team-chip");
    await press(ben.page, "#team-now-actions button:has-text('Try now')");
    await chip(ben.page, "Reload");
    await says(ben.page, "#team-now", /newer version of this app.*1 change saved on this device is waiting to be sent/);
    await ben.context.unroute(refused);
    await ben.context.unroute(newer);
    await press(ben.page, "#team-now-actions button:has-text('Reload')");
    await chip(ben.page, "Up to date");
    await until("the coordinator sees 19 rice", async () => (await stock(ana.page, "Rice")) === 19);
    await done(ana, ben);
  });

  test("a paste that isn't an invite link is explained", async () => {
    const p = await person(PHONE, base + "#team");
    await p.page.click("#team-want-link");
    await p.page.fill("#team-body [name=link]", "https://example.org/#join=short");
    await p.page.click("#team-body button[type=submit]");
    await says(p.page, "#team-status", /isn't a complete invite link/);
    await done(p);
  });

  // The tests above follow what most people do. These press the buttons that are left: changing your mind, doubt and bad luck.
  test("someone new can change their mind at every step of making an account", async () => {
    const nora = await person(PHONE, base + "#team");
    const { page } = nora;
    const button = (name, where = "#team") => page.locator(where).getByRole("button", { name, exact: true });
    await press(page, "#team-switch");
    await createAccount(nora, "Nora");
    await button("Send it again").click();
    await says(page, "#team-status", /^Sent\./);
    await button("Use a different email").click();
    await title(page, "Create your account");
    await createAccount(nora, "Nora");
    const tab = await open(nora.context, `${base}?mode=verifyEmail&oobCode=${(await mailed(nora.email, "VERIFY_EMAIL")).code}`);
    await title(tab.page, "Confirm your email");
    await tab.page.getByRole("button", { name: "Not now" }).click();
    await title(tab.page, "Check your email");
    await tab.page.close();
    await confirm(nora);

    await press(page, "#team-second");
    const link = new URL(await page.getByRole("link", { name: "open it in your app" }).getAttribute("href"));
    assert.deepEqual([link.protocol, link.searchParams.get("secret")], ["otpauth:", (await page.textContent(".setup-key")).replace(/\s/g, "")]);
    await button("Not now").click();
    assert.equal(await page.locator(".setup-key").count(), 0);

    await button("Use your invite link").click();
    await title(page, "Join your pantry");
    await cutOff(nora);
    await button("Back").click();
    await says(page, "#team-begin", /Connect to the internet to start sharing/);
    await reconnect(nora);
    await button("Try again").click();
    await says(page, "#team-begin", /isn't approved yet/);

    await page.click("summary:has-text('Use it on your other phone')");
    await says(page, "#team-you details[open]", /use the same email and password/);
    await page.click("summary:has-text('Change your password')");
    const box = page.locator("#team-password input");
    for (const [name, type] of [["Show password", "text"], ["Hide password", "password"]]) {
      await button(name, "#team-password").click();
      assert.equal(await box.getAttribute("type"), type);
    }

    nora.key = await secondStep(page, "#team-begin");
    await page.click("summary:has-text('Turn off two-step sign-in')");
    await twice(page, page.getByRole("button", { name: /Turn it off|Press again to turn it off/ }));
    await says(page, "#team-begin", /Meanwhile, set up two-step sign-in/);
    nora.key = await secondStep(page, "#team-begin");
    await page.click("#team-leave summary");
    await twice(page, "#team-sign-out");
    await title(page, "Sign in");
    await signIn(page, nora.email);
    await title(page, "Enter your code");
    await button("Start over").click();
    await title(page, "Sign in");
    await done(nora);
  });

  test("an invitation can be sent, scanned, turned down, and asked for again", async () => {
    const ana = await coordinator();
    await ana.page.click("#team-invite-body summary");
    assert.equal(readQr(await ana.page.locator("#team-invite-body .qr path").getAttribute("d")), ana.link, "a phone's camera finds the link");
    assert.equal(await ana.page.getByRole("button", { name: "Send invite" }).count(), 0, "not offered where nothing can send");
    const phone = await person({ ...PHONE, sends: true }, base + "#team");
    await signInAs(phone.page, ana);
    await chip(phone.page, "Up to date");
    await phone.page.getByRole("button", { name: "Send invite" }).click();
    assert.equal((await phone.page.evaluate(() => window.sent))[0].url, ana.link);

    const ben = await person(PHONE, ana.link);
    const { page } = ben;
    const button = (name) => page.locator("#team").getByRole("button", { name, exact: true });
    const paste = async (then) => {
      await button("Use your invite link").click();
      await page.fill("#team-body [name=link]", `Join our pantry's inventory: ${ana.link}`);
      await page.click("#team-body button[type=submit]");
      await title(page, then);
    };
    await title(page, "You're invited to a pantry");
    await button("Don't join").click();
    await title(page, "Create your account");
    await paste("You're invited to a pantry");
    await button("Don't join").click();
    await title(page, "Create your account");
    await createAccount(ben, "Ben");
    await confirm(ben);
    await title(page, "Share this inventory");
    await paste("Join this pantry");
    await button("Not now").click();
    await title(page, "Share this inventory");
    await paste("Join this pantry");
    await press(page, "#team-ask");
    await title(page, "Waiting for a coordinator");
    await press(page, "#team-check");
    await says(page, "#team-status", /Not yet/);
    await twice(page, page.getByRole("button", { name: /Take back my request|Press again to take it back/ }));
    await title(page, "Share this inventory");
    await paste("Join this pantry");
    await press(page, "#team-ask");
    await title(page, "Waiting for a coordinator");
    await page.click("#team-leave summary");
    await twice(page, "#team-sign-out");
    await title(page, "Sign in");
    await signIn(page, ben.email);
    await title(page, "Waiting for a coordinator");
    await letIn(ana, ben);
    assert.equal(await stock(page, "Rice"), 20);
    await done(ana, phone, ben);
  });

  test("someone who signs out with changes that were never sent is told what they lose", async () => {
    const ana = await coordinator();
    const cat = await volunteer(ana, "Cat");
    const { page } = cat;
    const lose = page.getByRole("button", { name: /^Sign out (and lose 1 change|instead)$|^Press again to/ });
    await cutOff(cat);
    await handOut(page, "Rice", 2);
    await chip(page, "Offline, 1 to send");
    await go(page, "team");
    await page.getByRole("button", { name: "Try now" }).click();
    await chip(page, "Offline, 1 to send");
    await page.click("#team-leave summary");
    await twice(page, "#team-sign-out");
    await says(page, "#team-you", /haven't been sent yet/);
    await lose.click();
    assert.equal(await lose.textContent(), "Press again to lose them");
    await lose.click();
    await title(page, "Sign in");
    assert.equal((await saved(page)).items.length, 0);
    await reconnect(cat);

    // A backup is offered before a device's own list makes room for the pantry's.
    await addItem(page, "Soup of her own", 4);
    await go(page, "team");
    await signIn(page, cat.email);
    await title(page, "Open your pantry's inventory");
    await page.getByRole("button", { name: "Save a backup first" }).click();
    await page.waitForSelector("#backup-dialog[open]");
    await page.keyboard.press("Escape");
    await twice(page, "#team-open");
    await chip(page, "Up to date");
    assert.deepEqual([await stock(page, "Rice"), await stock(page, "Soup of her own")], [20, undefined]);

    // Google ended the sign-in while a change was waiting.
    await cutOff(cat);
    await handOut(page, "Rice", 1);
    await chip(page, "Offline, 1 to send");
    await reconnect(cat);
    await cat.context.route(/securetoken/, (r) => r.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, json: { error: { code: 400, message: "TOKEN_EXPIRED" } } }));
    await page.reload();
    await go(page, "team");
    await title(page, "Please sign in again");
    await lose.click();
    assert.equal(await lose.textContent(), "Press again to lose 1 change");
    await lose.click();
    await title(page, "Sign in");
    await cat.context.unroute(/securetoken/);

    // And someone who leaves for good can take their account along.
    await signIn(page, cat.email);
    await chip(page, "Up to date");
    await page.click("#team-leave summary");
    await page.check("#team-leave input[type=checkbox]");
    await twice(page, "#team-quit");
    await says(page, "#banner", /You left the pantry's team/);
    await signIn(page, cat.email);
    await says(page, "#team-body .status", /don't match/);
    assert.equal(await stock(ana.page, "Rice"), 20);
    await done(ana, cat);
  });

  test("a link that undoes something waits for a press, and says when it's too late", async () => {
    const p = await person(PHONE, base + "?mode=revertSecondFactorAddition&oobCode=made-up");
    const { page } = p;
    const button = (name) => page.locator("#team").getByRole("button", { name, exact: true });
    await title(page, "Was this you?");
    await button("It was me").click();
    await title(page, "Sign in");
    await page.goto(base + "?mode=revertSecondFactorAddition&oobCode=made-up");
    await button("It wasn't me, turn it off").click();
    await says(page, "#team-status", /expired or was already used/);
    // The emulator has no such links, so its answer is made up.
    await p.context.route(/accounts:update/, (r) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { email: "ana@example.org" } }));
    await button("It wasn't me, turn it off").click();
    await says(page, "#toast", /Two-step sign-in is off\. Now set a new password/);
    await title(page, "Sign in");
    await page.goto(base + "?mode=recoverEmail&oobCode=made-up");
    await title(page, "Undo a change to your account");
    await button("Not now").click();
    await title(page, "Sign in");
    await page.goto(base + "?mode=recoverEmail&oobCode=made-up");
    await button("Put it back").click();
    await says(page, "#toast", /Done\. Now set a new password/);
    await done(p);
  });

  test("a coordinator changes their own name and other people's roles, also of someone whose name isn't known yet", async () => {
    const ana = await coordinator();
    const { page } = ana;
    await page.fill("#team-you [name=name]", "Ana Maria");
    await page.click("#team-you .nameform button");
    await says(page, "#toast", /Name saved/);
    const ivy = await asker(ana.link, "Ivy");
    const code = ivy.page.locator("#team-code", { hasText: /^\d{4} \d{4} \d{4}$/ });
    await code.waitFor();
    const digits = await code.textContent();
    await ivy.context.close(); // before it could tell the others the name
    const row = page.locator("#team-asked li", { hasText: ivy.email });
    await row.locator("input").waitFor({ timeout: 25000 });

    // After a reload this takes the password, and there are two ways out of that box.
    await page.reload();
    await row.locator("input").waitFor({ timeout: 25000 });
    const box = page.locator("#prove-dialog");
    for (const out of ["Cancel", "Close"]) {
      await row.locator("input").fill(digits);
      await row.getByRole("button", { name: "Approve" }).click();
      await box.getByRole("button", { name: "Show password" }).click();
      assert.equal(await box.locator("[name=password]").getAttribute("type"), "text");
      await box.getByRole("button", { name: out }).click();
      await page.waitForSelector("#prove-dialog:not([open])", { state: "attached" });
    }
    await row.getByRole("button", { name: "Approve" }).click();
    await prove(page, ana);
    await says(page, "#toast", /is in\./);
    const entry = page.locator("#team-people li", { hasText: ivy.email });
    const first = entry.locator("button").first();
    for (const [name, now] of [["Make coordinator", "Coordinator"], ["Make volunteer", "Volunteer"]]) {
      await see(page, name, ([e, n]) => [...document.querySelectorAll("#team-people li")].some((li) => li.textContent.includes(e) && li.querySelector("button")?.getAttribute("aria-label") === `${n}: ${e}`), [ivy.email, name]);
      await twice(page, first);
      await see(page, now, ([e, n]) => [...document.querySelectorAll("#team-people li")].some((li) => li.textContent.includes(e) && li.querySelector(".badge").textContent === n), [ivy.email, now]);
    }
    await twice(page, entry.locator("button.danger"));
    await says(page, "#toast", /was removed, and the pantry has a new lock/);
    await says(page, "#team-people", /Ana Maria/);
    await done(ana);
  });
});
