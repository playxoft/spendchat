import { seal, unseal } from "@/lib/secret-box";

/**
 * MCP connection secrets and upload-link secrets, as pure functions.
 *
 * A connection secret is `scm_` + 32 random bytes in base64url (256 bits), so
 * it needs no keyed hash: it's found by plain SHA-256, which a copy of the
 * database can't turn back into a usable secret. It's also kept sealed (see
 * `lib/secret-box.ts`) because its owner can copy the URL again from
 * Settings — the owner's decision. Upload links use `scu_` the same way but
 * are never sealed: they're shown once, to the agent, and live 15 minutes.
 */

export const CONNECTION_PREFIX = "scm_";
export const UPLOAD_PREFIX = "scu_";
const SECRET_BYTES = 32;
/** base64url of 32 bytes, unpadded. */
const SECRET_CHARS = 43;

const CONNECTION_RE = new RegExp(`^${CONNECTION_PREFIX}[A-Za-z0-9_-]{${SECRET_CHARS}}$`);
const UPLOAD_RE = new RegExp(`^${UPLOAD_PREFIX}[A-Za-z0-9_-]{${SECRET_CHARS}}$`);

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomSecret(prefix: string): string {
  return prefix + base64Url(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
}

/** A fresh connection secret: `scm_…`. */
export function newConnectionSecret(): string {
  return randomSecret(CONNECTION_PREFIX);
}

/** A fresh upload-link secret: `scu_…`. */
export function newUploadSecret(): string {
  return randomSecret(UPLOAD_PREFIX);
}

/** Could this be a connection secret? Checked before any database read. */
export function isConnectionSecret(value: string | null | undefined): value is string {
  return typeof value === "string" && CONNECTION_RE.test(value);
}

export function isUploadSecret(value: string | null | undefined): value is string {
  return typeof value === "string" && UPLOAD_RE.test(value);
}

/** What a secret is stored and looked up by: SHA-256, hex. */
export async function secretHash(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The last four characters, to tell connections apart without showing the secret. */
export function secretHint(secret: string): string {
  return secret.slice(-4);
}

/** Used only where no server secret exists at all — tests and a bare `next dev`. */
const DEV_SECRET = "spendchat-mcp-dev-secret";

/**
 * The key connection secrets are sealed under: `MCP_SECRET` when set, else the
 * first server-only secret every deployment already has. Changing it only
 * means existing URLs can't be shown again (they still work — lookups go by
 * hash); the owner can regenerate one to see it.
 */
export function mcpSealSecret(): string {
  const found = [
    process.env.MCP_SECRET,
    process.env.PROMO_CODE_SECRET,
    process.env.ZEPTOMAIL_TOKEN,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.NEON_POSTGRES_DATABASE_URL,
  ].find((v): v is string => typeof v === "string" && v.length >= 16);
  if (found) return found;
  if (process.env.NODE_ENV === "production") {
    throw new Error("MCP connections need a server secret (MCP_SECRET) to seal with");
  }
  return DEV_SECRET;
}

const SEAL_PURPOSE = "mcp-connection";

export function sealConnectionSecret(secret: string, key: string = mcpSealSecret()): Promise<string> {
  return seal(secret, SEAL_PURPOSE, key);
}

export function unsealConnectionSecret(sealed: string | null, key: string = mcpSealSecret()): Promise<string | null> {
  return unseal(sealed, SEAL_PURPOSE, key);
}

/** The URL an app connects to: the secret in the path. */
export function connectionUrl(origin: string, secret: string): string {
  return `${origin.replace(/\/+$/, "")}/mcp/${secret}`;
}
