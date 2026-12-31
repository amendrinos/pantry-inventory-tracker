// Presses every button, link, menu and box that can be reached without an account: one press at a time, each from a
// fresh start, on a phone-sized and on a laptop-sized screen. It finds them by itself, so new ones are pressed too.
// It fails for a press that nobody could tell from no press at all, for an error on the page, for a button that can't
// be pressed, and for one that it never got to. Buttons that need an account are pressed in emulator/browser.test.mjs.
// Run with: npm run test:buttons   (about 6 minutes; needs `npx playwright install chromium` once)
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { chromium } from "playwright";
import { startServer } from "../scripts/serve.mjs";

const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  laptop: { viewport: { width: 1200, height: 900 } },
};
const SCREENS = ["home", "plan", "receive", "handout", "count", "discard", "inventory", "reports", "donations", "settings", "setup", "team", "assistant", "how", "security", "more"];
const DEPTH = 5; // presses in a row

/** In the page, but out of reach here: only at the old address (app.e2e.mjs goes there), or only with an account. */
const ELSEWHERE = ["moved-backup", "prove-dialog | button | prove-dialog | Close"];
const NOT_ON = { phone: [], laptop: ["share-backup"] }; // sending a file to an app is for phones

let server;
let browser;
let base;
/** What the device has in it at the start. */
const starts = { empty: null };

before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const page = await browser.newPage();
  const saved = () => page.evaluate(() => localStorage.getItem("pantry.data.v2"));
  await page.goto(base);
  await page.click("#gs-sample");
  starts.sample = await saved();
  await goTo(page, "inventory");
  await page.locator(".itemrow", { hasText: "Peanut butter" }).first().click();
  await page.click("#item-view >> text=Put on hold");
  await page.locator("#hold-form").getByRole("button", { name: "Put on hold" }).click();
  starts["food on hold"] = await saved();
  await page.close();

  const items = Array.from({ length: 2000 }, (_, i) => ({ id: `n${i}`, name: `Thing ${i}`, category: "Other", unit: "cans", quantity: 3, lots: [{ expires: "", quantity: 3 }] }));
  starts["2,000 items"] = JSON.stringify({ schemaVersion: 4, items, transactions: [], bags: [], settings: {} });
  const recordedAt = new Date(Date.now() - 9 * 864e5).toISOString();
  const delivery = { type: "receive", itemId: "n1", itemName: "Thing 1", category: "Other", unit: "cans", delta: 1, lbs: 0, date: recordedAt.slice(0, 10), recordedAt };
  starts["no backup for a week"] = JSON.stringify({ schemaVersion: 4, items: items.slice(0, 5), transactions: Array.from({ length: 12 }, (_, i) => ({ ...delivery, id: `t${i}` })), bags: [], settings: {} });
});
after(async () => {
  await browser?.close();
  server?.close();
});

// ---------- places that take more than a few presses to get to ----------
const goTo = (page, screen) => page.evaluate((s) => (location.hash = s), screen);

const setUp = (steps) => async (page) => {
  for (let step = 1; step <= steps; step++) {
    if (step === 3) await page.click("#setup-usual");
    await page.click("#setup-next");
  }
};
async function scanUnknown(page) {
  await page.click("#log-scan");
  await page.fill("#scan-manual", "036000291452");
  await page.press("#scan-manual", "Enter");
}
async function typeList(page) {
  await page.click("#log-type");
  await page.fill("#log-text", "12 peanut butter, 6 dragon fruit jam, beans");
  await page.click("#log-read");
}
async function leaveDelivery(page) {
  await page.locator("#log-rows .stepper button").nth(1).click();
  await goTo(page, "home");
}
async function connect(page) {
  await page.fill("#ai-key", "sk-ant-test-0123456789");
  await page.click("#ai-connect-btn");
  await page.waitForSelector("#ai-on:not([hidden])");
}
const ask = (question) => async (page) => {
  await connect(page);
  await page.fill("#ai-question", question);
  await page.click("#ai-ask");
};
async function getAnswer(page) {
  await ask("What first?")(page);
  await page.waitForSelector("#ai-chat li");
}
async function leaveReading(page) {
  await connect(page);
  await page.fill("#ai-delivery", "6 tahini");
  await page.evaluate(() => {
    document.querySelector("#ai-read").click();
    location.hash = "home";
  });
  await page.waitForSelector("#toast:not([hidden])");
  await goTo(page, "assistant");
}
const PLACES = [
  ...[1, 2, 3, 4, 5].map((n) => ({ place: `setup, step ${n + 1}`, start: "empty", screen: "setup", go: setUp(n) })),
  { place: "setup, finished", start: "empty", screen: "setup", go: setUp(6) },
  { place: "a new barcode in a delivery", start: "sample", screen: "receive", go: scanUnknown },
  { place: "a new barcode in a count", start: "sample", screen: "count", go: scanUnknown },
  { place: "a typed list with odd lines", start: "sample", screen: "receive", go: typeList },
  { place: "an unfinished delivery", start: "sample", screen: "receive", go: leaveDelivery },
  { place: "bags for 200 households", start: "sample", screen: "plan", go: (page) => page.fill("#bag-households", "200") },
  { place: "a report for other dates", start: "sample", screen: "reports", go: (page) => page.selectOption("#report-preset", "custom") },
  { place: "a long inventory", start: "2,000 items", screen: "inventory" },
  { place: "a delivery with a long inventory", start: "2,000 items", screen: "receive" },
  { place: "a reminder to save a backup", start: "no backup for a week", screen: "home" },
  { place: "Claude, connected", start: "sample", screen: "assistant", go: connect },
  { place: "Claude, thinking", start: "sample", screen: "assistant", go: ask("A slow question") },
  { place: "Claude, with an answer", start: "sample", screen: "assistant", go: getAnswer },
  { place: "Claude, with a delivery read while they were elsewhere", start: "sample", screen: "assistant", go: leaveReading },
  { place: "Claude, for a letter", start: "sample", screen: "assistant", go: async (page) => (await connect(page), await goTo(page, "donations")) },
];

/** Answers in place of Claude. Everything else outside this computer is out of reach. */
async function outside(route) {
  const request = route.request();
  if (!request.url().startsWith("https://api.anthropic.com/")) return route.abort();
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": request.headers()["access-control-request-headers"] || "*", "access-control-allow-methods": "*" };
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
  const model = "claude-opus-5-6";
  if (request.method() === "GET") return route.fulfill({ headers, json: { id: model, type: "model", display_name: "Claude" } });
  const asked = request.postDataJSON();
  if (JSON.stringify(asked.messages).includes("A slow question")) return undefined; // never answered
  const line = { seen: "tahini", item_id: "", name: "Tahini (16 oz)", quantity: 6, unit: "jars", category: "Other", expires: "", sure: true };
  const text = asked.output_config?.format ? JSON.stringify({ lines: [line], unreadable: [] }) : asked.tools ? "Give out the apples first." : "Dear friends, could you help?";
  const usage = { input_tokens: 2000, output_tokens: 200 };
  return route.fulfill({ headers, json: { id: "msg_1", type: "message", role: "assistant", model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage } });
}

/** Runs in the page: finds what can be pressed, and tells what a press changed. */
function inPage() {
  const did = []; // what leaves no mark on the page
  window.print = () => did.push("printed");
  const copy = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = (text) => (did.push("copied"), copy(text));
  if (screen.width < 700) {
    navigator.canShare = () => true;
    navigator.share = async () => void did.push("shared");
  }

  const ANY = "button, a[href]:not([download]), summary, select, input:not([type=hidden]), textarea";
  const CHOSEN = "[aria-current]:not([aria-current=false]), [aria-pressed=true], [aria-selected=true], [type=radio]:checked";
  let controls = [];
  const label = (n) => (n.getAttribute("aria-label") || n.labels?.[0]?.innerText || n.placeholder || n.innerText || n.name || "").replace(/\s+/g, " ").trim();
  /** Greyed out, or already chosen: there may be another place where it can do something. */
  const idle = (n) => n.disabled || n.matches(CHOSEN) || (n.options && [...n.options].filter((o) => !o.disabled).length < 2);
  function list() {
    const foods = [...(JSON.parse(localStorage.getItem("pantry.data.v2"))?.items || []), ...window.PantryCatalog].map((i) => i.name).sort((a, b) => b.length - a.length);
    /** The same button for another food, amount or date is not another button. */
    const general = (text) => foods.reduce((t, f) => t.split(f).join("FOOD"), text).replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, "MONTH").replace(/\d[\d,.:/]*/g, "#").replace(/\s/g, "");
    return controls.map((n, at) => {
      const place = n.closest("dialog, section.panel, header, nav, footer, #toast, #banner");
      const kind = n.tagName === "INPUT" ? n.type : n.tagName.toLowerCase();
      const near = (n.id || n.parentElement.closest("[id]")?.id || "").replace(/\d+/g, "#");
      const key = [place?.id || place?.tagName, kind, near, n.matches(".itemrow") ? "FOOD" : general(label(n))].join(" | ");
      return { at, key, kind, id: n.id, label: label(n).slice(0, 80), href: n.getAttribute("href") || "", ready: !idle(n) };
    });
  }
  /** What someone can press now. */
  window.look = () => {
    const from = [...document.querySelectorAll("dialog[open]")].pop() || document;
    controls = [...from.querySelectorAll(ANY)].filter((n) => n.checkVisibility({ visibilityProperty: true }) && n.getClientRects().length);
    return list();
  };
  /** Everything in the page itself, also what isn't showing. The menu is left out: what fits in it depends on the screen. */
  window.lookEverywhere = () => {
    controls = [...document.querySelectorAll(ANY)].filter((n) => !n.closest("nav"));
    return list();
  };
  window.control = (at) => controls[at];

  const state = () => ({
    screen: location.hash,
    windows: [...document.querySelectorAll("dialog[open]")].map((d) => d.id).join(),
    text: document.body.innerText,
    values: [...document.querySelectorAll("input, select, textarea")].map((n) => (/checkbox|radio/.test(n.type) ? n.checked : n.value)).join("\n"),
    folds: [...document.querySelectorAll("details")].map((d) => d.open).join(),
    marks: [...document.querySelectorAll("[aria-pressed], [aria-current], [aria-selected], [aria-expanded]")].map((n) => ["pressed", "current", "selected", "expanded"].map((a) => n.getAttribute(`aria-${a}`)).join()).join("\n"),
  });
  let was;
  let used; // where the keyboard may be after a press that did nothing: where it was, or on the button itself
  window.remember = (at) => {
    was = state();
    used = [document.activeElement, controls[at], document.body, null];
    did.length = 0;
  };
  window.changes = () => {
    if (!was) return ["another page"];
    const is = state();
    return [...Object.keys(is).filter((k) => is[k] !== was[k]), ...did, ...(used.includes(document.activeElement) ? [] : ["focus"])];
  };
  /** Wait until the page has stopped changing. */
  window.settled = () =>
    new Promise((done) => {
      const end = () => (watch.disconnect(), done());
      let timer = setTimeout(end, 80);
      const watch = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(end, 80);
      });
      watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      setTimeout(end, 1500);
    });
}

const VALUES = { date: ["2027-03-01", "2027-03-02"], number: ["8", "9"], email: ["someone@example.org", "other@example.org"], password: ["beans rice corn peas", "corn rice"] };

/** Press a button or link, pick something else from a menu, or fill in a box. Returns what changed. */
async function press(page, control, notes) {
  const it = (await page.evaluateHandle((at) => window.control(at), control.at)).asElement();
  await page.evaluate((at) => window.remember(at), control.at);
  notes.length = 0;
  if (control.href === "#main") await it.press("Enter"); // the link to skip the menu shows only when the keyboard gets to it
  else if (/^(button|submit|a|summary|checkbox|radio|file)$/.test(control.kind)) await it.click();
  else if (control.kind === "select") await it.selectOption(await it.evaluate((n) => [...n.options].find((o) => !o.disabled && o.value !== n.value).value));
  else {
    const is = await it.inputValue();
    await it.fill((VALUES[control.kind] || ["rice", "corn"]).find((v) => v !== is));
  }
  for (const end = Date.now() + 1500; ; await page.waitForTimeout(25)) {
    const changed = [...notes, ...(await page.evaluate(() => window.changes()))];
    if (!changed.length && Date.now() < end) continue;
    await page.evaluate(() => window.settled());
    return changed;
  }
}

async function crawl(size) {
  const queue = [...["empty", "sample", "food on hold"].flatMap((start) => SCREENS.map((screen) => ({ start, screen }))), ...PLACES].map((job) => ({ ...job, path: [] }));
  const pressed = new Map(); // key → control
  const seen = new Map(); // also what is greyed out
  const problems = [];
  let busy = 0;

  /** A new window, at the place where this job starts. */
  async function open(job) {
    const data = starts[job.start];
    const context = await browser.newContext({
      ...SIZES[size],
      serviceWorkers: "block",
      permissions: ["camera", "clipboard-read", "clipboard-write"],
      storageState: { cookies: [], origins: data ? [{ origin: new URL(base).origin, localStorage: [{ name: "pantry.data.v2", value: data }] }] : [] },
    });
    context.setDefaultTimeout(5000);
    await context.addInitScript(inPage);
    await context.route((url) => /^https?:$/.test(url.protocol) && !url.href.startsWith(base), outside);
    const page = await context.newPage();
    const errors = [];
    const notes = []; // what a press did outside the page
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !m.text().includes("net::ERR_FAILED") && errors.push(m.text()));
    page.on("dialog", (d) => (errors.push(`a box of the browser itself: ${d.message()}`), d.dismiss()));
    page.on("download", () => notes.push("saved a file"));
    page.on("filechooser", () => notes.push("asked for a file"));
    const opened = { page, errors, notes, close: () => context.close() };
    try {
      await page.goto(`${base}#${job.screen}`);
      await page.waitForSelector("section.panel:not([hidden])");
      await job.go?.(page);
      await page.evaluate(() => window.settled());
      for (const step of job.path) await press(page, await find(page, step), notes);
      return opened;
    } catch (e) {
      await opened.close();
      throw e;
    }
  }
  async function find(page, wanted) {
    const same = (await page.evaluate(() => window.look())).filter((c) => c.key === wanted.key && c.ready);
    assert.ok(same.length, `“${wanted.label}” isn't there a second time`);
    return same.find((c) => c.label === wanted.label) || same[0];
  }

  /** Press one thing. Returns what's wrong, if anything. */
  async function tryOut(job, control) {
    if (/^(https|mailto):/.test(control.href)) return ""; // leads away from the app
    let opened;
    try {
      opened = await open(job);
      const { page, errors, notes } = opened;
      const changed = await press(page, await find(page, control), notes);
      if (errors.length) return errors.join("; ");
      if (!changed.length) return "nothing happens";
      if (job.path.length < DEPTH && (await page.evaluate(() => window.look())).some((c) => c.ready && !pressed.has(c.key))) queue.push({ ...job, path: [...job.path, control] });
      return "";
    } catch (e) {
      return e.message.split("\n")[0];
    } finally {
      await opened?.close();
    }
  }

  async function pressAll(job) {
    const where = [job.start, job.place || job.screen, ...job.path.map((p) => `“${p.label}”`)].join(", ");
    let controls;
    try {
      const { page, close } = await open(job);
      controls = await page.evaluate(() => window.look());
      await close();
    } catch (e) {
      return problems.push(`${where}: ${e.message.split("\n")[0]}`);
    }
    for (const control of controls) {
      seen.set(control.key, control);
      if (!control.ready || pressed.has(control.key)) continue;
      pressed.set(control.key, control);
      // On a busy computer a press can come too early. Twice in a row is no accident.
      const wrong = (await tryOut(job, control)) && (await tryOut(job, control));
      if (wrong) problems.push(`${where}: “${control.label}” (${control.kind}): ${wrong}`);
    }
    return undefined;
  }
  async function worker() {
    while (queue.length || busy) {
      const job = queue.shift();
      if (!job) await new Promise((done) => setTimeout(done, 50));
      else {
        busy++;
        await pressAll(job);
        busy--;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism()) }, worker));

  const { page, close } = await open({ start: "empty", screen: "home", path: [] });
  const ids = new Set([...pressed.values()].map((c) => c.id));
  const known = (c) => (c.id ? ids.has(c.id) : pressed.has(c.key));
  const missed = [...(await page.evaluate(() => window.lookEverywhere())), ...seen.values()].filter((c) => !known(c)).map((c) => c.id || c.key);
  await close();
  return { pressed: pressed.size, problems, missed: [...new Set(missed)].sort() };
}

describe("every button, link, menu and box does something", () => {
  for (const size of Object.keys(SIZES)) {
    test(`on a ${size}`, async (t) => {
      const { pressed, problems, missed } = await crawl(size);
      t.diagnostic(`${pressed} different ones pressed`);
      assert.deepEqual(problems, []);
      assert.deepEqual(missed, [...ELSEWHERE, ...NOT_ON[size]].sort(), "never pressed");
    });
  }
});
