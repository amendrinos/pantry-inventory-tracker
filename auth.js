/*
 * Pantry Inventory Tracker: signing in.
 *
 * Uses Google's Firebase Authentication over plain HTTPS. Passwords go straight
 * to Google and are never stored, on this device or in the pantry's data.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryAuth = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const ACCOUNTS = "https://identitytoolkit.googleapis.com";
  const TOKENS = "https://securetoken.googleapis.com";
  const TIMEOUT_MS = 20000;
  const MIN_PASSWORD = 10;

  /**
   * kind says what to do about it:
   *   offline     no answer; try again later
   *   busy        the service is overloaded or a limit was reached
   *   wrong       the person typed something that needs fixing (`message` says what)
   *   signed-out  this device has to sign in again
   *   refused     not allowed
   */
  class CloudError extends Error {
    constructor(kind, message, code) {
      super(message || kind);
      this.kind = kind;
      this.code = code || "";
    }
  }

  const WRONG = {
    EMAIL_EXISTS: "There is already an account for that email. Choose “I have an account” and sign in.",
    INVALID_EMAIL: "That doesn't look like an email address.",
    MISSING_EMAIL: "Enter your email address.",
    MISSING_PASSWORD: "Enter your password.",
    INVALID_LOGIN_CREDENTIALS: "That email and password don't match. Check both, or reset your password.",
    INVALID_PASSWORD: "That email and password don't match. Check both, or reset your password.",
    EMAIL_NOT_FOUND: "That email and password don't match. Check both, or reset your password.",
    WEAK_PASSWORD: `Use a longer password, at least ${MIN_PASSWORD} characters.`,
    PASSWORD_DOES_NOT_MEET_REQUIREMENTS: `Use a longer password, at least ${MIN_PASSWORD} characters.`,
  };
  const SIGNED_OUT = ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "INVALID_ID_TOKEN", "USER_NOT_FOUND", "USER_DISABLED", "CREDENTIAL_TOO_OLD_LOGIN_AGAIN"];
  const BUSY = ["TOO_MANY_ATTEMPTS_TRY_LATER", "QUOTA_EXCEEDED", "RESOURCE_EXHAUSTED", "RESET_PASSWORD_EXCEED_LIMIT"];

  function explain(status, code) {
    if (WRONG[code]) return new CloudError("wrong", WRONG[code], code);
    if (SIGNED_OUT.includes(code)) return new CloudError("signed-out", "Please sign in again.", code);
    if (BUSY.includes(code) || status === 429 || status >= 500) return new CloudError("busy", "Too many tries. Wait a few minutes, then try again.", code);
    return new CloudError("refused", "Signing in isn't available right now.", code);
  }

  /** Ask a service something. Returns { ok, status, answer }; throws only when there was no answer. */
  async function ask(url, options) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
    try {
      const r = await root.fetch(url, { ...options, signal: stop.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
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
    return { uid: c.user_id || c.sub, email: c.email || "", confirmed: c.email_verified === true, lasts: (c.exp - c.iat) * 1000 };
  }

  /** config: { apiKey, accountsHost?, tokensHost? } */
  function connect(config) {
    const key = `?key=${encodeURIComponent(config.apiKey)}`;
    async function post(url, headers, body) {
      const r = await ask(url, { method: "POST", headers, body });
      if (r.ok) return r.answer;
      // Codes can carry a note after them: "WEAK_PASSWORD : Password should be..."
      const code = String(r.answer?.error?.message || "").split(/[\s:]/)[0];
      throw explain(r.status, code);
    }
    const account = (what, body) => post(`${config.accountsHost || ACCOUNTS}/v1/accounts:${what}${key}`, { "content-type": "application/json" }, JSON.stringify(body));
    const session = (a) => ({ idToken: a.idToken || a.id_token, refreshToken: a.refreshToken || a.refresh_token });

    return {
      signUp: async (email, password) => session(await account("signUp", { email, password, returnSecureToken: true })),
      signIn: async (email, password) => session(await account("signInWithPassword", { email, password, returnSecureToken: true })),
      /** A fresh ID token. They last an hour. */
      refresh: async (refreshToken) =>
        session(
          await post(
            `${config.tokensHost || TOKENS}/v1/token${key}`,
            { "content-type": "application/x-www-form-urlencoded" },
            new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString()
          )
        ),
      sendConfirmation: (idToken) => account("sendOobCode", { requestType: "VERIFY_EMAIL", idToken }),
      /** Always looks successful, so nobody can use it to find out who has an account. */
      async sendReset(email) {
        try {
          await account("sendOobCode", { requestType: "PASSWORD_RESET", email });
        } catch (e) {
          if (e.code !== "EMAIL_NOT_FOUND") throw e;
        }
      },
      deleteAccount: (idToken) => account("delete", { idToken }),
    };
  }

  return { connect, claims, ask, CloudError, MIN_PASSWORD, ACCOUNTS, TOKENS };
});
