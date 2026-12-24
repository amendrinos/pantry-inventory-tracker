// Signing up, signing in and resetting a password.
import test from "node:test";
import assert from "node:assert/strict";
import { Auth, PASSWORD, auth, confirmEmail, freshEmail } from "./helpers.mjs";

const fails = (p, kind) => assert.rejects(p, (e) => (assert.equal(e.kind, kind, `${e.code} ${e.message}`), true));

test("sign up, confirm the email, and sign in on another device", async () => {
  const email = freshEmail("ana");
  const s = await auth.signUp(email, PASSWORD);
  assert.equal(Auth.claims(s.idToken).confirmed, false);
  await auth.sendConfirmation(s.idToken);
  await confirmEmail(email);
  const again = await auth.refresh(s.refreshToken);
  const c = Auth.claims(again.idToken);
  assert.equal(c.confirmed, true);
  assert.equal(c.email, email);
  assert.ok(c.expires > Date.now());
  const other = await auth.signIn(email.toUpperCase(), PASSWORD);
  assert.equal(Auth.claims(other.idToken).uid, c.uid);
});

test("mistakes are explained without saying which part was wrong", async () => {
  const email = freshEmail("ben");
  await auth.signUp(email, PASSWORD);
  await fails(auth.signUp(email, PASSWORD), "wrong");
  await fails(auth.signUp("not-an-email", PASSWORD), "wrong");
  await fails(auth.signUp(freshEmail("c"), "abc"), "wrong");
  const messages = [];
  for (const [e, p] of [[email, "wrong password"], [freshEmail("nobody"), PASSWORD]]) await auth.signIn(e, p).catch((x) => messages.push(x.message));
  assert.equal(messages.length, 2);
  assert.equal(messages[0], messages[1]);
});

test("a reset for an unknown email looks the same as for a known one", async () => {
  const email = freshEmail("cy");
  await auth.signUp(email, PASSWORD);
  assert.equal(await auth.sendReset(email), undefined);
  assert.equal(await auth.sendReset(freshEmail("nobody")), undefined);
});

test("a dead session asks for a new sign-in, and no connection says offline", async () => {
  await fails(auth.refresh("nonsense"), "signed-out");
  const nowhere = Auth.connect({ apiKey: "x", accountsHost: "http://127.0.0.1:1", tokensHost: "http://127.0.0.1:1" });
  await fails(nowhere.signIn("a@example.org", PASSWORD), "offline");
});
