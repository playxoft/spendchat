/**
 * Reversible encryption for the few secrets we must be able to show again to
 * the person they belong to: a promo code in the admin list, an MCP
 * connection's URL in its owner's Settings, a student's discount code — and,
 * as bytes, a student's ID photo while it waits to be checked. Lookups never go through it —
 * each of those is found by a hash — so a lost or rotated key only costs the
 * "show it again" convenience, never access.
 *
 * AES-256-GCM, keyed by SHA-256 of a purpose label and the caller's server
 * secret, so one secret can serve several purposes without one sealed value
 * opening under another's label. The purpose is also bound as additional data.
 * Sealed form: `v1.<iv>.<ciphertext>`, both base64url, safe for a text column.
 * Pure Web Crypto, so it runs the same on Workers, Node and in tests.
 */

const VERSION = "v1";

const keys = new Map<string, Promise<CryptoKey>>();

function aesKey(purpose: string, secret: string): Promise<CryptoKey> {
  const id = `${purpose}\u0000${secret}`;
  let key = keys.get(id);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(`spendchat-secret-box:${VERSION}:${purpose}:${secret}`))
      .then((raw) => crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]));
    keys.set(id, key);
  }
  return key;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Encrypt `plain` for `purpose` under `secret`. A fresh random IV every call. */
export async function seal(plain: string, purpose: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(purpose) },
    await aesKey(purpose, secret),
    new TextEncoder().encode(plain),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ct))}`;
}

/**
 * Encrypt bytes for `purpose` under `secret` — a student's ID photo before it
 * goes to storage, so the stored object is unreadable without the server's
 * key even if its name leaked. Laid out as `iv (12 bytes) ‖ ciphertext`.
 */
export async function sealBytes(plain: Uint8Array, purpose: string, secret: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(purpose) },
    await aesKey(purpose, secret),
    plain.slice(),
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ct), 12);
  return out;
}

/** Decrypt what `sealBytes` made, or null for a different key or purpose, or tampered bytes. Never throws. */
export async function unsealBytes(sealed: Uint8Array, purpose: string, secret: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (sealed.byteLength <= 12 + 16) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: new TextEncoder().encode(purpose) },
      await aesKey(purpose, secret),
      sealed.slice(12),
    );
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

/**
 * Decrypt a value `seal` made, or null when it can't be: a different key or
 * purpose, a tampered or truncated value, or null/garbage in the column.
 * Never throws — callers fall back to whatever they showed before.
 */
export async function unseal(sealed: string | null | undefined, purpose: string, secret: string): Promise<string | null> {
  if (!sealed) return null;
  const [version, ivText, ctText, extra] = sealed.split(".");
  if (version !== VERSION || !ivText || !ctText || extra !== undefined) return null;
  const iv = fromBase64Url(ivText);
  const ct = fromBase64Url(ctText);
  if (!iv || iv.length !== 12 || !ct) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(purpose) },
      await aesKey(purpose, secret),
      ct,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
