// These tests run against Google's own Firebase emulators, with the real access
// rules from firestore.rules. Start them with: npm run test:cloud
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const Auth = require("../auth.js");
export const Cloud = require("../cloud.js");
export const Vault = require("../vault.js");

export const PROJECT = "demo-pantry";
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}`;
const STORE = `http://${process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080"}`;
export const CONFIG = {
  projectId: PROJECT,
  apiKey: "emulator",
  accountsHost: `${AUTH}/identitytoolkit.googleapis.com`,
  tokensHost: `${AUTH}/securetoken.googleapis.com`,
  storageHost: STORE,
};
export const PASSWORD = "correct horse battery";
export const auth = Auth.connect(CONFIG);

let n = 0;
export const freshEmail = (who) => `${who}-${process.pid}-${Date.now().toString(36)}-${n++}@example.org`;

/** Click the link in the newest confirmation email. */
export async function confirmEmail(email) {
  const { oobCodes } = await (await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/oobCodes`)).json();
  const code = oobCodes.filter((c) => c.email === email && c.requestType === "VERIFY_EMAIL").pop();
  const r = await fetch(code.oobLink);
  if (!r.ok) throw new Error(`confirming ${email}: ${r.status}`);
}

/** The owner of the site adding a coordinator to the approved list, as they would in the console. */
export async function approve(email) {
  const url = `${STORE}/v1/projects/${PROJECT}/databases/(default)/documents/approved?documentId=${encodeURIComponent(email)}`;
  const r = await fetch(url, { method: "POST", headers: { authorization: "Bearer owner", "content-type": "application/json" }, body: "{}" });
  if (!r.ok) throw new Error(`approving ${email}: ${r.status} ${await r.text()}`);
}

/** Someone signed in: { me, cloud, session }. */
export async function person(who, { confirmed = false, approved = false } = {}) {
  const email = freshEmail(who);
  let session = await auth.signUp(email, PASSWORD);
  if (confirmed) {
    await auth.sendConfirmation(session.idToken);
    await confirmEmail(email);
    session = await auth.refresh(session.refreshToken);
  }
  if (approved) await approve(email);
  const c = Auth.claims(session.idToken);
  return { email, session, me: { uid: c.uid, email: c.email, confirmed: c.confirmed }, cloud: Cloud.connect(CONFIG, async () => session.idToken) };
}

/** A pantry with a coordinator and an open invite. */
export async function pantry() {
  const vault = await Vault.open(Vault.newSecret());
  const lead = await person("lead", { confirmed: true, approved: true });
  await lead.cloud.startPantry(vault.space, lead.me, await vault.lock(`name/${lead.me.uid}`, "Lead"));
  const { invite } = await lead.cloud.setInvite(vault.space, Vault.newId());
  return { vault, space: vault.space, lead, invite };
}
export async function member(p, who = "member") {
  const m = await person(who);
  await m.cloud.join(p.space, m.me, p.invite, await p.vault.lock(`name/${m.me.uid}`, who));
  return m;
}
export const bytes = (...b) => Uint8Array.from(b);
