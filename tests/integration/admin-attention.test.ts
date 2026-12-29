import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { accountAppeals, contactMessages, feedback, users, workspaceSubscriptions } from "@/db/schema";
import { ensureBootstrap } from "@/lib/auth";
import { ApiError } from "@/lib/errors";
import { adminTabCounts } from "@/actions/admin-attention";
import { getAdminTabCounts } from "@/services/admin-attention";
import { countArrivals, countSignupsToday, countWaiting } from "@/services/attention-counts";
import { registerUser, workspaceIdOf } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * The admin console's tab badges and the Telegram alerts' tallies
 * (`services/attention-counts.ts`): what's waiting is counted by status and
 * clears when handled; what's new is counted from the browser's last visit;
 * both are site-admin only through the console.
 */

const db = () => getTestDb();
const BOSS = { email: "boss@example.com" };
const HOUR = 3_600_000;

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "Boss@Example.com";
  await registerUser("boss");
  // `contact_messages` has no FK, so the shared reset doesn't reach it.
  await db().delete(contactMessages);
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("waiting counts", () => {
  it("count only items still in their first state", async () => {
    await registerUser("ann");
    await ensureBootstrap(uid("ann"));
    const W = await workspaceIdOf("ann");
    await db()
      .insert(feedback)
      .values([
        { userId: uid("ann"), workspaceId: W, message: "one" },
        { userId: uid("ann"), workspaceId: W, message: "two" },
        { userId: uid("ann"), workspaceId: W, message: "three", status: "resolved" },
      ]);
    await db()
      .insert(contactMessages)
      .values(
        (["new", "replied", "spam", "new", "new"] as const).map((status, i) => ({
          name: "S",
          email: `s${i}@example.com`,
          subject: "Hi",
          message: "Long enough to be a message.",
          status,
        })),
      );
    await db()
      .insert(accountAppeals)
      .values([
        { userId: uid("ann"), message: "please", status: "open" as const },
        { userId: uid("ann"), message: "please", status: "answered" as const },
      ]);

    expect(await countWaiting()).toEqual({ feedback: 2, contact: 3, appeals: 1, students: 0 });
  });
});

describe("arrival counts", () => {
  it("count accounts, workspaces and paying plans created after each instant", async () => {
    const before = new Date(Date.now() - HOUR);
    await registerUser("bea");
    await ensureBootstrap(uid("bea"));
    await registerUser("bob");
    await ensureBootstrap(uid("bob"));
    // One live subscription per workspace, so the unpaid checkout gets its own.
    const W = await workspaceIdOf("bea");
    const B = await workspaceIdOf("bob");
    const sub = (status: string, superseded = false, workspaceId = W) =>
      db()
        .insert(workspaceSubscriptions)
        .values({
          workspaceId,
          customerId: `cus_${status}`,
          subscriptionId: `sub_${status}_${superseded}`,
          productId: "prod_plus_yearly",
          plan: "plus",
          period: "yearly",
          currency: "INR",
          status,
          buyerUserId: uid("bea"),
          supersededAt: superseded ? new Date() : null,
        });
    await sub("active");
    await sub("pending", false, B); // an unpaid checkout isn't in the Paying list
    await sub("active", true); // nor is a superseded row

    const all = await countArrivals({ users: before, workspaces: before, plans: before });
    expect(all.plans).toBe(1);
    expect(all.users).toBeGreaterThanOrEqual(3); // boss, bea and bob
    expect(all.workspaces).toBeGreaterThanOrEqual(2);

    const later = new Date(Date.now() + 1_000);
    expect(await countArrivals({ users: later, workspaces: later, plans: later })).toEqual({
      users: 0,
      workspaces: 0,
      plans: 0,
    });
  });

  it("counts a plan when it starts paying, not when its row was written", async () => {
    const stamp = new Date(Date.now() - HOUR);
    const longAgo = new Date(Date.now() - 3 * HOUR);
    await registerUser("cy");
    await ensureBootstrap(uid("cy"));
    await registerUser("di");
    await ensureBootstrap(uid("di"));
    const insert = async (who: string, activatedAt: Date) =>
      db()
        .insert(workspaceSubscriptions)
        .values({
          workspaceId: await workspaceIdOf(who),
          customerId: `cus_${who}`,
          subscriptionId: `sub_${who}`,
          productId: "prod_plus_yearly",
          plan: "plus",
          period: "yearly",
          currency: "INR",
          status: "active",
          buyerUserId: uid(who),
          createdAt: longAgo,
          activatedAt,
        });
    // Written (as an unpaid `pending`) before the admin looked, paying after: new.
    await insert("cy", new Date());
    // Paying since before the admin looked: not new.
    await insert("di", longAgo);

    const counts = await countArrivals({ users: stamp, workspaces: stamp, plans: stamp });
    expect(counts.plans).toBe(1);
  });

  it("counts today's signups from UTC midnight", async () => {
    const now = new Date();
    await registerUser("cal");
    const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - HOUR);
    await db()
      .insert(users)
      .values({ id: uid("old"), firebaseUid: "fb-old", email: "old@example.com", createdAt: yesterday });
    const today = await countSignupsToday(now);
    // Everyone but "old": boss and cal (and whoever else this run made today).
    const sinceYesterday = await countArrivals({ users: new Date(yesterday.getTime() - 1), workspaces: now, plans: now });
    expect(today).toBe(sinceYesterday.users - 1);
    expect(today).toBeGreaterThanOrEqual(2);
  });
});

describe("the admin tab badges", () => {
  it("are site-admin only", async () => {
    await registerUser("eve");
    expect(await codeOf(getAdminTabCounts({ email: "eve@example.com" }, {}))).toBe("not_found");
    signInAs("eve");
    const res = await adminTabCounts({});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("not_found");
  });

  it("show nothing new for a tab this browser never opened, and what arrived since one it did", async () => {
    const opened = Date.now() - HOUR;
    await registerUser("dan");
    await ensureBootstrap(uid("dan"));
    const none = await getAdminTabCounts(BOSS, {});
    expect([none.users, none.workspaces, none.plans]).toEqual([0, 0, 0]);
    const some = await getAdminTabCounts(BOSS, { users: opened, workspaces: opened });
    expect(some.users).toBeGreaterThanOrEqual(2);
    expect(some.workspaces).toBeGreaterThanOrEqual(1);
    expect(some.plans).toBe(0);
  });

  it("go through the action for an admin, ignoring a malformed stamp", async () => {
    signInAs("boss");
    const res = await adminTabCounts({ users: "yesterday", plans: -5 });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.counts).toMatchObject({ users: 0, workspaces: 0, plans: 0 });
  });
});
