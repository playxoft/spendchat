import "server-only";
import { SignJWT, importPKCS8 } from "jose";
import { firebaseConfig } from "@/lib/firebase-config";
import { describeError, logger } from "@/lib/logger";

/**
 * The few Firebase Authentication admin calls the site admin needs — disable or
 * re-enable an account, and read whether it's disabled — made with `fetch` and
 * `jose` only. `firebase-admin` is Node-only and unfit for Workers (see
 * `firebase-verify.ts`), and these are two REST calls anyway.
 *
 * Credentials are one optional secret, `FIREBASE_SERVICE_ACCOUNT`: the service
 * account's JSON key (`project_id`, `client_email`, `private_key`) on one line.
 * Unset, malformed, or for a different project than `NEXT_PUBLIC_FIREBASE_CONFIG`
 * = not configured, and every call answers `not_configured` without a request.
 *
 * Auth is Google's OAuth2 JWT-bearer grant: an RS256 JWT signed with the
 * service account's key buys an access token, kept in module memory (per
 * isolate) until a minute before it expires. Only the token string is cached —
 * never a promise, which Workers won't let one request await for another.
 *
 * Nothing here throws: each call returns the account's state or why it
 * couldn't get it. No log line ever carries the token, the key, the account's
 * email or the Firebase uid.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1";
const SCOPES = [
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/cloud-platform",
];
/** Per request, so a hung Google endpoint can't hold an admin action open. */
const TIMEOUT_MS = 8_000;
/** Refresh this long before the token's own expiry. */
const EXPIRY_MARGIN_MS = 60_000;
/** The assertion's own life — Google accepts at most an hour. */
const ASSERTION_SECONDS = 3_600;

/** What Firebase says about one account, or why it couldn't say. */
export type FirebaseUserState = "disabled" | "enabled" | "not_found" | "not_configured" | "failed";

type ServiceAccount = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  privateKeyId: string | null;
};

/**
 * The parsed secret, re-parsed (and a problem with it logged) only when it or
 * the web config changes — once per isolate, not once per call.
 */
let parsed: { key: string; account: ServiceAccount | null } | null = null;
let cachedToken: { forKey: string; token: string; expiresAt: number } | null = null;

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The service account from `FIREBASE_SERVICE_ACCOUNT`, or null when it can't be used. */
function serviceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim() ?? "";
  if (!raw) return null;
  const key = `${raw}\n${process.env.NEXT_PUBLIC_FIREBASE_CONFIG ?? ""}`;
  if (parsed?.key === key) return parsed.account;
  parsed = { key, account: parseServiceAccount(raw) };
  return parsed.account;
}

function parseServiceAccount(raw: string): ServiceAccount | null {
  let json: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") throw new Error("not an object");
    json = value as Record<string, unknown>;
  } catch {
    logger.warn("FIREBASE_SERVICE_ACCOUNT isn't valid JSON, so Firebase account bans are off", {
      event: "firebase_admin.config_invalid",
      reason: "json",
    });
    return null;
  }
  const projectId = str(json.project_id);
  const clientEmail = str(json.client_email);
  // A key pasted through a shell or a dashboard sometimes keeps its newlines
  // as a literal backslash-n; PKCS#8 PEM needs real ones.
  const privateKey = str(json.private_key)?.replace(/\\n/g, "\n") ?? null;
  if (!projectId || !clientEmail || !privateKey) {
    logger.warn("FIREBASE_SERVICE_ACCOUNT is missing project_id, client_email or private_key, so Firebase account bans are off", {
      event: "firebase_admin.config_invalid",
      reason: "fields",
    });
    return null;
  }
  let expected: string | null = null;
  try {
    expected = str(firebaseConfig().projectId);
  } catch {
    // No web config — nothing to check the project against.
  }
  if (!expected) {
    logger.warn("Firebase account bans are off: NEXT_PUBLIC_FIREBASE_CONFIG has no projectId to match the service account to", {
      event: "firebase_admin.config_invalid",
      reason: "no_web_config",
    });
    return null;
  }
  if (expected !== projectId) {
    logger.warn(
      `Firebase account bans are off: the service account is for project ${projectId}, but sign-in uses ${expected}`,
      { event: "firebase_admin.project_mismatch", serviceAccountProject: projectId, signInProject: expected },
    );
    return null;
  }
  return { projectId, clientEmail, privateKey, privateKeyId: str(json.private_key_id) };
}

/** Is there a usable service account for the sign-in project? */
export function isFirebaseAdminConfigured(): boolean {
  return serviceAccount() !== null;
}

/** A cached or freshly minted OAuth2 access token; null when Google refused or didn't answer. */
async function accessToken(account: ServiceAccount): Promise<string | null> {
  const forKey = `${account.projectId}\n${account.clientEmail}\n${account.privateKeyId ?? account.privateKey}`;
  if (cachedToken && cachedToken.forKey === forKey && Date.now() < cachedToken.expiresAt - EXPIRY_MARGIN_MS) {
    return cachedToken.token;
  }
  cachedToken = null;

  let assertion: string;
  try {
    const key = await importPKCS8(account.privateKey, "RS256");
    const nowSeconds = Math.floor(Date.now() / 1000);
    assertion = await new SignJWT({ scope: SCOPES.join(" ") })
      .setProtectedHeader({ alg: "RS256", typ: "JWT", ...(account.privateKeyId ? { kid: account.privateKeyId } : {}) })
      .setIssuer(account.clientEmail)
      .setAudience(TOKEN_URL)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + ASSERTION_SECONDS)
      .sign(key);
  } catch (err) {
    logger.warn(`Couldn't sign the Firebase admin token request: ${describeError(err)}`, {
      event: "firebase_admin.sign_failed",
    });
    return null;
  }

  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn(`Google's token endpoint didn't answer the Firebase admin token request: ${describeError(err)}`, {
      event: "firebase_admin.token_failed",
      durationMs: Date.now() - started,
    });
    return null;
  }
  const body = await readJson(res);
  const token = str(body?.access_token);
  if (!res.ok || !token) {
    // Only Google's short error code — the description can name the account.
    const code = str(body?.error);
    logger.warn(
      `Google refused the Firebase admin token request with status ${res.status}${code ? ` (${code})` : ""}`,
      { event: "firebase_admin.token_rejected", status: res.status, providerCode: code, durationMs: Date.now() - started },
    );
    return null;
  }
  const expiresIn = typeof body?.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3_600;
  cachedToken = { forKey, token, expiresAt: Date.now() + expiresIn * 1000 };
  return token;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await res.json();
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Identity Toolkit's error message code (`USER_NOT_FOUND`, `PERMISSION_DENIED : …` → its first word). */
function toolkitErrorCode(body: Record<string, unknown> | null): string | null {
  const error = body?.error;
  if (!error || typeof error !== "object") return null;
  const message = str((error as { message?: unknown }).message);
  return message ? (message.split(/[\s:]/)[0] ?? null) : null;
}

type ToolkitOp = "update" | "lookup";

/** One authenticated Identity Toolkit call; `not_found` for USER_NOT_FOUND, `failed` for anything else that isn't a 2xx. */
async function toolkit(
  op: ToolkitOp,
  body: Record<string, unknown>,
): Promise<{ ok: true; body: Record<string, unknown> | null } | { ok: false; state: "not_found" | "not_configured" | "failed" }> {
  const account = serviceAccount();
  if (!account) return { ok: false, state: "not_configured" };
  const token = await accessToken(account);
  if (!token) return { ok: false, state: "failed" };

  const url = `${IDENTITY_TOOLKIT}/projects/${encodeURIComponent(account.projectId)}/accounts:${op}`;
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn(`Firebase didn't answer the account ${op} request: ${describeError(err)}`, {
      event: "firebase_admin.request_failed",
      op,
      durationMs: Date.now() - started,
    });
    return { ok: false, state: "failed" };
  }
  const json = await readJson(res);
  const durationMs = Date.now() - started;
  if (res.ok) return { ok: true, body: json };

  const code = toolkitErrorCode(json);
  if (code === "USER_NOT_FOUND") {
    logger.info(`Firebase has no account for the user in the ${op} request`, {
      event: "firebase_admin.user_not_found",
      op,
      durationMs,
    });
    return { ok: false, state: "not_found" };
  }
  // A 401 may be a token revoked before its expiry — drop it so the next call mints a new one.
  if (res.status === 401) cachedToken = null;
  logger.warn(`Firebase refused the account ${op} request with status ${res.status}${code ? ` (${code})` : ""}`, {
    event: "firebase_admin.request_rejected",
    op,
    status: res.status,
    providerCode: code,
    durationMs,
  });
  return { ok: false, state: "failed" };
}

/**
 * Disable (or re-enable) a Firebase account. Disabling also moves `validSince`
 * to now, which revokes every refresh token it has, so no signed-in device can
 * mint a new ID token. Returns the state the account is now in.
 */
export async function setFirebaseUserDisabled(firebaseUid: string, disabled: boolean): Promise<FirebaseUserState> {
  if (!firebaseUid) return "not_found";
  const body: Record<string, unknown> = { localId: firebaseUid, disableUser: disabled };
  if (disabled) body.validSince = String(Math.floor(Date.now() / 1000));
  const res = await toolkit("update", body);
  if (!res.ok) return res.state;
  return disabled ? "disabled" : "enabled";
}

/** Is this Firebase account disabled? One `accounts:lookup`. */
export async function getFirebaseUserDisabled(firebaseUid: string): Promise<FirebaseUserState> {
  if (!firebaseUid) return "not_found";
  const res = await toolkit("lookup", { localId: [firebaseUid] });
  if (!res.ok) return res.state;
  const found = Array.isArray(res.body?.users)
    ? (res.body.users as unknown[]).find(
        (u): u is { localId?: unknown; disabled?: unknown } =>
          !!u && typeof u === "object" && (u as { localId?: unknown }).localId === firebaseUid,
      )
    : undefined;
  // An unknown uid is a 200 with no `users` at all.
  if (!found) return "not_found";
  return found.disabled === true ? "disabled" : "enabled";
}
