// Two people in two real browsers sharing one pantry through Google's emulators.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { teamServer } from "./server.mjs";
import { PASSWORD, approve, confirmEmail, freshEmail } from "./helpers.mjs";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
let server;
let browser;
let base;
before(async () => {
  server = await teamServer();
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function person(opts = {}, url = base) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true, ...opts });
  context.setDefaultTimeout(8000);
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
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("pantry.data.v2")));
async function go(page, name) {
  await page.evaluate((h) => (location.hash = h), name);
  await page.waitForSelector(`#${name === "handout" ? "log" : name}:not([hidden])`);
}
/** Stock of an item as this device has it saved. */
const stock = async (page, name) => (await saved(page))?.items.find((i) => i.name === name)?.quantity;
async function until(what, check, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last === true) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`waited for: ${what} (last: ${JSON.stringify(last)})`);
}
const chip = (page, text) => page.waitForFunction((t) => document.querySelector("#team-chip span")?.textContent === t && !document.querySelector("#team-chip").hidden, text);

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
  await page.waitForFunction(() => /Visit saved/.test(document.querySelector("#toast").textContent));
}
async function createAccount(page, name, email) {
  await page.fill("#team-body [name=name]", name);
  await page.fill("#team-body [name=email]", email);
  await page.fill("#team-body [name=password]", PASSWORD);
  await page.click("#team-body button[type=submit]");
}
/** Ana sets up a pantry on a laptop and starts sharing, all through the screen. */
async function coordinator() {
  const ana = await person();
  const { page } = ana;
  await addItem(page, "Rice", 20);
  await addItem(page, "Beans", 30);
  ana.email = freshEmail("ana");
  await go(page, "team");
  await page.click("#team-want-start");
  await createAccount(page, "Ana", ana.email);
  await page.waitForSelector("#team-confirmed");
  await page.click("#team-confirmed");
  await page.waitForFunction(() => /Not confirmed yet/.test(document.querySelector("#team-status").textContent));
  await confirmEmail(ana.email);
  await page.click("#team-confirmed");
  await page.click("#team-start");
  await page.waitForFunction(() => /isn't approved/.test(document.querySelector("#team-status").textContent));
  await approve(ana.email);
  await page.click("#team-start");
  await page.click("#team-new-invite");
  await chip(page, "Up to date");
  ana.link = await inviteLink(page);
  return ana;
}
async function inviteLink(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("#team-invite-body button:has-text('Copy invite')");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return text.match(/http\S+#join=\S+/)[0];
}
async function volunteer(link, name) {
  const p = await person(PHONE, link);
  p.email = freshEmail(name.toLowerCase());
  await p.page.waitForSelector("#team-body [name=name]");
  assert.equal(await p.page.evaluate(() => location.hash), "#team", "the key is taken out of the address bar");
  await createAccount(p.page, name, p.email);
  await chip(p.page, "Up to date");
  return p;
}

test("a coordinator shares, a volunteer joins by link, and both phones stay in step", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana.link, "Ben");
  assert.equal(await stock(ben.page, "Rice"), 20);

  // At the same moment, each hands out rice.
  await Promise.all([handOut(ana.page, "Rice", 2), handOut(ben.page, "Rice", 3)]);
  await until("both see 15 rice", async () => ((await stock(ana.page, "Rice")) === 15 && (await stock(ben.page, "Rice")) === 15) || [await stock(ana.page, "Rice"), await stock(ben.page, "Rice")]);

  // The history says who did what, and the screen updated on its own.
  await go(ana.page, "home");
  await ana.page.waitForFunction(() => /by Ben/.test(document.querySelector("#recent-list").textContent) && /by Ana/.test(document.querySelector("#recent-list").textContent));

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

  // A reload keeps everything, and nothing secret is in the backup file.
  await ben.page.reload();
  await chip(ben.page, "Up to date");
  assert.equal(await stock(ben.page, "Beans"), 25);
  await go(ana.page, "settings");
  const [file] = await Promise.all([ana.page.waitForEvent("download"), ana.page.click("#export-backup")]);
  const backup = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
  const team = await ana.page.evaluate(() => JSON.parse(localStorage.getItem("pantry.team.v1")));
  assert.ok(team.secret && team.refreshToken);
  for (const s of [team.secret, team.refreshToken, team.uid, ana.email]) assert.ok(!backup.includes(s));
  assert.ok(backup.includes('"by": "Ben"'));

  assert.deepEqual([...ana.problems, ...ben.problems], []);
  await Promise.all([ana.context.close(), ben.context.close()]);
});

test("the coordinator removes someone, and their phone is cleared", async () => {
  const ana = await coordinator();
  const ben = await volunteer(ana.link, "Ben");
  await go(ana.page, "home");
  await go(ana.page, "team");
  await ana.page.reload();
  const row = ana.page.locator("#team-people li", { hasText: ben.email });
  await row.locator("button.danger").click();
  await row.locator("button.danger").click();
  await ana.page.waitForFunction(() => /was removed/.test(document.querySelector("#toast").textContent));
  await ben.page.waitForSelector("#banner:not([hidden])", { timeout: 20000 });
  assert.match(await ben.page.textContent("#banner"), /no longer on this pantry's team/);
  assert.equal((await saved(ben.page)).items.length, 0);
  assert.equal(await ben.page.evaluate(() => localStorage.getItem("pantry.team.v1")), null);
  // The link Ben used is dead now, for anyone.
  const cy = await person(PHONE, ana.link);
  await createAccount(cy.page, "Cy", freshEmail("cy"));
  await cy.page.waitForFunction(() => /expired or was cancelled/.test(document.querySelector("#team-status").textContent));
  assert.deepEqual([...ana.problems, ...ben.problems, ...cy.problems], []);
  await Promise.all([ana.context.close(), ben.context.close(), cy.context.close()]);
});

test("someone with their own list is warned before joining replaces it", async () => {
  const ana = await coordinator();
  const dee = await person();
  await addItem(dee.page, "My own soup", 3);
  await dee.page.goto(ana.link);
  await createAccount(dee.page, "Dee", freshEmail("dee"));
  await dee.page.waitForSelector("#team-join");
  assert.match(await dee.page.textContent("#team-body"), /already has 1 item of its own/);
  assert.equal(await stock(dee.page, "My own soup"), 3);
  await dee.page.click("#team-join");
  await dee.page.click("#team-join");
  await chip(dee.page, "Up to date");
  assert.equal(await stock(dee.page, "My own soup"), undefined);
  assert.equal(await stock(dee.page, "Rice"), 20);
  // Two tabs of one browser agree too, without either being told to start over.
  const tab = await dee.context.newPage();
  await tab.goto(base);
  await handOut(tab, "Rice", 1);
  await until("the first tab sees it", async () => (await dee.page.evaluate(() => document.querySelector("#banner").hidden)) && (await stock(dee.page, "Rice")) === 19);
  await until("Ana sees it", async () => (await stock(ana.page, "Rice")) === 19);
  assert.deepEqual([...ana.problems, ...dee.problems], []);
  await Promise.all([ana.context.close(), dee.context.close()]);
});

test("signing out, coming back on another phone, and stopping for everyone", async () => {
  const ana = await coordinator();
  const phone = await person(PHONE, base + "#team");
  await phone.page.click("#team-want-link");
  await phone.page.fill("#team-body [name=link]", "https://example.org/#join=short");
  await phone.page.click("#team-body button[type=submit]");
  await phone.page.waitForFunction(() => /isn't a complete invite link/.test(document.querySelector("#team-status").textContent));
  await phone.page.fill("#team-body [name=link]", ana.link);
  await phone.page.click("#team-body button[type=submit]");
  await phone.page.click("#team-body .switch button");
  await phone.page.fill("#team-body [name=email]", ana.email);
  await phone.page.fill("#team-body [name=password]", "not my password");
  await phone.page.click("#team-body button[type=submit]");
  await phone.page.waitForFunction(() => /don't match/.test(document.querySelector("#team-body .status").textContent));
  await phone.page.fill("#team-body [name=password]", PASSWORD);
  await phone.page.click("#team-body button[type=submit]");
  await chip(phone.page, "Up to date");
  assert.match(await phone.page.textContent("#team-more"), /Invite people/, "still the coordinator here");

  await phone.page.click("#team-leave summary");
  await phone.page.click("#team-sign-out");
  await phone.page.click("#team-sign-out");
  await phone.page.waitForSelector("#banner:not([hidden])");
  const left = await phone.page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!left.includes("Rice") && !left.includes("refreshToken"));

  await ana.page.click("#team-leave summary");
  await ana.page.click("#team-stop");
  await ana.page.click("#team-stop");
  await ana.page.waitForFunction(() => /online copy was deleted/.test(document.querySelector("#banner").textContent));
  assert.equal(await stock(ana.page, "Rice"), 20);
  assert.equal(await ana.page.isHidden("#team-chip"), true);
  assert.deepEqual([...ana.problems, ...phone.problems], []);
  await Promise.all([ana.context.close(), phone.context.close()]);
});
