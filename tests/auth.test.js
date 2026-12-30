const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../auth.js");

/** Replace fetch for one test, and see what was asked. */
function pretend(t, answer) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    asked.push({ url, ...options });
    return answer(url, options);
  });
  return asked;
}

test("passwords are judged by length and guessability, not by symbols", () => {
  const ok = (p, email) => assert.equal(A.problemWith(p, email || "ana@example.org"), "", p);
  const bad = (p, why, email) => assert.match(A.problemWith(p, email || "ana@example.org"), why, p);
  ok("correct horse battery staple");
  ok("ñandú corre por la pampa");
  ok("k7Q-x2m-P9v-r4T-zz1");
  ok("猫が台所で寝ているのを見ました。");
  bad("short", /at least 15/);
  bad("fourteen chars", /at least 15/);
  bad("              spaces don't", /at least 15/);
  bad("🌽🌽🌽🌽🌽🌽🌽🌽", /at least 15/);
  bad("", /at least 15/);
  bad(null, /at least 15/);
  bad("abababababababababab", /same few characters/);
  bad("111111111111111111", /same few characters/);
  bad("anastasia.jones@example.org", /mostly your email/, "anastasia.jones@example.org");
  bad("PasswordPassword1", /mostly/);
  bad("password pantry 1!", /mostly/);
  assert.equal(A.MIN_PASSWORD, 15);
});

test("Google is told which site is asking and nothing more, and a refusal over that is explained", async (t) => {
  let answer = { idToken: "x", refreshToken: "y" };
  const asked = pretend(t, () => new Response(JSON.stringify(answer), { status: answer.error ? 403 : 200 }));
  const accounts = A.connect({ apiKey: "k" });
  await accounts.signIn("ana@example.org", "code");
  assert.deepEqual([asked[0].referrerPolicy, asked[0].credentials, asked[0].redirect, asked[0].cache], ["strict-origin", "omit", "error", "no-store"]);
  answer = { error: { code: 403, message: "Requests from referer <empty> are blocked.", status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_HTTP_REFERRER_BLOCKED" }] } };
  await assert.rejects(accounts.signIn("ana@example.org", "code"), (e) => e.kind === "refused" && /tracker's own site/.test(e.message));
});

/** A well-known phrase and its SHA-1, worked out outside this project (printf '…' | sha1sum). */
const KNOWN = { phrase: "correct horse battery staple", print: "ABF7AAD6438836DBE526AA231ABDE2D0EEF74D42" };

test("the leak check sends five characters of a fingerprint and nothing else", async (t) => {
  const { phrase, print } = KNOWN;
  const asked = pretend(t, () => new Response(`${"0".repeat(35)}:0\r\n${print.slice(5)}:81\r\n${"F".repeat(35)}:3`));
  assert.equal(await A.leaked(phrase), 81);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, `https://api.pwnedpasswords.com/range/${print.slice(0, 5)}`);
  assert.equal(asked[0].headers["Add-Padding"], "true", "so the size of the answer says nothing");
  assert.equal(asked[0].referrerPolicy, "no-referrer");
  assert.equal(asked[0].credentials, "omit");
  assert.ok(!JSON.stringify(asked).includes(print.slice(5, 12)));
});

test("a password that isn't in the list, and padding that isn't real, both count as clean", async (t) => {
  let body = "";
  pretend(t, () => new Response(body));
  assert.equal(await A.leaked(KNOWN.phrase), 0);
  body = `${KNOWN.print.slice(5)}:0`;
  assert.equal(await A.leaked(KNOWN.phrase), 0);
});

test("if the leak check can't be reached, that is not the same as clean", async (t) => {
  pretend(t, () => Promise.reject(new TypeError("offline")));
  assert.equal(await A.leaked("correct horse battery staple"), null);
  t.mock.restoreAll();
  pretend(t, () => new Response("no", { status: 503 }));
  assert.equal(await A.leaked("correct horse battery staple"), null);
});

test("requests to Google never carry cookies, follow redirects or get cached", async (t) => {
  const asked = pretend(t, () => Response.json({ idToken: "a.b.c", refreshToken: "r" }));
  await A.connect({ apiKey: "k&evil=1" }).signIn("ana@example.org", "login-code");
  assert.equal(asked[0].url, "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k%26evil%3D1");
  assert.deepEqual([asked[0].credentials, asked[0].redirect, asked[0].cache, asked[0].referrerPolicy], ["omit", "error", "no-store", "strict-origin"]);
});

test("Google's errors are explained without saying whether an account exists", async (t) => {
  let code = "";
  let status = 400;
  pretend(t, () => Response.json({ error: { message: code } }, { status }));
  const auth = A.connect({ apiKey: "k" });
  const said = async (c, s = 400) => {
    [code, status] = [c, s];
    return auth.signIn("ana@example.org", "x").then(() => assert.fail(), (e) => e);
  };
  const [a, b, c] = [await said("INVALID_LOGIN_CREDENTIALS"), await said("EMAIL_NOT_FOUND"), await said("INVALID_PASSWORD : more")];
  assert.equal(a.message, b.message);
  assert.equal(a.message, c.message);
  assert.equal((await said("TOO_MANY_ATTEMPTS_TRY_LATER : slow down")).kind, "busy");
  assert.equal((await said("CREDENTIAL_TOO_OLD_LOGIN_AGAIN")).kind, "prove");
  assert.equal((await said("TOKEN_EXPIRED")).kind, "signed-out");
  assert.equal((await said("SOMETHING_NEW", 403)).kind, "refused");
  assert.equal((await said("", 503)).kind, "busy");
  code = "EMAIL_NOT_FOUND";
  assert.equal(await auth.sendReset("nobody@example.org"), "copy", "not said, even if Google does");
  code = "INVALID_EMAIL";
  await assert.rejects(auth.sendReset("nobody"), /doesn't look like an email address/);
});

test("a page that isn't Google's, like a Wi-Fi sign-in page, counts as no connection", async (t) => {
  pretend(t, () => new Response("<html>Accept the terms</html>"));
  await assert.rejects(A.connect({ apiKey: "k" }).signIn("a@example.org", "x"), (e) => e.kind === "offline");
});

test("a sign-in token is read correctly, second step and age included", () => {
  const make = (c) => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
  const base = { user_id: "u1", email: "ñ@example.org", email_verified: true, iat: 5000, exp: 8600, auth_time: 4400 };
  assert.deepEqual(A.claims(make({ ...base, firebase: { sign_in_second_factor: "totp" } })), { uid: "u1", email: "ñ@example.org", confirmed: true, second: true, lasts: 3600000, age: 600000 });
  const plain = A.claims(make({ ...base, email_verified: "true", firebase: {} }));
  assert.deepEqual([plain.confirmed, plain.second], [false, false]);
});
