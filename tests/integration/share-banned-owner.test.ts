import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/r2", () => ({
  keyFromPublicUrl: () => null,
  isR2Configured: () => true,
  uploadObject: vi.fn(async () => {}),
  readObject: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
  deleteObject: vi.fn(async () => {}),
  deleteObjects: vi.fn(async () => {}),
  signedGetUrl: vi.fn(async () => "https://signed.example/object"),
}));

import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { createFileShare, getSharedFileForDownload, listFileShares, resolveShare } from "@/services/files";
import { GET as shareFileGet } from "@/app/api/share/[token]/file/[fileId]/route";
import { uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";
import { bootstrapUser, firstProfileId, workspaceIdOf } from "./helpers/seed";
import { seedFile } from "./helpers/vault-seed";

/**
 * A share link stops while the person who made it is banned — it answers like
 * an unknown token (404), isn't listed among the live links, and works again
 * once the ban is lifted. (Invoice links: `invoices.service.test.ts` → "share
 * links".)
 */

const db = () => getTestDb();

async function setBanned(alias: string, banned: boolean) {
  await db()
    .update(users)
    .set({ bannedAt: banned ? new Date() : null, banReason: banned ? "spam" : null })
    .where(eq(users.id, uid(alias)));
}

function fileRequest(token: string, fileId: string) {
  const req = new Request(`http://localhost/api/share/${token}/file/${fileId}`) as unknown as NextRequest;
  return shareFileGet(req, { params: Promise.resolve({ token, fileId }) });
}

let W: string;
let P: string;

beforeEach(async () => {
  await bootstrapUser("own");
  W = await workspaceIdOf("own");
  P = await firstProfileId("own");
});

describe("file share links and a banned maker", () => {
  it("resolve as not found while the maker is banned, and again once unbanned", async () => {
    const file = await seedFile("own", P);
    const { token } = await createFileShare(uid("own"), W, { fileId: file });
    expect((await resolveShare(token))?.kind).toBe("file");
    expect(await getSharedFileForDownload(token, file)).not.toBeNull();

    await setBanned("own", true);
    expect(await resolveShare(token)).toBeNull();
    expect(await getSharedFileForDownload(token, file)).toBeNull();
    const res = await fileRequest(token, file);
    expect(res.status).toBe(404);
    // The same answer as a token that never existed.
    const unknown = await fileRequest("A".repeat(43), file);
    expect(unknown.status).toBe(404);
    expect(await res.json()).toEqual(await unknown.json());

    await setBanned("own", false);
    expect((await resolveShare(token))?.kind).toBe("file");
    expect((await fileRequest(token, file)).status).not.toBe(404);
  });

  it("aren't listed as active while the maker is banned, and are again once unbanned", async () => {
    const file = await seedFile("own", P);
    const { id } = await createFileShare(uid("own"), W, { fileId: file });
    expect((await listFileShares(uid("own"), W, { fileId: file })).map((s) => s.id)).toEqual([id]);

    await setBanned("own", true);
    expect(await listFileShares(uid("own"), W, { fileId: file })).toEqual([]);

    await setBanned("own", false);
    expect((await listFileShares(uid("own"), W, { fileId: file })).map((s) => s.id)).toEqual([id]);
  });

  it("only the maker's ban counts: another account's ban leaves the link alone", async () => {
    const file = await seedFile("own", P);
    const { token } = await createFileShare(uid("own"), W, { fileId: file });
    await bootstrapUser("other");
    await setBanned("other", true);
    expect((await resolveShare(token))?.kind).toBe("file");
  });
});
