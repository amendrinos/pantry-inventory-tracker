const test = require("node:test");
const assert = require("node:assert/strict");
const { createDecipheriv, createHash, hkdfSync, pbkdf2Sync } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const Auth = require("../auth.js");
const V = require("../vault.js");

const EMAIL = "ana@example.org";
const PASSWORD = "correct horse battery staple";
const latin = (bytes) => Buffer.from(bytes).toString("latin1");
const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const bent = (bytes, at = bytes.length - 1) => {
  const b = Uint8Array.from(bytes);
  b[at] ^= 1;
  return b;
};

test("a password becomes two unrelated halves, the same on every device", async () => {
  const [a, b] = await Promise.all([V.fromPassword(EMAIL, PASSWORD), V.fromPassword(" ANA@example.org ", `${PASSWORD} `)]);
  assert.equal(a.login, b.login);
  assert.match(a.login, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(a.wrap.extractable, false, "the half that unlocks can't be read out, even here");
  const me = await V.newPerson();
  await V.unwrapPerson(b.wrap, "u1", await V.wrapPerson(a.wrap, "u1", me));
  // What Google is sent doesn't unlock anything.
  const locked = await V.wrapPerson(a.wrap, "u1", me);
  const fromLogin = await crypto.subtle.importKey("raw", V.toBytes(a.login), "AES-GCM", false, ["decrypt"]);
  await assert.rejects(V.unwrapPerson(fromLogin, "u1", locked));
});

test("the password is stretched exactly as documented, worked out again with other code", async () => {
  // Node's own crypto, from docs/SECURITY_DESIGN.md, not from vault.js.
  const app = "pantry-inventory-tracker/v2";
  assert.equal(V.ROUNDS, 600000);
  const stretched = pbkdf2Sync(PASSWORD, `${app}/password/${EMAIL}`, 600000, 32, "sha256");
  const login = Buffer.from(hkdfSync("sha256", stretched, app, "login", 32)).toString("base64url");
  assert.equal((await V.fromPassword(EMAIL, PASSWORD)).login, login);
});

test("another email, or a password one letter off, gives nothing in common", async () => {
  const all = await Promise.all([V.fromPassword(EMAIL, PASSWORD), V.fromPassword("ben@example.org", PASSWORD), V.fromPassword(EMAIL, PASSWORD + "r")]);
  assert.equal(new Set(all.map((x) => x.login)).size, 3);
  const me = await V.newPerson();
  const locked = await V.wrapPerson(all[0].wrap, "u1", me);
  for (const other of all.slice(1)) await assert.rejects(V.unwrapPerson(other.wrap, "u1", locked));
});

test("accented letters typed two ways are the same password", async () => {
  assert.equal(V.tidyPassword("cafe\u0301 con leche"), V.tidyPassword("caf\u00e9 con leche "));
});

test("a person's key opens only for them, and can't be copied out once settled", async () => {
  const { wrap } = await V.fromPassword(EMAIL, PASSWORD);
  const me = await V.newPerson();
  const locked = await V.wrapPerson(wrap, "u1", me);
  assert.ok(!latin(locked).includes(V.toText(me.pub)));
  await assert.rejects(V.unwrapPerson(wrap, "u2", locked), "someone else's record moved to this account");
  await assert.rejects(V.unwrapPerson(wrap, "u1", bent(locked)));
  const opened = await V.unwrapPerson(wrap, "u1", locked);
  assert.deepEqual(opened.pub, me.pub);
  assert.equal(opened.priv.extractable, false);
  const settled = await V.settle(me);
  assert.equal(settled.priv.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", settled.priv));
  await assert.rejects(V.wrapPerson(wrap, "u1", settled));
  // It still works: the same own lock, before and after.
  const a = await V.ownLock(me);
  const b = await V.ownLock(settled);
  assert.deepEqual(await b.unlock("home", await a.lock("home", { space: "x" })), { space: "x" });
  await assert.rejects(b.unlock("other", await a.lock("home", { space: "x" })));
});

test("what is sealed to someone opens only with their key, the shared words and the right label", async () => {
  const [me, other] = [await V.newPerson(), await V.newPerson()];
  const sealed = await V.seal(me.pub, "words", "key/1", { key: "k" });
  assert.deepEqual(await V.openSeal(me, "words", "key/1", sealed), { key: "k" });
  await assert.rejects(V.openSeal(other, "words", "key/1", sealed), "another person");
  await assert.rejects(V.openSeal(me, "other words", "key/1", sealed), "without the words from the invite link");
  await assert.rejects(V.openSeal(me, "words", "key/2", sealed), "relabelled");
  await assert.rejects(V.openSeal(me, "words", "key/1", bent(sealed)), "changed");
  await assert.rejects(V.openSeal(me, "words", "key/1", bent(sealed, 10)), "with another throwaway key");
  await assert.rejects(V.openSeal(me, "words", "key/1", sealed.slice(0, 40)), "cut short");
  await assert.rejects(V.seal(me.pub, "", "key/1", {}), "never without the words");
  assert.notDeepEqual(sealed, await V.seal(me.pub, "words", "key/1", { key: "k" }));
});

test("a pantry's key opens what it locked, on any device, and nothing else does", async () => {
  const [space, secret] = [V.newSpace(), V.newKey()];
  assert.match(space, /^[A-Za-z0-9_-]{22}$/);
  const [a, b] = [await V.openPantry(space, 1, secret), await V.openPantry(space, 1, secret)];
  const value = { items: { x: { set: { name: "Crème de maïs 🌽" } } }, long: "beans ".repeat(500) };
  const locked = await a.lock("change/1/ana", value);
  assert.deepEqual(await b.unlock("change/1/ana", locked), value);
  assert.ok(locked.length < 1000, "long text is squeezed first");
  assert.ok(!latin(await a.lock("x", { name: "Peanut butter" })).includes("Peanut"));
  for (const [why, vault] of [
    ["another key", await V.openPantry(space, 1, V.newKey())],
    ["the next key's number", await V.openPantry(space, 2, secret)],
    ["another pantry", await V.openPantry(V.newSpace(), 1, secret)],
  ]) await assert.rejects(vault.unlock("change/1/ana", locked), why);
  await assert.rejects(b.unlock("change/1/ben", locked), "passed off as someone else's");
  await assert.rejects(b.unlock("change/1/ana", bent(locked)));
  assert.notDeepEqual(await a.lock("x", 1), await a.lock("x", 1), "locking the same thing twice never looks the same");
});

test("something small that swells to fill the memory is refused", async () => {
  const v = await V.openPantry(V.newSpace(), 1, V.newKey());
  await assert.rejects(v.unlock("x", await v.lock("x", "0".repeat(6 * 1024 * 1024))));
});

test("invite links carry a pantry and a code after the #, and no key", () => {
  const [space, code] = [V.newSpace(), V.newCode()];
  const link = V.makeLink("https://example.org/app/?x=1#settings", space, code);
  assert.equal(link, `https://example.org/app/#join=${space}${code}`);
  assert.deepEqual(V.readLink(link), { space, code });
  assert.deepEqual(V.readLink(`Join us here: ${link}\nThanks!`), { space, code });
  for (const bad of ["", null, "https://example.org/#join=", link + "x", link.slice(0, -1), link.slice(0, -22), space + code]) assert.equal(V.readLink(bad), null);
});

test("what Google checks an invite by doesn't give the code away", async () => {
  const code = V.newCode();
  const id = await V.inviteId(code);
  assert.match(id, /^[A-Za-z0-9_-]{20}$/);
  assert.equal(id, await V.inviteId(code));
  assert.notEqual(id, await V.inviteId(V.newCode()));
  for (const how of ["sha1", "sha256"]) assert.ok(!createHash(how).update(code).digest("base64url").startsWith(id.slice(0, 8)));
  assert.ok(!code.includes(id.slice(0, 5)));
});

test("the check code stands for one person's key, one invite and one pantry, worked out again with other code", async () => {
  const [space, uid, code] = [V.newSpace(), "u1", V.newCode()];
  const [me, other] = [await V.newPerson(), await V.newPerson()];
  const shown = await V.checkCode(space, uid, code, me.pub);
  assert.match(shown, /^\d{4} \d{4} \d{4}$/);
  // Node's own crypto, from docs/SECURITY_DESIGN.md, not from vault.js.
  const bits = pbkdf2Sync(me.pub, `pantry-inventory-tracker/v2/check/${space}/${uid}/${code}`, 600000, 8, "sha256");
  assert.equal(shown.replaceAll(" ", ""), String(bits.readBigUInt64BE() % 10n ** 12n).padStart(12, "0"));
  const others = await Promise.all([V.checkCode(space, uid, code, other.pub), V.checkCode(space, "u2", code, me.pub), V.checkCode(space, uid, V.newCode(), me.pub), V.checkCode(V.newSpace(), uid, code, me.pub)]);
  assert.equal(new Set([shown, ...others]).size, 5);
});

test("two pieces kept as one come apart again", () => {
  for (const [a, b] of [[bytes(0), bytes(3)], [bytes(300), bytes(0)], [bytes(146), bytes(120)]]) {
    const [x, y] = V.unpair(V.pair(a, b));
    assert.deepEqual([[...x], [...y]], [[...a], [...b]]);
  }
  for (const junk of [bytes(0), bytes(1), Uint8Array.from([255, 255, 1])]) assert.ok(V.unpair(junk).every((x) => x instanceof Uint8Array), "junk gives something that opens nothing, not an error");
});

test("keys and codes are random, and long enough not to be guessed", () => {
  const many = (make) => new Set(Array.from({ length: 200 }, make));
  for (const [make, bits] of [[V.newKey, 256], [V.newSpace, 128], [V.newCode, 128], [V.newId, 120]]) {
    const all = many(make);
    assert.equal(all.size, 200);
    for (const t of all) assert.equal(V.toBytes(t).length * 8, bits);
  }
});

const WHEN = "2026-12-30T21:00:00.000Z";
test("a file locked with a password opens with it again, and with nothing else", async () => {
  const value = { items: ["Rice"], note: "beans ".repeat(200) };
  const file = await V.lockFile(PASSWORD, WHEN, value);
  assert.deepEqual(Object.keys(file).sort(), ["box", "salt"]);
  assert.deepEqual(await V.openFile(` ${PASSWORD} `, WHEN, file), value);
  const altered = [
    ["a password one letter off", PASSWORD + "r", WHEN, file],
    ["another date on the outside", PASSWORD, "2026-12-31T21:00:00.000Z", file],
    ["another salt", PASSWORD, WHEN, { ...file, salt: V.newSpace() }],
    ["one bit changed", PASSWORD, WHEN, { ...file, box: V.toText(bent(V.toBytes(file.box))) }],
    ["cut short", PASSWORD, WHEN, { ...file, box: file.box.slice(0, 60) }],
    ["empty", PASSWORD, WHEN, { ...file, box: "" }],
  ];
  await Promise.all(altered.map(([why, password, at, f]) => assert.rejects(V.openFile(password, at, f), why)));
});

test("a locked file can be opened without this app, from the description in docs/SECURITY_DESIGN.md", async () => {
  const { salt, box } = await V.lockFile(PASSWORD, WHEN, { hello: "beans ".repeat(200) });
  const app = "pantry-inventory-tracker/v2";
  const key = hkdfSync("sha256", pbkdf2Sync(PASSWORD, `${app}/backup/${salt}`, 600000, 32, "sha256"), app, "backup", 32);
  const all = Buffer.from(box, "base64url");
  const open = createDecipheriv("aes-256-gcm", Buffer.from(key), all.subarray(0, 12));
  open.setAAD(Buffer.from(`${app}/backup/${WHEN}`));
  open.setAuthTag(all.subarray(-16));
  const plain = Buffer.concat([open.update(all.subarray(12, -16)), open.final()]);
  assert.equal(plain[0], 1, "squeezed first");
  assert.deepEqual(JSON.parse(gunzipSync(plain.subarray(1))), { hello: "beans ".repeat(200) });
});

test("the same password never locks two files the same way", async () => {
  const [a, b] = await Promise.all([1, 2].map(() => V.lockFile(PASSWORD, WHEN, "the same")));
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.box, b.box);
});

test("a suggested password is random, long, and has no letters that look alike", () => {
  const some = Array.from({ length: 200 }, V.suggestPassword);
  assert.equal(new Set(some).size, 200);
  for (const p of some) {
    assert.match(p, /^[a-z2-9]{4}(-[a-z2-9]{4}){4}$/);
    assert.doesNotMatch(p, /[ilo]/);
    assert.equal(Auth.problemWith(p, ""), "");
  }
  // Every character turns up about as often as the others: 4,000 of them, 31 kinds, so 129 each.
  const counts = Object.values(Object.groupBy(some.join("").replaceAll("-", ""), (c) => c)).map((c) => c.length);
  assert.equal(counts.length, 31);
  assert.ok(Math.min(...counts) > 70 && Math.max(...counts) < 200, String(counts));
});
