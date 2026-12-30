/*
 * Pantry Inventory Tracker: signing in.
 *
 * Uses Google's Firebase Authentication over plain HTTPS. What people type is
 * never sent: vault.js turns the password into a sign-in code first, and that
 * code is what is called `login` here.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryAuth = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const ACCOUNTS = "https://identitytoolkit.googleapis.com";
  const TOKENS = "https://securetoken.googleapis.com";
  const TIMEOUT_MS = 20000;

  /**
   * kind says what to do about it:
   *   offline     no answer; try again later
   *   busy        the service is overloaded or a limit was reached
   *   wrong       the person typed something that needs fixing (`message` says what)
   *   signed-out  this device has to sign in again
   *   prove       allowed, but only after typing the password again
   *   refused     not allowed
   */
  class CloudError extends Error {
    constructor(kind, message, code) {
      super(message || kind);
      this.kind = kind;
      this.code = code || "";
    }
  }

  const NO_MATCH = "That email and password don't match. Check both, or reset your password.";
  const OLD_LINK = "That link has expired or was already used. Ask for a new one.";
  const BAD_CODE = "That code isn't right. Codes change every 30 seconds, so type the one showing now.";
  const WRONG = {
    EMAIL_EXISTS: "There is already an account for that email. Sign in instead.",
    INVALID_EMAIL: "That doesn't look like an email address.",
    MISSING_EMAIL: "Enter your email address.",
    MISSING_PASSWORD: "Enter your password.",
    INVALID_LOGIN_CREDENTIALS: NO_MATCH,
    INVALID_PASSWORD: NO_MATCH,
    EMAIL_NOT_FOUND: NO_MATCH,
    USER_DISABLED: "This account has been switched off. Ask the person who runs this site.",
    EXPIRED_OOB_CODE: OLD_LINK,
    INVALID_OOB_CODE: OLD_LINK,
    INVALID_CODE: BAD_CODE,
    MISSING_CODE: BAD_CODE,
    INVALID_MFA_PENDING_CREDENTIAL: "That took too long. Enter your password again.",
    SESSION_EXPIRED: "That took too long. Start again.",
    SECOND_FACTOR_EXISTS: "Two-step sign-in is already on for this account.",
    UNVERIFIED_EMAIL: "Confirm your email first, then try again.",
  };
  const SIGNED_OUT = ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "INVALID_ID_TOKEN", "USER_NOT_FOUND"];
  const BUSY = ["TOO_MANY_ATTEMPTS_TRY_LATER", "QUOTA_EXCEEDED", "RESOURCE_EXHAUSTED", "RESET_PASSWORD_EXCEED_LIMIT"];

  function explain(status, code) {
    if (WRONG[code]) return new CloudError("wrong", WRONG[code], code);
    if (SIGNED_OUT.includes(code)) return new CloudError("signed-out", "Please sign in again.", code);
    if (code === "CREDENTIAL_TOO_OLD_LOGIN_AGAIN") return new CloudError("prove", "Type your password again to do this.", code);
    if (BUSY.includes(code) || status === 429 || status >= 500) return new CloudError("busy", "Too many tries. Wait a few minutes, then try again.", code);
    return new CloudError("refused", "Signing in isn't available right now.", code);
  }

  /** Ask a service something. Returns { ok, status, answer }; throws only when there was no answer. */
  async function ask(url, options) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
    try {
      // Google is told which site is asking, and nothing more, so the key in team-config.js can be tied to this site.
      const r = await root.fetch(url, { ...options, signal: stop.signal, credentials: "omit", referrerPolicy: "strict-origin", cache: "no-store", redirect: "error" });
      const text = await r.text();
      let answer = null;
      try {
        answer = text ? JSON.parse(text) : {};
      } catch {
        // not from the service itself, for example a Wi-Fi sign-in page
        throw new CloudError("offline", "No connection.");
      }
      return { ok: r.ok, status: r.status, answer };
    } catch (e) {
      if (e instanceof CloudError) throw e;
      throw new CloudError("offline", "No connection. Check your internet and try again.");
    } finally {
      clearTimeout(timer);
    }
  }

  /** What an ID token says. The storage service checks its signature; this only reads it. */
  function claims(idToken) {
    const part = idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (ch) => ch.charCodeAt(0))));
    return {
      uid: c.user_id || c.sub,
      email: c.email || "",
      confirmed: c.email_verified === true,
      second: !!c.firebase?.sign_in_second_factor,
      lasts: (c.exp - c.iat) * 1000,
      /** How long ago the password was typed, when this token was made. */
      age: Math.max(0, c.iat - (c.auth_time || c.iat)) * 1000,
    };
  }

  /** config: { apiKey, home, accountsHost?, tokensHost? }. `home` is the site's own address, where links in emails end up. */
  function connect(config) {
    const key = `?key=${encodeURIComponent(config.apiKey)}`;
    async function post(url, headers, body) {
      const r = await ask(url, { method: "POST", headers, body });
      if (r.ok) return r.answer;
      const blocked = "API_KEY_HTTP_REFERRER_BLOCKED";
      if ((r.answer?.error?.details || []).some((d) => d.reason === blocked))
        throw new CloudError("refused", "Google couldn't tell that this is the tracker's own site, so it refused. If a setting or an add-on hides which site you're on, turn it off here, or use another browser.", blocked);
      // Codes can carry a note after them: "WEAK_PASSWORD : Password should be..."
      const code = String(r.answer?.error?.message || "").split(/[\s:]/)[0];
      throw explain(r.status, code);
    }
    const json = (path, body) => post(`${config.accountsHost || ACCOUNTS}/${path}${key}`, { "content-type": "application/json" }, JSON.stringify(body));
    const account = (what, body) => json(`v1/accounts:${what}`, body);
    const factor = (what, body) => json(`v2/accounts/${what}`, body);
    const session = (a) => ({ idToken: a.idToken || a.id_token, refreshToken: a.refreshToken || a.refresh_token });
    const factorsOf = async (idToken) => (await account("lookup", { idToken })).users?.[0]?.mfaInfo || [];
    /** { idToken, refreshToken }, or { pending, factor } when a code from an authenticator app is needed too. */
    function signedIn(a) {
      if (!a.mfaPendingCredential) return session(a);
      const app = (a.mfaInfo || []).find((f) => f.totpInfo) || {};
      return { pending: a.mfaPendingCredential, factor: app.mfaEnrollmentId || "" };
    }

    return {
      signUp: async (email, login) => session(await account("signUp", { email, password: login, returnSecureToken: true })),
      signIn: async (email, login) => signedIn(await account("signInWithPassword", { email, password: login, returnSecureToken: true })),
      finishSignIn: async (pending, id, code) =>
        session(await factor("mfaSignIn:finalize", { mfaPendingCredential: pending, mfaEnrollmentId: id, totpVerificationInfo: { verificationCode: code } })),
      /** A fresh ID token. They last an hour. */
      refresh: async (refreshToken) =>
        session(
          await post(
            `${config.tokensHost || TOKENS}/v1/token${key}`,
            { "content-type": "application/x-www-form-urlencoded" },
            new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString()
          )
        ),
      setLogin: async (idToken, login) => session(await account("update", { idToken, password: login, returnSecureToken: true })),

      // ----- two-step sign-in -----
      /** { key, session }: a secret for the person's authenticator app. */
      async startSecond(idToken) {
        const t = (await factor("mfaEnrollment:start", { idToken, totpEnrollmentInfo: {} })).totpSessionInfo;
        return { key: t.sharedSecretKey, session: t.sessionInfo };
      },
      finishSecond: async (idToken, info, code) =>
        session(await factor("mfaEnrollment:finalize", { idToken, displayName: "Authenticator app", totpVerificationInfo: { sessionInfo: info, verificationCode: code } })),
      /** Is it on for this account? The sign-in here may be from before that. */
      hasSecond: async (idToken) => (await factorsOf(idToken)).length > 0,
      /** Turn it off. Returns the new sign-in, or null if Google gave none: then it may have ended the one there was. */
      async dropSecond(idToken) {
        let s = null;
        for (const f of await factorsOf(idToken)) s = session(await factor("mfaEnrollment:withdraw", { idToken: s?.idToken || idToken, mfaEnrollmentId: f.mfaEnrollmentId }));
        return s?.idToken ? s : null;
      },

      // ----- links in emails -----
      // They open a page of Google's first. It confirms an address by itself, and then shows a way back to this one.
      sendConfirmation: (idToken) => account("sendOobCode", { requestType: "VERIFY_EMAIL", idToken, continueUrl: `${config.home}#team` }),
      /**
       * Send a link for setting a new password. Says the same whether or not the email has an account.
       *   "open"  Google's page passes it on to this site, which signs in with it: see openLink()
       *   "copy"  it has to be copied and pasted here, because the page it opens can't set a password that works with
       *           this site. Sent when Google refuses the first kind. On the free plan it sends five of those a day.
       */
      async sendReset(email) {
        try {
          await account("sendOobCode", { requestType: "EMAIL_SIGNIN", email, continueUrl: config.home, canHandleCodeInApp: true });
          return "open";
        } catch (e) {
          if (e.kind === "offline" || ["INVALID_EMAIL", "MISSING_EMAIL"].includes(e.code)) throw e;
        }
        try {
          await account("sendOobCode", { requestType: "PASSWORD_RESET", email });
        } catch (e) {
          if (e.code !== "EMAIL_NOT_FOUND") throw e;
        }
        return "copy";
      },
      /** Sign in with a link of the first kind. Google wants the address it was sent to as well, so that nobody can be signed in to someone else's account by a link. */
      async openLink(email, code) {
        try {
          return signedIn(await account("signInWithEmailLink", { email, oobCode: code }));
        } catch (e) {
          throw e.code === "INVALID_EMAIL" ? new CloudError("wrong", "That link was sent to a different email address. Type the one you asked with.", e.code) : e;
        }
      },
      /** What a link in an email is for: { email, does }. */
      async readLink(code) {
        const a = await account("resetPassword", { oobCode: code });
        return { email: a.email || "", does: a.requestType || "" };
      },
      useLink: (code) => account("update", { oobCode: code }),
      resetLogin: (code, login) => account("resetPassword", { oobCode: code, newPassword: login }),
      deleteAccount: (idToken) => account("delete", { idToken }),
    };
  }

  // ---------- choosing a password ----------
  const MIN_PASSWORD = 15; // NIST SP 800-63B-4, for a password used on its own
  const LEAKS = "https://api.pwnedpasswords.com/range/";

  /** What's wrong with a new password, or "" if it's fine. Length is what counts, so there are no rules about symbols. */
  function problemWith(password, email) {
    const p = String(password ?? "").normalize("NFC").trim();
    if ([...p].length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. Four or more random words work well.`;
    const plain = p.toLowerCase();
    if (new Set(plain).size < 6) return "That repeats the same few characters, so it would be quick to guess.";
    let rest = plain;
    for (const part of [String(email || "").toLowerCase(), String(email || "").toLowerCase().split("@")[0], "password", "pantry", "foodbank"]) if (part.length > 2) rest = rest.split(part).join("");
    if (rest.replace(/[^\p{L}\p{N}]/gu, "").length < 6) return "That is mostly your email or a common word, so it would be quick to guess.";
    return "";
  }

  /**
   * How many times a password shows up in known leaks, or null if that couldn't
   * be checked. Only the first 5 characters of its SHA-1 fingerprint are sent,
   * which thousands of passwords share, and the answer is padded to a random size.
   */
  async function leaked(password, address) {
    const p = String(password ?? "").normalize("NFC").trim();
    const print = Array.from(new Uint8Array(await root.crypto.subtle.digest("SHA-1", new TextEncoder().encode(p))), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    try {
      const r = await root.fetch((address || LEAKS) + print.slice(0, 5), { headers: { "Add-Padding": "true" }, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined });
      if (!r.ok) return null;
      const line = (await r.text()).split("\n").find((l) => l.startsWith(print.slice(5)));
      return line ? Number(line.split(":")[1]) || 0 : 0;
    } catch {
      return null;
    }
  }

  return { connect, claims, ask, CloudError, problemWith, leaked, MIN_PASSWORD, ACCOUNTS, TOKENS, LEAKS };
});
