import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeJwt, decodeProtectedHeader, exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from "jose";

/**
 * The Workers-safe Firebase Auth admin client (`lib/firebase-admin.ts`):
 * reading the service account, the JWT-bearer token exchange and its cache,
 * the two Identity Toolkit calls and how their answers map — all against a
 * mocked `fetch`, with a throwaway RSA key so the assertion's signature is
 * really checked.
 */

const PROJECT = "spendchat-test";
const CLIENT_EMAIL = "bans@spendchat-test.iam.gserviceaccount.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPDATE_URL = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`;
const LOOKUP_URL = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`;

let pkcs8: string;
let spki: string;

function webConfig(projectId = PROJECT): string {
  return JSON.stringify({
    apiKey: "test",
    authDomain: `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: `${projectId}.firebasestorage.app`,
    messagingSenderId: "0",
    appId: "test",
  });
}

function serviceAccount(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "service_account",
    project_id: PROJECT,
    private_key_id: "key-1",
    private_key: pkcs8,
    client_email: CLIENT_EMAIL,
    ...over,
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Call = { url: string; init: RequestInit };
let calls: Call[];
let fetchMock: ReturnType<typeof vi.fn>;
/** What the next requests answer, by URL; a function sees the call. */
let routes: Record<string, (call: Call) => Response | Promise<Response>>;

async function load() {
  return import("@/lib/firebase-admin");
}

function tokenCalls(): Call[] {
  return calls.filter((c) => c.url === TOKEN_URL);
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  pkcs8 = await exportPKCS8(kp.privateKey);
  spki = await exportSPKI(kp.publicKey);
});

beforeEach(() => {
  vi.resetModules();
  process.env.NEXT_PUBLIC_FIREBASE_CONFIG = webConfig();
  process.env.FIREBASE_SERVICE_ACCOUNT = serviceAccount();
  calls = [];
  routes = {
    [TOKEN_URL]: () => json({ access_token: "ya29.token-1", expires_in: 3599, token_type: "Bearer" }),
    [UPDATE_URL]: (call) => json({ kind: "identitytoolkit#SetAccountInfoResponse", localId: bodyOf(call).localId }),
    [LOOKUP_URL]: () => json({ kind: "identitytoolkit#GetAccountInfoResponse", users: [{ localId: "fb-uid-1", disabled: true }] }),
  };
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const route = routes[call.url];
    if (!route) throw new Error(`unexpected fetch ${call.url}`);
    return route(call);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.NEXT_PUBLIC_FIREBASE_CONFIG;
});

describe("isFirebaseAdminConfigured", () => {
  it("is true for a service account of the sign-in project", async () => {
    expect((await load()).isFirebaseAdminConfigured()).toBe(true);
  });

  it("is false when the secret is unset, empty, not JSON or missing a field", async () => {
    for (const value of [undefined, "", "   ", "{not json", "42", serviceAccount({ private_key: undefined }), serviceAccount({ client_email: "" }), serviceAccount({ project_id: null })]) {
      vi.resetModules();
      if (value === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT;
      else process.env.FIREBASE_SERVICE_ACCOUNT = value;
      expect((await load()).isFirebaseAdminConfigured(), String(value).slice(0, 30)).toBe(false);
    }
  });

  it("is false for another project's service account, or with no web config to match", async () => {
    process.env.FIREBASE_SERVICE_ACCOUNT = serviceAccount({ project_id: "someone-else" });
    expect((await load()).isFirebaseAdminConfigured()).toBe(false);

    vi.resetModules();
    process.env.FIREBASE_SERVICE_ACCOUNT = serviceAccount();
    delete process.env.NEXT_PUBLIC_FIREBASE_CONFIG;
    expect((await load()).isFirebaseAdminConfigured()).toBe(false);
  });

  it("makes no request when it isn't configured — every call answers not_configured", async () => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("not_configured");
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("not_configured");

    vi.resetModules();
    process.env.FIREBASE_SERVICE_ACCOUNT = serviceAccount({ project_id: "someone-else" });
    const other = await load();
    expect(await other.setFirebaseUserDisabled("fb-uid-1", true)).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the access token", () => {
  it("is bought with an RS256 JWT-bearer assertion signed by the service account", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", false)).toBe("enabled");

    const [tokenCall] = tokenCalls();
    expect(tokenCall!.init.method).toBe("POST");
    expect(new Headers(tokenCall!.init.headers).get("Content-Type")).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(tokenCall!.init.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const assertion = form.get("assertion")!;

    expect(decodeProtectedHeader(assertion)).toEqual({ alg: "RS256", typ: "JWT", kid: "key-1" });
    const now = Math.floor(new Date("2026-11-25T10:00:00Z").getTime() / 1000);
    expect(decodeJwt(assertion)).toEqual({
      iss: CLIENT_EMAIL,
      aud: TOKEN_URL,
      scope: "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform",
      iat: now,
      exp: now + 3600,
    });
    // The signature is the service account's key.
    await expect(
      jwtVerify(assertion, await importSPKI(spki, "RS256"), { currentDate: new Date("2026-11-25T10:00:00Z") }),
    ).resolves.toBeTruthy();
  });

  it("accepts a key whose newlines were pasted as a literal backslash-n", async () => {
    process.env.FIREBASE_SERVICE_ACCOUNT = serviceAccount({ private_key: pkcs8.replace(/\n/g, "\\n") });
    expect(await (await load()).setFirebaseUserDisabled("fb-uid-1", true)).toBe("disabled");
    expect(tokenCalls()).toHaveLength(1);
  });

  it("is cached until a minute before it expires, then bought again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    let n = 0;
    routes[TOKEN_URL] = () => json({ access_token: `ya29.token-${++n}`, expires_in: 3600 });
    const fa = await load();

    await fa.setFirebaseUserDisabled("fb-uid-1", true);
    await fa.getFirebaseUserDisabled("fb-uid-1");
    vi.setSystemTime(new Date("2026-11-25T10:58:59Z"));
    await fa.getFirebaseUserDisabled("fb-uid-1");
    expect(tokenCalls()).toHaveLength(1);

    vi.setSystemTime(new Date("2026-11-25T10:59:01Z"));
    await fa.getFirebaseUserDisabled("fb-uid-1");
    expect(tokenCalls()).toHaveLength(2);

    const bearers = calls
      .filter((c) => c.url !== TOKEN_URL)
      .map((c) => new Headers(c.init.headers).get("Authorization"));
    expect(bearers).toEqual(["Bearer ya29.token-1", "Bearer ya29.token-1", "Bearer ya29.token-1", "Bearer ya29.token-2"]);
  });

  it("is never cached when Google refuses it, and the call answers failed", async () => {
    routes[TOKEN_URL] = () => json({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, 400);
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("failed");
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("failed");
    expect(tokenCalls()).toHaveLength(2);
    expect(calls.every((c) => c.url === TOKEN_URL)).toBe(true);
  });

  it("is failed when the token endpoint doesn't answer or answers without a token", async () => {
    routes[TOKEN_URL] = () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    expect(await (await load()).setFirebaseUserDisabled("fb-uid-1", true)).toBe("failed");

    vi.resetModules();
    routes[TOKEN_URL] = () => json({ token_type: "Bearer" });
    expect(await (await load()).setFirebaseUserDisabled("fb-uid-1", true)).toBe("failed");
  });

  it("is dropped after a 401, so the next call buys a new one", async () => {
    let n = 0;
    routes[TOKEN_URL] = () => json({ access_token: `ya29.token-${++n}`, expires_in: 3600 });
    routes[LOOKUP_URL] = () => json({ error: { code: 401, message: "UNAUTHENTICATED", status: "UNAUTHENTICATED" } }, 401);
    const fa = await load();
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("failed");
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("failed");
    expect(tokenCalls()).toHaveLength(2);
  });
});

describe("setFirebaseUserDisabled", () => {
  it("disables the account and revokes its refresh tokens (validSince = now, in seconds)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:00.750Z"));
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("disabled");

    const update = calls.find((c) => c.url === UPDATE_URL)!;
    expect(update.init.method).toBe("POST");
    const headers = new Headers(update.init.headers);
    expect(headers.get("Authorization")).toBe("Bearer ya29.token-1");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(bodyOf(update)).toEqual({
      localId: "fb-uid-1",
      disableUser: true,
      validSince: String(Math.floor(new Date("2026-11-25T10:00:00Z").getTime() / 1000)),
    });
    expect(update.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("re-enables without touching validSince", async () => {
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", false)).toBe("enabled");
    expect(bodyOf(calls.find((c) => c.url === UPDATE_URL)!)).toEqual({ localId: "fb-uid-1", disableUser: false });
  });

  it("maps USER_NOT_FOUND to not_found and anything else that isn't a 2xx to failed", async () => {
    routes[UPDATE_URL] = () => json({ error: { code: 400, message: "USER_NOT_FOUND", errors: [] } }, 400);
    const fa = await load();
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("not_found");

    routes[UPDATE_URL] = () => json({ error: { code: 403, message: "PERMISSION_DENIED : Caller lacks permission" } }, 403);
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("failed");

    routes[UPDATE_URL] = () => new Response("<html>bad gateway</html>", { status: 502 });
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", true)).toBe("failed");

    routes[UPDATE_URL] = () => {
      throw new TypeError("fetch failed");
    };
    expect(await fa.setFirebaseUserDisabled("fb-uid-1", false)).toBe("failed");
  });

  it("answers not_found for an empty uid without a request", async () => {
    expect(await (await load()).setFirebaseUserDisabled("", true)).toBe("not_found");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("getFirebaseUserDisabled", () => {
  it("looks the account up by uid and reads its disabled flag", async () => {
    const fa = await load();
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("disabled");
    expect(bodyOf(calls.find((c) => c.url === LOOKUP_URL)!)).toEqual({ localId: ["fb-uid-1"] });

    routes[LOOKUP_URL] = () => json({ users: [{ localId: "fb-uid-1", email: "x@example.com" }] });
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("enabled");
    routes[LOOKUP_URL] = () => json({ users: [{ localId: "fb-uid-1", disabled: false }] });
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("enabled");
  });

  it("is not_found when Firebase has no such account (a 200 with no users, or USER_NOT_FOUND)", async () => {
    routes[LOOKUP_URL] = () => json({ kind: "identitytoolkit#GetAccountInfoResponse" });
    const fa = await load();
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("not_found");
    routes[LOOKUP_URL] = () => json({ users: [{ localId: "someone-else", disabled: true }] });
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("not_found");
    routes[LOOKUP_URL] = () => json({ error: { code: 400, message: "USER_NOT_FOUND" } }, 400);
    expect(await fa.getFirebaseUserDisabled("fb-uid-1")).toBe("not_found");
  });

  it("is failed when Firebase errors", async () => {
    routes[LOOKUP_URL] = () => json({ error: { code: 500, message: "INTERNAL_ERROR" } }, 500);
    expect(await (await load()).getFirebaseUserDisabled("fb-uid-1")).toBe("failed");
  });
});

describe("logging", () => {
  it("never carries the token, the key or the service account's email", async () => {
    process.env.LOG_LEVEL = "debug";
    vi.resetModules();
    const lines: string[] = [];
    const capture = (...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    };
    const spies = [
      vi.spyOn(console, "log").mockImplementation(capture),
      vi.spyOn(console, "warn").mockImplementation(capture),
      vi.spyOn(console, "error").mockImplementation(capture),
    ];
    try {
      routes[UPDATE_URL] = () => json({ error: { code: 403, message: "PERMISSION_DENIED" } }, 403);
      routes[LOOKUP_URL] = () => json({ error: { code: 401, message: "UNAUTHENTICATED" } }, 401);
      const fa = await load();
      await fa.setFirebaseUserDisabled("fb-uid-1", true);
      await fa.getFirebaseUserDisabled("fb-uid-1");
      routes[TOKEN_URL] = () => json({ error: "invalid_grant", error_description: `bad key for ${CLIENT_EMAIL}` }, 400);
      await fa.getFirebaseUserDisabled("fb-uid-1");
    } finally {
      spies.forEach((s) => s.mockRestore());
      delete process.env.LOG_LEVEL;
    }
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n");
    expect(all).not.toContain("ya29.");
    expect(all).not.toContain("PRIVATE KEY");
    expect(all).not.toContain(CLIENT_EMAIL);
    expect(all).not.toContain("fb-uid-1");
  });
});
