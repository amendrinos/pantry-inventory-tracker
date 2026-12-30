// The Claude assistant, against a stand-in for the service. No key and no network are used, so this
// shows that the requests, the limits and the error handling are right. It can't show how good the
// real answers are.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const A = require("../assistant.js");
const L = require("../logic.js");
const P = require("../plan.js");
const sample = require("../sample-data.js");
const { normalizeSettings } = require("../storage.js");

vm.runInThisContext(readFileSync(join(__dirname, "../vendor/anthropic-sdk.min.js"), "utf8"));
const sdk = globalThis.PantryAnthropic;

const NOW = new Date(2026, 11, 28, 10);
const freeze = (o) => {
  Object.values(o).forEach((v) => v && typeof v === "object" && freeze(v));
  return Object.freeze(o);
};
function pantry() {
  const data = { ...sample(NOW), settings: normalizeSettings({ pantryName: "Test Pantry" }) };
  data.items[0].notes = "SECRET-NOTE";
  data.transactions[0].note = "SECRET-NOTE";
  data.transactions[0].by = "SECRET-NAME";
  freeze(data);
  const plan = P.build(data, NOW);
  return { data: () => data, plan: () => plan, now: () => NOW };
}
const tool = (name, ctx) => A.tools(ctx).find((t) => t.name === name);

/** A service that gives these replies in order and keeps what it was sent. */
function service(...replies) {
  const sent = [];
  const fetch = async (url, init) => {
    const reply = replies[Math.min(sent.length, replies.length - 1)];
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    const { status = 200, body } = reply;
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_test" } });
  };
  return { sent, client: new sdk.Anthropic({ apiKey: "sk-ant-test-key-000", dangerouslyAllowBrowser: true, maxRetries: 0, fetch }) };
}
const message = (content, stop_reason = "end_turn") => ({
  body: { id: "msg_1", type: "message", role: "assistant", model: A.MODEL, content, stop_reason, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
});
const text = (t) => [{ type: "text", text: t }];
const use = (name, input, id = "toolu_1") => [{ type: "tool_use", id, name, input }];

test("Claude's tools only read: they work on frozen data and there is none that writes", () => {
  const ctx = pantry();
  assert.deepEqual(A.tools(ctx).map((t) => t.name), ["look_up_items", "item_history", "activity_report", "plan_bags"]);
  for (const filter of ["all", "out_or_low", "past_date", "wont_be_used_in_time"]) assert.ok(tool("look_up_items", ctx).run({ words: "", filter }).found > 0, filter);
  tool("item_history", ctx).run({ item_id: ctx.data().items[3].id });
  tool("activity_report", ctx).run({ from: "2026-12-01", to: "2026-12-28" });
  tool("plan_bags", ctx).run({ households: 12 });
});

test("what the tools send leaves out notes and the names of volunteers", () => {
  const ctx = pantry();
  const all = [
    tool("look_up_items", ctx).run({ words: "", filter: "all" }),
    tool("item_history", ctx).run({ item_id: ctx.data().items[0].id }),
    tool("activity_report", ctx).run({ from: "2026-01-01", to: "2026-12-31" }),
    tool("plan_bags", ctx).run({ households: 5 }),
    A.system(ctx),
  ];
  assert.doesNotMatch(JSON.stringify(all), /SECRET/);
});

test("the tools give the same numbers as the screens", () => {
  const ctx = pantry();
  const r = ctx.plan().rows.find((x) => x.order > 0 && x.forecast.weeks >= 3);
  const [found] = tool("look_up_items", ctx).run({ words: r.item.name, filter: "all" }).items.filter((i) => i.id === r.item.id);
  assert.equal(found.on_hand, r.item.quantity);
  assert.equal(found.suggested_order, r.order);
  assert.equal(found.days_left, Math.floor(r.days));
});

test("Claude is told which food is on hold, that only people can decide about it, and that a visit isn't a household", () => {
  const data = { ...sample(NOW), settings: normalizeSettings({}) };
  const i = data.items.findIndex((x) => L.lotsOf(x).length > 1 && x.dateType !== "use-by");
  const before = data.items[i];
  const [lot] = L.lotsOf(before);
  data.items[i] = L.withHolds(before, [{ expires: lot.expires, why: "Recalled", note: "SECRET-NOTE", since: "2026-12-27" }]);
  freeze(data);
  const plan = P.build(data, NOW);
  const ctx = { data: () => data, plan: () => plan, now: () => NOW };
  const { found, items } = tool("look_up_items", ctx).run({ words: "", filter: "on_hold" });
  assert.equal(found, 1);
  assert.deepEqual(items[0].on_hold, [{ quantity: lot.quantity, best_by: lot.expires, why: "Recalled", since: "2026-12-27" }]);
  assert.equal(items[0].usable, before.quantity - lot.quantity);
  assert.doesNotMatch(JSON.stringify(items), /SECRET/);
  assert.match(A.system(ctx), /on hold must not be handed out/);
  const report = tool("activity_report", ctx).run({ from: "2026-12-01", to: "2026-12-28" });
  assert.ok(report.visits > 0);
  assert.equal("households" in report, false);
});

test("input a model could get wrong is refused with a reason, not guessed at", () => {
  const ctx = pantry();
  assert.throws(() => tool("item_history", ctx).run({ item_id: "nope" }), /look_up_items/);
  assert.throws(() => tool("activity_report", ctx).run({ from: "2026-02-30", to: "soon" }), /YYYY-MM-DD/);
  for (const households of [0, -4, 501, "lots", undefined]) assert.throws(() => tool("plan_bags", ctx).run({ households }), /1 to 500/);
  assert.doesNotThrow(() => tool("look_up_items", ctx).run(undefined));
  assert.doesNotThrow(() => A.tools(ctx).forEach((t) => t.say(undefined)));
});

test("a question goes out, the look-up is answered from the pantry, and the answer comes back", async () => {
  const ctx = pantry();
  const { client, sent } = service(message(use("look_up_items", { words: "tuna", filter: "all" }), "tool_use"), message(text("You're out of tuna.")));
  const steps = [];
  const r = await A.ask({ client, sdk, ctx, question: " How much tuna? ", history: [{ question: "Hi", answer: "Hello." }], onStep: (s) => steps.push(s) });
  assert.equal(r.answer, "You're out of tuna.");
  assert.deepEqual(steps, ["Looking up “tuna”"]);
  assert.equal(sent.length, 2);
  const [first, second] = sent;
  assert.equal(new URL(first.url).origin, "https://api.anthropic.com");
  assert.equal(first.headers.get("authorization"), "Bearer sk-ant-test-key-000");
  assert.match(first.headers.get("anthropic-beta"), /server-side-fallback-2026-07-01/);
  assert.equal(first.body.model, "claude-opus-5-6");
  assert.equal(first.body.fallbacks, "default");
  assert.equal(first.body.thread, undefined);
  assert.deepEqual(first.body.output_config, { effort: "medium" });
  assert.deepEqual(first.body.messages, [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello." }, { role: "user", content: "How much tuna?" }]);
  assert.doesNotMatch(JSON.stringify(first.body.tools), /"(say|run)"/);
  const result = second.body.messages.at(-1).content[0];
  assert.equal(result.type, "tool_result");
  assert.equal(JSON.parse(result.content).items[0].name, "Canned tuna");
  // Two replies of 1,000 tokens in and 100 out, at $4 and $20 a million.
  assert.ok(Math.abs(r.cost - 0.012) < 1e-9);
});

test("a look-up that fails is reported to Claude, who can try again", async () => {
  const { client, sent } = service(message(use("plan_bags", { households: 9999 }), "tool_use"), message(text("How many households?")));
  await A.ask({ client, sdk, ctx: pantry(), question: "Plan bags" });
  const result = sent[1].body.messages.at(-1).content[0];
  assert.equal(result.is_error, true);
  assert.match(JSON.stringify(result.content), /1 to 500/);
});

test("replies that can't be used end in plain words", async () => {
  const ctx = pantry();
  const asked = (reply) => A.ask({ client: service(reply).client, sdk, ctx, question: "Hello?" }).then(() => null, (e) => A.explain(e, sdk));
  assert.match(await asked(message([], "refusal")), /declined/);
  assert.match(await asked(message(text("Half an ans"), "max_tokens")), /too long/);
  assert.match(await asked(message([], "end_turn")), /empty/);
  assert.match(await asked(message(use("look_up_items", { words: "", filter: "all" }), "tool_use")), /too many steps/);
  const failure = (status, m = "x") => asked({ status, body: { type: "error", error: { type: "api_error", message: m } } });
  assert.match(await failure(401), /wasn't accepted/);
  assert.match(await failure(429), /Wait a minute/);
  assert.match(await failure(529), /having trouble/);
  assert.match(await failure(400, "Something specific"), /Something specific/);
  const offline = new sdk.Anthropic({ apiKey: "sk-ant-test-key-000", dangerouslyAllowBrowser: true, maxRetries: 0, fetch: async () => { throw new TypeError("Failed to fetch"); } });
  assert.match(await A.ask({ client: offline, sdk, ctx, question: "Hi" }).then(() => "", (e) => A.explain(e, sdk)), /internet connection/);
  await assert.rejects(A.ask({ client: offline, sdk, ctx, question: "  " }), /Type a question/);
});

test("a delivery slip becomes lines to check, matched to what the pantry tracks", async () => {
  const ctx = pantry();
  const corn = ctx.data().items.find((i) => i.name === "Canned corn");
  const reply = {
    lines: [
      { seen: "3 cs corn", item_id: corn.id, name: "Canned corn", quantity: 72, unit: "cans", category: "Canned vegetables", expires: "2028-03-01", sure: true },
      { seen: "tahini?", item_id: "", name: "Tahini (16 oz)", quantity: 0, unit: "jars", category: "Other", expires: "2028-02-31", sure: false },
      { seen: "x", item_id: "made-up-id", name: "Rice", quantity: -5, unit: "", category: "Nonsense", expires: "", sure: true },
      { seen: "blank", item_id: "", name: "  ", quantity: 3, unit: "", category: "Other", expires: "", sure: true },
    ],
    unreadable: ["smudged line"],
  };
  const { client, sent } = service(message(text(JSON.stringify(reply))));
  const r = await A.readDelivery({ client, ctx, text: "3 cs corn", image: { type: "image/jpeg", data: "AAAA" } });
  assert.equal(r.lines.length, 3);
  assert.deepEqual([r.lines[0].itemId, r.lines[0].quantity, r.lines[0].expires, r.lines[0].unsure], [corn.id, 72, "2028-03-01", false]);
  assert.deepEqual([r.lines[1].itemId, r.lines[1].counted, r.lines[1].expires], ["", false, ""]); // no such day, so no date
  assert.deepEqual([r.lines[2].itemId, r.lines[2].suggestion.category, r.lines[2].counted], ["", "Other", false]);
  assert.deepEqual(r.dropped, ["smudged line"]);
  const { body } = sent[0];
  assert.equal(body.messages[0].content[0].source.data, "AAAA");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.tools, undefined, "reading a slip needs no tools, so it gets none");
});

test("the delivery schema keeps to what the service accepts", () => {
  (function check(s) {
    if (s.type === "object") {
      assert.equal(s.additionalProperties, false);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
      Object.values(s.properties).forEach(check);
    }
    if (s.type === "array") check(s.items);
  })(A.DELIVERY_SCHEMA);
  assert.deepEqual(A.DELIVERY_SCHEMA.properties.lines.items.properties.category.enum, L.CATEGORIES);
});

test("a reply that isn't the right shape never becomes lines", async () => {
  const ctx = pantry();
  await assert.rejects(A.readDelivery({ client: service(message(text("Sure! Here you go"))).client, ctx, text: "corn" }), /wrong shape/);
  await assert.rejects(A.readDelivery({ client: service(message([], "schema_enforcement_failed")).client, ctx, text: "corn" }), /wrong shape/);
  await assert.rejects(A.readDelivery({ client: null, ctx, text: " " }), /Add a photo/);
  assert.deepEqual(A.toLines({ lines: "no", unreadable: null }, []), { lines: [], dropped: [] });
});

test("a rewritten letter is checked for numbers it lost", async () => {
  const { client } = service(message(text("Dear friends, we need 77 cans of tuna.")));
  const r = await A.writeRequest({ client, prompt: "Rewrite this" });
  assert.deepEqual(A.lostNumbers("We need 77 cans of tuna and 1,200 lbs of rice by 9am", r.text), ["1200", "9"]);
  assert.deepEqual(A.lostNumbers("We need 1,200 lbs", "About 1200 lbs, please"), []);
});
