/*
 * Pantry Inventory Tracker: every key and lock, for sharing and for backup files.
 *
 * Uses only the browser's own cryptography (Web Crypto). In short:
 *
 *   password      Never sent anywhere. It is stretched (PBKDF2, 600,000 rounds)
 *                 and split in two. One half is what Google checks at sign-in.
 *                 The other unlocks the person's own key, and stays here.
 *   person        Everyone has a key pair (P-256). The private half is stored
 *                 online only after it is locked with their password.
 *   pantry        Each pantry has a random key that locks its changes
 *                 (AES-256-GCM). It is sealed to each person separately, and
 *                 replaced when someone is removed.
 *   invite link   Carries a random code Google never sees. It is mixed into the
 *                 first thing sealed to a new person.
 *   check code    Twelve digits a newcomer reads out to the coordinator. They
 *                 only match if nobody swapped the newcomer's public key.
 *   backup file   Locked with a password of its own, stretched the same way.
 *
 * The design and its limits are written up in docs/SECURITY_DESIGN.md.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryVault = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const APP = "pantry-inventory-tracker/v2";
  const ROUNDS = 600000; // OWASP's advice for PBKDF2 with SHA-256
  const MAX_PLAIN = 5 * 1024 * 1024;
  const MAX_FILE = 40 * 1024 * 1024; // more than a browser lets a site keep
  const PUB = 65; // bytes in a P-256 public key
  const CURVE = { name: "ECDH", namedCurve: "P-256" };
  const utf8 = new TextEncoder();
  const subtle = () => root.crypto.subtle;

  function toText(bytes) {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function toBytes(text) {
    const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  }
  function join(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) (out.set(p, at), (at += p.length));
    return out;
  }
  /** Two pieces kept as one, and apart again. */
  const pair = (a, b) => join([a.length >> 8, a.length & 255], a, b);
  const unpair = (bytes) => {
    const end = 2 + ((bytes[0] << 8) | bytes[1]);
    return [bytes.slice(2, end), bytes.slice(end)];
  };
  const random = (n) => root.crypto.getRandomValues(new Uint8Array(n));
  /** A random key, as text. */
  const newKey = () => toText(random(32));
  /** A name nobody can guess, for a pantry. */
  const newSpace = () => toText(random(16));
  const newId = () => toText(random(15));

  // ---------- deriving one key from another ----------
  const hkdf = (info, salt) => ({ name: "HKDF", hash: "SHA-256", salt: salt || utf8.encode(APP), info: typeof info === "string" ? utf8.encode(info) : info });
  const material = (bytes) => subtle().importKey("raw", bytes, "HKDF", false, ["deriveBits", "deriveKey"]);
  const aesFrom = (base, info) => subtle().deriveKey(hkdf(info), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const bitsFrom = async (base, info, bits) => new Uint8Array(await subtle().deriveBits(hkdf(info), base, bits));

  // ---------- locking and unlocking ----------
  /** `label` is part of the lock: data that is moved or relabelled no longer opens. */
  const lockWith = (label, iv) => ({ name: "AES-GCM", iv, additionalData: utf8.encode(`${APP}/${label}`) });
  async function lock(key, label, value) {
    const { bytes, zipped } = await zip(utf8.encode(JSON.stringify(value)));
    const iv = random(12);
    return join(iv, new Uint8Array(await subtle().encrypt(lockWith(label, iv), key, join([zipped ? 1 : 0], bytes))));
  }
  /** Throws if anything was changed, or it was locked with another key or label. */
  async function unlock(key, label, bytes, max = MAX_PLAIN) {
    const body = new Uint8Array(await subtle().decrypt(lockWith(label, bytes.slice(0, 12)), key, bytes.slice(12)));
    const plain = body[0] === 1 ? await unzip(body.slice(1), max) : body.slice(1);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // ---------- passwords ----------
  /** Slow on purpose, so that trying many takes an attacker a long time. */
  async function stretch(bytes, salt, bits) {
    const base = await subtle().importKey("raw", bytes, "PBKDF2", false, ["deriveBits"]);
    return subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: utf8.encode(`${APP}/${salt}`), iterations: ROUNDS }, base, bits);
  }
  /** The same password always gives the same two halves: { login, wrap }. `login` is all Google ever gets. */
  async function fromPassword(email, password) {
    const both = await material(await stretch(utf8.encode(tidyPassword(password)), `password/${String(email).trim().toLowerCase()}`, 256));
    return { login: toText(await bitsFrom(both, "login", 256)), wrap: await aesFrom(both, "unlock") };
  }
  /** Accented letters can be typed two ways, and phones add spaces at the end. */
  const tidyPassword = (password) => String(password ?? "").normalize("NFC").trim();

  // ---------- backup files ----------
  const fileKey = async (password, salt) => aesFrom(await material(await stretch(utf8.encode(tidyPassword(password)), `backup/${salt}`, 256)), "backup");
  /** Something locked with a password of its own: { salt, box }. `at`, when it was made, is part of the lock. */
  async function lockFile(password, at, value) {
    const salt = newSpace();
    return { salt, box: toText(await lock(await fileKey(password, salt), `backup/${at}`, value)) };
  }
  /** Throws if the password is wrong or anything was changed. It can't tell which. */
  const openFile = async (password, at, { salt, box }) => unlock(await fileKey(password, salt), `backup/${at}`, toBytes(box), MAX_FILE);
  /** A password nobody could guess, without letters that look alike: 20 of 31 characters, so about 99 bits. */
  function suggestPassword() {
    const letters = "abcdefghjkmnpqrstuvwxyz23456789";
    let p = "";
    while (p.length < 20) for (const b of random(32)) if (b < 248 && p.length < 20) p += letters[b % 31]; // 248 is 8 × 31, so each is as likely
    return p.replace(/.{4}(?=.)/g, "$&-");
  }

  // ---------- one person ----------
  /** A new key pair: { priv, pub }. The private key can still be saved at this point, and must be with wrapPerson(). */
  async function newPerson() {
    const pair = await subtle().generateKey(CURVE, true, ["deriveBits"]);
    return { priv: pair.privateKey, pub: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)) };
  }
  const usePriv = (pkcs8, canSave) => subtle().importKey("pkcs8", pkcs8, CURVE, canSave, ["deriveBits"]);
  const personLabel = (uid) => `person/${uid}`;
  /** The key pair locked with someone's password, for storing online. */
  async function wrapPerson(wrap, uid, me) {
    const priv = new Uint8Array(await subtle().exportKey("pkcs8", me.priv));
    return lock(wrap, personLabel(uid), { priv: toText(priv), pub: toText(me.pub) });
  }
  /** Opens it again. The private key can't be copied out of the browser unless `canSave`. */
  async function unwrapPerson(wrap, uid, bytes, canSave) {
    const r = await unlock(wrap, personLabel(uid), bytes);
    return { priv: await usePriv(toBytes(r.priv), !!canSave), pub: toBytes(r.pub) };
  }
  /** The same key pair, but its private half can no longer be copied out of the browser. */
  async function settle(me) {
    if (!me.priv.extractable) return me;
    return { priv: await usePriv(await subtle().exportKey("pkcs8", me.priv), false), pub: me.pub };
  }
  const agree = async (priv, pub) =>
    new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: await subtle().importKey("raw", pub, CURVE, false, []) }, priv, 256));

  /** A lock only this person can make or open: { lock(label, value), unlock(label, bytes) }. */
  async function ownLock(me) {
    const key = await aesFrom(await material(await agree(me.priv, me.pub)), "own");
    return { lock: (label, value) => lock(key, `own/${label}`, value), unlock: (label, bytes) => unlock(key, `own/${label}`, bytes) };
  }

  // ---------- sealing something to one person ----------
  /*
   * As in HPKE's pre-shared key mode: a throwaway key pair agrees a key with the
   * person's public key, and `extra` (text both sides already know, and the
   * server doesn't) is mixed in. Opening it takes the private key AND `extra`.
   * Making one that opens takes `extra` too, so the server can't forge one.
   */
  const sealKey = async (shared, extra, label, from, to) => aesFrom(await material(join(shared, utf8.encode(extra))), join(utf8.encode(`seal/${label}/`), from, to));
  async function seal(pub, extra, label, value) {
    if (!extra) throw new Error("nothing to mix in");
    const once = await newPerson();
    const key = await sealKey(await agree(once.priv, pub), extra, label, once.pub, pub);
    return join(once.pub, await lock(key, `seal/${label}`, value));
  }
  async function openSeal(me, extra, label, bytes) {
    const from = bytes.slice(0, PUB);
    const key = await sealKey(await agree(me.priv, from), extra, label, from, me.pub);
    return unlock(key, `seal/${label}`, bytes.slice(PUB));
  }

  // ---------- a pantry ----------
  /** One of a pantry's keys, ready to use: { lock(label, value), unlock(label, bytes) }. */
  async function openPantry(space, n, secret) {
    const key = await aesFrom(await material(toBytes(secret)), `pantry/${space}/${n}`);
    return { lock: (label, value) => lock(key, `${space}/${n}/${label}`, value), unlock: (label, bytes) => unlock(key, `${space}/${n}/${label}`, bytes) };
  }

  // ---------- invite links ----------
  /** The part of a link after "#" is never sent to any server. It holds no key to the inventory. */
  const makeLink = (page, space, code) => `${String(page).split(/[?#]/)[0]}#join=${space}${code}`;
  const newCode = () => toText(random(16));
  /** { space, code } from an invite link or text containing one, or null if there isn't one. */
  function readLink(text) {
    const m = /#join=([A-Za-z0-9_-]{22})([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/.exec(String(text ?? ""));
    return m ? { space: m[1], code: m[2] } : null;
  }
  /** What the storage service checks an invite by. It can't work out the code in the link from this. */
  const inviteId = async (code) => toText(await bitsFrom(await material(toBytes(code)), "invite", 120));
  /**
   * Twelve digits that stand for a newcomer's public key. The newcomer's device
   * works them out from its own key, and the coordinator's from the key it was
   * sent. Someone who controls the storage and has the invite link could try
   * other keys until the digits agree, so each try is made slow.
   */
  async function checkCode(space, uid, code, pub) {
    const bits = new DataView(await stretch(pub, `check/${space}/${uid}/${code}`, 64));
    const digits = String(bits.getBigUint64(0) % 1000000000000n).padStart(12, "0");
    return digits.replace(/\d{4}(?=\d)/g, "$& ");
  }

  // ---------- squeezing ----------
  async function drain(stream, max) {
    const parts = [];
    let size = 0;
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new Error("too large");
      }
      parts.push(value);
    }
    return join(...parts);
  }
  /** Squeeze long text down before it is locked. */
  async function zip(bytes) {
    if (bytes.length < 200) return { bytes, zipped: false };
    return { bytes: await drain(new Blob([bytes]).stream().pipeThrough(new root.CompressionStream("gzip")), Infinity), zipped: true };
  }
  const unzip = (bytes, max) => drain(new Blob([bytes]).stream().pipeThrough(new root.DecompressionStream("gzip")), max);

  const supported = () => !!(root.crypto && root.crypto.subtle && root.CompressionStream && root.DecompressionStream);

  return {
    ROUNDS, newKey, newSpace, newId, newCode, toText, toBytes, pair, unpair,
    fromPassword, tidyPassword, lockFile, openFile, suggestPassword,
    newPerson, wrapPerson, unwrapPerson, settle, ownLock,
    seal, openSeal, openPantry,
    makeLink, readLink, inviteId, checkCode, supported,
  };
});
