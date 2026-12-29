import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  mcpActivity,
  mcpConnections,
  mcpDailyUsage,
  mcpSessions,
  mcpUploadTickets,
  users,
} from "@/db/schema";
import { accountSuspended } from "@/lib/errors";
import { MCP_ACTIVITY_RETENTION_DAYS } from "@/lib/plans";
import { secretHash } from "@/lib/mcp/tokens";
import type { SessionUser } from "@/lib/auth";
import type { McpConnectionInfo, ToolKind } from "@/lib/mcp/tool-kit";

/**
 * The database side of the MCP endpoint (`lib/mcp/server.ts`): finding the
 * connection behind a secret, the daily allowance, the activity log, MCP
 * sessions and upload links — and the daily sweep that keeps them small.
 * Settings' side (making, listing, revoking connections) is
 * `services/mcp-connections.ts`.
 */

export type ResolvedConnection = { connection: McpConnectionInfo; user: SessionUser; lastUsedAt: Date | null };

/**
 * The live connection behind a secret, and its owner — or null when there is
 * none: unknown, revoked, or issued before the owner's sessions were last
 * ended (a password change ends both). A suspended owner throws 403
 * `account_suspended`, like every other way in.
 */
export async function findConnectionBySecret(secret: string): Promise<ResolvedConnection | null> {
  const hash = await secretHash(secret);
  const [row] = await getDb()
    .select({
      id: mcpConnections.id,
      name: mcpConnections.name,
      access: mcpConnections.access,
      workspaceId: mcpConnections.workspaceId,
      defaultWorkspaceId: mcpConnections.defaultWorkspaceId,
      secretIssuedAt: mcpConnections.secretIssuedAt,
      lastUsedAt: mcpConnections.lastUsedAt,
      userId: users.id,
      email: users.email,
      userName: users.name,
      bannedAt: users.bannedAt,
      sessionsValidFrom: users.sessionsValidFrom,
    })
    .from(mcpConnections)
    .innerJoin(users, eq(users.id, mcpConnections.userId))
    .where(and(eq(mcpConnections.tokenHash, hash), isNull(mcpConnections.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (row.bannedAt) throw accountSuspended();
  if (row.sessionsValidFrom && row.secretIssuedAt.getTime() < row.sessionsValidFrom.getTime()) return null;
  return {
    connection: {
      id: row.id,
      name: row.name,
      access: row.access,
      workspaceId: row.workspaceId,
      defaultWorkspaceId: row.defaultWorkspaceId,
    },
    user: { id: row.userId, email: row.email, name: row.userName },
    lastUsedAt: row.lastUsedAt,
  };
}

/** How often `last_used_at` is written at most — it's for "last used 3 minutes ago", not an audit. */
const LAST_USED_EVERY_MS = 5 * 60 * 1000;

/** Note the connection as used (and by which app), at most every few minutes; the throttle is in the WHERE. */
export async function stampConnectionUsed(connectionId: string, client: string | null): Promise<void> {
  const cutoff = new Date(Date.now() - LAST_USED_EVERY_MS);
  await getDb()
    .update(mcpConnections)
    .set({ lastUsedAt: sql`now()`, ...(client ? { lastClient: client } : {}) })
    .where(
      and(
        eq(mcpConnections.id, connectionId),
        client
          ? undefined
          : or(isNull(mcpConnections.lastUsedAt), lt(mcpConnections.lastUsedAt, cutoff)),
      ),
    );
}

/** Today in UTC, as the `date` the allowance is counted by. */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Take one call from today's allowance. Returns the count after this call, or
 * null when the allowance is already spent — the upsert only increments below
 * the cap, so a refused call isn't counted and two racing calls can't both
 * take the last one.
 */
export async function reserveDailyCall(userId: string, cap: number, now: Date = new Date()): Promise<number | null> {
  const day = utcDay(now);
  const rows = await getDb()
    .insert(mcpDailyUsage)
    .values({ userId, day, calls: 1 })
    .onConflictDoUpdate({
      target: [mcpDailyUsage.userId, mcpDailyUsage.day],
      set: { calls: sql`${mcpDailyUsage.calls} + 1` },
      setWhere: sql`${mcpDailyUsage.calls} < ${cap}`,
    })
    .returning({ calls: mcpDailyUsage.calls });
  return rows[0]?.calls ?? null;
}

/** Calls made today (UTC). */
export async function dailyCallsUsed(userId: string, now: Date = new Date()): Promise<number> {
  const [row] = await getDb()
    .select({ calls: mcpDailyUsage.calls })
    .from(mcpDailyUsage)
    .where(and(eq(mcpDailyUsage.userId, userId), eq(mcpDailyUsage.day, utcDay(now))))
    .limit(1);
  return row?.calls ?? 0;
}

/** The most ids one activity row keeps. */
const TARGETS_MAX = 10;

export type ActivityEntry = {
  userId: string;
  connectionId: string;
  workspaceId: string | null;
  tool: string;
  access: ToolKind;
  ok: boolean;
  errorCode: string | null;
  targets: string[];
  durationMs: number;
};

/** Record one tool call. Names and ids only — see the `mcp_activity` table. */
export async function recordActivity(entry: ActivityEntry): Promise<void> {
  const targets = [...new Set(entry.targets)].slice(0, TARGETS_MAX).map((t) => t.slice(0, 80));
  await getDb()
    .insert(mcpActivity)
    .values({
      userId: entry.userId,
      connectionId: entry.connectionId,
      workspaceId: entry.workspaceId,
      tool: entry.tool.slice(0, 64),
      access: entry.access,
      ok: entry.ok,
      errorCode: entry.errorCode?.slice(0, 40) ?? null,
      targets: targets.length ? targets : null,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
    });
}

/** The workspace an MCP session picked, if any. */
export async function sessionWorkspace(connectionId: string, sessionId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ workspaceId: mcpSessions.workspaceId })
    .from(mcpSessions)
    .where(and(eq(mcpSessions.id, sessionId), eq(mcpSessions.connectionId, connectionId)))
    .limit(1);
  return row?.workspaceId ?? null;
}

/**
 * Remember a session's workspace. A session id belongs to the connection that
 * first used it; one from another connection is never overwritten.
 */
export async function setSessionWorkspace(connectionId: string, sessionId: string, workspaceId: string): Promise<void> {
  await getDb()
    .insert(mcpSessions)
    .values({ id: sessionId, connectionId, workspaceId })
    .onConflictDoUpdate({
      target: mcpSessions.id,
      set: { workspaceId, updatedAt: sql`now()` },
      setWhere: eq(mcpSessions.connectionId, connectionId),
    });
}

export async function setConnectionDefaultWorkspace(connectionId: string, workspaceId: string): Promise<void> {
  await getDb().update(mcpConnections).set({ defaultWorkspaceId: workspaceId }).where(eq(mcpConnections.id, connectionId));
}

/** A client ending its session (HTTP DELETE). */
export async function endSession(connectionId: string, sessionId: string): Promise<void> {
  await getDb()
    .delete(mcpSessions)
    .where(and(eq(mcpSessions.id, sessionId), eq(mcpSessions.connectionId, connectionId)));
}

export type UploadTicketInput = {
  connectionId: string;
  userId: string;
  workspaceId: string;
  target: "vault" | "attachment";
  profileId: string | null;
  folderId: string | null;
  transactionId: string | null;
  fileName: string;
  contentType: string | null;
  description: string | null;
};

/** How long an upload link works. */
export const UPLOAD_TICKET_TTL_MS = 15 * 60 * 1000;

export async function createUploadTicket(tokenHash: string, input: UploadTicketInput): Promise<Date> {
  const expiresAt = new Date(Date.now() + UPLOAD_TICKET_TTL_MS);
  await getDb().insert(mcpUploadTickets).values({ ...input, tokenHash, expiresAt });
  return expiresAt;
}

export type UploadTicket = typeof mcpUploadTickets.$inferSelect;

/**
 * Claim an upload link for use: unexpired, unused, its connection still live.
 * Claimed in one UPDATE, so two uploads racing on one link can't both pass.
 */
export async function claimUploadTicket(secret: string): Promise<UploadTicket | null> {
  const hash = await secretHash(secret);
  const db = getDb();
  const [ticket] = await db
    .update(mcpUploadTickets)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(mcpUploadTickets.tokenHash, hash),
        isNull(mcpUploadTickets.usedAt),
        sql`${mcpUploadTickets.expiresAt} > now()`,
      ),
    )
    .returning();
  if (!ticket) return null;
  // Checked after the claim (a dead connection's link stays spent): whatever
  // changed between making the link and using it must stop the upload, as it
  // stops the connection itself — a revoke, a regenerated URL, a password
  // change, a switch to read-only, or a pin to another workspace.
  const [live] = await db
    .select({
      access: mcpConnections.access,
      workspaceId: mcpConnections.workspaceId,
      secretIssuedAt: mcpConnections.secretIssuedAt,
      sessionsValidFrom: users.sessionsValidFrom,
    })
    .from(mcpConnections)
    .innerJoin(users, eq(users.id, mcpConnections.userId))
    .where(and(eq(mcpConnections.id, ticket.connectionId), isNull(mcpConnections.revokedAt)))
    .limit(1);
  if (!live) return null;
  if (live.access !== "write") return null;
  if (live.workspaceId !== null && live.workspaceId !== ticket.workspaceId) return null;
  if (ticket.createdAt.getTime() < live.secretIssuedAt.getTime()) return null;
  if (live.sessionsValidFrom && live.secretIssuedAt.getTime() < live.sessionsValidFrom.getTime()) return null;
  return ticket;
}

/** Give a claimed link back when the upload failed before storing anything, so the agent can retry. */
export async function releaseUploadTicket(id: string): Promise<void> {
  await getDb()
    .update(mcpUploadTickets)
    .set({ usedAt: null })
    .where(and(eq(mcpUploadTickets.id, id), sql`${mcpUploadTickets.expiresAt} > now()`));
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sessions nobody has used for this long are forgotten. */
const SESSION_IDLE_DAYS = 30;
/** Daily counters are kept a week (only today's is ever read). */
const DAILY_USAGE_KEEP_DAYS = 7;

/**
 * The daily sweep (run by the message-retention cron): activity past
 * `MCP_ACTIVITY_RETENTION_DAYS`, idle sessions, spent or expired upload links,
 * old daily counters, and connections revoked longer ago than the activity
 * retention — a revoked one logs nothing new, so by then its log is all past
 * keeping (the activity rows cascade with it).
 */
export async function purgeMcpRecords(now: Date = new Date()): Promise<{
  activity: number;
  sessions: number;
  uploadTickets: number;
  dailyUsage: number;
  connections: number;
}> {
  const db = getDb();
  const activityCutoff = new Date(now.getTime() - MCP_ACTIVITY_RETENTION_DAYS * DAY_MS);
  const sessionCutoff = new Date(now.getTime() - SESSION_IDLE_DAYS * DAY_MS);
  const ticketCutoff = new Date(now.getTime() - DAY_MS);
  const usageCutoff = utcDay(new Date(now.getTime() - DAILY_USAGE_KEEP_DAYS * DAY_MS));
  const [activity, sessions, uploadTickets, dailyUsage] = await Promise.all([
    db.delete(mcpActivity).where(lt(mcpActivity.createdAt, activityCutoff)),
    db.delete(mcpSessions).where(lt(mcpSessions.updatedAt, sessionCutoff)),
    db.delete(mcpUploadTickets).where(lt(mcpUploadTickets.expiresAt, ticketCutoff)),
    db.delete(mcpDailyUsage).where(lt(mcpDailyUsage.day, usageCutoff)),
  ]);
  // After the others, never beside them: its cascade reaches the same activity,
  // session and ticket rows, and two statements deleting one row from different
  // ends can deadlock.
  const connections = await db.delete(mcpConnections).where(lt(mcpConnections.revokedAt, activityCutoff));
  return {
    activity: activity.rowCount ?? 0,
    sessions: sessions.rowCount ?? 0,
    uploadTickets: uploadTickets.rowCount ?? 0,
    dailyUsage: dailyUsage.rowCount ?? 0,
    connections: connections.rowCount ?? 0,
  };
}

/** An upload link's owner, if their account is still usable (403 `account_suspended` if not). */
export async function uploadOwner(userId: string): Promise<SessionUser | null> {
  const [row] = await getDb()
    .select({ id: users.id, email: users.email, name: users.name, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  if (row.bannedAt) throw accountSuspended();
  return { id: row.id, email: row.email, name: row.name };
}
