import { describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { users } from "@/db/schema";
import { POST as postFeedback } from "@/app/api/feedback/route";
import { setSession, signInAs } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

// The real `resolveUser`, so the ban in `users.banned_at` is what refuses the
// session (the mocked token verifier hands back `sub = <test user id>`).
vi.unmock("@/lib/identity");

/** `POST /api/feedback` tells a suspended account (403) from a signed-out one (401). */

async function seedAccount(alias: string, banned: boolean) {
  const session = signInAs(alias);
  await getTestDb()
    .insert(users)
    .values({
      firebaseUid: session.id,
      email: session.email,
      name: session.name,
      bannedAt: banned ? new Date() : null,
      banReason: banned ? "spam" : null,
    });
}

function post(): Promise<Response> {
  const form = new FormData();
  form.set("kind", "bug");
  form.set("message", "It broke");
  return postFeedback(
    new Request("http://localhost/api/feedback", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: form,
    }) as unknown as NextRequest,
  );
}

describe("POST /api/feedback and a suspended account", () => {
  it("answers 403 account_suspended — not 401", async () => {
    await seedAccount("fbban", true);
    const res = await post();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "account_suspended", error: expect.any(String) });
  });

  it("still answers 401 when signed out", async () => {
    setSession(null);
    const res = await post();
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "unauthorized" });
  });
});
