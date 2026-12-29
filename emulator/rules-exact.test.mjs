// One thing wrong at a time.
//
// Each case starts from a request the access rules allow and spoils exactly one
// thing about it, so a refusal can only come from the condition being tested.
// The unspoiled request goes last, to prove that it really was allowed.
// mutate-rules.mjs checks that no condition in firestore.rules is left out.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, Vault, asker, bytes, member, nextKey, pantry, person } from "./helpers.mjs";

const docs = `projects/${CONFIG.projectId}/databases/(default)/documents`;
const MIN = 60;
const DAY = 86400;
const text = (v) => ({ stringValue: v });
const num = (v) => ({ integerValue: String(v) });
const flag = (v) => ({ booleanValue: v });
const time = (ms) => ({ timestampValue: new Date(ms).toISOString() });
const blob = (...b) => ({ bytesValue: Buffer.from(b).toString("base64") });
const long = (n) => ({ bytesValue: Buffer.alloc(n).toString("base64") });
const map = (fields) => ({ mapValue: { fields } });
const list = (...values) => ({ arrayValue: { values } });

const ask = (who, path, body, method = body ? "POST" : "GET") =>
  fetch(`${CONFIG.storageHost}/v1/${docs}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.idToken}` }, body: body && JSON.stringify(body) });
const send = async (...args) => (await ask(...args)).status;
/** The log entry that someone's record points at. */
const lastEntry = async (lead, space, uid) => (await (await ask(lead, `/pantries/${space}/members/${uid}`)).json()).fields.log.stringValue;
const drop = (who, path) => send(who, path, null, "DELETE");
/** Save several things in one step. `set` is { name: { path, fields, only, stamp } or { path, gone } }, where `only` limits which fields change. */
const save = (who, set) =>
  send(who, ":commit", {
    writes: Object.values(set).map(({ path, fields, only, stamp, gone }) =>
      gone
        ? { delete: docs + path }
        : {
            update: { name: docs + path, fields },
            ...(only ? { updateMask: { fieldPaths: only } } : {}),
            ...(stamp ? { updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }] } : {}),
          }
    ),
  });
/** Try every spoiled version of what `make` builds, then the real thing. A case is [why, spoil, as someone else]. */
async function exactly(who, make, cases) {
  for (const [why, spoil, as] of cases) {
    const set = make();
    const other = spoil && spoil(set);
    assert.equal(await save(as || who, other?.replaced || set), 403, why);
  }
  assert.equal(await save(who, make()), 200, "the unspoiled request");
}
const replaced = (set) => ({ replaced: set });
/** A case for each field left out. */
const missing = (name, fields) => fields.map((f) => [`${name} without ${f}`, (s) => void delete s[name].fields[f]]);

// ---------- the pieces ----------
const entry = (space, id, by, act, who = by) => ({ path: `/pantries/${space}/log/${id}`, fields: { by: text(by), act: text(act), who: text(who) }, stamp: true });
const record = (space, m, more) => ({
  path: `/pantries/${space}/members/${m.me.uid}`,
  fields: { role: text("waiting"), email: text(m.me.email), pub: blob(...m.keys.pub), invite: text(""), name: blob(), k: num(0), welcome: blob(), ...more },
});
const change = (space, uid, fields) => ({ path: `/pantries/${space}/members/${uid}`, fields, only: Object.keys(fields) });
const FIELDS = ["role", "email", "pub", "invite", "name", "k", "welcome", "log"];
const PUB = blob(...new Uint8Array(65).fill(4));

describe("one thing wrong at a time", { concurrency: 4 }, () => {
  test("starting a pantry", async () => {
    const a = await person("lead", { approved: true });
    const { uid } = a.me;
    const begin = (space) => {
      const id = Vault.newId();
      return {
        pantry: { path: `/pantries/${space}`, fields: { owner: text(uid), epoch: num(1), two: flag(false), closing: text("") } },
        member: record(space, a, { role: text("lead"), name: blob(1), k: num(1), log: text(id) }),
        key: { path: `/pantries/${space}/epochs/1`, fields: { prev: blob(), boxes: map({ [uid]: blob(1) }) } },
        entry: entry(space, id, uid, "start"),
      };
    };
    const space = Vault.newSpace();
    await exactly(a, () => begin(space), [
      ["owned by someone else", (s) => void (s.pantry.fields.owner = text("someone"))],
      ["starting at another key", (s) => void (s.pantry.fields.epoch = num(5))],
      ["already closing", (s) => void (s.pantry.fields.closing = text(uid))],
      ["something extra", (s) => void (s.pantry.fields.note = text("x"))],
      ["a name that could be guessed", () => replaced(begin("oak-street"))],
      ["no coordinator", (s) => void (delete s.member, delete s.entry)],
      ["only a volunteer", (s) => void (s.member.fields.role = text("member"))],
      ["no key", (s) => void delete s.key],
      ["a key they can't open", (s) => void (s.key.fields.boxes = map({ someone: blob(1) }))],
      ["copies of the key in the wrong form", (s) => void (s.key.fields.boxes = list(text(uid)))],
      ["a second key", (s) => void (s.more = { ...s.key, path: `/pantries/${space}/epochs/2` })],
      ["not in the log", (s) => void delete s.entry],
      ["in the log as something else", (s) => void (s.entry.fields.act = text("ask"))],
      ["a long invite", (s) => void (s.member.fields.invite = text("x".repeat(21)))],
      ["an invite in the wrong form", (s) => void (s.member.fields.invite = blob(1))],
      ["a sign-in from last month", null, a.aged(31 * DAY)],
      ["an unconfirmed email", null, a.as((t) => void (t.email_verified = false))],
      ...missing("pantry", ["owner", "epoch", "two", "closing"]),
      ...missing("member", FIELDS),
      ...missing("key", ["prev", "boxes"]),
    ]);
  });

  test("a record or a key in a pantry that doesn't exist", async () => {
    const a = await person("someone");
    const space = Vault.newSpace();
    const id = Vault.newId();
    assert.equal(await save(a, { member: record(space, a, { role: text("lead"), log: text(id) }), entry: entry(space, id, a.me.uid, "start") }), 403);
    assert.equal(await save(a, { key: { path: `/pantries/${space}/epochs/1`, fields: { prev: blob(), boxes: map({ [a.me.uid]: blob(1) }) } } }), 403);
  });

  test("asking to join", async () => {
    const p = await pantry();
    const [m, other] = [await person("vol"), await person("other")];
    const joining = (id = Vault.newId()) => ({ member: record(p.space, m, { invite: text(p.invite), log: text(id) }), entry: entry(p.space, id, m.me.uid, "ask") });
    await exactly(m, joining, [
      ["for someone else", (s) => void ((s.member.path = `/pantries/${p.space}/members/${other.me.uid}`), (s.entry.fields.who = text(other.me.uid)))],
      ["with someone else's email", (s) => void (s.member.fields.email = text(other.me.email))],
      ["with an unconfirmed email", null, m.as((t) => void (t.email_verified = false))],
      ["with a sign-in from last month", null, m.aged(31 * DAY)],
      ["as a volunteer already", (s) => void (s.member.fields.role = text("member"))],
      ["with another invite", (s) => void (s.member.fields.invite = text(Vault.newId()))],
      ["not in the log", (s) => void delete s.entry],
      ["in the log as something else", (s) => void (s.entry.fields.act = text("approve"))],
      ["in the log under someone else's name", (s) => void (s.entry.fields.by = text(other.me.uid))],
      ["in the log with something extra", (s) => void (s.entry.fields.note = text("x"))],
      ["in the log under a made-up name", () => replaced(joining("short"))],
      ["something extra", (s) => void (s.member.fields.note = text("x"))],
      ["a key in the wrong form", (s) => void (s.member.fields.pub = text("x".repeat(65)))],
      ["a key of the wrong size", (s) => void (s.member.fields.pub = long(64))],
      ["a name in the wrong form", (s) => void (s.member.fields.name = text("Ben"))],
      ["a huge name", (s) => void (s.member.fields.name = long(401))],
      ["a key number in the wrong form", (s) => void (s.member.fields.k = text("1"))],
      ["a welcome in the wrong form", (s) => void (s.member.fields.welcome = text("x"))],
      ["a huge welcome", (s) => void (s.member.fields.welcome = long(601))],
      ...missing("member", FIELDS),
      ...missing("entry", ["by", "act", "who"]),
      ["in the log with no time", (s) => void (s.entry.stamp = false)],
    ]);
    // A closed invite has no code. Nobody can use that to get in.
    const q = await pantry();
    assert.equal(await save(q.lead, { invite: { path: `/pantries/${q.space}/invite/now`, fields: { id: text(""), until: time(Date.now() + 7 * DAY * 1000), code: blob(), k: num(1) } } }), 200);
    const id = Vault.newId();
    assert.equal(await save(m, { member: record(q.space, m, { log: text(id) }), entry: entry(q.space, id, m.me.uid, "ask") }), 403, "with no invite at all");
  });

  test("asking again when already on the team", async () => {
    const p = await pantry();
    const [m, other] = [await member(p), await member(p, "other")];
    const old = await lastEntry(p.lead, p.space, m.me.uid);
    const again = (by = m.me.uid) => {
      const id = Vault.newId();
      return { member: record(p.space, m, { invite: text(p.invite), log: text(id) }), entry: entry(p.space, id, by, "ask", m.me.uid) };
    };
    await exactly(m, again, [
      ["to be made a coordinator", (s) => void (s.member.fields.role = text("lead"))],
      ["to stay a volunteer", (s) => void (s.member.fields.role = text("member"))],
      ["by someone else, to push them out", () => replaced(again(other.me.uid)), other],
      ["by a coordinator, to push them out", () => replaced(again(p.lead.me.uid)), p.lead],
      ["pointing at an old log entry", (s) => void ((s.member.fields.log = text(old)), delete s.entry)],
    ]);
    assert.equal((await p.lead.cloud.membership(p.space, m.me.uid)).role, "waiting");
  });

  test("your own name, your own new key, and leaving", async () => {
    const p = await pantry();
    const [m, other, w] = [await member(p), await member(p, "other"), await asker(p, "waiting")];
    const { uid } = m.me;
    await exactly(m, () => ({ member: change(p.space, uid, { name: blob(1), k: num(1), welcome: blob() }) }), [
      ["with a sign-in from last month", null, m.aged(31 * DAY)],
      ["with an unconfirmed email", null, m.as((t) => void (t.email_verified = false))],
      ["someone else's", null, other],
      ["while waiting", () => replaced({ member: change(p.space, w.me.uid, { name: blob(1), k: num(1), welcome: blob() }) }), w],
    ]);
    const rekey = (who = m, by = who) => {
      const id = Vault.newId();
      return { member: change(p.space, who.me.uid, { pub: PUB, log: text(id) }), entry: entry(p.space, id, by.me.uid, "rekey", who.me.uid) };
    };
    await exactly(m, rekey, [
      ["for someone else", () => replaced(rekey(m, other)), other],
      ["by a coordinator, to read what is sealed to them", () => replaced(rekey(m, p.lead)), p.lead],
      ["without typing the password", null, m.aged(16 * MIN)],
      ["while waiting", () => replaced(rekey(w)), w],
      ["and a promotion with it", (s) => void ((s.member.fields.role = text("lead")), s.member.only.push("role"))],
      ["without saying so in the log", (s) => void (delete s.entry, (s.member.only = ["pub"]))],
    ]);
    const mine = `/pantries/${p.space}/members/${uid}`;
    assert.equal(await drop(other, mine), 403, "deleting someone else's record");
    assert.equal(await drop(p.lead, mine), 403, "a coordinator deleting it, instead of removing them");
    assert.equal(await drop(m.as((t) => void (t.email_verified = false)), mine), 403, "leaving with an unconfirmed email");
    assert.equal(await drop(m.aged(16 * MIN), mine), 403, "leaving without typing the password");
    const goodbye = () => ({ record: { path: mine, gone: true }, entry: entry(p.space, Vault.newId(), uid, "leave") });
    await exactly(m, goodbye, [
      ["saying goodbye and staying", (s) => void delete s.record],
      ["and writing in the log that someone changed the lock", (s) => void (s.entry.fields.act = text("rotate"))],
      ["and writing something made up in the log", (s) => void (s.entry.fields.act = text("won"))],
    ]);
    assert.equal(await save(m, { entry: goodbye().entry }), 403, "saying goodbye when already gone");
    assert.equal(await drop(w.aged(16 * MIN), `/pantries/${p.space}/members/${w.me.uid}`), 200, "taking back a request doesn't need it");
    await p.lead.cloud.remove(p.space, other.me.uid, 2, await nextKey(p, [p.lead.me.uid]));
    assert.equal(await drop(other, `/pantries/${p.space}/members/${other.me.uid}`), 403, "a removed person deleting the record that says so");
  });

  test("the invite", async () => {
    const p = await pantry();
    const m = await member(p);
    const at = `/pantries/${p.space}/invite/now`;
    await exactly(p.lead, () => ({ invite: { path: at, fields: { id: text(Vault.newId()), until: time(Date.now() + 7 * DAY * 1000), code: blob(1), k: num(1) } } }), [
      ["by a volunteer", null, m],
      ["under another name", (s) => void (s.invite.path = `/pantries/${p.space}/invite/spare`)],
      ["that lasts a month", (s) => void (s.invite.fields.until = time(Date.now() + 30 * DAY * 1000))],
      ["that lasts a number", (s) => void (s.invite.fields.until = num(1))],
      ["with a short code", (s) => void (s.invite.fields.id = text("1234"))],
      ["with something extra", (s) => void (s.invite.fields.note = text("x"))],
      ["with a code in the wrong form", (s) => void (s.invite.fields.code = text("x"))],
      ["with a huge code", (s) => void (s.invite.fields.code = long(401))],
      ["with a key number in the wrong form", (s) => void (s.invite.fields.k = text("1"))],
      ...missing("invite", ["id", "until", "code", "k"]),
    ]);
    assert.equal(await drop(p.lead, at), 403, "deleting it instead of cancelling it");
  });

  test("a new key for the pantry", async () => {
    const p = await pantry();
    const m = await member(p);
    const [lead, vol] = [p.lead.me.uid, m.me.uid];
    const at = `/pantries/${p.space}`;
    const turn = (n = 2) => ({
      pantry: { path: at, fields: { epoch: num(n) }, only: ["epoch"] },
      key: { path: `${at}/epochs/${n}`, fields: { prev: blob(1), boxes: map({ [lead]: blob(1), [vol]: blob(1) }) } },
    });
    const crowd = (n) => map(Object.fromEntries(Array.from({ length: n }, (_, i) => [`u${i}`, blob(1)])));
    await exactly(p.lead, turn, [
      ["by a volunteer", null, m],
      ["without typing the password", null, p.lead.aged(16 * MIN)],
      ["and a new owner with it", (s) => void ((s.pantry.fields.owner = text(vol)), s.pantry.only.push("owner"))],
      ["skipping a number", () => replaced(turn(3))],
      ["that doesn't lead back to the last one", (s) => void (s.key.fields.prev = blob())],
      ["and one for later, slipped in with it", (s) => void (s.more = { ...s.key, path: `${at}/epochs/7` })],
      ["with a way back in the wrong form", (s) => void (s.key.fields.prev = text("x"))],
      ["with a huge way back", (s) => void (s.key.fields.prev = long(401))],
      ["with something extra", (s) => void (s.key.fields.note = text("x"))],
      ["with copies for too many people", (s) => void (s.key.fields.boxes = crowd(201))],
      ...missing("key", ["prev", "boxes"]),
    ]);
    assert.equal(await save(p.lead, { pantry: { path: at, fields: { epoch: num(1) }, only: ["epoch"] } }), 403, "going back to the old one");
    const out = await person("outsider");
    const copy = (uid) => ({ key: { path: `${at}/epochs/2`, fields: { boxes: map({ [uid]: blob(2) }) }, only: [`boxes.\`${uid}\``] } });
    await exactly(p.lead, () => copy(vol), [
      ["an outsider adding a copy for themselves", () => replaced(copy(out.me.uid)), out],
      ["without typing the password", null, p.lead.aged(16 * MIN)],
      ["copies for too many people", () => replaced({ key: { path: `${at}/epochs/2`, fields: { boxes: crowd(201) }, only: ["boxes"] } })],
    ]);
    assert.equal(await save(m, copy(vol)), 200, "a volunteer replacing their own copy");
    assert.equal(await save(m, copy(lead)), 403, "a volunteer replacing someone else's");
    assert.equal(await drop(p.lead, `${at}/epochs/1`), 403, "deleting an old key");
  });

  test("the pantry's own settings", async () => {
    const p = await pantry();
    const m = await member(p);
    const at = `/pantries/${p.space}`;
    const lead = p.lead.me.uid;
    const put = (fields) => ({ pantry: { path: at, fields, only: Object.keys(fields) } });
    await exactly(p.lead.withSecond(), () => put({ two: flag(true) }), [
      ["two-step sign-in required by a volunteer who uses it", null, m.withSecond()],
      ["two-step sign-in required by someone who doesn't use it", null, p.lead],
      ["and a new owner with it", () => replaced(put({ two: flag(true), owner: text(m.me.uid) }))],
    ]);
    await exactly(p.lead.withSecond(), () => put({ closing: text(lead) }), [
      ["closing in someone else's name", () => replaced(put({ closing: text(m.me.uid) }))],
      ["closing, and a new owner with it", () => replaced(put({ closing: text(lead), owner: text(m.me.uid) }))],
    ]);
    assert.equal(await drop(p.lead.as((t) => void (t.email_verified = false)), `${at}/invite/now`), 403, "deleting with an unconfirmed email");
    assert.equal(await drop(m, `${at}/invite/now`), 403, "deleting in someone else's name");
    assert.equal(await drop(p.lead, `${at}/invite/now`), 200);
    // What is left can be read by anyone who was on the team, and by nobody before that.
    const out = await person("outsider");
    const open = await pantry();
    assert.equal(await send(out, `/pantries/${open.space}`), 403, "one that is still open");
    assert.equal(await send(out.as((t) => void (t.email_verified = false)), at), 403, "with an unconfirmed email");
    assert.equal(await send(out, at), 200);
  });

  test("letting someone in", async () => {
    const p = await pantry();
    const [w, second, out] = [await asker(p), await asker(p, "second"), await asker(p, "out")];
    await p.lead.cloud.turnAway(p.space, out.me.uid, p.by());
    const yes = (uid = w.me.uid) => {
      const id = Vault.newId();
      return {
        member: change(p.space, uid, { role: text("member"), welcome: blob(1), log: text(id) }),
        key: { path: `/pantries/${p.space}/epochs/1`, fields: { boxes: map({ [uid]: blob(2) }) }, only: [`boxes.\`${uid}\``] },
        entry: entry(p.space, id, p.lead.me.uid, "approve", uid),
      };
    };
    await exactly(p.lead, yes, [
      ["who was turned away and hasn't asked again", () => replaced(yes(out.me.uid))],
      ["with a different public key", (s) => void ((s.member.fields.pub = PUB), s.member.only.push("pub"))],
      ["with a different email", (s) => void ((s.member.fields.email = text("x@example.org")), s.member.only.push("email"))],
      ["without a welcome", (s) => void (s.member.fields.welcome = blob())],
      ["and a second person on the same log entry", (s) => {
        const also = yes(second.me.uid);
        s.member2 = { ...also.member, fields: { ...also.member.fields, log: s.member.fields.log } };
        s.key = { ...s.key, fields: { boxes: map({ [w.me.uid]: blob(2), [second.me.uid]: blob(2) }) }, only: [...s.key.only, ...also.key.only] };
      }],
    ]);
  });

  test("changing someone's role", async () => {
    const p = await pantry();
    const [m, w] = [await member(p), await asker(p, "waiting")];
    const make = (role, uid = m.me.uid) => {
      const id = Vault.newId();
      return { member: change(p.space, uid, { role: text(role), log: text(id) }), entry: entry(p.space, id, p.lead.me.uid, role, uid) };
    };
    await exactly(p.lead, () => make("lead"), [
      ["while they are still waiting", () => replaced(make("lead", w.me.uid))],
      ["to one that doesn't exist, which would lock them out quietly", () => replaced(make("remove"))],
      ["to the one they have", () => replaced(make("member"))],
      ["and their public key with it", (s) => void ((s.member.fields.pub = PUB), s.member.only.push("pub"))],
      ["without saying so in the log", (s) => void (delete s.entry, (s.member.only = ["role"]))],
    ]);
  });

  test("turning someone away", async () => {
    const p = await pantry();
    const [w, m] = [await asker(p), await member(p)];
    const no = (uid = w.me.uid) => {
      const id = Vault.newId();
      return { member: change(p.space, uid, { role: text("removed"), log: text(id) }), entry: entry(p.space, id, p.lead.me.uid, "refuse", uid) };
    };
    await exactly(p.lead, no, [
      ["who is on the team, to skip changing the key", () => replaced(no(m.me.uid))],
      ["but making them a coordinator", (s) => void (s.member.fields.role = text("lead"))],
      ["and their public key with it", (s) => void ((s.member.fields.pub = PUB), s.member.only.push("pub"))],
      ["without saying so in the log", (s) => void (delete s.entry, (s.member.only = ["role"]))],
    ]);
  });

  test("removing someone", async () => {
    const p = await pantry();
    const [m, w] = [await member(p), await asker(p, "waiting")];
    const at = `/pantries/${p.space}`;
    const lead = p.lead.me.uid;
    const out = (n, uid = m.me.uid) => {
      const id = Vault.newId();
      return {
        member: change(p.space, uid, { role: text("removed"), log: text(id) }),
        entry: entry(p.space, id, lead, "remove", uid),
        invite: { path: `${at}/invite/now`, fields: { id: text(""), until: time(0), code: blob(), k: num(0) } },
        ...(n ? { pantry: { path: at, fields: { epoch: num(n) }, only: ["epoch"] }, key: { path: `${at}/epochs/${n}`, fields: { prev: blob(1), boxes: map({ [lead]: blob(1) }) } } } : {}),
      };
    };
    // The current key was already changed without them, and removing them still has to change it again.
    await p.lead.cloud.newKey(p.space, 2, await nextKey(p, [lead]));
    await exactly(p.lead, () => out(3), [
      ["without a new key", () => replaced(out(0))],
      ["who is only waiting", () => replaced(out(3, w.me.uid))],
      ["but making them a coordinator", (s) => void (s.member.fields.role = text("lead"))],
      ["and their public key with it", (s) => void ((s.member.fields.pub = PUB), s.member.only.push("pub"))],
      ["with the invite left open", (s) => void delete s.invite],
      ["not in the log", (s) => void (delete s.entry, (s.member.only = ["role"]))],
    ]);
  });

  test("the person who started a pantry can't come back as its coordinator after leaving", async () => {
    const p = await pantry();
    const m = await member(p);
    await p.lead.cloud.setRole(p.space, m.me.uid, "lead", p.by());
    await p.lead.cloud.leave(p.space, p.lead.me.uid, Vault.newId());
    const id = Vault.newId();
    assert.equal(await save(p.lead, { member: record(p.space, p.lead, { role: text("lead"), log: text(id) }), entry: entry(p.space, id, p.lead.me.uid, "start") }), 403);
    assert.equal(await p.lead.cloud.membership(p.space, p.lead.me.uid), null);
  });

  test("saving a change to the inventory", async () => {
    const p = await pantry();
    const m = await member(p);
    const one = (id = Vault.newId()) => ({ change: { path: `/pantries/${p.space}/changes/${id}`, fields: { v: num(2), k: num(1), by: text(m.me.uid), c: blob(1) }, stamp: true } });
    await exactly(m, one, [
      ["under a made-up name", () => replaced(one("short"))],
      ["in an old format", (s) => void (s.change.fields.v = num(1))],
      ["that isn't locked bytes", (s) => void (s.change.fields.c = text("rice: 20"))],
      ["with something extra", (s) => void (s.change.fields.note = text("x"))],
      ["with a key that isn't the current one", (s) => void (s.change.fields.k = num(2))],
      ["in someone else's name", (s) => void (s.change.fields.by = text(p.lead.me.uid))],
      ["with no time", (s) => void (s.change.stamp = false)],
      ...missing("change", ["v", "k", "by", "c"]),
    ]);
  });

  test("an entry in the log about yourself", async () => {
    const p = await pantry();
    const [m, out] = [await member(p), await person("outsider")];
    const say = (who = m, act = "device", id) => ({ entry: entry(p.space, id || Vault.newId(), who.me.uid, act) });
    await exactly(m, say, [
      ["by an outsider", () => replaced(say(out)), out],
      ["about someone else", (s) => void (s.entry.fields.who = text(p.lead.me.uid))],
      ["signed as someone else", (s) => void (s.entry.fields.by = text(p.lead.me.uid))],
      ["that only a coordinator could make", (s) => void (s.entry.fields.act = text("rotate"))],
      ["made up, by a coordinator", () => replaced(say(p.lead, "all-good")), p.lead],
      ["under a made-up name", () => replaced(say(m, "device", "short"))],
      ["with something extra", (s) => void (s.entry.fields.note = text("x"))],
      ["with no time", (s) => void (s.entry.stamp = false)],
      ...missing("entry", ["by", "act", "who"]),
    ]);
  });

  test("a person's own locked key", async () => {
    const [a, b] = [await person("a"), await person("b")];
    const put = (who = a) => ({ person: { path: `/people/${who.me.uid}`, fields: { box: blob(1), home: blob() } } });
    await exactly(a, put, [
      ["made for someone else", null, b],
      ["without an email in the sign-in", null, a.as((t) => void delete t.email)],
      ["with something extra", (s) => void (s.person.fields.note = text("x"))],
      ["empty", (s) => void (s.person.fields.box = blob())],
      ...["box", "home"].flatMap((f) => [
        [`${f} in the wrong form`, (s) => void (s.person.fields[f] = text("x"))],
        [`a huge ${f}`, (s) => void (s.person.fields[f] = long(1001))],
      ]),
      ...missing("person", ["box", "home"]),
    ]);
    const at = `/people/${a.me.uid}`;
    assert.equal(await drop(a.aged(16 * MIN), at), 403, "deleting it without typing the password");
    assert.equal(await drop(b, at), 403, "deleting someone else's");
    assert.equal(await drop(a, at), 200);
  });

  test("reading one thing at a time, and too much at once", async () => {
    const p = await pantry();
    const [m, w, out] = [await member(p), await asker(p, "waiting"), await person("outsider")];
    const id = Vault.newId();
    await m.cloud.add(p.space, id, 1, bytes(1), m.me.uid);
    const at = `/pantries/${p.space}`;
    const entryId = await lastEntry(p.lead, p.space, m.me.uid);
    const unconfirmed = (who) => who.as((t) => void (t.email_verified = false));
    for (const [why, who, path, ok] of [
      ["a change", out, `/changes/${id}`, m],
      ["a change, while waiting", w, `/changes/${id}`, m],
      ["a log entry", m, `/log/${entryId}`, p.lead],
      ["your record, with an unconfirmed email", unconfirmed(m), `/members/${m.me.uid}`, m],
    ]) {
      assert.equal(await send(who, at + path), 403, why);
      assert.equal(await send(ok, at + path), 200, `${why}, for someone allowed to`);
    }
    const list = (who, kind, limit) => send(who, `${at}:runQuery`, { structuredQuery: { from: [{ collectionId: kind }], limit } });
    for (const [kind, who, most] of [["members", p.lead, 200], ["changes", m, 100], ["log", p.lead, 100]]) {
      assert.equal(await list(who, kind, most), 200, `${most} ${kind}`);
      assert.equal(await list(who, kind, most + 1), 403, `${most + 1} ${kind} at once`);
      assert.equal(await list(who, kind), 403, `all ${kind} at once`);
      assert.equal(await list(unconfirmed(who), kind, 1), 403, `${kind}, with an unconfirmed email`);
      assert.equal(await list(out, kind, 1), 403, `${kind}, by an outsider`);
      assert.equal(await list(w, kind, 1), 403, `${kind}, while waiting`);
      if (who === p.lead) assert.equal(await list(m, kind, 1), 403, `${kind}, by a volunteer`);
    }
  });
});
