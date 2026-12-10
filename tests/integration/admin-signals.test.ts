import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { billingTrialLedger, users, workspaceSubscriptions } from "@/db/schema";
import { ensureBootstrap } from "@/lib/auth";
import { TRIALS_PER_PERSON, TRIAL_WINDOW_DAYS } from "@/lib/billing-rules";
import { disposableDomainRegex, isDisposableEmail } from "@/lib/disposable-email";
import { emailKey } from "@/lib/email-key";
import { emailKeySql } from "@/lib/email-key-sql";
import { ApiError } from "@/lib/errors";
import { getUserDetail, listUsers, listWorkspaces } from "@/services/admin-monitor";
import * as admin from "@/services/admin";
import { trialLedgerKey } from "@/services/billing";
import { registerUser, workspaceIdOf } from "./helpers/seed";
import { uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

/**
 * The site admin's abuse signals (`services/admin-monitor.ts`): accounts on
 * the same inbox (`emailKeySql`, which must agree with `emailKey`), throwaway
 * domains (`lib/disposable-email.ts`, the JS check and the SQL filter alike),
 * free trials the inbox has started, and search by part of an email or a name
 * with `%` / `_` taken literally.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const DAY = 86_400_000;

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

/** A user row with exactly this email and name (no workspace). */
async function addUser(alias: string, email: string | null, over: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  await db()
    .insert(users)
    .values({ id: uid(alias), firebaseUid: `fb-${uid(alias)}`, name: alias, email, ...over });
  return uid(alias);
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "boss@example.com";
  await registerUser("boss");
  BOSS.id = uid("boss");
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("the inbox key in SQL", () => {
  it("agrees with emailKey() on every shape", async () => {
    const cases = [
      "zoe@example.com",
      " Zoe+Trip@Example.COM ",
      "\tzoe@example.com\n",
      "z.o.e+x@googlemail.com",
      "Z.OE@gmail.com",
      "z.oe@outlook.com",
      "zoe+a+b@gmail.com",
      "a.b+c.d@gmail.com",
      "+tag@example.com",
      "+x.y@gmail.com",
      "not-an-email",
      "@example.com",
      "@a@b.com",
      "a@",
      "a@b@gmail.com",
      "zoe@sub.gmail.com",
      "zoe@gmail.com.evil.test",
      "ZOE@GOOGLEMAIL.COM",
      "first.last+news@Company.co.uk",
      "",
    ];
    for (const email of cases) {
      const result = await db().execute<{ k: string | null }>(sql`select ${emailKeySql(sql`${email}::text`)} as k`);
      expect(result.rows[0]!.k, JSON.stringify(email)).toBe(emailKey(email));
    }
    const nul = await db().execute<{ k: string | null }>(sql`select ${emailKeySql(sql`null::text`)} as k`);
    expect(nul.rows[0]!.k).toBeNull();
  });
});

describe("disposable domains", () => {
  it("the JS check and the SQL regex agree, subdomains included", async () => {
    const cases: [string, boolean][] = [
      ["x@mailinator.com", true],
      ["X@MAILINATOR.COM", true],
      ["x@inbox.mailinator.com", true],
      ["x@a.b.guerrillamail.net", true],
      ["x@yopmail.fr", true],
      ["x@10minutemail.co.uk", true],
      ["x@sharklasers.com", true],
      ["x@gmail.com", false],
      ["x@notmailinator.co", false],
      // Only a whole label matches — not a domain that merely ends in the same letters.
      ["x@fakemailinator.com", false],
      ["x@mailinator.com.evil.test", false],
      ["x@example.com", false],
      ["no-at-sign", false],
    ];
    for (const [email, want] of cases) {
      expect(isDisposableEmail(email), email).toBe(want);
      const result = await db().execute<{ hit: boolean | null }>(
        sql`select substring(lower(${email}::text) from '@([^@]*)$') ~ ${disposableDomainRegex} as hit`,
      );
      expect(Boolean(result.rows[0]!.hit), `${email} in SQL`).toBe(want);
    }
    expect(isDisposableEmail(null)).toBe(false);
  });
});

describe("same inbox", () => {
  it("counts the other accounts on an inbox, lists them on the user page, and filters to them", async () => {
    const zoe = await addUser("zoe", "zoe@gmail.com", { createdAt: new Date(Date.now() - 3 * DAY) });
    const dots = await addUser("zdot", "Z.O.E@gmail.com", { createdAt: new Date(Date.now() - 2 * DAY) });
    const tag = await addUser("ztag", "zoe+trial2@googlemail.com", { bannedAt: new Date(), createdAt: new Date(Date.now() - DAY) });
    // Same local part elsewhere, and dots on a non-Gmail domain: different inboxes.
    const other = await addUser("zout", "zoe@outlook.com");
    const solo = await addUser("solo", "solo@example.com");
    await addUser("noem", null);

    const { rows } = await listUsers(BOSS, {});
    const count = Object.fromEntries(rows.map((r) => [r.id, r.sameInboxCount]));
    expect(count[zoe]).toBe(2);
    expect(count[dots]).toBe(2);
    expect(count[tag]).toBe(2);
    expect(count[other]).toBe(0);
    expect(count[solo]).toBe(0);
    expect(count[uid("noem")]).toBe(0);

    const detail = (await getUserDetail(BOSS, dots))!;
    expect(detail.sameInbox).toEqual([
      { id: zoe, email: "zoe@gmail.com", name: "zoe", joinedAt: expect.any(String), bannedAt: null },
      { id: tag, email: "zoe+trial2@googlemail.com", name: "ztag", joinedAt: expect.any(String), bannedAt: expect.any(String) },
    ]);
    expect((await getUserDetail(BOSS, solo))!.sameInbox).toEqual([]);
    expect((await getUserDetail(BOSS, uid("noem")))!.sameInbox).toEqual([]);

    const dupes = await listUsers(BOSS, { filter: "duplicates" });
    expect(dupes.total).toBe(3);
    expect(dupes.rows.map((r) => r.id).sort()).toEqual([zoe, dots, tag].sort());
    // With a search on top.
    expect((await listUsers(BOSS, { filter: "duplicates", q: "trial2" })).rows.map((r) => r.id)).toEqual([tag]);
    // And sorted another way (a joined page query).
    expect((await listUsers(BOSS, { filter: "duplicates", sort: "transactions" })).total).toBe(3);
  });
});

describe("disposable accounts", () => {
  it("are badged and filtered", async () => {
    const temp = await addUser("temp", "someone@sub.mailinator.com");
    const yop = await addUser("yop", " Someone@YOPmail.com");
    await addUser("real", "someone@example.com");
    await addUser("look", "someone@fakemailinator.com");

    const { rows } = await listUsers(BOSS, {});
    const flagged = rows.filter((r) => r.disposable).map((r) => r.id).sort();
    expect(flagged).toEqual([temp, yop].sort());

    const filtered = await listUsers(BOSS, { filter: "disposable" });
    expect(filtered.total).toBe(2);
    expect(filtered.rows.map((r) => r.id).sort()).toEqual([temp, yop].sort());
    expect((await getUserDetail(BOSS, temp))!.disposable).toBe(true);
  });

  it("non-admins get a 404 for the new filters too", async () => {
    const eve = { id: uid("eve"), email: "eve@example.com" };
    expect(await codeOf(listUsers(eve, { filter: "duplicates" }))).toBe("not_found");
    expect(await codeOf(listUsers(eve, { filter: "disposable" }))).toBe("not_found");
    expect(await codeOf(listUsers(eve, { q: "zoe" }))).toBe("not_found");
    expect(await codeOf(admin.searchAccounts(eve, "zoe"))).toBe("not_found");
  });
});

describe("trials used", () => {
  it("counts the inbox's trials in the last year from the ledger and its own subscriptions, against the cap", async () => {
    await registerUser("ana");
    await ensureBootstrap(uid("ana"));
    const W = await workspaceIdOf("ana");
    await db().update(users).set({ email: "ana+new@example.com" }).where(sql`${users.id} = ${uid("ana")}`);

    const fresh = (await getUserDetail(BOSS, uid("ana")))!;
    expect(fresh.trials).toEqual({ used: 0, allowed: TRIALS_PER_PERSON });

    // The ledger is keyed by inbox: an earlier trial under another spelling counts.
    const key = await trialLedgerKey("ANA@example.com");
    const other = "0195f3a2-0000-7000-8000-0000000000a1";
    await db()
      .insert(billingTrialLedger)
      .values([
        { emailKey: key, workspaceId: other, subscriptionId: "sub_old_1" },
        // Two rows for one workspace are one trial.
        { emailKey: key, workspaceId: other, subscriptionId: "sub_old_2" },
        // Over a year ago: not counted.
        {
          emailKey: key,
          workspaceId: "0195f3a2-0000-7000-8000-0000000000a2",
          subscriptionId: "sub_ancient",
          createdAt: new Date(Date.now() - (TRIAL_WINDOW_DAYS + 1) * DAY),
        },
        // Someone else's inbox.
        { emailKey: await trialLedgerKey("bob@example.com"), workspaceId: "0195f3a2-0000-7000-8000-0000000000a3", subscriptionId: "sub_bob" },
      ]);
    // A trial on a subscription she bought, with no ledger row (yet).
    await db().insert(workspaceSubscriptions).values({
      workspaceId: W,
      customerId: "cus_ana",
      subscriptionId: "sub_ana_trial",
      productId: "prod_plus_monthly",
      plan: "plus",
      period: "monthly",
      currency: "USD",
      status: "active",
      buyerUserId: uid("ana"),
      trialDays: 21,
      activatedAt: new Date(),
    });

    expect((await getUserDetail(BOSS, uid("ana")))!.trials).toEqual({ used: 2, allowed: TRIALS_PER_PERSON });
  });
});

describe("search by part of an email or a name", () => {
  it("is case-insensitive, needs 2 characters, and takes % and _ literally", async () => {
    const underscore = await addUser("und", "a_b@example.com");
    const plain = await addUser("pla", "axb@example.com");
    const pct = await addUser("pct", "pct@example.com", { name: "50% Off Club" });
    await addUser("nopct", "nopct@example.com", { name: "500 Off Club" });
    const slash = await addUser("sla", "back\\slash@example.com");

    const ids = async (q: string) => (await listUsers(BOSS, { q })).rows.map((r) => r.id).sort();
    expect(await ids("a_b")).toEqual([underscore]);
    expect(await ids("A_B@EXAMPLE")).toEqual([underscore]);
    expect(await ids("axb")).toEqual([plain]);
    expect(await ids("50%")).toEqual([pct]);
    expect(await ids("off club")).toEqual([pct, uid("nopct")].sort());
    expect(await ids("k\\s")).toEqual([slash]);
    expect(await ids("_")).toEqual([]);
    expect(await ids("%%")).toEqual([]);
    expect(await ids("__")).toEqual([]);

    // Plans finds the same people, with their email and name.
    const found = await admin.searchAccounts(BOSS, "50%");
    expect(found.map((a) => [a.id, a.email, a.name])).toEqual([[pct, "pct@example.com", "50% Off Club"]]);
    expect(await admin.searchAccounts(BOSS, "x")).toEqual([]);
    expect((await admin.searchAccounts(BOSS, "@EXAMPLE.com")).length).toBeGreaterThanOrEqual(5);

    // Workspaces by their owner's name.
    await registerUser("owna");
    await ensureBootstrap(uid("owna"));
    await db().update(users).set({ name: "Ownership Test" }).where(sql`${users.id} = ${uid("owna")}`);
    expect((await listWorkspaces(BOSS, { q: "ownership" })).rows.map((r) => r.id)).toEqual([await workspaceIdOf("owna")]);
  });
});
