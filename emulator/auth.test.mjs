// Signing up, signing in and resetting a password.
import test from "node:test";
import assert from "node:assert/strict";
import { AUTH, Auth, CONFIG, PASSWORD, auth, emailed, freshEmail, resetTwoStep } from "./helpers.mjs";
import { standIn } from "./stand-in.mjs";

const fails = (p, kind, why = /./) => assert.rejects(p, (e) => (assert.equal(e.kind, kind, `${e.code} ${e.message}`), assert.match(e.message, why), true));
/** Where Google's own page sends whoever opens a link from an email. */
const leadsTo = async (link) => (await fetch(link, { redirect: "manual" })).headers.get("location");

test("sign up, confirm the email, and sign in on another device", async () => {
  const email = freshEmail("ana");
  const s = await auth.signUp(email, PASSWORD);
  assert.equal(Auth.claims(s.idToken).confirmed, false);
  await auth.sendConfirmation(s.idToken);
  assert.equal(await leadsTo((await emailed(email, "VERIFY_EMAIL")).link), CONFIG.home + "#team", "Google's page confirms it, and leads back here");
  const again = await auth.refresh(s.refreshToken);
  const c = Auth.claims(again.idToken);
  assert.equal(c.confirmed, true);
  assert.equal(c.email, email);
  assert.equal(c.lasts, 3600000);
  const other = await auth.signIn(email.toUpperCase(), PASSWORD);
  assert.equal(Auth.claims(other.idToken).uid, c.uid);
});

test("mistakes are explained without saying which part was wrong", async () => {
  const email = freshEmail("ben");
  await auth.signUp(email, PASSWORD);
  await fails(auth.signUp(email, PASSWORD), "wrong");
  await fails(auth.signUp("not-an-email", PASSWORD), "wrong");
  const messages = [];
  for (const [e, p] of [[email, "wrong password"], [freshEmail("nobody"), PASSWORD]]) await auth.signIn(e, p).catch((x) => messages.push(x.message));
  assert.equal(messages.length, 2);
  assert.equal(messages[0], messages[1]);
});

test("a forgotten password: the emailed link leads back to this site, and only works once, with the address it was sent to", async () => {
  const email = freshEmail("cy");
  const { uid } = Auth.claims((await auth.signUp(email, PASSWORD)).idToken);
  await auth.sendReset(email);
  const { link, code } = await emailed(email, "EMAIL_SIGNIN");
  const there = new URL(await leadsTo(link));
  assert.equal(there.origin + there.pathname, CONFIG.home);
  assert.deepEqual([there.searchParams.get("mode"), there.searchParams.get("oobCode")], ["signIn", code]);
  assert.deepEqual(await auth.readLink(code), { email: "", does: "EMAIL_SIGNIN" }, "Google doesn't say whose it is");
  await fails(auth.openLink(freshEmail("mallory"), code), "wrong", /sent to a different email address/);
  const c = Auth.claims((await auth.openLink(email, code)).idToken);
  assert.deepEqual([c.uid, c.confirmed], [uid, true]);
  await fails(auth.openLink(email, code), "wrong", /expired or was already used/);
});

test("once Google's free links for the day are used up, the other kind goes out", async (t) => {
  const google = await standIn();
  t.after(google.close);
  const accounts = Auth.connect(google.config);
  const email = freshEmail("dee");
  await accounts.signUp(email, PASSWORD);
  google.spent.add(email);
  assert.equal(await accounts.sendReset(email), "copy");
  const { code } = await emailed(email, "PASSWORD_RESET");
  assert.deepEqual(await accounts.readLink(code), { email, does: "PASSWORD_RESET" });
  const login = "x".repeat(43);
  await accounts.resetLogin(code, login);
  assert.ok((await accounts.signIn(email, login)).idToken);
});

test("asking for a new password gives the same answer for an unknown email as for a known one", async (t) => {
  const google = await standIn();
  t.after(google.close);
  const accounts = Auth.connect(google.config);
  const [known, unknown] = [freshEmail("eve"), freshEmail("nobody")];
  await accounts.signUp(known, PASSWORD);
  for (const email of [known, unknown]) assert.equal(await accounts.sendReset(email), "open");
  for (const email of [known, unknown]) {
    google.spent.add(email);
    assert.equal(await accounts.sendReset(email), "copy");
  }
});

test("a dead session asks for a new sign-in, and no connection says offline", async () => {
  await fails(auth.refresh("nonsense"), "signed-out");
  const nowhere = Auth.connect({ apiKey: "x", accountsHost: "http://127.0.0.1:1", tokensHost: "http://127.0.0.1:1" });
  await fails(nowhere.signIn("a@example.org", PASSWORD), "offline");
});

test("the script for a lost phone turns off two-step sign-in, as Google's own emulator understands it", async () => {
  const email = freshEmail("fay");
  const { uid } = Auth.claims((await auth.signUp(email, PASSWORD)).idToken);
  // The emulator only knows two-step sign-in by text message. The script treats every kind the same.
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/demo-pantry/accounts:update`, {
    method: "POST",
    headers: { authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ localId: uid, emailVerified: true, mfa: { enrollments: [{ mfaEnrollmentId: "phone-1", phoneInfo: "+15555550100", enrolledAt: new Date().toISOString() }] } }),
  });
  assert.equal(r.status, 200);
  assert.ok((await auth.signIn(email, PASSWORD)).pending, "the password alone isn't enough");
  assert.match(await resetTwoStep(email), /✓ Two-step sign-in is off/);
  assert.equal(Auth.claims((await auth.signIn(email, PASSWORD)).idToken).uid, uid);
});
