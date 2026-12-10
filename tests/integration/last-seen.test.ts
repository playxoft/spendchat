import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { LAST_SEEN_EVERY_MS, stampLastSeen } from "@/lib/last-seen";
import { getTestDb } from "./helpers/test-db";

/**
 * The database half of the "last seen" throttle: `stampLastSeen` is one
 * UPDATE whose WHERE skips a row stamped within `LAST_SEEN_EVERY_MS`, so no
 * isolate can turn a busy person into a write per request.
 */

async function seed(lastSeenAt: Date | null): Promise<string> {
  const [row] = await getTestDb()
    .insert(users)
    .values({ firebaseUid: `fb-${Math.random()}`, email: null, name: "seen", lastSeenAt })
    .returning({ id: users.id });
  return row!.id;
}

const lastSeenOf = async (id: string) =>
  (await getTestDb().select({ at: users.lastSeenAt }).from(users).where(eq(users.id, id)))[0]!.at;

describe("stampLastSeen", () => {
  it("stamps an account never seen before", async () => {
    const id = await seed(null);
    await stampLastSeen(id);
    expect(await lastSeenOf(id)).toBeInstanceOf(Date);
  });

  it("leaves a stamp from inside the window alone", async () => {
    const recent = new Date(Date.now() - LAST_SEEN_EVERY_MS / 2);
    const id = await seed(recent);
    await stampLastSeen(id);
    expect((await lastSeenOf(id))?.getTime()).toBe(recent.getTime());
  });

  it("moves a stamp older than the window forward", async () => {
    const old = new Date(Date.now() - LAST_SEEN_EVERY_MS - 60_000);
    const id = await seed(old);
    await stampLastSeen(id);
    expect((await lastSeenOf(id))!.getTime()).toBeGreaterThan(old.getTime());
  });

  it("touches nothing else on the row", async () => {
    const id = await seed(null);
    const [before] = await getTestDb().select().from(users).where(eq(users.id, id));
    await stampLastSeen(id);
    const [after] = await getTestDb().select().from(users).where(eq(users.id, id));
    expect({ ...after, lastSeenAt: null }).toEqual({ ...before, lastSeenAt: null });
  });
});
