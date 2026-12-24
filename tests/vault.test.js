const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../vault.js");

test("the same secret opens what it locked, on any device", async () => {
  const secret = V.newSecret();
  const a = await V.open(secret);
  const b = await V.open(secret);
  assert.equal(a.space, b.space);
  assert.match(a.space, /^[A-Za-z0-9_-]{22}$/);
  const value = { items: { x: { set: { name: "Crème de maïs 🌽" } } }, long: "beans ".repeat(500) };
  const locked = await a.lock("id1", value);
  assert.deepEqual(await b.unlock("id1", locked), value);
  assert.ok(locked.length < 1000, "long text is squeezed first");
});

test("nothing readable is stored, and the address doesn't give the secret away", async () => {
  const secret = V.newSecret();
  const v = await V.open(secret);
  const locked = Buffer.from(await v.lock("id", { name: "Peanut butter" })).toString("latin1");
  assert.ok(!locked.includes("Peanut"));
  assert.ok(!v.space.includes(secret.slice(0, 6)));
});

test("another pantry's key, a changed byte or a swapped id all fail to open", async () => {
  const v = await V.open(V.newSecret());
  const other = await V.open(V.newSecret());
  assert.notEqual(v.space, other.space);
  const locked = await v.lock("id1", { a: 1 });
  await assert.rejects(other.unlock("id1", locked));
  await assert.rejects(v.unlock("id2", locked));
  const bent = Uint8Array.from(locked);
  bent[bent.length - 1] ^= 1;
  await assert.rejects(v.unlock("id1", bent));
});

test("locking the same thing twice never looks the same", async () => {
  const v = await V.open(V.newSecret());
  assert.notDeepEqual(await v.lock("id", { a: 1 }), await v.lock("id", { a: 1 }));
});

test("invite links carry the secret and the invite after the #", () => {
  const secret = V.newSecret();
  const invite = V.newId();
  const link = V.makeLink("https://example.org/app/#settings", secret, invite);
  assert.equal(link, `https://example.org/app/#join=${secret}${invite}`);
  assert.equal(new URL(link).pathname + new URL(link).search, "/app/");
  assert.deepEqual(V.readLink(link), { secret, invite });
  assert.deepEqual(V.readLink(`Join us here: ${link}\nThanks!`), { secret, invite });
  assert.deepEqual(V.readLink(V.makeLink("https://example.org/", secret)), { secret, invite: "" });
  for (const bad of ["", null, "https://example.org/#join=", link + "x", link.slice(0, -3), secret]) assert.equal(V.readLink(bad), null);
});

test("a secret of the wrong shape is refused", async () => {
  await assert.rejects(V.open("short"));
  await assert.rejects(V.open(""));
});
