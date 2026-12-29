import "server-only";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  adminAuditLog,
  planGrants,
  promoCodes,
  users,
  workspaceMembers,
  workspaceSubscriptions,
  workspaces,
  type PlanGrantSource,
} from "@/db/schema";
import { assertAdmin } from "@/lib/admin";
import { isUuid, likePattern, parseAdminQuery, publicAuditDetails } from "@/lib/admin-monitor-rules";
import { parseOrThrow } from "@/lib/api-response";
import { LIVE_STATUSES, grantIsActive } from "@/lib/billing-rules";
import { requireBillingConfig } from "@/lib/billing-config";
import { discountRequest, endOfDay, isOurDiscount, parseDiscount, type Discount } from "@/lib/discounts";
import * as dodo from "@/lib/dodo";
import { badRequest, conflict, isUniqueViolation, notFound } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { PersonalPlan } from "@/lib/plans";
import type { Period } from "@/lib/pricing";
import {
  generatePromoCode,
  grantEndsAt,
  normalizePromoCode,
  promoCodeHash,
  promoCodeHint,
  promoCodeState,
  sealPromoCode,
  unsealPromoCode,
  type PromoCodeState,
} from "@/lib/promo-codes";
import {
  adminCreateDiscountSchema,
  adminCreatePromoCodeSchema,
  adminGrantPlanSchema,
} from "@/lib/validation";
import { reserveBillingCall } from "@/services/billing";
import { findStudentRecord, recordStudent } from "@/services/students";
import { lockWorkspaceBilling, settleWorkspacePlan, type Tx } from "@/services/workspace-plan";

/**
 * The site admin's tools (`/admin` — Plans, Promo codes, Discount codes,
 * Activity, and a workspace's grants): find an account and its workspaces,
 * give a workspace a plan or take it back, make and retire promo codes, and
 * make and retire discount codes at the payment provider. Every function
 * takes the signed-in user and checks they're a site admin itself
 * (`assertAdmin`), so no caller can skip it; every change is written to
 * `admin_audit_log` in the same transaction as the change.
 *
 * Plans given here never touch the provider — a grant is a `plan_grants` row,
 * and the workspace's plan is re-settled from its subscription and grants
 * (`settleWorkspacePlan`) under the same lock the billing webhook takes.
 *
 * Reads follow the admin's privacy contract (`services/admin-monitor.ts`):
 * people by id, email and name; workspaces by id, never their name; no
 * amounts. A search is an id, a whole email, or part of an email or a name.
 */

type Admin = { id: string; email: string | null };

const uuidSchema = z.string().uuid("That id isn't valid");
const discountIdSchema = z.string().regex(/^[A-Za-z0-9_]{3,64}$/, "That discount isn't valid");

export async function audit(
  tx: Tx | ReturnType<typeof getDb>,
  admin: Admin,
  action: string,
  target: { workspaceId?: string | null; targetUserId?: string | null },
  details: Record<string, unknown>,
): Promise<void> {
  await tx.insert(adminAuditLog).values({
    adminUserId: admin.id,
    action,
    workspaceId: target.workspaceId ?? null,
    targetUserId: target.targetUserId ?? null,
    details,
  });
  logger.info(`Site admin did ${action}`, { event: "admin.action", action, ...target });
}

// ── Accounts ───────────────────────────────────────────────────────────────

export type AdminGrant = {
  id: string;
  plan: PersonalPlan;
  source: PlanGrantSource;
  note: string | null;
  endsAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  active: boolean;
};

export type AdminWorkspace = {
  id: string;
  plan: PersonalPlan;
  role: "owner" | "admin" | "editor" | "viewer";
  ownerId: string;
  ownerEmail: string | null;
  ownerName: string | null;
  subscription: { plan: PersonalPlan; period: Period; status: string } | null;
  grants: AdminGrant[];
};

export type AdminAccount = {
  id: string;
  email: string | null;
  name: string | null;
  createdAt: string;
  workspaces: AdminWorkspace[];
};

/** Accounts shown per search (an id or a whole email finds one or two; part of one, the oldest 10). */
const SEARCH_LIMIT = 10;
/** Grants shown per workspace in a search (newest first). */
const GRANTS_SHOWN = 10;
/** Grants shown in a workspace's side panel (newest first). */
const WORKSPACE_GRANTS_SHOWN = 50;

/** A grant as the console shows it (also Plans → Given away, `listGivenPlans` in `services/admin-monitor.ts`). */
export function toAdminGrant(
  g: Pick<typeof planGrants.$inferSelect, "id" | "plan" | "source" | "note" | "endsAt" | "revokedAt" | "createdAt">,
  now: Date,
): AdminGrant {
  return {
    id: g.id,
    plan: g.plan,
    source: g.source,
    note: g.note,
    endsAt: g.endsAt?.toISOString() ?? null,
    revokedAt: g.revokedAt?.toISOString() ?? null,
    createdAt: g.createdAt.toISOString(),
    active: grantIsActive(g, now),
  };
}

/**
 * The accounts a Plans search finds — the one whose id (or one of whose owned
 * workspaces' id) is `query`, the one with exactly this email
 * (case-insensitive), or those with `query` anywhere in their email or name
 * (`parseAdminQuery`: at least 2 characters, `%`/`_` taken literally) — each
 * with every workspace they belong to: its plan, what it pays for, and its
 * grants.
 */
export async function searchAccounts(admin: Admin, query: string): Promise<AdminAccount[]> {
  assertAdmin(admin);
  const q = parseAdminQuery(query);
  if (q.kind === "all" || q.kind === "none") return [];
  const db = getDb();
  const found = await db
    .select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(
      q.kind === "id"
        ? or(
            eq(users.id, q.id),
            inArray(
              users.id,
              db.select({ id: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, q.id)),
            ),
          )
        : q.kind === "email"
          ? eq(sql`lower(${users.email})`, q.email)
          : or(ilike(users.email, likePattern(q.term)), ilike(users.name, likePattern(q.term))),
    )
    .orderBy(users.createdAt)
    .limit(SEARCH_LIMIT);
  if (found.length === 0) return [];
  const userIds = found.map((u) => u.id);

  const memberships = await db
    .select({
      userId: workspaceMembers.userId,
      role: workspaceMembers.role,
      id: workspaces.id,
      plan: workspaces.plan,
      ownerId: workspaces.ownerId,
      createdAt: workspaces.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(inArray(workspaceMembers.userId, userIds))
    .orderBy(workspaces.createdAt);
  const wsIds = [...new Set(memberships.map((m) => m.id))];
  const ownerIds = [...new Set(memberships.map((m) => m.ownerId))];

  const [subs, grants, owners] = wsIds.length
    ? await Promise.all([
        db
          .select({
            workspaceId: workspaceSubscriptions.workspaceId,
            plan: workspaceSubscriptions.plan,
            period: workspaceSubscriptions.period,
            status: workspaceSubscriptions.status,
          })
          .from(workspaceSubscriptions)
          .where(
            and(
              inArray(workspaceSubscriptions.workspaceId, wsIds),
              inArray(workspaceSubscriptions.status, [...LIVE_STATUSES]),
              isNull(workspaceSubscriptions.supersededAt),
            ),
          ),
        db
          .select()
          .from(planGrants)
          .where(inArray(planGrants.workspaceId, wsIds))
          .orderBy(desc(planGrants.createdAt)),
        db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(inArray(users.id, ownerIds)),
      ])
    : [[], [], []];

  const now = new Date();
  return found.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    createdAt: u.createdAt.toISOString(),
    workspaces: memberships
      .filter((m) => m.userId === u.id)
      .sort((a, b) => Number(b.ownerId === u.id) - Number(a.ownerId === u.id))
      .map((m) => {
        const sub = subs.find((s) => s.workspaceId === m.id);
        const owner = owners.find((o) => o.id === m.ownerId);
        return {
          id: m.id,
          plan: m.plan,
          role: m.ownerId === u.id ? "owner" : m.role,
          ownerId: m.ownerId,
          ownerEmail: owner?.email ?? null,
          ownerName: owner?.name ?? null,
          subscription: sub ? { plan: sub.plan, period: sub.period, status: sub.status } : null,
          grants: grants
            .filter((g) => g.workspaceId === m.id)
            .slice(0, GRANTS_SHOWN)
            .map((g) => toAdminGrant(g, now)),
        };
      }),
  }));
}

/**
 * One workspace's grants, newest first — for its page in `/admin/workspaces`.
 * An id is checked the way that page and `getWorkspaceDetail` check it
 * (`isUuid`), and one that isn't an id is a 404, as an unknown workspace is.
 */
export async function listWorkspaceGrants(admin: Admin, workspaceId: string): Promise<AdminGrant[]> {
  assertAdmin(admin);
  if (typeof workspaceId !== "string" || !isUuid(workspaceId)) throw notFound("Workspace not found");
  const id = workspaceId.toLowerCase();
  const rows = await getDb()
    .select()
    .from(planGrants)
    .where(eq(planGrants.workspaceId, id))
    .orderBy(desc(planGrants.createdAt))
    .limit(WORKSPACE_GRANTS_SHOWN);
  const now = new Date();
  return rows.map((g) => toAdminGrant(g, now));
}

// ── Grants ─────────────────────────────────────────────────────────────────

/**
 * Give a workspace a plan for `durationDays` (null = no end). It replaces the
 * admin grant already running there, if any (a redeemed code's grant stays).
 * A workspace that also pays keeps paying — the plan is whichever is higher,
 * and stopping the subscription is the buyer's (or the provider dashboard's).
 */
export async function grantPlan(
  admin: Admin,
  input: unknown,
): Promise<{ plan: PersonalPlan; endsAt: string | null }> {
  assertAdmin(admin);
  const { workspaceId, plan, durationDays, note } = parseOrThrow(adminGrantPlanSchema, input);
  const now = new Date();
  const endsAt = grantEndsAt(now, durationDays);
  return getDb().transaction(async (tx) => {
    await lockWorkspaceBilling(tx, workspaceId);
    const [ws] = await tx
      .select({ id: workspaces.id, ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!ws) throw notFound("Workspace not found");
    const replaced = await tx
      .update(planGrants)
      .set({ revokedAt: now, revokedByUserId: admin.id })
      .where(and(eq(planGrants.workspaceId, workspaceId), eq(planGrants.source, "admin"), isNull(planGrants.revokedAt)))
      .returning({ id: planGrants.id });
    const [row] = await tx
      .insert(planGrants)
      .values({ workspaceId, plan, source: "admin", grantedByUserId: admin.id, note, endsAt })
      .returning({ id: planGrants.id });
    const change = await settleWorkspacePlan(tx, workspaceId, now);
    await audit(tx, admin, "grant_plan", { workspaceId, targetUserId: ws.ownerId }, {
      grantId: row!.id,
      plan,
      durationDays,
      endsAt: endsAt?.toISOString() ?? null,
      replaced: replaced.map((r) => r.id),
      planChange: change,
    });
    const [after] = await tx.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, workspaceId));
    return { plan: after!.plan, endsAt: endsAt?.toISOString() ?? null };
  });
}

/** End a grant now (admin or code). The workspace drops to what else it has — nothing in it is deleted. */
export async function revokeGrant(admin: Admin, grantId: string): Promise<{ plan: PersonalPlan }> {
  assertAdmin(admin);
  const id = parseOrThrow(uuidSchema, grantId);
  const db = getDb();
  const [grant] = await db
    .select({ workspaceId: planGrants.workspaceId })
    .from(planGrants)
    .where(eq(planGrants.id, id))
    .limit(1);
  if (!grant) throw notFound("Grant not found");
  return db.transaction(async (tx) => {
    await lockWorkspaceBilling(tx, grant.workspaceId);
    const now = new Date();
    const [revoked] = await tx
      .update(planGrants)
      .set({ revokedAt: now, revokedByUserId: admin.id })
      .where(and(eq(planGrants.id, id), isNull(planGrants.revokedAt)))
      .returning({ plan: planGrants.plan, source: planGrants.source });
    const change = await settleWorkspacePlan(tx, grant.workspaceId, now);
    if (revoked) {
      await audit(tx, admin, "revoke_grant", { workspaceId: grant.workspaceId }, {
        grantId: id,
        plan: revoked.plan,
        source: revoked.source,
        planChange: change,
      });
    }
    const [after] = await tx.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, grant.workspaceId));
    return { plan: after?.plan ?? "free" };
  });
}

// ── Promo codes ────────────────────────────────────────────────────────────

export type AdminPromoCode = {
  id: string;
  /** The full code, for site admins to copy; null for codes made before 0.56.0 (hash only). */
  code: string | null;
  hint: string;
  plan: PersonalPlan;
  durationDays: number | null;
  maxRedemptions: number;
  redemptions: number;
  expiresAt: string | null;
  note: string | null;
  state: PromoCodeState;
  createdAt: string;
};

/** Codes shown on the admin page (newest first). */
const CODES_SHOWN = 200;

/**
 * Make a promo code. `code` is the admin's own (4–32 letters or digits;
 * spaces and hyphens ignored) or, left empty, a random 16-character one.
 * It's looked up by its keyed hash, and also kept sealed (encrypted with the
 * same server secret) so the admin list can show it again.
 */
export async function createPromoCode(admin: Admin, input: unknown): Promise<{ id: string; code: string }> {
  assertAdmin(admin);
  const form = parseOrThrow(adminCreatePromoCodeSchema, input);
  const display = form.code ? form.code.toUpperCase() : generatePromoCode();
  const normalized = normalizePromoCode(display);
  if (!normalized) throw badRequest("Codes are 4–32 letters or digits (spaces and hyphens are ignored).");
  const [hash, sealed] = await Promise.all([promoCodeHash(normalized), sealPromoCode(display)]);
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(promoCodes)
        .values({
          codeHash: hash,
          codeHint: promoCodeHint(normalized),
          codeSealed: sealed,
          plan: form.plan,
          durationDays: form.durationDays,
          maxRedemptions: form.maxRedemptions,
          expiresAt: form.lastDay ? endOfDay(form.lastDay) : null,
          note: form.note,
          createdByUserId: admin.id,
        })
        .returning({ id: promoCodes.id });
      await audit(tx, admin, "create_promo_code", {}, {
        promoCodeId: row!.id,
        hint: promoCodeHint(normalized),
        plan: form.plan,
        durationDays: form.durationDays,
        maxRedemptions: form.maxRedemptions,
        lastDay: form.lastDay,
      });
      return { id: row!.id, code: display };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict("That code already exists — pick another.");
    throw err;
  }
}

export async function listPromoCodes(admin: Admin): Promise<AdminPromoCode[]> {
  assertAdmin(admin);
  const rows = await getDb().select().from(promoCodes).orderBy(desc(promoCodes.createdAt)).limit(CODES_SHOWN);
  const now = new Date();
  const codes = await Promise.all(rows.map((r) => unsealPromoCode(r.codeSealed)));
  return rows.map((r, i) => ({
    id: r.id,
    code: codes[i] ?? null,
    hint: r.codeHint,
    plan: r.plan,
    durationDays: r.durationDays,
    maxRedemptions: r.maxRedemptions,
    redemptions: r.redemptions,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    note: r.note,
    state: promoCodeState(r, now),
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Stop a code being redeemed. Plans it already gave run on (revoke those one by one if they shouldn't). */
export async function disablePromoCode(admin: Admin, promoCodeId: string): Promise<void> {
  assertAdmin(admin);
  const id = parseOrThrow(uuidSchema, promoCodeId);
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .update(promoCodes)
      .set({ disabledAt: new Date() })
      .where(and(eq(promoCodes.id, id), isNull(promoCodes.disabledAt)))
      .returning({ hint: promoCodes.codeHint });
    if (!row) {
      const [exists] = await tx.select({ id: promoCodes.id }).from(promoCodes).where(eq(promoCodes.id, id)).limit(1);
      if (!exists) throw notFound("Code not found");
      return;
    }
    await audit(tx, admin, "disable_promo_code", {}, { promoCodeId: id, hint: row.hint });
  });
}

// ── Provider discounts (card required) ─────────────────────────────────────

/** Pages of the provider's list read at most (100 each) — the account is shared, so we filter. */
const DISCOUNT_PAGES_MAX = 5;

/** Our discount codes at the provider, newest first. 503 `billing_unavailable` when billing isn't set up. */
export async function listDiscounts(admin: Admin): Promise<Discount[]> {
  assertAdmin(admin);
  const config = requireBillingConfig();
  const out: Discount[] = [];
  for (let page = 0; page < DISCOUNT_PAGES_MAX; page++) {
    const items = await dodo.listDiscounts(config, page);
    for (const raw of items) {
      if (!isOurDiscount(raw, config.products)) continue;
      const d = parseDiscount(raw, config.products);
      if (d) out.push(d);
    }
    if (items.length < 100) break;
  }
  return out.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Make a percentage discount code at the provider, restricted to the chosen plan products. */
export async function createDiscount(admin: Admin, input: unknown): Promise<Discount> {
  assertAdmin(admin);
  const form = parseOrThrow(adminCreateDiscountSchema, input);
  const student = form.student ?? null;
  if (student) {
    // One per person, ever: refused before anything is made at the provider.
    if (form.usageLimit !== 1) throw badRequest("A student's code is for one use — set uses allowed to 1.");
    const earlier = await findStudentRecord([student.email, student.accountEmail ?? ""]);
    if (earlier) {
      throw conflict(
        `${earlier.email} already got the student discount on ${earlier.createdAt.toISOString().slice(0, 10)} — it's once per person.`,
      );
    }
  }
  const config = requireBillingConfig();
  await reserveBillingCall(admin.id, "createDiscount");
  // A student's code moves with them between Plus and Pro (it covers both, for their period).
  const raw = await dodo.createDiscount(
    config,
    discountRequest({ ...form, preserveOnPlanChange: Boolean(student) }, config.products, admin.id),
  );
  const d = parseDiscount(raw, config.products);
  await getDb().transaction(async (tx) => {
    const studentRecordId = student
      ? await recordStudent(tx, {
          email: student.email,
          accountEmail: student.accountEmail,
          proof: student.proof,
          percent: form.percent,
          discountId: d?.id ?? null,
          verifiedBy: admin.id,
        }).catch((err: unknown) => {
          // Two admins recording the same student at once: the unique index
          // keeps one. The second code exists at the provider — delete it there.
          if (isUniqueViolation(err)) throw conflict("This student was just recorded by someone else. Delete the code you made.");
          throw err;
        })
      : null;
    // The addresses stay out of the log; the record's id traces it.
    await audit(tx, admin, "create_discount", {}, {
      discountId: d?.id ?? null,
      percent: form.percent,
      cycles: form.cycles,
      plans: form.plans,
      periods: form.periods,
      usageLimit: form.usageLimit,
      lastDay: form.lastDay,
      ...(student ? { student: true, proof: student.proof, studentRecordId } : {}),
    });
  });
  if (!d) throw conflict("The payment provider made the code but sent back something unreadable — reload to see it.");
  return d;
}

/** Retire one of our discount codes at the provider (plans already using it keep it). Not ours → 404. */
export async function deleteDiscount(admin: Admin, discountId: string): Promise<void> {
  assertAdmin(admin);
  const id = parseOrThrow(discountIdSchema, discountId);
  const config = requireBillingConfig();
  const raw = await dodo.getDiscount(config, id);
  if (!isOurDiscount(raw, config.products)) throw notFound("Discount not found");
  await reserveBillingCall(admin.id, "deleteDiscount");
  await dodo.deleteDiscount(config, id);
  // The id is enough to trace it; the code itself never goes in the log.
  await audit(getDb(), admin, "delete_discount", {}, { discountId: id });
}

// ── Activity ───────────────────────────────────────────────────────────────

export type AdminActivity = {
  id: string;
  action: string;
  /** The acting admin's email. */
  adminEmail: string | null;
  workspaceId: string | null;
  targetUserId: string | null;
  /** Only the plain, non-personal values of `details` (plan, days, …) — `publicAuditDetails`. */
  details: Record<string, string | number | boolean | null>;
  createdAt: string;
};

const ACTIVITY_SHOWN = 100;

export async function listActivity(admin: Admin): Promise<AdminActivity[]> {
  assertAdmin(admin);
  const rows = await getDb()
    .select({
      id: adminAuditLog.id,
      action: adminAuditLog.action,
      adminEmail: users.email,
      workspaceId: adminAuditLog.workspaceId,
      targetUserId: adminAuditLog.targetUserId,
      details: adminAuditLog.details,
      createdAt: adminAuditLog.createdAt,
    })
    .from(adminAuditLog)
    .leftJoin(users, eq(users.id, adminAuditLog.adminUserId))
    .orderBy(desc(adminAuditLog.createdAt))
    .limit(ACTIVITY_SHOWN);
  return rows.map(({ adminEmail, details, createdAt, ...r }) => ({
    ...r,
    adminEmail,
    // The one shared filter (`lib/admin-monitor-rules.ts`): no personal keys, no
    // codes or hints, no amounts, no value with an "@", no long text.
    details: publicAuditDetails(details),
    createdAt: createdAt.toISOString(),
  }));
}
