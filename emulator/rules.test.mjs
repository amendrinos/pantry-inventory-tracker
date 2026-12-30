// Who can do what with a shared pantry, checked against the real rules.
// Most of these are attacks: someone trying to do what they shouldn't.
import test from "node:test";
import assert from "node:assert/strict";
import { Auth, CONFIG, Cloud, Vault, asOwner, asker, asking, bytes, member, nextKey, pantry, person } from "./helpers.mjs";

const refused = (p, what) => assert.rejects(p, (e) => e.kind === "refused" || assert.fail(`expected a refusal${what ? ` for ${what}` : ""}, got ${e.kind}: ${e.message}`), what);
const docs = `projects/${CONFIG.projectId}/databases/(default)/documents`;
const MIN = 60;
const DAY = 86400;
const soon = () => Date.now() + 7 * DAY * 1000;

/** A raw request, for things the app itself never tries. `who` is anything with an idToken, or null. */
async function raw(who, path, body, method) {
  const r = await fetch(`${CONFIG.storageHost}/v1/${docs}${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.idToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.status;
}
const write = (who, ...writes) => raw(who, ":commit", { writes });
const V = {
  text: (v) => ({ stringValue: v }),
  num: (v) => ({ integerValue: String(v) }),
  blob: (...b) => ({ bytesValue: Buffer.from(b).toString("base64") }),
};
const set = (path, fields, only) => ({ update: { name: `${docs}${path}`, fields }, ...(only ? { updateMask: { fieldPaths: only } } : {}) });
const entry = (p, id, by, act, who) => ({
  update: { name: `${docs}/pantries/${p.space}/log/${id}`, fields: { by: V.text(by), act: V.text(act), who: V.text(who) } },
  updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }],
});
/** A copy of key number n, put in for someone. */
const copyOf = (p, n, uid) => set(`/pantries/${p.space}/epochs/${n}`, { boxes: { mapValue: { fields: { [uid]: V.blob(2) } } } }, ["boxes.`" + uid + "`"]);
const start = (who, space) => who.cloud.startPantry(space, who.me, { pub: who.keys.pub, name: bytes(1), sealed: bytes(1), log: Vault.newId() });
const ask = (who, p, more) => who.cloud.askToJoin(p.space, who.me, { pub: who.keys.pub, invite: p.invite, log: Vault.newId(), ...more });
const roleOf = async (p, uid) => (await p.lead.cloud.membership(p.space, uid))?.role;
const everywhere = (p, uid) => [
  `/pantries/${p.space}`,
  `/pantries/${p.space}/changes?pageSize=10`,
  `/pantries/${p.space}/members?pageSize=10`,
  `/pantries/${p.space}/members/${p.lead.me.uid}`,
  `/pantries/${p.space}/epochs/1`,
  `/pantries/${p.space}/invite/now`,
  `/pantries/${p.space}/log?pageSize=10`,
  `/people/${uid || p.lead.me.uid}`,
  "/pantries?pageSize=10",
  "/people?pageSize=10",
  "/approved?pageSize=10",
  `/approved/${p.lead.me.email}`,
];

test("only an approved coordinator with a confirmed email and two-step sign-in can start a pantry", async () => {
  await refused(start(await person("unconfirmed", { confirmed: false, approved: true, second: true }), Vault.newSpace()), "an unconfirmed email");
  await refused(start(await person("stranger", { second: true }), Vault.newSpace()), "someone who isn't approved");
  const lead = await person("lead", { approved: true, second: true });
  const space = Vault.newSpace();
  await refused(start({ ...lead, ...lead.withoutSecond() }, space), "a password alone");
  await start(lead, space);
  assert.equal((await lead.cloud.membership(space, lead.me.uid)).role, "lead");
});

test("nobody can take over a pantry that already exists", async () => {
  const p = await pantry();
  const other = await person("other", { approved: true, second: true });
  await refused(start(other, p.space));
  assert.equal(await write(other, set(`/pantries/${p.space}`, { owner: V.text(other.me.uid) }, ["owner"])), 403);
  assert.equal(await other.cloud.membership(p.space, other.me.uid), null);
});

test("outsiders can't read anything anywhere, signed in or not", async () => {
  const p = await pantry();
  await p.lead.cloud.savePerson(p.lead.me.uid, { box: bytes(1) });
  const out = await person("outsider");
  for (const path of everywhere(p)) {
    assert.equal(await raw(null, path), 403, `signed out: ${path}`);
    assert.equal(await raw(out, path), 403, `signed in: ${path}`);
  }
  await refused(out.cloud.since(p.space, ""));
  await refused(out.cloud.add(p.space, Vault.newId(), 1, bytes(1), out.me.uid));
  await refused(out.cloud.people(p.space));
  await refused(out.cloud.people(p.space, "waiting"));
  await refused(out.cloud.log(p.space));
  assert.equal(await raw(out, `/approved?documentId=${out.me.email}`, {}), 403, "approving yourself");
  assert.equal(await raw(out, "/anything-else?documentId=x", {}), 403, "storing something of your own");
});

test("someone waiting to be let in sees nothing and can do nothing", async () => {
  const p = await pantry();
  const m = await asker(p);
  assert.equal(await roleOf(p, m.me.uid), "waiting");
  for (const path of everywhere(p)) assert.equal(await raw(m, path), 403, path);
  await refused(m.cloud.since(p.space, ""));
  await refused(m.cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid));
  // Not even by letting themselves in.
  await refused(m.cloud.approve(p.space, await asking(p, m), 1, { welcome: bytes(1), sealed: bytes(1), by: m.me.uid, log: Vault.newId() }));
  for (const role of ["member", "lead"]) assert.equal(await write(m, set(`/pantries/${p.space}/members/${m.me.uid}`, { role: V.text(role) }, ["role"])), 403, role);
  await refused(m.cloud.saveName(p.space, m.me.uid, bytes(1), 1));
  // They can take the request back.
  await m.cloud.leave(p.space, m.me.uid);
  assert.equal(await m.cloud.membership(p.space, m.me.uid), null);
});

test("asking takes the open invite and a confirmed email, and always means waiting", async () => {
  const p = await pantry();
  await refused(ask(await person("unconfirmed", { confirmed: false }), p), "an unconfirmed email");
  const m = await person("vol");
  await refused(ask(m, p, { invite: "" }));
  await refused(ask(m, p, { invite: Vault.newId() }));
  const fields = { role: V.text("member"), email: V.text(m.me.email), pub: V.blob(...m.keys.pub), invite: V.text(p.invite), name: V.blob(), k: V.num(0), welcome: V.blob(), log: V.text("") };
  for (const [role, act] of [["member", "ask"], ["lead", "ask"], ["lead", "start"], ["member", "approve"]]) {
    const id = Vault.newId();
    assert.equal(await write(m, set(`/pantries/${p.space}/members/${m.me.uid}`, { ...fields, role: V.text(role), log: V.text(id) }), entry(p, id, m.me.uid, act, m.me.uid)), 403, `joining as ${role}`);
  }
  await ask(m, p);
  assert.equal((await m.cloud.membership(p.space, m.me.uid)).role, "waiting");
});

test("nobody can ask under another person's email or account", async () => {
  const p = await pantry();
  const m = await person("vol");
  await refused(ask({ ...m, me: { ...m.me, email: p.lead.me.email } }, p));
  await refused(ask({ ...m, me: { ...m.me, uid: "someone-else" } }, p));
  await refused(ask({ ...m, me: { ...m.me, uid: p.lead.me.uid } }, p));
});

test("a cancelled or expired invite stops working, and none lasts longer than 8 days", async () => {
  const p = await pantry();
  await p.lead.cloud.setInvite(p.space, null, p.by());
  const m = await person("vol");
  await refused(ask(m, p));
  const old = { id: V.text(p.invite), until: { timestampValue: new Date(Date.now() - 1000).toISOString() }, code: V.blob(1), k: V.num(1) };
  assert.equal(await write(p.lead, set(`/pantries/${p.space}/invite/now`, old)), 200);
  await refused(ask(m, p));
  old.until.timestampValue = new Date(Date.now() + 30 * DAY * 1000).toISOString();
  assert.equal(await write(p.lead, set(`/pantries/${p.space}/invite/now`, old)), 403);
});

test("letting someone in must hand over the key and be written in the log", async () => {
  const p = await pantry();
  const m = await asker(p);
  const at = `/pantries/${p.space}/members/${m.me.uid}`;
  const id = Vault.newId();
  const yes = set(at, { role: V.text("member"), welcome: V.blob(1), log: V.text(id) }, ["role", "welcome", "log"]);
  const box = set(`/pantries/${p.space}/epochs/1`, { boxes: { mapValue: { fields: { [m.me.uid]: V.blob(2) } } } }, ["boxes.`" + m.me.uid + "`"]);
  const note = (act, who = m.me.uid) => entry(p, id, p.lead.me.uid, act, who);
  assert.equal(await write(p.lead, yes), 403, "no key, no log");
  assert.equal(await write(p.lead, yes, box), 403, "no log");
  assert.equal(await write(p.lead, yes, note("approve")), 403, "no key");
  assert.equal(await write(p.lead, yes, box, note("invite")), 403, "logged as something else");
  assert.equal(await write(p.lead, yes, box, note("approve", p.lead.me.uid)), 403, "logged about someone else");
  assert.equal(await write(p.lead, set(at, { role: V.text("lead"), welcome: V.blob(1), log: V.text(id) }, ["role", "welcome", "log"]), box, note("approve")), 403, "straight to coordinator");
  assert.equal(await write(p.lead, yes, box, note("approve")), 200);
  assert.equal(await roleOf(p, m.me.uid), "member");
});

test("volunteers read and add changes, but can't invite, see emails, manage people or read the log", async () => {
  const p = await pantry();
  const m = await member(p);
  const other = await asker(p, "other");
  const id = Vault.newId();
  await m.cloud.add(p.space, id, 1, bytes(1, 2), m.me.uid);
  const r = await p.lead.cloud.since(p.space, "");
  assert.deepEqual(r.changes.map((c) => [c.id, c.k, c.by, [...c.bytes]]), [[id, 1, m.me.uid, [1, 2]]]);
  const mine = () => ({ by: m.me.uid, log: Vault.newId() });
  await refused(m.cloud.people(p.space), "the list of people");
  await refused(m.cloud.people(p.space, "waiting"), "the list of requests");
  await refused(m.cloud.membership(p.space, p.lead.me.uid), "someone's record");
  await refused(m.cloud.log(p.space), "the log");
  assert.equal(await raw(m, `/pantries/${p.space}/invite/now`), 403, "the invite");
  await refused(m.cloud.setInvite(p.space, { id: Vault.newId(), code: bytes(1), k: 1, until: soon() }, mine()), "inviting");
  await refused(m.cloud.approve(p.space, await asking(p, other), 1, { welcome: bytes(1), sealed: bytes(1), ...mine() }), "approving");
  await refused(m.cloud.turnAway(p.space, other.me.uid, mine()), "turning away");
  await refused(m.cloud.setRole(p.space, m.me.uid, "lead", mine()), "promoting themselves");
  await refused(m.cloud.setRole(p.space, p.lead.me.uid, "member", mine()), "demoting the coordinator");
  await refused(m.cloud.remove(p.space, p.lead.me.uid, 2, { ...(await nextKey(p, [m.me.uid])), ...mine() }), "removing the coordinator");
  await refused(m.cloud.newKey(p.space, 2, { ...(await nextKey(p, [m.me.uid])), ...mine() }), "changing the key");
  assert.equal(await write(m, copyOf(p, 1, other.me.uid)), 403, "handing the key to someone");
  await refused(m.cloud.erase(p.space, m.me.uid), "deleting the pantry");
});

test("changes can't be edited, forged, backdated, oversized, or deleted one by one", async () => {
  const p = await pantry();
  const m = await member(p);
  const id = Vault.newId();
  await m.cloud.add(p.space, id, 1, bytes(1), m.me.uid);
  await refused(m.cloud.add(p.space, Vault.newId(), 1, bytes(1), p.lead.me.uid), "someone else's name");
  await refused(m.cloud.add(p.space, Vault.newId(), 2, bytes(1), m.me.uid), "a key that doesn't exist yet");
  await refused(m.cloud.add(p.space, Vault.newId(), 1, new Uint8Array(131073), m.me.uid), "too big");
  await m.cloud.add(p.space, Vault.newId(), 1, new Uint8Array(131072), m.me.uid);
  const at = `/pantries/${p.space}/changes/${id}`;
  for (const who of [m, p.lead]) {
    assert.equal(await write(who, set(at, { c: V.blob(2) }, ["c"])), 403, "editing");
    assert.equal(await raw(who, at, null, "DELETE"), 403, "deleting");
  }
  const full = { v: V.num(3), k: V.num(1), by: V.text(m.me.uid), c: V.blob(1) };
  assert.equal(await write(m, set(`/pantries/${p.space}/changes/${Vault.newId()}`, { ...full, t: { timestampValue: "2020-01-01T00:00:00Z" } })), 403, "backdating");
  assert.equal(await write(m, { ...set(`/pantries/${p.space}/changes/${Vault.newId()}`, { ...full, extra: V.text("x") }), updateTransforms: [{ fieldPath: "t", setToServerValue: "REQUEST_TIME" }] }), 403, "extra fields");
});

test("a removed person is locked out at once, and gets no copy of the new key", async () => {
  const p = await pantry();
  const m = await member(p);
  const stays = await member(p, "stays");
  await m.cloud.since(p.space, "");
  await p.lead.cloud.remove(p.space, m.me.uid, 2, await nextKey(p, [p.lead.me.uid, stays.me.uid], bytes(9)));
  await refused(m.cloud.since(p.space, ""), "reading");
  await refused(m.cloud.add(p.space, Vault.newId(), 2, bytes(1), m.me.uid), "adding");
  await refused(m.cloud.epoch(p.space, 2), "the new key");
  await refused(m.cloud.epoch(p.space, 1), "the old key");
  await refused(m.cloud.pantry(p.space), "the pantry");
  assert.equal((await m.cloud.membership(p.space, m.me.uid)).role, "removed");
  assert.equal((await p.lead.cloud.invite(p.space)).id, "", "the invite is closed too");
  await refused(ask(m, p), "coming back with the old invite");
  // Everyone else carries on, with the new key only.
  assert.deepEqual(Object.keys((await stays.cloud.epoch(p.space, 2)).boxes).sort(), [p.lead.me.uid, stays.me.uid].sort());
  await refused(stays.cloud.add(p.space, Vault.newId(), 1, bytes(1), stays.me.uid), "the old key");
  await stays.cloud.add(p.space, Vault.newId(), 2, bytes(1), stays.me.uid);
  // With a new invite they can ask again, and wait like anyone else.
  p.invite = Vault.newId();
  await p.lead.cloud.setInvite(p.space, { id: p.invite, code: bytes(1), k: 2, until: soon() }, p.by());
  await ask(m, p);
  assert.equal(await roleOf(p, m.me.uid), "waiting");
});

test("removing someone without a new key, or leaving the invite open, is refused", async () => {
  const p = await pantry();
  const m = await member(p);
  const id = Vault.newId();
  const lead = p.lead.me.uid;
  const role = set(`/pantries/${p.space}/members/${m.me.uid}`, { role: V.text("removed"), log: V.text(id) }, ["role", "log"]);
  const note = entry(p, id, lead, "remove", m.me.uid);
  const next = set(`/pantries/${p.space}`, { epoch: V.num(2) }, ["epoch"]);
  const key = (...uids) => set(`/pantries/${p.space}/epochs/2`, { prev: V.blob(1), boxes: { mapValue: { fields: Object.fromEntries(uids.map((u) => [u, V.blob(1)])) } } });
  const shut = set(`/pantries/${p.space}/invite/now`, { id: V.text(""), until: { timestampValue: "1970-01-01T00:00:00Z" }, code: V.blob(), k: V.num(0) });
  assert.equal(await write(p.lead, role, note), 403, "nothing else done");
  assert.equal(await write(p.lead, role, note, shut), 403, "no new key");
  assert.equal(await write(p.lead, role, note, next, key(lead)), 403, "the invite left open");
  assert.equal(await write(p.lead, role, note, next, key(lead, m.me.uid), shut), 403, "the new key given to them");
  assert.equal(await write(p.lead, role, next, key(lead), shut), 403, "not logged");
  assert.equal(await write(p.lead, role, note, next, key(lead), shut), 200);
});

test("the pantry's key can only move forward by one, and old ones can't be rewritten", async () => {
  const p = await pantry();
  const lead = p.lead.me.uid;
  const key = (n, more) => set(`/pantries/${p.space}/epochs/${n}`, { prev: V.blob(1), boxes: { mapValue: { fields: { [lead]: V.blob(1) } } }, ...more });
  assert.equal(await write(p.lead, set(`/pantries/${p.space}`, { epoch: V.num(3) }, ["epoch"]), key(3)), 403, "skipping one");
  assert.equal(await write(p.lead, set(`/pantries/${p.space}`, { epoch: V.num(2) }, ["epoch"])), 403, "a number without a key");
  assert.equal(await write(p.lead, key(2)), 403, "a key nobody was told about");
  await p.lead.cloud.newKey(p.space, 2, await nextKey(p, [lead]));
  await refused(p.lead.cloud.newKey(p.space, 2, await nextKey(p, [lead])), "the same number twice");
  assert.equal(await write(p.lead, copyOf(p, 1, lead)), 403, "sealing an old key again");
  assert.equal(await write(p.lead, set(`/pantries/${p.space}/epochs/2`, { prev: V.blob(7) }, ["prev"])), 403, "rewriting history");
});

test("changing who has access needs the password from the last 15 minutes", async () => {
  const p = await pantry();
  const m = await member(p);
  const w = await asker(p, "waiting");
  const stale = p.lead.aged(16 * MIN).cloud;
  await refused(stale.approve(p.space, await asking(p, w), 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() }), "approving");
  await refused(stale.turnAway(p.space, w.me.uid, p.by()), "turning away");
  await refused(stale.setRole(p.space, m.me.uid, "lead", p.by()), "promoting");
  await refused(stale.remove(p.space, m.me.uid, 2, await nextKey(p, [p.lead.me.uid])), "removing");
  await refused(stale.erase(p.space, p.lead.me.uid), "deleting the pantry");
  await refused(stale.newKey(p.space, 2, await nextKey(p, [p.lead.me.uid])), "changing the lock");
  assert.equal(await write(p.lead.aged(16 * MIN), copyOf(p, 1, m.me.uid)), 403, "handing out the key");
  assert.equal(await write(m.aged(16 * MIN), copyOf(p, 1, m.me.uid)), 403, "replacing your own copy of the key");
  await refused(m.aged(16 * MIN).cloud.leave(p.space, m.me.uid, Vault.newId()), "leaving");
  // Everyday work carries on.
  assert.equal((await stale.people(p.space, "waiting")).length, 1);
  await stale.setInvite(p.space, { id: Vault.newId(), code: bytes(1), k: 1, until: soon() }, p.by());
  await m.aged(16 * MIN).cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid);
  const now = p.lead.aged(14 * MIN).cloud;
  await now.approve(p.space, await asking(p, w), 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() });
  await now.setRole(p.space, m.me.uid, "lead", p.by());
});

test("a sign-in more than 30 days old gets nothing", async () => {
  const p = await pantry();
  const m = await member(p);
  const old = m.aged(31 * DAY).cloud;
  await refused(old.since(p.space, ""));
  await refused(old.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid));
  await refused(old.epoch(p.space, 1));
  await refused(p.lead.aged(31 * DAY).cloud.people(p.space));
  await m.aged(29 * DAY).cloud.since(p.space, "");
});

test("a coordinator's password alone isn't enough: without the second step they can do what a volunteer can", async () => {
  const p = await pantry();
  const [m, other] = [await member(p), await asker(p)];
  const seen = await asking(p, other);
  const [lead, vol] = [p.lead.me.uid, m.me.uid];
  const key = await nextKey(p, [lead, vol]);
  const stolen = p.lead.withoutSecond();
  await stolen.cloud.add(p.space, Vault.newId(), 1, bytes(1), lead);
  assert.equal((await stolen.cloud.since(p.space, "")).changes.length, 1);
  assert.equal((await stolen.cloud.membership(p.space, lead)).role, "lead", "their own record");
  await refused(stolen.cloud.people(p.space), "seeing who is on the team");
  await refused(stolen.cloud.people(p.space, "waiting"), "seeing who is waiting");
  await refused(stolen.cloud.membership(p.space, vol), "seeing one person's email");
  await refused(stolen.cloud.log(p.space), "reading the log");
  await refused(stolen.cloud.invite(p.space), "reading the invite");
  await refused(stolen.cloud.setInvite(p.space, { id: Vault.newId(), code: bytes(1), k: 1, until: soon() }, p.by()), "inviting");
  await refused(stolen.cloud.setInvite(p.space, null, p.by()), "closing the invite");
  await refused(stolen.cloud.approve(p.space, seen, 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() }), "approving");
  await refused(stolen.cloud.turnAway(p.space, other.me.uid, p.by()), "turning away");
  await refused(stolen.cloud.setRole(p.space, vol, "lead", p.by()), "promoting");
  await refused(stolen.cloud.remove(p.space, vol, 2, { ...key, boxes: { [lead]: bytes(1) } }), "removing");
  await refused(stolen.cloud.newKey(p.space, 2, key), "changing the key");
  assert.equal(await write(stolen, copyOf(p, 1, other.me.uid)), 403, "handing out the key");
  await refused(stolen.cloud.erase(p.space, lead), "deleting the pantry");
  await p.lead.cloud.approve(p.space, seen, 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() });
});

test("people can ask whether their own email is approved, and nobody else's", async () => {
  const yes = await person("yes", { approved: true });
  const no = await person("no");
  assert.equal(await yes.cloud.approved(yes.me.email), true);
  assert.equal(await no.cloud.approved(no.me.email), false);
  await refused(no.cloud.approved(yes.me.email), "someone else's");
  await refused(yes.as((t) => void (t.email_verified = false)).cloud.approved(yes.me.email), "an unconfirmed email");
  assert.equal(await write(no, set(`/approved/${no.me.email}`, {})), 403, "approving yourself");
  assert.equal(await raw(yes, `/approved/${yes.me.email}`, null, "DELETE"), 403);
});

test("nobody can add to a pantry's own record, or change who owns it", async () => {
  const p = await pantry();
  const m = await member(p);
  for (const who of [m, p.lead]) {
    assert.equal(await write(who, set(`/pantries/${p.space}`, { note: V.text("x") }, ["note"])), 403, "adding to it");
    assert.equal(await write(who, set(`/pantries/${p.space}`, { owner: V.text(who.me.uid === p.lead.me.uid ? m.me.uid : who.me.uid) }, ["owner"])), 403, "a new owner");
  }
});

test("the access log can't be faked, edited or deleted, even by a coordinator", async () => {
  const p = await pantry();
  const m = await member(p);
  const lead = p.lead.me.uid;
  assert.deepEqual((await p.lead.cloud.log(p.space)).map((e) => [e.act, e.by, e.who]), [
    ["approve", lead, m.me.uid],
    ["ask", m.me.uid, m.me.uid],
    ["invite", lead, lead],
    ["start", lead, lead],
  ]);
  for (const act of ["approve", "remove", "lead", "start", "made-up"]) assert.equal(await write(p.lead, entry(p, Vault.newId(), lead, act, m.me.uid)), 403, `“${act}” when it didn't happen`);
  assert.equal(await write(m, entry(p, Vault.newId(), lead, "device", lead)), 403, "in someone else's name");
  assert.equal(await write(m, entry(p, Vault.newId(), m.me.uid, "invite", m.me.uid)), 403, "a volunteer writing a coordinator's entry");
  assert.equal(await write(m, set(`/pantries/${p.space}/log/${Vault.newId()}`, { by: V.text(m.me.uid), act: V.text("device"), who: V.text(m.me.uid), t: { timestampValue: "2020-01-01T00:00:00Z" } })), 403, "backdated");
  const { documents } = await asOwner(`/pantries/${p.space}/log?pageSize=1`);
  const at = documents[0].name.split("/documents")[1];
  assert.equal(await write(p.lead, set(at, { act: V.text("invite") }, ["act"])), 403, "editing");
  assert.equal(await raw(p.lead, at, null, "DELETE"), 403, "deleting");
});

test("each person's own key is theirs alone, and replacing it needs the password", async () => {
  const [a, b] = [await person("a", { confirmed: false }), await person("b")];
  await a.cloud.savePerson(a.me.uid, { box: bytes(1, 2), home: bytes(3) });
  assert.deepEqual([...(await a.cloud.person(a.me.uid)).box], [1, 2]);
  await refused(b.cloud.person(a.me.uid), "reading someone's");
  await refused(b.cloud.savePerson(a.me.uid, { box: bytes(9) }), "replacing someone's");
  await refused(b.cloud.dropPerson(a.me.uid), "deleting someone's");
  const later = a.aged(16 * MIN).cloud;
  await refused(later.savePerson(a.me.uid, { box: bytes(9) }), "replacing it with an old sign-in");
  await later.saveHome(a.me.uid, bytes(4));
  await refused(a.cloud.savePerson(a.me.uid, { box: new Uint8Array(1001) }), "using it as storage");
});

test("people can change their own name and nothing else about themselves", async () => {
  const p = await pantry();
  const m = await member(p);
  await m.cloud.saveName(p.space, m.me.uid, bytes(7), 1);
  assert.deepEqual([...(await m.cloud.membership(p.space, m.me.uid)).name], [7]);
  const at = `/pantries/${p.space}/members/${m.me.uid}`;
  assert.equal(await write(m, set(at, { email: V.text("boss@example.org") }, ["email"])), 403, "email");
  assert.equal(await write(m.aged(16 * MIN), set(at, { pub: V.blob(...m.keys.pub.map((b) => b ^ 1)) }, ["pub"])), 403, "a new key without logging it");
  await refused(m.cloud.saveName(p.space, m.me.uid, new Uint8Array(401), 1), "a huge name");
  await refused(m.cloud.saveName(p.space, p.lead.me.uid, bytes(7), 1), "someone else's name");
});

test("a coordinator can promote someone but not step down by accident", async () => {
  const p = await pantry();
  const m = await member(p);
  await p.lead.cloud.setRole(p.space, m.me.uid, "lead", p.by());
  await refused(m.cloud.people(p.space), "before they have set up two-step sign-in");
  const { cloud } = m.withSecond();
  assert.equal((await cloud.people(p.space)).length, 2);
  await refused(p.lead.cloud.setRole(p.space, p.lead.me.uid, "member", p.by()));
  await cloud.setRole(p.space, p.lead.me.uid, "member", { by: m.me.uid, log: Vault.newId() });
  await refused(p.lead.cloud.people(p.space));
});

test("a log about someone can't be spoiled by that person", async () => {
  const p = await pantry();
  const [m, stays] = [await member(p), await member(p, "stays")];
  // Saying you left, and staying.
  await refused(stays.cloud.note(p.space, stays.me.uid, "leave", Vault.newId()), "a farewell without leaving");
  await stays.cloud.note(p.space, stays.me.uid, "device", Vault.newId());
  await p.lead.cloud.remove(p.space, m.me.uid, 2, await nextKey(p, [p.lead.me.uid, stays.me.uid]));
  await refused(m.cloud.leave(p.space, m.me.uid), "a removed person deleting the record that says so");
  assert.equal(await roleOf(p, m.me.uid), "removed");
  await stays.cloud.leave(p.space, stays.me.uid, Vault.newId());
  assert.equal(await roleOf(p, stays.me.uid), undefined);
  assert.equal((await p.lead.cloud.log(p.space))[0].act, "leave");
});

test("a new key is refused if someone was given the last one while it was being made", async () => {
  const p = await pantry();
  const m = await asker(p);
  const next = await nextKey(p, [p.lead.me.uid]);
  await p.lead.cloud.approve(p.space, await asking(p, m), 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() });
  await assert.rejects(p.lead.cloud.newKey(p.space, 2, next), (e) => e.code === "FAILED_PRECONDITION");
  assert.equal((await p.lead.cloud.pantry(p.space)).epoch, 1);
  await p.lead.cloud.newKey(p.space, 2, await nextKey(p, [p.lead.me.uid, m.me.uid]));
});

test("a request that changed after the coordinator looked at it isn't approved", async () => {
  const p = await pantry();
  const m = await asker(p);
  const seen = await asking(p, m);
  await ask(m, p);
  await refused(p.lead.cloud.approve(p.space, seen, 1, { welcome: bytes(1), sealed: bytes(1), ...p.by() }));
  assert.equal(await roleOf(p, m.me.uid), "waiting");
});

test("adding the same change twice stores it once, and paging misses nothing", async () => {
  const p = await pantry();
  const { cloud, me } = p.lead;
  const ids = Array.from({ length: 130 }, () => Vault.newId());
  for (let i = 0; i < ids.length; i += 26) await Promise.all(ids.slice(i, i + 26).map((id, k) => cloud.add(p.space, id, 1, bytes(k), me.uid)));
  await cloud.add(p.space, ids[0], 1, bytes(0), me.uid);
  const seen = [];
  let cursor = "";
  for (;;) {
    const r = await cloud.since(p.space, cursor);
    seen.push(...r.changes.map((c) => c.id));
    cursor = r.cursor;
    if (!r.more) break;
  }
  assert.deepEqual([...seen].sort(), [...ids].sort());
  // The next check looks back a little and still finds something new.
  const late = Vault.newId();
  await cloud.add(p.space, late, 1, bytes(1), me.uid);
  assert.ok((await cloud.since(p.space, cursor)).changes.some((c) => c.id === late));
});

test("turning sharing off deletes everything but a marker, and only then can anything be deleted", async () => {
  const p = await pantry();
  const m = await member(p);
  const out = await person("outsider");
  for (let i = 0; i < 45; i++) await m.cloud.add(p.space, Vault.newId(), 1, bytes(i), m.me.uid);
  await refused(out.cloud.pantry(p.space), "a pantry that is still open");
  await p.lead.cloud.erase(p.space, p.lead.me.uid);
  assert.equal(await m.cloud.membership(p.space, m.me.uid), null);
  assert.equal(await p.lead.cloud.membership(p.space, p.lead.me.uid), null);
  for (const kind of ["changes", "members", "epochs", "invite", "log"]) assert.deepEqual(await asOwner(`/pantries/${p.space}/${kind}?pageSize=5`), {}, kind);
  // The marker tells devices that sharing ended, rather than that they were taken off the team.
  assert.equal((await m.cloud.pantry(p.space)).closing, p.lead.me.uid);
  await refused(m.as((t) => void (t.email_verified = false)).cloud.pantry(p.space), "an unconfirmed email");
});

test("turning sharing off can't be undone, so nobody can use it to tidy up the log or the history", async () => {
  const p = await pantry();
  const m = await member(p);
  const { uid } = p.lead.me;
  await m.cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid);
  const at = `/pantries/${p.space}`;
  const all = async (kind) => ((await asOwner(`${at}/${kind}?pageSize=50`)).documents || []).map((d) => d.name.split("/documents")[1]);
  const [entry] = await all("log");
  const [change] = await all("changes");
  for (const x of [entry, change]) assert.equal(await raw(p.lead, x, null, "DELETE"), 403, "deleting one thing while the pantry is open");
  assert.equal(await write(p.lead, set(at, { closing: V.text(uid) }, ["closing"])), 200);
  assert.equal(await raw(p.lead, change, null, "DELETE"), 200);
  // From here there is no way back to a pantry that works.
  assert.equal(await raw(p.lead, at, null, "DELETE"), 403, "deleting the pantry's own record");
  assert.equal(await write(p.lead, { delete: `${docs}${at}` }, set(at, { owner: V.text(uid), epoch: V.num(1), closing: V.text("") })), 403, "making it again in one step");
  assert.equal(await write(p.lead, set(at, { closing: V.text("") }, ["closing"])), 403, "opening it again");
  await refused(m.cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid), "adding to it");
});

test("an erase that was cut short can be finished, and nothing new can be added meanwhile", async () => {
  const p = await pantry();
  const m = await member(p);
  await m.cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid);
  assert.equal(await write(p.lead, set(`/pantries/${p.space}`, { closing: V.text(p.lead.me.uid) }, ["closing"])), 200);
  await refused(m.cloud.add(p.space, Vault.newId(), 1, bytes(1), m.me.uid));
  assert.equal((await m.cloud.pantry(p.space)).closing, p.lead.me.uid);
  await p.lead.cloud.erase(p.space, p.lead.me.uid);
  assert.equal(await m.cloud.membership(p.space, m.me.uid), null);
});

test("a forged or missing sign-in gets nowhere", async () => {
  const p = await pantry();
  const cloud = Cloud.connect(CONFIG, async () => "not-a-token");
  await assert.rejects(cloud.since(p.space, ""), (e) => e instanceof Auth.CloudError);
  const noEmail = p.lead.as((t) => void delete t.email);
  await refused(noEmail.cloud.since(p.space, ""));
  await refused(p.lead.as((t) => void (t.email_verified = false)).cloud.since(p.space, ""));
});
