import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("@/lib/r2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/r2")>();
  return {
    ...actual,
    isR2Configured: vi.fn(() => true),
    uploadObject: vi.fn(async () => {}),
    deleteObject: vi.fn(async () => {}),
    deleteObjects: vi.fn(async () => {}),
    signedGetUrl: vi.fn(async (key: string) => `https://signed.example/${key}`),
  };
});

import { eq } from "drizzle-orm";
import { adminAuditLog, feedback, users } from "@/db/schema";
import { deleteObject, isR2Configured, signedGetUrl, uploadObject } from "@/lib/r2";
import { ApiError } from "@/lib/errors";
import { APP_VERSION } from "@/lib/version";
import { adminDeleteFeedback, adminSetFeedbackStatus } from "@/actions/feedback";
import { POST as postFeedback } from "@/app/api/feedback/route";
import {
  FEEDBACK_PER_DAY,
  collectFeedbackObjectKeys,
  deleteFeedback,
  listFeedback,
  setFeedbackStatus,
  submitFeedback,
  type FeedbackScreenshot,
} from "@/services/feedback";
import { registerUser, workspaceIdOf, bootstrapUser } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * "Send feedback" and the site admin's feedback inbox: what's stored (and
 * what's cut off before it is), the per-person daily cap, the screenshot's
 * upload-before-insert ordering and its cleanup, the admin gate (a 404 for
 * anyone else), and that the list shows site admins the sender's email and
 * name.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const png = (): FeedbackScreenshot => ({ bytes: PNG, contentType: "image/png" });

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

async function rowOf(id: string) {
  const [row] = await db().select().from(feedback).where(eq(feedback.id, id));
  return row!;
}

/** Seed feedback rows directly (for the cap and the admin list). */
async function seed(alias: string, n: number, over: Partial<typeof feedback.$inferInsert> = {}) {
  for (let i = 0; i < n; i++) {
    await db().insert(feedback).values({ userId: uid(alias), message: `note ${i}`, ...over });
  }
}

beforeEach(async () => {
  vi.stubEnv("ADMIN_EMAILS", "Boss@Example.com");
  vi.mocked(isR2Configured).mockReturnValue(true);
  vi.mocked(uploadObject).mockResolvedValue(undefined);
  await registerUser("boss");
  BOSS.id = uid("boss");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("submitFeedback", () => {
  it("saves the message with the app version and the workspace it came from", async () => {
    await bootstrapUser("alice");
    const ws = await workspaceIdOf("alice");
    const { id } = await submitFeedback(uid("alice"), ws, { kind: "idea", message: "  Dark mode please  " }, null);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      userId: uid("alice"),
      workspaceId: ws,
      kind: "idea",
      message: "Dark mode please",
      status: "new",
      appVersion: APP_VERSION,
      screenshotKey: null,
      screenshotBytes: null,
    });
  });

  it("validates: a message is required and capped, the kind is one of three (missing = other)", async () => {
    await registerUser("alice");
    const send = (input: unknown) => submitFeedback(uid("alice"), null, input, null);
    expect(await codeOf(send({ kind: "bug", message: "" }))).toBe("validation_error");
    expect(await codeOf(send({ kind: "bug", message: "   \n  " }))).toBe("validation_error");
    expect(await codeOf(send({ kind: "bug" }))).toBe("validation_error");
    expect(await codeOf(send({ kind: "bug", message: "x".repeat(2001) }))).toBe("validation_error");
    expect(await codeOf(send({ kind: "rant", message: "hi" }))).toBe("validation_error");
    expect(await codeOf(send({ kind: "bug", message: "x".repeat(2000) }))).toBeNull();
    const { id } = await send({ message: "no kind" });
    expect((await rowOf(id)).kind).toBe("other");
  });

  it("keeps the pathname only, and page and client only in the shapes the app sends", async () => {
    await registerUser("alice");
    const { id } = await submitFeedback(
      uid("alice"),
      null,
      {
        kind: "bug",
        message: "m",
        pagePath: "/app/transactions?q=rent&token=abc#row-3",
        client: "Chrome 131 · macOS · 1440×900",
      },
      null,
    );
    const row = await rowOf(id);
    expect(row.pagePath).toBe("/app/transactions");
    expect(row.client).toBe("Chrome 131 · macOS · 1440×900");

    const hashOnly = await submitFeedback(uid("alice"), null, { kind: "bug", message: "m", pagePath: "/app#x" }, null);
    expect((await rowOf(hashOnly.id)).pagePath).toBe("/app");

    // Anything else is context we can't trust, so it's dropped — never cut down and kept.
    for (const [pagePath, client] of [
      [`/${"a".repeat(400)}`, "c".repeat(500)],
      ["/app/settings call me on 98400 12345", "Priya Raman · macOS · 1440×900"],
      ["?only=query", "  "],
      ["/app/%E2%82%B9", "Chrome 131 · macOS\nOpen: https://evil.example"],
    ]) {
      const sent = await submitFeedback(uid("alice"), null, { kind: "bug", message: "m", pagePath, client }, null);
      expect(await rowOf(sent.id)).toMatchObject({ pagePath: null, client: null });
    }
  });

  it(`allows ${FEEDBACK_PER_DAY} a UTC day per person; yesterday's and other people's don't count`, async () => {
    await registerUser("alice");
    await registerUser("bob");
    await seed("alice", 3, { createdAt: new Date(Date.now() - 25 * 3600_000) });
    await seed("bob", FEEDBACK_PER_DAY);
    await seed("alice", FEEDBACK_PER_DAY - 1);

    await submitFeedback(uid("alice"), null, { kind: "bug", message: "last one" }, null);
    const refused = submitFeedback(uid("alice"), null, { kind: "bug", message: "one more" }, png());
    await expect(refused).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    // Refused before anything was uploaded.
    expect(uploadObject).not.toHaveBeenCalled();
  });

  it("uploads the screenshot under feedback/<userId>/ before the row is written", async () => {
    await registerUser("alice");
    const { id } = await submitFeedback(uid("alice"), null, { kind: "bug", message: "broken" }, png());
    const row = await rowOf(id);
    expect(row.screenshotKey).toMatch(new RegExp(`^feedback/${uid("alice")}/[0-9a-f-]{36}\\.png$`));
    expect(row.screenshotBytes).toBe(PNG.byteLength);
    expect(uploadObject).toHaveBeenCalledTimes(1);
    const [key, body, type] = vi.mocked(uploadObject).mock.calls[0]!;
    expect(key).toBe(row.screenshotKey);
    expect(new Uint8Array(body)).toEqual(PNG);
    expect(type).toBe("image/png");
  });

  it("refuses a screenshot whose bytes aren't the image it claims to be", async () => {
    await registerUser("alice");
    const svg = { bytes: new TextEncoder().encode("<svg/>"), contentType: "image/png" as const };
    expect(await codeOf(submitFeedback(uid("alice"), null, { kind: "bug", message: "m" }, svg))).toBe(
      "unsupported_media_type",
    );
    expect(await codeOf(submitFeedback(uid("alice"), null, { kind: "bug", message: "m" }, { ...png(), contentType: "image/jpeg" }))).toBe(
      "unsupported_media_type",
    );
    expect(uploadObject).not.toHaveBeenCalled();
  });

  it("saves the message without its screenshot when R2 isn't configured or the upload fails", async () => {
    await registerUser("alice");
    vi.mocked(isR2Configured).mockReturnValue(false);
    const a = await submitFeedback(uid("alice"), null, { kind: "bug", message: "no bucket" }, png());
    expect(await rowOf(a.id)).toMatchObject({ message: "no bucket", screenshotKey: null, screenshotBytes: null });
    expect(uploadObject).not.toHaveBeenCalled();

    vi.mocked(isR2Configured).mockReturnValue(true);
    vi.mocked(uploadObject).mockRejectedValueOnce(new Error("R2 PUT failed with status 503"));
    const b = await submitFeedback(uid("alice"), null, { kind: "bug", message: "bucket down" }, png());
    expect(await rowOf(b.id)).toMatchObject({ message: "bucket down", screenshotKey: null });
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("deletes the uploaded screenshot when the row can't be written", async () => {
    await registerUser("alice");
    // Not a uuid: the insert fails after the upload succeeded.
    await expect(submitFeedback(uid("alice"), "not-a-uuid", { kind: "bug", message: "m" }, png())).rejects.toThrow();
    const [key] = vi.mocked(uploadObject).mock.calls[0]!;
    expect(deleteObject).toHaveBeenCalledWith(key);
    expect(await db().select().from(feedback)).toHaveLength(0);
  });
});

describe("the admin's feedback", () => {
  it("is a 404 to anyone who isn't a site admin — reads, changes and the actions", async () => {
    await registerUser("alice");
    const { id } = await submitFeedback(uid("alice"), null, { kind: "bug", message: "m" }, null);
    const someone = { id: uid("alice"), email: "alice@example.com" };
    expect(await codeOf(listFeedback(someone, {}))).toBe("not_found");
    expect(await codeOf(setFeedbackStatus(someone, id, "seen"))).toBe("not_found");
    expect(await codeOf(deleteFeedback(someone, id))).toBe("not_found");

    signInAs("alice");
    expect(await adminSetFeedbackStatus(id, "resolved")).toMatchObject({ ok: false, code: "not_found" });
    expect(await adminDeleteFeedback(id)).toMatchObject({ ok: false, code: "not_found" });
    expect((await rowOf(id)).status).toBe("new");
  });

  it("lists newest first with the sender's email and name", async () => {
    await registerUser("alice");
    await db().update(users).set({ bannedAt: new Date() }).where(eq(users.id, uid("alice")));
    await seed("alice", 1, { kind: "idea", message: "older", createdAt: new Date(Date.now() - 60_000) });
    const { id } = await submitFeedback(uid("alice"), null, { kind: "bug", message: "line one\nline two" }, png());

    const res = await listFeedback(BOSS, { status: "all" });
    expect(res).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(res.rows.map((r) => r.message)).toEqual(["line one\nline two", "older"]);
    const [first] = res.rows;
    expect(first).toMatchObject({
      id,
      userId: uid("alice"),
      userEmail: "alice@example.com",
      userName: "alice",
      userBanned: true,
      kind: "bug",
      status: "new",
      appVersion: APP_VERSION,
      screenshotBytes: PNG.byteLength,
    });
    expect(first!.screenshotUrl).toBe(`https://signed.example/${(await rowOf(id)).screenshotKey}`);
    expect(vi.mocked(signedGetUrl).mock.calls[0]![1]).toMatchObject({ expiresSeconds: 600, contentType: "image/png" });
    expect(res.rows[1]!.screenshotUrl).toBeNull();

    // The storage key behind the screenshot never leaves the service.
    expect(JSON.stringify(res)).not.toContain("screenshotKey");
  });

  it("filters by status, kind and sender, 50 to a page", async () => {
    await registerUser("alice");
    await registerUser("bob");
    await seed("alice", 2, { kind: "bug" });
    await seed("alice", 1, { kind: "idea", status: "resolved" });
    await seed("bob", 52, { kind: "other" });

    expect((await listFeedback(BOSS, {})).total).toBe(55); // no filters = everything
    expect((await listFeedback(BOSS, { status: "new" })).total).toBe(54);
    expect((await listFeedback(BOSS, { status: "resolved" })).rows.map((r) => r.kind)).toEqual(["idea"]);
    expect((await listFeedback(BOSS, { kind: "bug" })).total).toBe(2);
    expect((await listFeedback(BOSS, { userId: uid("alice") })).total).toBe(3);
    expect((await listFeedback(BOSS, { userId: uid("alice"), kind: "idea", status: "new" })).total).toBe(0);

    const p1 = await listFeedback(BOSS, { userId: uid("bob") });
    const p2 = await listFeedback(BOSS, { userId: uid("bob"), page: 2 });
    expect(p1.rows).toHaveLength(50);
    expect(p2.rows).toHaveLength(2);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(52);
    expect(await codeOf(listFeedback(BOSS, { userId: "nope" }))).toBe("validation_error");
  });

  it("shows one message by its id — whatever its status — for the alert's link", async () => {
    await registerUser("alice");
    await seed("alice", 3, { kind: "bug" });
    const { id } = await submitFeedback(uid("alice"), null, { kind: "idea", message: "the one" }, null);
    await setFeedbackStatus(BOSS, id, "resolved");

    // Other filters don't hide it: the link must open it even once it's resolved.
    const one = await listFeedback(BOSS, { id, status: "new", kind: "bug" });
    expect(one.total).toBe(1);
    expect(one.rows.map((r) => r.id)).toEqual([id]);
    expect((await listFeedback(BOSS, { id: "0195f3a2-0000-7000-8000-000000000001" })).total).toBe(0);
    expect(await codeOf(listFeedback(BOSS, { id: "nope" }))).toBe("validation_error");
  });

  it("marks seen, resolves and reopens; 404 for an unknown or malformed id", async () => {
    await registerUser("alice");
    const { id } = await submitFeedback(uid("alice"), null, { kind: "bug", message: "m" }, null);
    await setFeedbackStatus(BOSS, id, "seen");
    expect((await rowOf(id)).status).toBe("seen");
    await setFeedbackStatus(BOSS, id, "resolved");
    expect((await rowOf(id)).status).toBe("resolved");

    signInAs("boss");
    expect(await adminSetFeedbackStatus(id, "new")).toEqual({ ok: true });
    expect((await rowOf(id)).status).toBe("new");

    expect(await codeOf(setFeedbackStatus(BOSS, "0195f3a2-0000-7000-8000-000000000000", "seen"))).toBe("not_found");
    expect(await codeOf(setFeedbackStatus(BOSS, "not-an-id", "seen"))).toBe("not_found");
    expect(await codeOf(setFeedbackStatus(BOSS, id, "archived" as never))).toBe("validation_error");
  });

  it("deletes the row and its screenshot, and writes it to the audit log", async () => {
    await registerUser("alice");
    const { id } = await submitFeedback(uid("alice"), null, { kind: "bug", message: "m" }, png());
    const key = (await rowOf(id)).screenshotKey!;

    signInAs("boss");
    expect(await adminDeleteFeedback(id)).toEqual({ ok: true });
    expect(await db().select().from(feedback).where(eq(feedback.id, id))).toHaveLength(0);
    expect(deleteObject).toHaveBeenCalledWith(key);
    const [log] = await db().select().from(adminAuditLog);
    expect(log).toMatchObject({
      adminUserId: BOSS.id,
      action: "delete_feedback",
      targetUserId: uid("alice"),
      details: { feedbackId: id, kind: "bug", screenshot: true },
    });

    expect(await codeOf(deleteFeedback(BOSS, id))).toBe("not_found");
    expect(await codeOf(deleteFeedback(BOSS, "not-an-id"))).toBe("not_found");
  });

  it("collects one person's screenshot keys, for account deletion", async () => {
    await registerUser("alice");
    await registerUser("bob");
    await seed("alice", 1, { screenshotKey: "feedback/a/1.png" });
    await seed("alice", 1);
    await seed("alice", 1, { screenshotKey: "feedback/a/2.webp" });
    await seed("bob", 1, { screenshotKey: "feedback/b/1.png" });
    expect((await collectFeedbackObjectKeys(uid("alice"))).sort()).toEqual(["feedback/a/1.png", "feedback/a/2.webp"]);
    expect(await collectFeedbackObjectKeys(uid("nobody"))).toEqual([]);
  });
});

describe("POST /api/feedback", () => {
  function post(form: FormData, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
    return postFeedback(
      new Request("http://localhost/api/feedback", { method: "POST", headers, body: form }) as NextRequest,
    );
  }
  function formOf(fields: Record<string, string>, file?: File): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    if (file) f.set("screenshot", file);
    return f;
  }

  it("saves feedback with a sniffed screenshot and answers { id }", async () => {
    signInAs("alice");
    await bootstrapUser("alice");
    const ws = await workspaceIdOf("alice");
    // Labelled JPEG, but the bytes are a PNG: the bytes win.
    const file = new File([PNG], "shot.jpg", { type: "image/jpeg" });
    const res = await post(
      formOf({ kind: "bug", message: "It broke", pagePath: "/app/files?folder=x", client: "Chrome 131 · macOS" }, file),
    );
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const row = await rowOf(id);
    expect(row).toMatchObject({ userId: uid("alice"), workspaceId: ws, kind: "bug", pagePath: "/app/files" });
    expect(row.screenshotKey).toMatch(/\.png$/);
  });

  it("refuses cross-site, signed-out, non-image and invalid requests with { error, code }", async () => {
    expect((await post(formOf({ message: "m" }), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    const signedOut = await post(formOf({ message: "m" }));
    expect(signedOut.status).toBe(401);

    signInAs("alice");
    await bootstrapUser("alice");
    const html = new File(["<html><script>1</script></html>"], "x.png", { type: "image/png" });
    const bad = await post(formOf({ kind: "bug", message: "m" }, html));
    expect(bad.status).toBe(415);
    expect(await bad.json()).toMatchObject({ code: "unsupported_media_type", error: expect.any(String) });

    const empty = await post(formOf({ kind: "bug", message: "  " }));
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ code: "validation_error", error: "Write a message" });

    const big = new File([new Uint8Array(3 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    expect((await post(formOf({ kind: "bug", message: "m" }, big))).status).toBe(413);
    expect(await db().select().from(feedback)).toHaveLength(0);
  });

  it("answers 429 past the daily cap", async () => {
    signInAs("alice");
    await bootstrapUser("alice");
    await seed("alice", FEEDBACK_PER_DAY);
    const res = await post(formOf({ kind: "idea", message: "m" }));
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "rate_limited" });
  });
});
