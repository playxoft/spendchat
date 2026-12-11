import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import {
  adminAuditLog,
  aiUsageLog,
  budgets,
  feedback,
  files,
  invoices,
  planGrants,
  profiles,
  splitGroups,
  splitMembers,
  transactions,
  users,
  workspaceSubscriptions,
  workspaces,
} from "@/db/schema";
import { ensureBootstrap } from "@/lib/auth";
import { monthStartUtc } from "@/lib/entitlements";
import { ApiError } from "@/lib/errors";
import { PLAN_LIMITS } from "@/lib/plans";
import {
  ADMIN_PAGE_SIZE,
  getOverview,
  getUserDetail,
  getWorkspaceDetail,
  listUsers,
  listWorkspaces,
  resolveAdminSearch,
} from "@/services/admin-monitor";
import { adminSearch } from "@/actions/admin-search";
import AdminUsersPage from "@/app/admin/users/page";
import AdminWorkspacesPage from "@/app/admin/workspaces/page";
import AdminPlansPage from "@/app/admin/plans/page";
import LegacyAdminPage from "@/app/app/admin/page";
import AdminWorkspacePage from "@/app/admin/workspaces/[id]/page";
import AdminUserRedirect from "@/app/admin/users/[id]/page";
import AdminContactRedirect from "@/app/admin/contact/[id]/page";
import AdminAppealRedirect from "@/app/admin/appeals/[id]/page";
import AdminFeedbackPage from "@/app/admin/feedback/page";
import { AdminDetailPanel } from "@/components/admin/detail-panel";
import { DetailNotFound } from "@/components/admin/details/parts";
import { FeedbackDetail } from "@/components/admin/details/feedback-detail";
import { UserDetail } from "@/components/admin/details/user-detail";
import { WorkspaceDetail } from "@/components/admin/details/workspace-detail";
import { FeedbackList } from "@/components/admin/feedback-list";
import * as admin from "@/services/admin";
import { firstProfileId, insertTxn, registerUser, workspaceIdOf } from "./helpers/seed";
import { setSession, signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";
import { seedFile, seedProfile, seedReceipt } from "./helpers/vault-seed";

/**
 * The site admin's monitoring reads (`services/admin-monitor.ts`): accounts by
 * email and name (the owner's decision, 2026-12-01), with counts and dates —
 * never anything about their money or what they recorded, and never a
 * workspace's name. Seeds one very identifiable person ("Zebulon") and checks
 * that his email and name come back while nothing he typed or spent does.
 */

const db = () => getTestDb();
const BOSS = { id: "", email: "boss@example.com" };
const EVE = { id: "", email: "eve@example.com" };

// Zebulon's email and name are shown to admins; everything else here must never come back.
const ZED_NAME = "Zebulon Quixotic";
const ZED_EMAIL = "zebulon.quixotic@privatemail.test";
const ZED_NOTE = "unicorn-note-xyz";
const ZED_TITLE = "Secret sushi at Kumo";
const ZED_AMOUNT = 987654321;
const ZED_FILE = "passport-scan-zebulon.pdf";
const ZED_PROFILE = "Hidden Profile Qwerty";
const ZED_SPLIT = "Zanzibar trip";
const ZED_CODE = "ZEBCODE123";
const ZED_FEEDBACK = "feedback-secret-text";

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof ApiError ? err.code : String(err);
  }
}

/** A user row inserted directly (no workspace), with fields set as given. */
async function addUser(alias: string, over: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  await db()
    .insert(users)
    .values({ id: uid(alias), firebaseUid: `fb-${uid(alias)}`, name: alias, email: `${alias}@example.com`, ...over });
  return uid(alias);
}

type Zed = {
  id: string;
  W: string;
  P: string;
  trashedProfile: string;
  liveTxn: string;
};

/**
 * Zebulon: a default workspace with one live transaction, one trashed, one in
 * a trashed profile; vault files in each state; a receipt; AI use on both
 * sides of the month boundary; a split group, feedback, an invoice, a budget
 * and an audit entry that names him in its details.
 */
async function seedZed(): Promise<Zed> {
  const id = await addUser("zed", {
    name: ZED_NAME,
    email: ZED_EMAIL,
    // The "how did you hear" answer is free text: only the channel may come back.
    acquisition: { source: "google", capturedAt: "2026-11-01T00:00:00.000Z", heardFrom: "other", heardFromOther: `${ZED_NAME}'s cousin` },
    welcomedAt: new Date(),
    lastSeenAt: new Date(),
    termsVersion: "2026-11",
    newsEmailsAt: new Date(),
  });
  await ensureBootstrap(id);
  const W = await workspaceIdOf("zed");
  const P = await firstProfileId("zed");

  const liveTxn = await insertTxn("zed", {
    type: "expense",
    amountMinor: ZED_AMOUNT,
    occurredOn: "2026-11-01",
    title: ZED_TITLE,
    description: ZED_NOTE,
  });
  const trashedTxn = await insertTxn("zed", { type: "expense", amountMinor: 1, occurredOn: "2026-11-02" });
  await db().update(transactions).set({ deletedAt: new Date() }).where(eq(transactions.id, trashedTxn));

  const trashedProfile = await seedProfile("zed", ZED_PROFILE);
  await insertTxn("zed", { type: "income", amountMinor: 5, occurredOn: "2026-11-03", profileId: trashedProfile });
  await seedFile("zed", trashedProfile, { sizeBytes: 250 });
  await db().update(profiles).set({ deletedAt: new Date() }).where(eq(profiles.id, trashedProfile));

  await seedFile("zed", P, { sizeBytes: 1000, name: ZED_FILE });
  const trashedFile = await seedFile("zed", P, { sizeBytes: 500 });
  await db().update(files).set({ deletedAt: new Date() }).where(eq(files.id, trashedFile));
  await seedReceipt("zed", liveTxn, P, { sizeBytes: 100 });

  const monthStart = monthStartUtc(new Date());
  await db()
    .insert(aiUsageLog)
    .values([
      { userId: id, workspaceId: W, kind: "transaction_parse", units: 2, createdAt: monthStart },
      { userId: id, workspaceId: W, kind: "transaction_parse", units: 3 },
      // 4 of these 6 came from a top-up: only 2 count against the month (C4).
      { userId: id, workspaceId: W, kind: "transaction_parse", units: 6, topupUnits: 4 },
      { userId: id, workspaceId: W, kind: "voice_transcribe", units: 7, createdAt: new Date(monthStart.getTime() - 1000) },
      // Past the 60-day history window — in no number at all.
      { userId: id, workspaceId: W, kind: "transaction_parse", units: 100, createdAt: new Date(Date.now() - 61 * 86_400_000) },
    ]);

  const [group] = await db()
    .insert(splitGroups)
    .values({ name: ZED_SPLIT, currency: "USD", createdBy: id })
    .returning({ id: splitGroups.id });
  await db()
    .insert(splitMembers)
    .values({ groupId: group!.id, userId: id, email: ZED_EMAIL, displayName: ZED_NAME, status: "joined" });

  await db().insert(feedback).values({ userId: id, workspaceId: W, message: ZED_FEEDBACK });
  await db()
    .insert(invoices)
    .values([
      { workspaceId: W, profileId: P, kind: "invoice", issueDate: "2026-11-01", currency: "USD", createdBy: id, pdfSizeBytes: 40 },
      // Under the trashed profile: hidden from the count, still in storage.
      { workspaceId: W, profileId: trashedProfile, kind: "invoice", issueDate: "2026-11-01", currency: "USD", createdBy: id, pdfSizeBytes: 60 },
    ]);
  await db()
    .insert(budgets)
    .values([
      { workspaceId: W, scope: "workspace", title: ZED_TITLE, amountMinor: ZED_AMOUNT, createdBy: id },
      { workspaceId: W, scope: "profile", profileId: trashedProfile, title: "hidden", amountMinor: 1, createdBy: id },
    ]);
  await db()
    .insert(adminAuditLog)
    .values({
      adminUserId: BOSS.id,
      action: "grant_plan",
      workspaceId: W,
      targetUserId: id,
      details: { plan: "plus", durationDays: 30, email: ZED_EMAIL, code: ZED_CODE, note: `${ZED_NAME} is a friend` },
    });
  return { id, W, P, trashedProfile, liveTxn };
}

beforeEach(async () => {
  process.env.ADMIN_EMAILS = "Boss@Example.com";
  await registerUser("boss");
  BOSS.id = uid("boss");
  EVE.id = uid("eve");
});

afterAll(() => {
  delete process.env.ADMIN_EMAILS;
});

describe("the admin gate", () => {
  it("every read is a 404 to anyone who isn't a site admin", async () => {
    await registerUser("eve");
    for (const call of [
      getOverview(EVE),
      listUsers(EVE, {}),
      getUserDetail(EVE, uid("boss")),
      listWorkspaces(EVE, {}),
      getWorkspaceDetail(EVE, uid("boss")),
    ]) {
      expect(await codeOf(call)).toBe("not_found");
    }
    expect(await codeOf(getOverview({ id: BOSS.id, email: null }))).toBe("not_found");
  });

  it("an id that isn't one, or that names nobody, is null", async () => {
    expect(await getUserDetail(BOSS, "not-a-uuid")).toBeNull();
    expect(await getUserDetail(BOSS, "0195f3a2-0000-7000-8000-000000000001")).toBeNull();
    expect(await getWorkspaceDetail(BOSS, "drop table users")).toBeNull();
    expect(await getWorkspaceDetail(BOSS, "0195f3a2-0000-7000-8000-000000000001")).toBeNull();
  });
});

describe("accounts", () => {
  it("shows a person by id, email and name, with counts that leave the trash out", async () => {
    const zed = await seedZed();
    const { rows, total } = await listUsers(BOSS, { q: ZED_EMAIL });
    expect(total).toBe(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      id: zed.id,
      email: ZED_EMAIL,
      name: ZED_NAME,
      sameInboxCount: 0,
      disposable: false,
      isSiteAdmin: false,
      channel: "google",
      onboarded: true,
      workspacesOwned: 1,
      workspaces: 1,
      bestPlan: "free",
      // The trashed one and the one in a trashed profile don't count.
      transactions: 1,
      // From the allowance: 2 at the first instant of the month + 3 now + 2 of
      // the 6 (the rest came from a top-up); last month's 7 doesn't count.
      aiActionsThisMonth: 7,
      // The live file only — not the trashed one, nor the one in the trashed profile.
      files: 1,
      storageBytes: 1000,
      feedback: 1,
      bannedAt: null,
      purchasesBlocked: false,
    });
    expect(row.lastTransactionAt).not.toBeNull();

    const detail = (await getUserDetail(BOSS, zed.id))!;
    expect(detail).toMatchObject({
      ...row,
      termsVersion: "2026-11",
      newsEmails: true,
      banReason: null,
      // The last 60 days, top-ups included: 2 + 3 + 6 + 7 — not the 100 from 61 days ago.
      aiActionsTotal: 18,
      splitGroups: 1,
      invoices: 1,
      sameInbox: [],
      trials: { used: 0, allowed: 2 },
    });
    expect(detail.workspaceList).toEqual([
      expect.objectContaining({ id: zed.W, role: "admin", isOwner: true, plan: "free", members: 1, transactions: 1 }),
    ]);
    expect(detail.audit).toHaveLength(1);
    expect(detail.audit[0]).toMatchObject({
      action: "grant_plan",
      adminEmail: BOSS.email,
      workspaceId: zed.W,
      targetUserId: zed.id,
      details: { plan: "plus", durationDays: 30 },
    });
  });

  it("marks site admins, who can't be banned", async () => {
    const { rows } = await listUsers(BOSS, { q: BOSS.email });
    expect(rows[0]).toMatchObject({ id: BOSS.id, isSiteAdmin: true });
  });

  it("search takes an id, a whole email, or part of an email or a name", async () => {
    const zed = await seedZed();
    const ids = async (q: string) => (await listUsers(BOSS, { q })).rows.map((r) => r.id);
    expect(await ids(ZED_EMAIL.toUpperCase())).toEqual([zed.id]);
    expect(await ids(`  ${ZED_EMAIL}  `)).toEqual([zed.id]);
    expect(await ids(zed.id)).toEqual([zed.id]);
    // Part of the email or the name, any case.
    for (const q of ["zebulon", "PRIVATEMAIL.test", "@privatemail.test", "quixotic@", "Zebulon Quix", "otic"]) {
      expect(await ids(q), q).toEqual([zed.id]);
    }
    // `%` and `_` are literal; one character, a whole address nobody has, or a workspace's name find nothing.
    for (const q of ["%@privatemail.test", "zebulon.quixotic@%", "zebulon_quixotic", "z", zed.id.slice(0, 8), "Zebulon Quixotic's Workspace"]) {
      const page = await listUsers(BOSS, { q });
      expect(page.rows, q).toEqual([]);
      expect(page.total, q).toBe(0);
    }
  });

  it("pages 50 at a time with the total", async () => {
    await db()
      .insert(users)
      .values(
        Array.from({ length: ADMIN_PAGE_SIZE + 4 }, (_, i) => ({
          id: uid(`u${i}`),
          firebaseUid: `fb-u${i}`,
          email: `u${i}@example.com`,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
        })),
      );
    const one = await listUsers(BOSS, { page: 1 });
    const two = await listUsers(BOSS, { page: 2 });
    // The boss is a user too.
    expect(one.total).toBe(ADMIN_PAGE_SIZE + 5);
    expect(one.rows).toHaveLength(ADMIN_PAGE_SIZE);
    expect(two.rows).toHaveLength(5);
    expect(two).toMatchObject({ page: 2, pageSize: ADMIN_PAGE_SIZE });
    const seen = new Set([...one.rows, ...two.rows].map((r) => r.id));
    expect(seen.size).toBe(ADMIN_PAGE_SIZE + 5);
    // Newest first: the boss (joined now), then u53, u52, …
    expect(one.rows.slice(0, 3).map((r) => r.id)).toEqual([BOSS.id, uid(`u${ADMIN_PAGE_SIZE + 3}`), uid(`u${ADMIN_PAGE_SIZE + 2}`)]);
    expect((await listUsers(BOSS, { page: 99 })).rows).toEqual([]);
  });

  it("sorts by last seen (never seen last) and by transactions", async () => {
    const now = Date.now();
    await addUser("a", { lastSeenAt: new Date(now - 5 * 86_400_000) });
    await addUser("b", { lastSeenAt: new Date(now - 60_000) });
    await addUser("c");
    const bySeen = (await listUsers(BOSS, { sort: "lastSeen" })).rows.map((r) => r.id);
    expect(bySeen.slice(0, 2)).toEqual([uid("b"), uid("a")]);
    expect(bySeen.indexOf(uid("c"))).toBeGreaterThan(1);

    const zed = await seedZed();
    await registerUser("amy");
    await ensureBootstrap(uid("amy"));
    for (const day of ["2026-11-01", "2026-11-02", "2026-11-03"]) {
      await insertTxn("amy", { type: "expense", amountMinor: 10, occurredOn: day });
    }
    const byTxns = (await listUsers(BOSS, { sort: "transactions" })).rows;
    expect(byTxns.slice(0, 2).map((r) => [r.id, r.transactions])).toEqual([
      [uid("amy"), 3],
      [zed.id, 1],
    ]);
  });

  it("filters active (seen in 30 days), new (joined in 7) and banned", async () => {
    const now = Date.now();
    await addUser("act", { lastSeenAt: new Date(now - 10 * 86_400_000), createdAt: new Date(now - 90 * 86_400_000) });
    await addUser("old", { lastSeenAt: new Date(now - 40 * 86_400_000), createdAt: new Date(now - 90 * 86_400_000) });
    await addUser("ban", { bannedAt: new Date(), banReason: "spam", createdAt: new Date(now - 90 * 86_400_000) });
    const ids = async (filter: "active" | "new" | "banned") =>
      (await listUsers(BOSS, { filter })).rows.map((r) => r.id).sort();
    expect(await ids("active")).toEqual([uid("act")]);
    // The boss just joined.
    expect(await ids("new")).toEqual([BOSS.id]);
    expect(await ids("banned")).toEqual([uid("ban")]);
    const banned = (await listUsers(BOSS, { filter: "banned" })).rows[0]!;
    expect(banned.bannedAt).not.toBeNull();
    expect((await getUserDetail(BOSS, uid("ban")))!.banReason).toBe("spam");
  });
});

describe("workspaces", () => {
  it("counts what's live, storage as the quota counts it, AI inside the month", async () => {
    const zed = await seedZed();
    const { rows, total } = await listWorkspaces(BOSS, { q: zed.W });
    expect(total).toBe(1);
    expect(rows[0]).toMatchObject({
      id: zed.W,
      ownerId: zed.id,
      ownerEmail: ZED_EMAIL,
      ownerName: ZED_NAME,
      plan: "free",
      planSource: "free",
      billingHold: false,
      currency: "USD",
      members: 1,
      spaces: 1,
      profiles: 1,
      transactions: 1,
      aiActionsThisMonth: 7,
      aiAllowance: PLAN_LIMITS.free.aiActionsPerMonth,
      // Every stored byte, trash included (C6): files 1000 + 500 + 250, the
      // receipt's 100, both invoice PDFs 40 + 60.
      storageBytes: 1950,
      storageQuota: PLAN_LIMITS.free.storageBytes,
      files: 1,
      // The budget on the trashed profile is hidden until it's restored.
      budgets: 1,
      invoices: 1,
    });

    const detail = (await getWorkspaceDetail(BOSS, zed.W))!;
    expect(detail).toMatchObject({ ...rows[0], subscription: null, categories: 10, tags: 2, pendingInvites: 0 });
    expect(detail.memberList).toEqual([
      { userId: zed.id, email: ZED_EMAIL, name: ZED_NAME, role: "admin", isOwner: true, transactions: 1, bannedAt: null },
    ]);
    expect(detail.audit.map((a) => a.details)).toEqual([{ plan: "plus", durationDays: 30 }]);
  });

  it("says where the plan comes from: a live subscription, an active grant, or neither", async () => {
    const ws: Record<string, string> = {};
    for (const alias of ["sub", "gra", "old", "sup"]) {
      await registerUser(alias);
      await ensureBootstrap(uid(alias));
      ws[alias] = await workspaceIdOf(alias);
    }
    const sub = (workspaceId: string, status: string, over: Partial<typeof workspaceSubscriptions.$inferInsert> = {}) =>
      db()
        .insert(workspaceSubscriptions)
        .values({
          workspaceId,
          customerId: `cus_${workspaceId.slice(-6)}`,
          subscriptionId: `sub_${workspaceId.slice(-6)}_${status}`,
          productId: "prod_plus_yearly",
          plan: "plus",
          period: "yearly",
          currency: "INR",
          status,
          buyerUserId: uid("sub"),
          nextBillingDate: new Date("2027-01-01T00:00:00Z"),
          ...over,
        });
    await sub(ws.sub!, "active");
    await db().update(workspaces).set({ plan: "plus" }).where(eq(workspaces.id, ws.sub!));
    await db().insert(planGrants).values({ workspaceId: ws.gra!, plan: "pro", source: "admin", grantedByUserId: BOSS.id });
    await db().update(workspaces).set({ plan: "pro" }).where(eq(workspaces.id, ws.gra!));
    // An ended grant and a superseded subscription give nothing.
    await db()
      .insert(planGrants)
      .values({ workspaceId: ws.old!, plan: "plus", source: "admin", endsAt: new Date(Date.now() - 1000) });
    await sub(ws.sup!, "active", { supersededAt: new Date() });

    const { rows } = await listWorkspaces(BOSS, {});
    const source = Object.fromEntries(rows.map((r) => [r.id, [r.plan, r.planSource]]));
    expect(source[ws.sub!]).toEqual(["plus", "subscription"]);
    expect(source[ws.gra!]).toEqual(["pro", "grant"]);
    expect(source[ws.old!]).toEqual(["free", "free"]);
    expect(source[ws.sup!]).toEqual(["free", "free"]);

    expect((await getWorkspaceDetail(BOSS, ws.sub!))!.subscription).toEqual({
      status: "active",
      plan: "plus",
      period: "yearly",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: "2027-01-01T00:00:00.000Z",
      buyerUserId: uid("sub"),
    });
    expect((await getWorkspaceDetail(BOSS, ws.sup!))!.subscription).toBeNull();

    // The plan filter.
    expect((await listWorkspaces(BOSS, { plan: "pro" })).rows.map((r) => r.id)).toEqual([ws.gra]);
    expect((await listWorkspaces(BOSS, { plan: "plus" })).total).toBe(1);

    const overview = await getOverview(BOSS);
    expect(overview.workspaces).toMatchObject({
      total: 4,
      byPlan: { free: 2, plus: 1, pro: 1 },
      subscribed: 1,
      granted: 1,
      onHold: 0,
    });
  });

  it("finds a workspace by its id, its owner's id or whole email, or part of the owner's email or name", async () => {
    const zed = await seedZed();
    await registerUser("amy");
    await ensureBootstrap(uid("amy"));
    const ids = async (q: string) => (await listWorkspaces(BOSS, { q })).rows.map((r) => r.id);
    expect(await ids(zed.W)).toEqual([zed.W]);
    expect(await ids(zed.id)).toEqual([zed.W]);
    expect(await ids(ZED_EMAIL.toUpperCase())).toEqual([zed.W]);
    expect(await ids("zebulon")).toEqual([zed.W]);
    expect(await ids("@privatemail.test")).toEqual([zed.W]);
    expect(await ids("Quixotic")).toEqual([zed.W]);
    // Never the workspace's own name — it's typed content — and `%` is literal.
    for (const q of ["%@privatemail.test", "%", zed.W.slice(0, 8), "Zebulon Quixotic's Workspace", "Workspace"]) {
      expect(await ids(q), q).toEqual([]);
    }
  });

  it("sorts by transactions, AI this month and storage", async () => {
    const zed = await seedZed();
    await registerUser("amy");
    await ensureBootstrap(uid("amy"));
    const amyW = await workspaceIdOf("amy");
    for (const day of ["2026-11-01", "2026-11-02"]) {
      await insertTxn("amy", { type: "expense", amountMinor: 10, occurredOn: day });
    }
    await db().insert(aiUsageLog).values({ userId: uid("amy"), workspaceId: amyW, kind: "transaction_parse", units: 50 });
    const order = async (sort: "created" | "transactions" | "ai" | "storage") =>
      (await listWorkspaces(BOSS, { sort })).rows.map((r) => r.id);
    expect(await order("transactions")).toEqual([amyW, zed.W]);
    expect(await order("ai")).toEqual([amyW, zed.W]);
    expect(await order("storage")).toEqual([zed.W, amyW]);
    expect(await order("created")).toEqual([amyW, zed.W]);
  });

  it("sorts AI by the allowance count — top-up units don't lift a workspace", async () => {
    const zed = await seedZed();
    await registerUser("amy");
    await ensureBootstrap(uid("amy"));
    const amyW = await workspaceIdOf("amy");
    // 20 units, all from a top-up: 0 against the month, below zed's 7.
    await db()
      .insert(aiUsageLog)
      .values({ userId: uid("amy"), workspaceId: amyW, kind: "transaction_parse", units: 20, topupUnits: 20 });
    expect((await listWorkspaces(BOSS, { sort: "ai" })).rows.map((r) => r.id)).toEqual([zed.W, amyW]);
  });

  it("a billing hold counts as on hold only once it's in force — not while its grace runs", async () => {
    const zed = await seedZed();
    const hold = (from: Date | null) =>
      db().update(workspaces).set({ billingHold: "payment_failed", billingHoldFrom: from }).where(eq(workspaces.id, zed.W));
    const state = async () => ({
      onHold: (await getOverview(BOSS)).workspaces.onHold,
      row: (await listWorkspaces(BOSS, { q: zed.W })).rows[0]!.billingHold,
    });

    await hold(new Date(Date.now() + 7 * 86_400_000));
    expect(await state()).toEqual({ onHold: 0, row: false });
    await hold(new Date(Date.now() - 1000));
    expect(await state()).toEqual({ onHold: 1, row: true });
  });
});

describe("search — an address never sits in a URL", () => {
  it("resolves a whole email to the account's id; ids stay ids; a part without an @ stays as typed", async () => {
    const zed = await seedZed();
    expect(await resolveAdminSearch(BOSS, ` ${ZED_EMAIL.toUpperCase()} `)).toEqual({ kind: "id", id: zed.id });
    expect(await resolveAdminSearch(BOSS, zed.W.toUpperCase())).toEqual({ kind: "id", id: zed.W });
    expect(await resolveAdminSearch(BOSS, "")).toEqual({ kind: "all" });
    expect(await resolveAdminSearch(BOSS, "zebulon")).toEqual({ kind: "term", term: "zebulon" });
    expect(await resolveAdminSearch(BOSS, `"${ZED_NAME}"`)).toEqual({ kind: "term", term: ZED_NAME });
    for (const q of ["nobody@example.com", "z", "a@b@c"]) {
      expect(await resolveAdminSearch(BOSS, q), q).toEqual({ kind: "nomatch" });
    }
    expect(await codeOf(resolveAdminSearch(EVE, ZED_EMAIL))).toBe("not_found");
  });

  it("unwraps a pasted address — a name and brackets, quotes, a trailing full stop", async () => {
    const zed = await seedZed();
    for (const q of [`${ZED_NAME} <${ZED_EMAIL}>`, `<${ZED_EMAIL}>`, `"${ZED_EMAIL}",`, `${ZED_EMAIL}.`, `mailto:${ZED_EMAIL};`]) {
      expect(await resolveAdminSearch(BOSS, q), q).toEqual({ kind: "id", id: zed.id });
    }
  });

  it("part of an address is searched on the server: one match → its id, several → the part without the @", async () => {
    const zed = await seedZed();
    await addUser("ann");
    await addUser("joann");
    // One account each: straight to its id.
    expect(await resolveAdminSearch(BOSS, "@privatemail.test")).toEqual({ kind: "id", id: zed.id });
    expect(await resolveAdminSearch(BOSS, "zebulon.quixotic@privatemail")).toEqual({ kind: "id", id: zed.id });
    // A whole address is matched exactly first, even when it's part of another one.
    expect(await resolveAdminSearch(BOSS, "ann@example.com")).toEqual({ kind: "id", id: uid("ann") });
    // Several: the part before the @, or after it when there's nothing before.
    expect(await resolveAdminSearch(BOSS, "nn@example.com")).toEqual({ kind: "term", term: "nn" });
    expect(await resolveAdminSearch(BOSS, "ann@example.co")).toEqual({ kind: "term", term: "ann" });
    expect(await resolveAdminSearch(BOSS, "@example.com")).toEqual({ kind: "term", term: "example.com" });
    // Several, and neither side long enough to stand in: no match, not the address.
    expect(await resolveAdminSearch(BOSS, "n@")).toEqual({ kind: "nomatch" });
  });

  it("the search action redirects to the id (or no match), carrying the page's plain params", async () => {
    const zed = await seedZed();
    await addUser("ann");
    await addUser("joann");
    const go = async (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      try {
        await adminSearch(form);
      } catch (err) {
        return (err as { url?: string; digest?: string }).url ?? (err as { digest?: string }).digest;
      }
      return "no redirect";
    };
    signInAs("boss");
    // What an id search found opens in the side panel: the account, or the workspace.
    expect(await go({ path: "/admin/users", q: ZED_EMAIL, filter: "active", sort: "lastSeen" })).toBe(
      `/admin/users?q=${zed.id}&filter=active&sort=lastSeen&view=user:${zed.id}`,
    );
    expect(await go({ path: "/admin/workspaces", q: ZED_EMAIL, plan: "free" })).toBe(
      `/admin/workspaces?q=${zed.id}&plan=free&view=user:${zed.id}`,
    );
    expect(await go({ path: "/admin/workspaces", q: zed.W.toUpperCase() })).toBe(
      `/admin/workspaces?q=${zed.W}&view=workspace:${zed.W}`,
    );
    // An id that's neither an account nor a workspace: the list's own no-rows answer, no panel.
    expect(await go({ path: "/admin/users", q: "0195f3a2-0000-7000-8000-00000000abcd" })).toBe(
      "/admin/users?q=0195f3a2-0000-7000-8000-00000000abcd",
    );
    // Plans' form carries `tab=give`, so every search — an empty one too — lands back on Give a plan.
    expect(await go({ path: "/admin/plans", q: zed.W, tab: "give" })).toBe(`/admin/plans?q=${zed.W}&tab=give&view=workspace:${zed.W}`);
    expect(await go({ path: "/admin/plans", q: "nobody@example.com", tab: "give" })).toBe("/admin/plans?nomatch=1&tab=give");
    expect(await go({ path: "/admin/plans", q: "", tab: "give" })).toBe("/admin/plans?tab=give");
    expect(await go({ path: "/admin/users", q: "" })).toBe("/admin/users");
    // Part of an email or a name with no @ stays in the URL as typed.
    expect(await go({ path: "/admin/users", q: "zebulon", filter: "duplicates" })).toBe("/admin/users?q=zebulon&filter=duplicates");
    // Anything with an @ never does — wrapped, partial, or matching several accounts.
    const addressHrefs = [
      await go({ path: "/admin/users", q: `${ZED_NAME} <${ZED_EMAIL}>.` }),
      await go({ path: "/admin/workspaces", q: "@privatemail.test" }),
      await go({ path: "/admin/users", q: "nn@example.com", filter: "active" }),
      await go({ path: "/admin/users", q: "nobody@privatemail.test" }),
    ];
    expect(addressHrefs).toEqual([
      `/admin/users?q=${zed.id}&view=user:${zed.id}`,
      `/admin/workspaces?q=${zed.id}&view=user:${zed.id}`,
      "/admin/users?q=nn&filter=active",
      "/admin/users?nomatch=1",
    ]);
    for (const href of addressHrefs) expect(href).not.toContain("@");
    // A param that isn't a plain word (it could be an address) is dropped; an unknown path falls back.
    expect(await go({ path: "https://evil.test/", q: zed.id, sort: "x@y.z" })).toBe(
      `/admin/users?q=${zed.id}&view=user:${zed.id}`,
    );

    signInAs("eve");
    expect(await go({ path: "/admin/users", q: ZED_EMAIL })).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    setSession(null);
  });

  it("an address arriving in ?q= (an old link) is resolved and redirected away", async () => {
    const zed = await seedZed();
    signInAs("boss");
    const visit = async (page: (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>, sp: Record<string, string>) => {
      try {
        await page({ searchParams: Promise.resolve(sp) });
      } catch (err) {
        return (err as { url?: string }).url ?? String(err);
      }
      return "rendered";
    };
    expect(await visit(AdminUsersPage, { q: ZED_EMAIL, sort: "lastSeen" })).toBe(
      `/admin/users?q=${zed.id}&sort=lastSeen&view=user:${zed.id}`,
    );
    expect(await visit(AdminWorkspacesPage, { q: ZED_EMAIL, plan: "free" })).toBe(
      `/admin/workspaces?q=${zed.id}&plan=free&view=user:${zed.id}`,
    );
    expect(await visit(AdminPlansPage, { q: "nobody@example.com" })).toBe("/admin/plans?nomatch=1&tab=give");
    expect(await visit(AdminPlansPage, { q: "@privatemail.test" })).toBe(`/admin/plans?q=${zed.id}&tab=give&view=user:${zed.id}`);
    expect(await visit(AdminUsersPage, { q: `<${ZED_EMAIL}>` })).toBe(`/admin/users?q=${zed.id}&view=user:${zed.id}`);
    // The old Accounts tab is Plans → Give a plan now, with a search or without.
    expect(await visit(LegacyAdminPage, { q: ZED_EMAIL })).toBe(`/admin/plans?q=${zed.id}&tab=give`);
    expect(await visit(LegacyAdminPage, { q: "zebulon.quixotic@privatemail" })).toBe(`/admin/plans?q=${zed.id}&tab=give`);
    expect(await visit(LegacyAdminPage, { q: zed.id })).toBe(`/admin/plans?q=${zed.id}&tab=give`);
    expect(await visit(LegacyAdminPage, { tab: "accounts", q: "zebulon" })).toBe("/admin/plans?q=zebulon&tab=give");
    expect(await visit(LegacyAdminPage, { tab: "accounts" })).toBe("/admin/plans?tab=give");
    expect(await visit(LegacyAdminPage, { tab: "codes", q: zed.id })).toBe("/admin/codes");
    // The old tabs map by own keys only — never `Object.prototype`'s.
    expect(await visit(LegacyAdminPage, { tab: "activity" })).toBe("/admin/activity");
    for (const tab of ["constructor", "__proto__", "toString"]) {
      expect(await visit(LegacyAdminPage, { tab }), tab).toBe("/admin");
    }
    expect(await visit(LegacyAdminPage, { tab: "constructor", q: zed.id })).toBe(`/admin/plans?q=${zed.id}&tab=give`);
    // An id, part of an email or a name, or no match, renders in place.
    expect(await visit(AdminUsersPage, { q: zed.id })).toBe("rendered");
    expect(await visit(AdminUsersPage, { q: "zebulon" })).toBe("rendered");
    expect(await visit(AdminUsersPage, { nomatch: "1" })).toBe("rendered");
    setSession(null);
  });
});

describe("console pages", () => {
  const visit = async (run: () => Promise<unknown>) => {
    try {
      return await run();
    } catch (err) {
      return (err as { digest?: string }).digest ?? String(err);
    }
  };

  it("a workspace id the panel can't find says so — never an error from the grants read", async () => {
    const zed = await seedZed();
    signInAs("boss");
    const open = (id: string) => visit(() => WorkspaceDetail({ admin: BOSS, id }));
    // Uuid-shaped but not RFC 9562 (zod's `uuid()` refuses its variant), unknown, nil, and not an id at all.
    for (const id of ["11111111-1111-1111-1111-111111111111", "0195f3a2-0000-7000-8000-00000000abcd", "00000000-0000-0000-0000-000000000000", "not-an-id"]) {
      expect(findElement(await open(id), DetailNotFound), id).not.toBeNull();
    }
    const found = await open(zed.W.toUpperCase());
    expect(typeof found).toBe("object");
    expect(findElement(found, DetailNotFound)).toBeNull();
    expect(await codeOf(admin.listWorkspaceGrants(BOSS, "00000000-0000-0000-0000-00000000000g"))).toBe("not_found");
    expect(await admin.listWorkspaceGrants(BOSS, "11111111-1111-1111-1111-111111111111")).toEqual([]);
    setSession(null);
  });

  it("the old detail URLs open the list with the item in the side panel — 404 for a non-id or a non-admin", async () => {
    const zed = await seedZed();
    const [fb] = await db().select({ id: feedback.id }).from(feedback).where(eq(feedback.userId, zed.id));
    const go = (run: () => Promise<unknown>) =>
      visit(async () => {
        await run();
        return "rendered";
      }).then((r) => (typeof r === "string" && r.startsWith("NEXT_REDIRECT;") ? r.split(";")[2] : r));
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    signInAs("boss");
    expect(await go(() => AdminUserRedirect(params(zed.id.toUpperCase())))).toBe(`/admin/users?view=user:${zed.id}`);
    expect(await go(() => AdminWorkspacePage(params(zed.W)))).toBe(`/admin/workspaces?view=workspace:${zed.W}`);
    expect(await go(() => AdminContactRedirect(params(zed.id)))).toBe(`/admin/contact?view=contact:${zed.id}`);
    expect(await go(() => AdminAppealRedirect(params(zed.id)))).toBe(`/admin/appeals?view=appeal:${zed.id}`);
    expect(await go(() => AdminFeedbackPage({ searchParams: Promise.resolve({ id: fb!.id }) }))).toBe(
      `/admin/feedback?view=feedback:${fb!.id}`,
    );
    // A malformed feedback id lands on the inbox, not in the URL.
    expect(await go(() => AdminFeedbackPage({ searchParams: Promise.resolve({ id: "nope" }) }))).toBe("/admin/feedback");
    for (const page of [AdminUserRedirect, AdminWorkspacePage, AdminContactRedirect, AdminAppealRedirect]) {
      expect(await go(() => page(params("not-an-id")))).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    }
    signInAs("eve");
    expect(await go(() => AdminUserRedirect(params(zed.id)))).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(await go(() => AdminFeedbackPage({ searchParams: Promise.resolve({ id: fb!.id }) }))).toBe(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
    setSession(null);
  });

  it("every list page renders the side panel for its ?view=, and none without one", async () => {
    const zed = await seedZed();
    signInAs("boss");
    const panelOf = async (tree: unknown) => {
      const el = findElement(tree, AdminDetailPanel);
      return el ? (el.props as { view: unknown }).view : "no panel";
    };
    const view = `user:${zed.id}`;
    const sp = (extra: Record<string, string> = {}) => ({ searchParams: Promise.resolve({ view, ...extra }) });
    expect(await panelOf(await AdminUsersPage(sp()))).toBe(view);
    expect(await panelOf(await AdminWorkspacesPage(sp()))).toBe(view);
    expect(await panelOf(await AdminPlansPage(sp({ tab: "given" })))).toBe(view);
    expect(await panelOf(await AdminFeedbackPage(sp({ user: zed.id })))).toBe(view);
    // The panel itself: nothing for no view or a bad one, the account for a good one.
    expect(AdminDetailPanel({ admin: BOSS, view: undefined })).toBeNull();
    expect(AdminDetailPanel({ admin: BOSS, view: `user:${zed.id}@x` })).toBeNull();
    expect(AdminDetailPanel({ admin: BOSS, view })).not.toBeNull();
    const body = await UserDetail({ admin: BOSS, id: zed.id });
    expect(findElement(body, DetailNotFound)).toBeNull();
    setSession(null);
  });

  it("a person's Feedback tile shows everything they sent, not only what's new", async () => {
    const zed = await seedZed();
    await db().update(feedback).set({ status: "resolved" }).where(eq(feedback.userId, zed.id));
    signInAs("boss");
    const listed = async (sp: Record<string, string>) => {
      const page = await AdminFeedbackPage({ searchParams: Promise.resolve(sp) });
      const list = findElement(page, FeedbackList);
      return list ? (list.props as { rows: { userId: string | null }[] }).rows.map((r) => r.userId) : [];
    };
    expect(await listed({ user: zed.id })).toEqual([zed.id]);
    // The inbox still opens on New, and a status picked by hand still holds.
    expect(await listed({})).toEqual([]);
    expect(await listed({ user: zed.id, status: "new" })).toEqual([]);
    setSession(null);
  });
});

/** The first element of `type` in a server component's returned tree (not rendered — just walked). */
function findElement(node: unknown, type: unknown): { props: unknown } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const el = node as { type?: unknown; props: { children?: unknown } };
  if (el.type === type) return el;
  return findElement(el.props.children, type);
}

describe("overview", () => {
  it("adds up the whole app — live rows only, the month's AI, every stored byte", async () => {
    await seedZed();
    await addUser("ban", { bannedAt: new Date() });
    const o = await getOverview(BOSS);
    expect(o.users).toMatchObject({ total: 3, new24h: 3, new7d: 3, new30d: 3, active7d: 1, active30d: 1, banned: 1, onboarded: 1 });
    expect(o.usage).toEqual({
      transactions: 1,
      transactions7d: 1,
      aiActionsThisMonth: 7,
      storageBytes: 1950,
      files: 1,
      splitGroups: 1,
      invoices: 1,
    });
    expect(o.feedback).toEqual({ new: 1, total: 1 });
    expect(o.signupsByDay).toHaveLength(30);
    const today = new Date().toISOString().slice(0, 10);
    expect(o.signupsByDay.at(-1)).toEqual({ day: today, signups: 3, activated: 1 });
    expect(o.signupsByDay.slice(0, -1).every((d) => d.signups === 0 && d.activated === 0)).toBe(true);
  });
});

describe("overview — subscribed", () => {
  it("counts only subscriptions that give the plan — not one still pending or paused", async () => {
    const zed = await seedZed();
    await db()
      .insert(workspaceSubscriptions)
      .values({
        workspaceId: zed.W,
        customerId: "cus_zed",
        subscriptionId: "sub_zed",
        productId: "prod_plus_yearly",
        plan: "plus",
        period: "yearly",
        currency: "INR",
        status: "pending",
        buyerUserId: zed.id,
      });
    const subscribed = async (status: string) => {
      await db().update(workspaceSubscriptions).set({ status }).where(eq(workspaceSubscriptions.workspaceId, zed.W));
      return (await getOverview(BOSS)).workspaces.subscribed;
    };
    expect(await subscribed("pending")).toBe(0);
    expect(await subscribed("paused")).toBe(0);
    expect(await subscribed("active")).toBe(1);
    expect(await subscribed("past_due")).toBe(1);
    expect(await subscribed("on_hold")).toBe(1);
    expect(await subscribed("cancelled")).toBe(0);
  });
});

describe("privacy", () => {
  it("reads show a person's email and name — never a workspace or profile name, anything typed, or an amount", async () => {
    const zed = await seedZed();
    const [ws] = await db().select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, zed.W));
    expect(ws!.name).toContain("Zebulon");

    const results = await Promise.all([
      getOverview(BOSS),
      listUsers(BOSS, {}),
      listUsers(BOSS, { q: ZED_EMAIL }),
      listUsers(BOSS, { sort: "transactions" }),
      getUserDetail(BOSS, zed.id),
      listWorkspaces(BOSS, {}),
      listWorkspaces(BOSS, { q: ZED_EMAIL, sort: "storage" }),
      getWorkspaceDetail(BOSS, zed.W),
    ]);
    const forbidden = [
      ws!.name,
      ZED_NOTE,
      ZED_TITLE,
      String(ZED_AMOUNT),
      ZED_FILE,
      ZED_PROFILE,
      ZED_SPLIT,
      ZED_CODE,
      ZED_FEEDBACK,
      // The free-text "how did you hear" answer and the audit row's note.
      "cousin",
      "is a friend",
      "Personal",
      "Main",
    ];
    for (const [i, result] of results.entries()) {
      expect(result, `result ${i}`).not.toBeNull();
      const text = JSON.stringify(result);
      for (const word of forbidden) expect(text, `result ${i} leaks ${word}`).not.toContain(word);
    }
    // Who he is is the point now: every read about him carries his real email and name.
    for (const i of [1, 2, 4, 5, 7]) {
      const text = JSON.stringify(results[i]);
      expect(text, `result ${i}`).toContain(ZED_EMAIL);
      expect(text, `result ${i}`).toContain(ZED_NAME);
    }
    // The acting admin's email on the audit trail.
    expect(JSON.stringify(results[4])).toContain(BOSS.email);

    // The side panels, rendered as the admin sees them: the same rule, and every link stays in the panel.
    const [fb] = await db().select({ id: feedback.id }).from(feedback).where(eq(feedback.userId, zed.id));
    for (const [name, body] of [
      ["account", await UserDetail({ admin: BOSS, id: zed.id })],
      ["workspace", await WorkspaceDetail({ admin: BOSS, id: zed.W })],
      ["feedback", await FeedbackDetail({ admin: BOSS, id: fb!.id })],
    ] as const) {
      const html = renderToStaticMarkup(body as React.ReactElement);
      expect(html, name).toContain(ZED_EMAIL);
      expect(html, name).toContain("view=");
      expect(html, name).not.toMatch(/href="\/admin\/(users|workspaces|contact|appeals)\//);
      // The feedback panel shows what they sent, as typed; nothing else does.
      for (const word of forbidden.filter((w) => name !== "feedback" || w !== ZED_FEEDBACK)) {
        expect(html, `the ${name} panel leaks ${word}`).not.toContain(word);
      }
    }
  });
});
