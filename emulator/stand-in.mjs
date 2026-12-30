// Google's local emulator can't do some parts of the real service, so this small
// server stands in for them, answering the way Google's documentation and its
// own web library say the real one does:
//   - two-step sign-in with an authenticator app
//   - running out of links for the day (five on the free plan)
//   - Have I Been Pwned's list of leaked passwords (a list of one, here)
// Everything else is passed on to the emulator untouched.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { AUTH, CONFIG, altered } from "./helpers.mjs";

export const LEAKED = "iloveyou princess monkey";
const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const toBase32 = (bytes) => [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("").match(/.{5}/g).map((b) => A32[parseInt(b, 2)]).join("");
/** What an authenticator app shows for a secret at a moment (RFC 6238). */
export function codeFor(secret, at = Date.now()) {
  const bits = [...secret].map((c) => A32.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const mac = createHmac("sha1", key).update(step).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

/**
 * { config, address, close(), off, spent, terse, keeps }: `config` is for the app. Set `off` to act like a project without
 * two-step sign-in, and add an email to `spent` to act as if the day's sign-in links were used up when that address
 * asks for one.
 *
 * Google's documentation leaves some answers open, so the app has to manage with either. Set `terse` for the least
 * it allows: turning two-step sign-in on gives a sign-in that doesn't mention it, and turning it off ends the
 * sign-in. Set `keeps` for a sign-in that still mentions the second step after a new password.
 */
export async function standIn() {
  const factors = new Map(); // account → { id, secret }
  const starting = new Map(); // session → { uid, secret }
  const half = new Map(); // pending credential → { uid, tokens }
  const behind = new Map(); // refresh token we made up → the emulator's
  const latest = new Map(); // account → the emulator's newest refresh token
  const dead = new Set(); // refresh tokens that were cancelled
  const me = { off: false, spent: new Set(), terse: false, keeps: false };
  const uidOf = (idToken) => JSON.parse(Buffer.from(idToken.split(".")[1], "base64url")).user_id;
  const good = (secret, code) => [-30000, 0, 30000].some((d) => codeFor(secret, Date.now() + d) === code);
  const strong = (idToken, id) => altered(idToken, (t) => void Object.assign(t.firebase, { sign_in_second_factor: "totp", second_factor_identifier: id }));
  const issue = (uid, idToken) => {
    const refreshToken = "second-" + randomBytes(12).toString("hex");
    behind.set(refreshToken, { uid, real: latest.get(uid), id: factors.get(uid).id });
    return { idToken: strong(idToken, factors.get(uid).id), refreshToken };
  };
  /** Cancel every sign-in of this account. The emulator doesn't do that by itself. */
  const end = (uid) => {
    for (const [token, b] of behind) if (b.uid === uid) dead.add(token);
    dead.add(latest.get(uid));
  };
  const no = (message) => ({ status: 400, body: { error: { code: 400, message } } });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let raw = "";
    for await (const part of req) raw += part;
    const send = (status, body) => res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain" : "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*" }).end(typeof body === "string" ? body : JSON.stringify(body));
    if (req.method === "OPTIONS") return send(204, "");
    if (url.pathname.startsWith("/range/")) {
      const print = createHash("sha1").update(LEAKED).digest("hex").toUpperCase();
      const padding = Array.from({ length: 5 }, () => randomBytes(18).toString("hex").slice(0, 35).toUpperCase() + ":0");
      return send(200, [...(print.startsWith(url.pathname.slice(7)) ? [`${print.slice(5)}:4021`] : []), ...padding].join("\r\n"));
    }
    const does = url.pathname.split("/").pop();
    const json = (req.headers["content-type"] || "").includes("json") && raw ? JSON.parse(raw) : {};
    const pass = async (body = raw) => {
      const headers = { "content-type": req.headers["content-type"] || "application/json" };
      if (req.headers.authorization) headers.authorization = req.headers.authorization; // the owner of the project
      const r = await fetch(AUTH + req.url, { method: req.method, headers, body: req.method === "POST" ? body : undefined });
      return { status: r.status, body: await r.json() };
    };
    const answer = async () => {
      switch (does) {
        case "mfaEnrollment:start": {
          if (me.off) return no("OPERATION_NOT_ALLOWED : TOTP based MFA not enabled.");
          const token = JSON.parse(Buffer.from(json.idToken.split(".")[1], "base64url"));
          if (!token.email_verified) return no("UNVERIFIED_EMAIL : Need to verify email first before enrolling second factors.");
          if (Date.now() / 1000 - token.auth_time > 300) return no("CREDENTIAL_TOO_OLD_LOGIN_AGAIN");
          if (factors.has(token.user_id)) return no("SECOND_FACTOR_EXISTS");
          const session = randomBytes(12).toString("hex");
          starting.set(session, { uid: token.user_id, secret: toBase32(randomBytes(20)) });
          return { status: 200, body: { totpSessionInfo: { sharedSecretKey: starting.get(session).secret, verificationCodeLength: 6, hashingAlgorithm: "SHA1", periodSec: 30, sessionInfo: session, finalizeEnrollmentTime: new Date(Date.now() + 300000).toISOString() } } };
        }
        case "mfaEnrollment:finalize": {
          const s = starting.get(json.totpVerificationInfo.sessionInfo);
          if (!s || s.uid !== uidOf(json.idToken)) return no("INVALID_SESSION_INFO");
          if (!good(s.secret, json.totpVerificationInfo.verificationCode)) return no("INVALID_CODE");
          factors.set(s.uid, { id: randomBytes(8).toString("hex"), secret: s.secret });
          return { status: 200, body: { ...(me.terse ? { idToken: json.idToken, refreshToken: latest.get(s.uid) } : issue(s.uid, json.idToken)), totpAuthInfo: {} } };
        }
        case "mfaEnrollment:withdraw": {
          const uid = uidOf(json.idToken);
          if (factors.get(uid)?.id !== json.mfaEnrollmentId) return no("MFA_ENROLLMENT_NOT_FOUND");
          factors.delete(uid);
          if (me.terse) {
            end(uid);
            return { status: 200, body: {} };
          }
          const idToken = altered(json.idToken, (t) => void (delete t.firebase.sign_in_second_factor, delete t.firebase.second_factor_identifier));
          return { status: 200, body: { idToken, refreshToken: latest.get(uid) } };
        }
        case "mfaSignIn:finalize": {
          const h = half.get(json.mfaPendingCredential);
          if (!h) return no("INVALID_MFA_PENDING_CREDENTIAL");
          const f = factors.get(h.uid);
          if (json.mfaEnrollmentId !== f.id) return no("MFA_ENROLLMENT_NOT_FOUND");
          if (!good(f.secret, json.totpVerificationInfo.verificationCode)) return no("INVALID_CODE");
          half.delete(json.mfaPendingCredential);
          return { status: 200, body: issue(h.uid, h.idToken) };
        }
        case "accounts:sendOobCode":
          if (json.requestType === "EMAIL_SIGNIN" && me.spent.has(json.email)) return no("QUOTA_EXCEEDED : Exceeded daily quota for email sign-in.");
          return pass();
        case "accounts:signUp":
        case "accounts:signInWithEmailLink":
        case "accounts:signInWithPassword": {
          const r = await pass();
          if (r.status !== 200) return r;
          const uid = r.body.localId;
          latest.set(uid, r.body.refreshToken);
          dead.delete(r.body.refreshToken); // the emulator uses the same one again for the same person
          const f = factors.get(uid);
          if (!f || does === "accounts:signUp") return r;
          const pending = randomBytes(12).toString("hex");
          half.set(pending, { uid, idToken: r.body.idToken });
          return { status: 200, body: { localId: uid, email: r.body.email, mfaPendingCredential: pending, mfaInfo: [{ mfaEnrollmentId: f.id, displayName: "Authenticator app", enrolledAt: new Date().toISOString(), totpInfo: {} }] } };
        }
        case "accounts:update": {
          const r = await pass();
          if (r.status === 200 && url.pathname.includes("/projects/")) {
            // From the owner of the project: see scripts/reset-two-step.sh.
            if (json.mfa) factors.delete(json.localId);
            if (json.validSince) end(json.localId);
            return r;
          }
          if (!me.keeps || r.status !== 200 || !json.idToken || !factors.has(r.body.localId)) return r;
          latest.set(r.body.localId, r.body.refreshToken);
          return { status: 200, body: { ...r.body, ...issue(r.body.localId, r.body.idToken) } };
        }
        case "accounts:lookup": {
          const r = await pass();
          for (const u of r.body.users || []) if (factors.has(u.localId)) u.mfaInfo = [{ mfaEnrollmentId: factors.get(u.localId).id, totpInfo: {} }];
          return r;
        }
        case "token": {
          const form = new URLSearchParams(raw);
          const mine = form.get("refresh_token");
          if (dead.has(mine)) return no("TOKEN_EXPIRED");
          const b = behind.get(mine);
          if (!b) return pass();
          form.set("refresh_token", b.real);
          const r = await pass(form.toString());
          if (r.status === 200) Object.assign(r.body, { id_token: strong(r.body.id_token, b.id), refresh_token: mine });
          return r;
        }
        default:
          return pass();
      }
    };
    try {
      const { status, body } = await answer();
      send(status, body);
    } catch (e) {
      send(500, { error: { message: String(e) } });
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const here = `http://127.0.0.1:${server.address().port}`;
  return Object.assign(me, {
    address: here,
    config: { ...CONFIG, accountsHost: `${here}/identitytoolkit.googleapis.com`, tokensHost: `${here}/securetoken.googleapis.com`, leaksHost: `${here}/range/` },
    close: () => server.close(),
  });
}
