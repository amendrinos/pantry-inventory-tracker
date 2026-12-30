// These tests run against Google's own Firebase emulators, with the real access
// rules from firestore.rules. Start them with: npm run test:cloud
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
export const Auth = require("../auth.js");
export const Cloud = require("../cloud.js");
export const Vault = require("../vault.js");

const ACCOUNTS_PROJECT = "demo-pantry";
export const PROJECT = process.env.PANTRY_PROJECT || ACCOUNTS_PROJECT; // see mutate-rules.mjs
export const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}`;
const STORE = `http://${process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080"}`;
export const CONFIG = {
  projectId: PROJECT,
  apiKey: "emulator",
  accountsHost: `${AUTH}/identitytoolkit.googleapis.com`,
  tokensHost: `${AUTH}/securetoken.googleapis.com`,
  storageHost: STORE,
  home: "https://example.org/app/",
};
export const PASSWORD = "correct horse battery staple";
export const auth = Auth.connect(CONFIG);

let n = 0;
export const freshEmail = (who) => `${who}-${process.pid}-${Date.now().toString(36)}-${n++}@example.org`;

/**
 * The newest email of one kind: the link in it, and the code inside that. EMAIL_SIGNIN is the usual one for a
 * forgotten password, PASSWORD_RESET the spare, and VERIFY_EMAIL confirms an address.
 */
export async function emailed(email, kind) {
  const { oobCodes } = await (await fetch(`${AUTH}/emulator/v1/projects/${ACCOUNTS_PROJECT}/oobCodes`)).json();
  const found = oobCodes.filter((c) => c.email === email && c.requestType === kind).pop();
  if (!found) throw new Error(`no ${kind} email to ${email}`);
  return { link: found.oobLink, code: found.oobCode };
}
/** Use the link in the newest confirmation email. */
export const confirmEmail = async (email) => auth.useLink((await emailed(email, "VERIFY_EMAIL")).code);

const documents = `${STORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
/** As the owner of the Google project, whom no rule stops. */
export async function asOwner(path, body, method) {
  const r = await fetch(documents + path, { method: method || (body ? "POST" : "GET"), headers: { authorization: "Bearer owner", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
}
/** The owner of the site adding a coordinator to the approved list, as they would in the console. */
export const approve = (email) => asOwner(`/approved?documentId=${encodeURIComponent(email)}`, {});

/**
 * The owner of the site running scripts/reset-two-step.sh for someone, and typing their email twice. It runs as it
 * is. Only its way to Google is swapped, so that it talks to `google` instead and is signed in the emulator's way.
 */
export async function resetTwoStep(email, google = AUTH) {
  const dir = mkdtempSync(join(tmpdir(), "pantry-reset-"));
  try {
    mkdirSync(join(dir, "copy/scripts"), { recursive: true });
    for (const f of ["scripts/reset-two-step.sh", "scripts/google.sh"]) copyFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), join(dir, "copy", f));
    writeFileSync(join(dir, "copy/team-config.js"), `self.PantryTeamConfig = { projectId: "${ACCOUNTS_PROJECT}" };`);
    writeFileSync(join(dir, "gcloud"), `#!/bin/sh\n[ "$1" = auth ] && echo owner || echo sam@example.org\n`, { mode: 0o755 });
    writeFileSync(join(dir, "curl"), `#!/usr/bin/env bash\nPATH="$REAL_PATH" exec curl --noproxy 127.0.0.1 "\${@/#https:\\/\\//$GOOGLE/}"\n`, { mode: 0o755 });
    const env = { ...process.env, REAL_PATH: process.env.PATH, PATH: `${dir}:${process.env.PATH}`, GOOGLE: google };
    // The stand-in runs in this very process, so waiting has to leave it free to answer.
    return await new Promise((ok, no) => {
      const script = execFile("bash", [join(dir, "copy/scripts/reset-two-step.sh")], { timeout: 30000, env }, (e, out, err) => (e ? no(new Error(out + err)) : ok(out)));
      script.stdin.end(`${email}\n${email}\n`);
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** The same sign-in with something about it changed. Only the emulator accepts a token nobody signed. */
export function altered(idToken, change) {
  const c = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url"));
  return `${part({ alg: "none", typ: "JWT" })}.${part(change(c) || c)}.`;
}

const secondStep = (t) => void (t.firebase.sign_in_second_factor = "totp");
/**
 * Someone signed in, with a key pair: { email, session, me, keys, cloud, as(change) }. Google's emulator has no
 * two-step sign-in with an authenticator app, so `second` puts the mark in the sign-in that Google would.
 */
export async function person(who, { confirmed = true, approved = false, second = false } = {}) {
  const email = freshEmail(who);
  let session = await auth.signUp(email, Vault.newKey());
  if (confirmed) {
    await auth.sendConfirmation(session.idToken);
    await confirmEmail(email);
    session = await auth.refresh(session.refreshToken);
  }
  if (approved) await approve(email);
  const c = Auth.claims(session.idToken);
  const at = (idToken) => ({ idToken, cloud: Cloud.connect(CONFIG, async () => idToken) });
  const usual = second ? altered(session.idToken, secondStep) : session.idToken;
  return {
    email,
    session,
    me: { uid: c.uid, email: c.email },
    keys: await Vault.newPerson(),
    ...at(usual),
    /** The same person with a different sign-in: aged(20 minutes), or with or without the second step. */
    as: (change) => at(altered(usual, change)),
    aged(seconds) {
      return this.as((t) => void (t.auth_time = Math.floor(Date.now() / 1000) - seconds));
    },
    withSecond() {
      return this.as(secondStep);
    },
    withoutSecond() {
      return this.as((t) => void delete t.firebase.sign_in_second_factor);
    },
  };
}

export const bytes = (...b) => Uint8Array.from(b);
const NAME = bytes(1, 2, 3);

/** A pantry with a coordinator and an open invite. The keys in it are stand-ins: these tests are about access. */
export async function pantry() {
  const space = Vault.newSpace();
  const lead = await person("lead", { approved: true, second: true });
  await lead.cloud.startPantry(space, lead.me, { pub: lead.keys.pub, name: NAME, sealed: bytes(1), log: Vault.newId() });
  const invite = Vault.newId();
  await lead.cloud.setInvite(space, { id: invite, code: bytes(1), k: 1, until: Date.now() + 7 * 86400000 }, { by: lead.me.uid, log: Vault.newId() });
  return { space, lead, invite, by: () => ({ by: lead.me.uid, log: Vault.newId() }) };
}
/** Someone who has asked to join and is waiting. */
export async function asker(p, who = "asker") {
  const m = await person(who);
  await m.cloud.askToJoin(p.space, m.me, { pub: m.keys.pub, invite: p.invite, log: Vault.newId() });
  return m;
}
/** What a coordinator sends to give the pantry its second key, sealed to these people. */
export const nextKey = async (p, uids, prev = bytes(1)) => ({ at: (await p.lead.cloud.epoch(p.space, 1)).at, prev, boxes: Object.fromEntries(uids.map((uid) => [uid, bytes(1)])), ...p.by() });
/** The record of someone who is asking, as the coordinator sees it. */
export const asking = async (p, m) => p.lead.cloud.membership(p.space, m.me.uid);
/** Someone a coordinator let in. */
export async function member(p, who = "member") {
  const m = await asker(p, who);
  await p.lead.cloud.approve(p.space, await asking(p, m), 1, { welcome: bytes(1), sealed: bytes(2), ...p.by() });
  return m;
}
