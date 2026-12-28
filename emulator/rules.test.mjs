// Who can do what with a shared pantry, checked against the real rules.
import test from "node:test";
import assert from "node:assert/strict";
import { Auth, CONFIG, Cloud, Vault, bytes, member, pantry, person } from "./helpers.mjs";

const refused = (p) => assert.rejects(p, (e) => e.kind === "refused" || assert.fail(`expected a refusal, got ${e.kind}: ${e.message}`));
const NAME = bytes(1, 2, 3);
const docs = `projects/${CONFIG.projectId}/databases/(default)/documents`;

/** A raw request, for things the app itself never tries. */
async function raw(who, path, body, method) {
  const r = await fetch(`${CONFIG.storageHost}/v1/${docs}${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.session.idToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.status;
}

test("only an approved coordinator with a confirmed email can start sharing", async () => {
  const space = async () => (await Vault.open(Vault.newSecret())).space;
  await refused((await person("nobody", { confirmed: true })).cloud.startPantry(await space(), (await person("x")).me, NAME));
  const unconfirmed = await person("unconfirmed", { approved: true });
  await refused(unconfirmed.cloud.startPantry(await space(), unconfirmed.me, NAME));
  const stranger = await person("stranger", { confirmed: true });
  await refused(stranger.cloud.startPantry(await space(), stranger.me, NAME));
  const lead = await person("lead", { confirmed: true, approved: true });
  const s = await space();
  await lead.cloud.startPantry(s, lead.me, NAME);
  assert.equal((await lead.cloud.membership(s, lead.me.uid)).role, "lead");
});

test("nobody can take over a pantry that already exists", async () => {
  const p = await pantry();
  const other = await person("other", { confirmed: true, approved: true });
  await refused(other.cloud.startPantry(p.space, other.me, NAME));
  assert.equal(await other.cloud.membership(p.space, other.me.uid), null);
});

test("people outside the pantry can't see or change anything, signed in or not", async () => {
  const p = await pantry();
  await p.lead.cloud.add(p.space, Vault.newId(), bytes(9), p.lead.me.uid);
  const out = await person("outsider", { confirmed: true });
  await refused(out.cloud.since(p.space, ""));
  await refused(out.cloud.add(p.space, Vault.newId(), bytes(1), out.me.uid));
  await refused(out.cloud.people(p.space));
  await refused(out.cloud.invite(p.space));
  await refused(out.cloud.membership(p.space, p.lead.me.uid));
  for (const path of [`/pantries/${p.space}`, `/pantries/${p.space}/changes?pageSize=10`, `/pantries/${p.space}/members?pageSize=10`, "/pantries?pageSize=10", "/approved?pageSize=10"]) {
    assert.equal(await raw(null, path), 403, `signed out: ${path}`);
    assert.equal(await raw(out, path), 403, `outsider: ${path}`);
  }
  assert.equal(await raw(p.lead, `/approved/${p.lead.me.email}`), 403);
  assert.equal(await raw(out, `/approved?documentId=${out.me.email}`, {}), 403);
});

test("joining takes the open invite, and nobody can join as a coordinator", async () => {
  const p = await pantry();
  const m = await person("vol");
  await refused(m.cloud.join(p.space, m.me, "", NAME));
  await refused(m.cloud.join(p.space, m.me, Vault.newId(), NAME));
  const asLead = { update: { name: `${docs}/pantries/${p.space}/members/${m.me.uid}`, fields: { role: { stringValue: "lead" }, email: { stringValue: m.me.email }, confirmed: { booleanValue: false }, invite: { stringValue: p.invite }, name: { bytesValue: "AQ==" } } } };
  assert.equal(await raw(m, ":commit", { writes: [asLead] }), 403);
  await m.cloud.join(p.space, m.me, p.invite, NAME);
  assert.equal((await m.cloud.membership(p.space, m.me.uid)).role, "member");
  await refused(m.cloud.setRole(p.space, m.me.uid, "lead"));
});

test("nobody can join under another person's email", async () => {
  const p = await pantry();
  const m = await person("vol");
  await refused(m.cloud.join(p.space, { ...m.me, email: p.lead.me.email }, p.invite, NAME));
  await refused(m.cloud.join(p.space, { ...m.me, confirmed: true }, p.invite, NAME));
  await refused(m.cloud.join(p.space, { ...m.me, uid: "someone-else" }, p.invite, NAME));
});

test("a cancelled or expired invite stops working", async () => {
  const p = await pantry();
  await p.lead.cloud.setInvite(p.space, "");
  const m = await person("vol");
  await refused(m.cloud.join(p.space, m.me, p.invite, NAME));
  const old = { update: { name: `${docs}/pantries/${p.space}`, fields: { invite: { stringValue: p.invite }, until: { timestampValue: new Date(Date.now() - 1000).toISOString() } } }, updateMask: { fieldPaths: ["invite", "until"] } };
  assert.equal(await raw(p.lead, ":commit", { writes: [old] }), 200);
  await refused(m.cloud.join(p.space, m.me, p.invite, NAME));
  const forever = structuredClone(old);
  forever.update.fields.until.timestampValue = new Date(Date.now() + 30 * 86400000).toISOString();
  assert.equal(await raw(p.lead, ":commit", { writes: [forever] }), 403);
});

test("volunteers read and add changes, but can't invite, see emails or manage people", async () => {
  const p = await pantry();
  const m = await member(p);
  const id = Vault.newId();
  await m.cloud.add(p.space, id, bytes(1, 2), m.me.uid);
  const r = await p.lead.cloud.since(p.space, "");
  assert.deepEqual(r.changes.map((c) => [c.id, c.by, [...c.bytes]]), [[id, m.me.uid, [1, 2]]]);
  await refused(m.cloud.people(p.space));
  await refused(m.cloud.invite(p.space));
  await refused(m.cloud.setInvite(p.space, Vault.newId()));
  await refused(m.cloud.setRole(p.space, p.lead.me.uid, "removed"));
  await refused(m.cloud.membership(p.space, p.lead.me.uid));
  await refused(m.cloud.erase(p.space, m.me.uid));
});

test("changes can't be edited, forged, oversized or deleted by a volunteer", async () => {
  const p = await pantry();
  const m = await member(p);
  const id = Vault.newId();
  await m.cloud.add(p.space, id, bytes(1), m.me.uid);
  await refused(m.cloud.add(p.space, Vault.newId(), bytes(1), p.lead.me.uid));
  await refused(m.cloud.add(p.space, Vault.newId(), new Uint8Array(131073), m.me.uid));
  await m.cloud.add(p.space, Vault.newId(), new Uint8Array(131072), m.me.uid);
  const name = `${docs}/pantries/${p.space}/changes/${id}`;
  const edit = { update: { name, fields: { c: { bytesValue: "Ag==" } } }, updateMask: { fieldPaths: ["c"] } };
  assert.equal(await raw(m, ":commit", { writes: [edit] }), 403);
  assert.equal(await raw(p.lead, ":commit", { writes: [edit] }), 403);
  assert.equal(await raw(m, `/pantries/${p.space}/changes/${id}`, null, "DELETE"), 403);
  const backdated = { update: { name: `${docs}/pantries/${p.space}/changes/${Vault.newId()}`, fields: { v: { integerValue: "1" }, by: { stringValue: m.me.uid }, c: { bytesValue: "AQ==" }, t: { timestampValue: "2020-01-01T00:00:00Z" } } } };
  assert.equal(await raw(m, ":commit", { writes: [backdated] }), 403);
});

test("a removed person is locked out at once, and the old invite won't let them back", async () => {
  const p = await pantry();
  const m = await member(p);
  await m.cloud.since(p.space, "");
  await p.lead.cloud.setRole(p.space, m.me.uid, "removed");
  await refused(m.cloud.since(p.space, ""));
  await refused(m.cloud.add(p.space, Vault.newId(), bytes(1), m.me.uid));
  assert.equal((await m.cloud.membership(p.space, m.me.uid)).role, "removed");
  assert.equal((await p.lead.cloud.invite(p.space)).invite, "");
  await refused(m.cloud.join(p.space, m.me, p.invite, NAME));
  await m.cloud.leave(p.space, m.me.uid);
  await refused(m.cloud.join(p.space, m.me, p.invite, NAME));
  const again = await p.lead.cloud.setInvite(p.space, Vault.newId());
  await m.cloud.join(p.space, m.me, again.invite, NAME);
  await m.cloud.since(p.space, "");
});

test("removing someone without cancelling the invite is refused", async () => {
  const p = await pantry();
  const m = await member(p);
  const w = { update: { name: `${docs}/pantries/${p.space}/members/${m.me.uid}`, fields: { role: { stringValue: "removed" } } }, updateMask: { fieldPaths: ["role"] } };
  assert.equal(await raw(p.lead, ":commit", { writes: [w] }), 403);
});

test("a coordinator can promote someone but not step down by accident", async () => {
  const p = await pantry();
  const m = await member(p);
  await p.lead.cloud.setRole(p.space, m.me.uid, "lead");
  assert.equal((await m.cloud.people(p.space)).length, 2);
  await refused(p.lead.cloud.setRole(p.space, p.lead.me.uid, "member"));
  await m.cloud.setRole(p.space, p.lead.me.uid, "member");
  await refused(p.lead.cloud.people(p.space));
});

test("people can change their own name and nothing else about themselves", async () => {
  const p = await pantry();
  const m = await member(p);
  await m.cloud.updateMe(p.space, m.me, bytes(7));
  assert.deepEqual([...(await m.cloud.membership(p.space, m.me.uid)).name], [7]);
  await refused(m.cloud.updateMe(p.space, { ...m.me, email: "boss@example.org" }, bytes(7)));
  await refused(m.cloud.updateMe(p.space, m.me, new Uint8Array(401)));
});

test("adding the same change twice stores it once, and paging misses nothing", async () => {
  const p = await pantry();
  const { cloud, me } = p.lead;
  const ids = Array.from({ length: 130 }, () => Vault.newId());
  for (let i = 0; i < ids.length; i += 26) await Promise.all(ids.slice(i, i + 26).map((id, k) => cloud.add(p.space, id, bytes(k), me.uid)));
  await cloud.add(p.space, ids[0], bytes(0), me.uid);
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
  await cloud.add(p.space, late, bytes(1), me.uid);
  assert.ok((await cloud.since(p.space, cursor)).changes.some((c) => c.id === late));
});

test("turning sharing off deletes the online copy completely", async () => {
  const p = await pantry();
  const m = await member(p);
  for (let i = 0; i < 3; i++) await m.cloud.add(p.space, Vault.newId(), bytes(i), m.me.uid);
  await p.lead.cloud.erase(p.space, p.lead.me.uid);
  assert.equal(await m.cloud.membership(p.space, m.me.uid), null);
  assert.equal(await p.lead.cloud.membership(p.space, p.lead.me.uid), null);
  const all = await fetch(`${CONFIG.storageHost}/v1/${docs}/pantries/${p.space}/changes?pageSize=5`, { headers: { authorization: "Bearer owner" } });
  assert.deepEqual(await all.json(), {});
});

test("a forged or expired sign-in gets nowhere", async () => {
  const p = await pantry();
  const cloud = Cloud.connect(CONFIG, async () => "not-a-token");
  await assert.rejects(cloud.since(p.space, ""), (e) => e instanceof Auth.CloudError);
});
