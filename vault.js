/*
 * Pantry Inventory Tracker: locking what is shared.
 *
 * Every pantry that shares has one random secret. Two things are made from it:
 * an address to store changes at, and a key to lock them with. The storage
 * service only ever sees the address and locked data, so neither Google nor
 * whoever runs this site can read a pantry's inventory.
 *
 * People get the secret from an invite link. It sits after the "#", a part
 * browsers never send to any server. The link alone isn't enough to get in:
 * the storage service also wants a sign-in and an invite that is still open.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(globalThis);
  else root.PantryVault = factory(root);
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";
  const SECRET = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes
  const MAX_PLAIN = 5 * 1024 * 1024;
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
  const random = (n) => root.crypto.getRandomValues(new Uint8Array(n));
  const newSecret = () => toText(random(16));
  const newId = () => toText(random(15));

  /** page: the app's address. invite: "" for a link that only suits people already on the team. */
  const makeLink = (page, secret, invite) => `${String(page).split("#")[0]}#join=${secret}${invite || ""}`;
  /** { secret, invite } from an invite link or text containing one, or null if there isn't one. */
  function readLink(text) {
    const m = /#join=([A-Za-z0-9_-]{22})([A-Za-z0-9_-]{20})?(?![A-Za-z0-9_-])/.exec(String(text ?? ""));
    return m ? { secret: m[1], invite: m[2] || "" } : null;
  }

  /** Opens a pantry's vault: { space, lock(id, value), unlock(id, bytes) }. */
  async function open(secret) {
    if (!SECRET.test(secret)) throw new Error("bad secret");
    const base = await subtle().importKey("raw", toBytes(secret), "HKDF", false, ["deriveBits", "deriveKey"]);
    const from = (info) => ({ name: "HKDF", hash: "SHA-256", salt: utf8.encode("pantry-inventory-tracker/v1"), info: utf8.encode(info) });
    const space = toText(new Uint8Array(await subtle().deriveBits(from("address"), base, 128)));
    const key = await subtle().deriveKey(from("key"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    // The address and id are part of the lock, so data can't be moved or relabelled unnoticed.
    const lockFor = (id, iv) => ({ name: "AES-GCM", iv, additionalData: utf8.encode(`${space}/${id}`) });

    async function lock(id, value) {
      const { bytes, zipped } = await zip(utf8.encode(JSON.stringify(value)));
      const iv = random(12);
      const body = new Uint8Array(bytes.length + 1);
      body[0] = zipped ? 1 : 0;
      body.set(bytes, 1);
      const locked = new Uint8Array(await subtle().encrypt(lockFor(id, iv), key, body));
      const out = new Uint8Array(12 + locked.length);
      out.set(iv);
      out.set(locked, 12);
      return out;
    }
    /** Throws if the data was changed, or locked with another key. */
    async function unlock(id, bytes) {
      const body = new Uint8Array(await subtle().decrypt(lockFor(id, bytes.slice(0, 12)), key, bytes.slice(12)));
      const plain = body[0] === 1 ? await unzip(body.slice(1)) : body.slice(1);
      return JSON.parse(new TextDecoder().decode(plain));
    }
    return { space, lock, unlock };
  }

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
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) (out.set(p, at), (at += p.length));
    return out;
  }
  /** Squeeze text down where the browser can. Older ones send it as it is. */
  async function zip(bytes) {
    if (!root.CompressionStream || bytes.length < 200) return { bytes, zipped: false };
    return { bytes: await drain(new Blob([bytes]).stream().pipeThrough(new root.CompressionStream("gzip")), Infinity), zipped: true };
  }
  async function unzip(bytes) {
    if (!root.DecompressionStream) throw new Error("old browser");
    return drain(new Blob([bytes]).stream().pipeThrough(new root.DecompressionStream("gzip")), MAX_PLAIN);
  }

  const supported = () => !!(root.crypto && root.crypto.subtle && root.CompressionStream && root.DecompressionStream);

  return { newSecret, newId, makeLink, readLink, open, supported };
});
