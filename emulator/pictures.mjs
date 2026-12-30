// Makes the pictures in the README again: npm run pictures
//
// They show the app as it is, with its made-up pantry, and two made-up people who
// share one through Google's emulators. Run it when a screen in them has changed.
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { teamServer } from "./server.mjs";
import { codeFor, standIn } from "./stand-in.mjs";
import { PASSWORD, approve, auth, emailed } from "./helpers.mjs";

const into = (name) => fileURLToPath(new URL(`../docs/screenshot-${name}.png`, import.meta.url));
const google = await standIn();
const server = await teamServer(google.config);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();

/** Someone's browser, at the size of a laptop or a phone. */
async function open(phone, url = base) {
  const size = phone ? { width: 390, height: 724 } : { width: 1280, height: 850 };
  const context = await browser.newContext({ viewport: size, isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, timezoneId: "America/New_York", permissions: ["clipboard-read", "clipboard-write"] });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const wait = (page, where, text) => page.waitForFunction(([w, t]) => new RegExp(t).test(document.querySelector(w)?.textContent || ""), [where, text.source]);
async function go(page, name) {
  await page.evaluate((h) => (location.hash = h), name);
  await page.waitForSelector(`#${name}:not([hidden])`);
}
/** Put something at the top of the page, a little below the edge. */
const top = (page, where) => page.locator(where).first().evaluate((node) => scrollTo(0, node.getBoundingClientRect().top + scrollY - 20));
/** A picture, once messages have gone and nothing moves any more. */
async function shoot(page, path) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.querySelector("#toast").hidden, null, { timeout: 30000 });
  await page.waitForTimeout(400);
  return page.screenshot({ path });
}
/** Four phones side by side. */
async function row(name, shots) {
  const page = await (await browser.newContext({ viewport: { width: 1230, height: 555 }, deviceScaleFactor: 2 })).newPage();
  const phones = shots.map((s) => `<img src="data:image/png;base64,${s.toString("base64")}">`).join("");
  await page.setContent(`<style>
    body { margin: 0; height: 555px; display: flex; gap: 18px; align-items: center; justify-content: center; background: #dce6de }
    img { width: 277px; border-radius: 24px; box-shadow: 0 6px 18px #0f33281f }
  </style>${phones}`);
  await page.screenshot({ path: into(name) });
}

async function madeUpPantry() {
  const laptop = await open(false);
  await laptop.click("#gs-sample");
  await laptop.mouse.move(0, 0); // or the menu shows where it is
  await shoot(laptop, into("home"));
  await go(laptop, "plan");
  await shoot(laptop, into("plan"));
  await go(laptop, "reports");
  const chart = await laptop.locator("#weekly-chart svg").boundingBox();
  await laptop.mouse.move(chart.x + chart.width / 2, chart.y + 60);
  await shoot(laptop, into("reports"));

  const phone = await open(true);
  await phone.click("#gs-sample");
  const shots = [await shoot(phone)];
  await go(phone, "plan");
  shots.push(await shoot(phone));
  await top(phone, "#bags-box-plan");
  shots.push(await shoot(phone));
  await go(phone, "inventory");
  await phone.click("#inventory button:has-text('Peanut butter')");
  shots.push(await shoot(phone));
  await row("phone", shots);
}

async function account(page, name, email) {
  await page.fill("#team-body [name=name]", name);
  await page.fill("#team-body [name=email]", email);
  await page.fill("#team-body [name=password]", PASSWORD);
  await page.click("#team-body button[type=submit]");
  await wait(page, "#team-h", /Check your email/);
  let mail = null;
  while (!mail) mail = await emailed(email, "VERIFY_EMAIL").catch(() => page.waitForTimeout(200)); // it takes a moment
  await auth.useLink(mail.code);
  await page.click("#team-confirmed");
}
async function sharing() {
  const signIn = await open(true);
  await signIn.click("#gs-sample");
  await go(signIn, "team");
  const shots = [await shoot(signIn)];

  const rosa = await open(true, `${base}#team`);
  await rosa.click("#team-switch");
  await account(rosa, "Rosa", "rosa@example.org");
  await rosa.waitForSelector("#team-approved");
  await approve("rosa@example.org");
  await rosa.click("#team-approved");
  await wait(rosa, "#team-begin", /^First, set up two-step sign-in/);
  await rosa.click("#team-second");
  await rosa.fill("#team-begin [name=code]", codeFor((await rosa.textContent("#team-begin .setup-key")).replace(/\s/g, "")));
  await rosa.click("#team-begin button[type=submit]");
  await rosa.click("#team-start");
  await rosa.click("#team-new-invite");
  await rosa.click("#team-invite-body button:has-text('Copy invite')");
  const [link] = (await rosa.evaluate(() => navigator.clipboard.readText())).match(/http\S+#join=\S+/);

  const ben = await open(true, link);
  await wait(ben, "#team-h", /You're invited/);
  await account(ben, "Ben", "ben.carter@example.org");
  await wait(ben, "#team-code", /^\d{4} \d{4} \d{4}$/);
  shots.push(await shoot(ben));

  await rosa.fill("#team-asked li input", await ben.textContent("#team-code"));
  await rosa.evaluate(() => (document.activeElement.blur(), scrollTo(0, 0)));
  shots.push(await shoot(rosa));
  await rosa.click("#team-asked button:has-text('Approve')");
  await wait(rosa, "#team-people", /Ben Volunteer/);
  await rosa.click("#team-record summary");
  await wait(rosa, "#team-record", /approved Ben/);
  await top(rosa, ".box:has(> #team-people)");
  shots.push(await shoot(rosa));
  await row("security", shots);
}

try {
  await Promise.all([madeUpPantry(), sharing()]);
} finally {
  await browser.close();
  server.close();
  google.close();
}
