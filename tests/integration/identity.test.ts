import { describe, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { getTestDb } from "./helpers/test-db";
import type { FirebaseTokenClaims } from "@/lib/firebase-verify";

// The global setup mocks `@/lib/identity` so the rest of the suite drives auth
// with `signInAs()`. This file tests the REAL `resolveUser` (first-insert,
// cross-provider linking, duplicate-email conflict) against PGlite.
vi.unmock("@/lib/identity");

const claims = (over: Partial<FirebaseTokenClaims> & { sub: string }): FirebaseTokenClaims =>
  ({ email_verified: true, ...over }) as FirebaseTokenClaims;

describe("resolveUser", () => {
  it("creates a row on first sign-in and reuses it afterwards", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const first = await resolveUser(claims({ sub: "uid-1", email: "One@Example.com" }));
    expect(first.email).toBe("one@example.com"); // stored lowercased

    const again = await resolveUser(claims({ sub: "uid-1", email: "One@Example.com" }));
    expect(again.id).toBe(first.id);
  });

  it("links a second provider with the same verified email to the existing account", async () => {
    const { resolveUser } = await import("@/lib/identity");
    // Email/password sign-up…
    const original = await resolveUser(claims({ sub: "uid-pass", email: "foo@x.com" }));
    // …then Google sign-in for the same address under a new Firebase UID.
    const linked = await resolveUser(claims({ sub: "uid-google", email: "Foo@X.com" }));
    expect(linked.id).toBe(original.id);

    const [row] = await getTestDb()
      .select({ firebaseUid: users.firebaseUid })
      .from(users)
      .where(eq(users.id, original.id));
    expect(row.firebaseUid).toBe("uid-google");
  });

  it("rejects an UNVERIFIED email that already belongs to an account with a 409", async () => {
    const { resolveUser } = await import("@/lib/identity");
    await resolveUser(claims({ sub: "uid-a", email: "taken@x.com" }));
    await expect(
      resolveUser(claims({ sub: "uid-b", email: "taken@x.com", email_verified: false })),
    ).rejects.toMatchObject({ status: 409, code: "conflict" });
  });
});

describe("resolveUser — acquisition", () => {
  const acquisitionOf = async (id: string) =>
    (
      await getTestDb()
        .select({ acquisition: users.acquisition })
        .from(users)
        .where(eq(users.id, id))
    )[0]?.acquisition;

  it("stores the first-touch attribution on the INSERT and never rewrites it", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const first = await resolveUser(claims({ sub: "uid-acq", email: "acq@x.com" }), {
      acquisition: {
        source: "hn",
        referrer: "news.ycombinator.com",
        landing: "/",
        capturedAt: "2026-09-07T00:00:00.000Z",
      },
    });
    expect(await acquisitionOf(first.id)).toMatchObject({
      source: "hn",
      referrer: "news.ycombinator.com",
    });

    // A later sign-in — even a second provider carrying a new attribution —
    // links to the account and leaves its origin alone.
    const linked = await resolveUser(claims({ sub: "uid-acq-google", email: "Acq@X.com" }), {
      acquisition: { source: "reddit" },
    });
    expect(linked.id).toBe(first.id);
    expect(await acquisitionOf(first.id)).toMatchObject({ source: "hn" });
  });

  it("stores null when the browser sent nothing", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-plain", email: "plain@x.com" }));
    expect(await acquisitionOf(user.id)).toBeNull();
  });
});

describe("resolveUser — suspended accounts", () => {
  const ban = (id: string) =>
    getTestDb().update(users).set({ bannedAt: new Date(), banReason: "spam" }).where(eq(users.id, id));

  it("refuses a banned account on the hot path with 403 account_suspended", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-ban", email: "ban@x.com" }));
    await ban(user.id);
    const refusal = resolveUser(claims({ sub: "uid-ban", email: "ban@x.com" }));
    await expect(refusal).rejects.toMatchObject({ status: 403, code: "account_suspended" });
    // The fixed message only — never the admin's reason.
    await expect(refusal).rejects.toThrow("This account has been suspended.");
  });

  it("refuses one reached by its verified email, without relinking its Firebase login", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-ban-pass", email: "banned@x.com" }));
    await ban(user.id);
    // A new sign-in method (new Firebase UID) for the same address.
    await expect(
      resolveUser(claims({ sub: "uid-ban-google", email: "Banned@X.com" })),
    ).rejects.toMatchObject({ status: 403, code: "account_suspended" });

    // Still on the login the ban disabled; no second account was made.
    const rows = await getTestDb()
      .select({ id: users.id, firebaseUid: users.firebaseUid })
      .from(users)
      .where(eq(users.email, "banned@x.com"));
    expect(rows).toEqual([{ id: user.id, firebaseUid: "uid-ban-pass" }]);
  });

  it("refuses it on the session route's profile refresh too", async () => {
    const { resolveUser, syncUserProfile } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-ban-sync", email: "sync@x.com" }));
    expect(await syncUserProfile(claims({ sub: "uid-ban-sync", email: "sync@x.com" }))).toBe(user.id);
    await ban(user.id);
    await expect(
      syncUserProfile(claims({ sub: "uid-ban-sync", email: "sync@x.com" })),
    ).rejects.toMatchObject({ status: 403, code: "account_suspended" });
  });

  it("leaves a banned row as it was — the refresh rewrites nothing", async () => {
    const { resolveUser, syncUserProfile } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-ban-keep", email: "keep@x.com" }));
    await ban(user.id);
    const [before] = await getTestDb().select().from(users).where(eq(users.id, user.id));
    await expect(
      syncUserProfile(claims({ sub: "uid-ban-keep", email: "renamed@x.com", name: "New", picture: "https://x/p.png" })),
    ).rejects.toMatchObject({ status: 403, code: "account_suspended" });
    const [after] = await getTestDb().select().from(users).where(eq(users.id, user.id));
    expect(after).toEqual(before);
  });

  it("answers null for a login with no account yet", async () => {
    const { syncUserProfile } = await import("@/lib/identity");
    expect(await syncUserProfile(claims({ sub: "uid-nobody", email: "nobody@x.com" }))).toBeNull();
  });

  it("lets the account back in once the ban is lifted", async () => {
    const { resolveUser } = await import("@/lib/identity");
    const user = await resolveUser(claims({ sub: "uid-unban", email: "unban@x.com" }));
    await ban(user.id);
    await getTestDb().update(users).set({ bannedAt: null, banReason: null }).where(eq(users.id, user.id));
    expect((await resolveUser(claims({ sub: "uid-unban", email: "unban@x.com" }))).id).toBe(user.id);
  });
});
