import "server-only";
import { and, count, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { mcpActivity, mcpConnections, users, workspaces } from "@/db/schema";
import { parseOrThrow } from "@/lib/api-response";
import { getUserSettings } from "@/lib/auth";
import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError, notFound } from "@/lib/errors";
import {
  connectionUrl,
  newConnectionSecret,
  sealConnectionSecret,
  secretHash,
  unsealConnectionSecret,
} from "@/lib/mcp/tokens";
import { MCP_CONNECTIONS_MAX, MCP_DAILY_CALLS, type PersonalPlan } from "@/lib/plans";
import { listUserWorkspaces } from "@/lib/workspaces";
import { dailyCallsUsed } from "@/services/mcp-runtime";

/**
 * Settings → AI connections: making, listing, copying, regenerating and
 * revoking MCP connections, and reading their activity. A connection belongs
 * to the person who made it — nobody else, workspace admins and site admins
 * included, can see it or its activity. The endpoint's side is
 * `services/mcp-runtime.ts`.
 */

export const CONNECTION_NAME_MAX = 60;

const nameSchema = z.string().trim().min(1, "Give it a name").max(CONNECTION_NAME_MAX, `At most ${CONNECTION_NAME_MAX} characters`);

const createSchema = z.object({
  name: nameSchema,
  /** null = every workspace the owner can reach. */
  workspaceId: z.string().uuid().nullable(),
  access: z.enum(["read", "write"]),
});

const updateSchema = z
  .object({
    name: nameSchema.optional(),
    access: z.enum(["read", "write"]).optional(),
    workspaceId: z.string().uuid().nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.access !== undefined || v.workspaceId !== undefined, "Nothing to change");

export type ConnectionStatus = "active" | "revoked" | "signed_out";

export type ConnectionSummary = {
  id: string;
  name: string;
  access: "read" | "write";
  workspace: { id: string; name: string; icon: string | null } | null;
  status: ConnectionStatus;
  lastUsedAt: string | null;
  lastClient: string | null;
  createdAt: string;
  revokedAt: string | null;
  /** Tool calls in the last 30 days. */
  calls30d: number;
};

export type McpUsage = { callsToday: number; dailyLimit: number; plan: PersonalPlan; connectionsMax: number };

const DAY_MS = 24 * 60 * 60 * 1000;
/** Revoked connections stay listed (with their activity) this long. */
const REVOKED_SHOWN_DAYS = 30;

async function requireReachableWorkspace(userId: string, workspaceId: string): Promise<void> {
  const list = await listUserWorkspaces(userId);
  if (!list.some((w) => w.id === workspaceId)) throw notFound("Workspace not found");
}

/** The person's connections, live ones first; revoked ones for 30 days after. */
export async function listConnections(userId: string): Promise<ConnectionSummary[]> {
  const db = getDb();
  const since = new Date(Date.now() - REVOKED_SHOWN_DAYS * DAY_MS);
  const [rows, user] = await Promise.all([
    db
      .select({
        id: mcpConnections.id,
        name: mcpConnections.name,
        access: mcpConnections.access,
        workspaceId: mcpConnections.workspaceId,
        workspaceName: workspaces.name,
        workspaceIcon: workspaces.icon,
        secretIssuedAt: mcpConnections.secretIssuedAt,
        lastUsedAt: mcpConnections.lastUsedAt,
        lastClient: mcpConnections.lastClient,
        createdAt: mcpConnections.createdAt,
        revokedAt: mcpConnections.revokedAt,
      })
      .from(mcpConnections)
      .leftJoin(workspaces, eq(workspaces.id, mcpConnections.workspaceId))
      .where(eq(mcpConnections.userId, userId))
      .orderBy(desc(mcpConnections.createdAt)),
    db.select({ sessionsValidFrom: users.sessionsValidFrom }).from(users).where(eq(users.id, userId)).limit(1),
  ]);
  const visible = rows.filter((r) => !r.revokedAt || r.revokedAt.getTime() >= since.getTime());
  const counts = visible.length
    ? await db
        .select({ connectionId: mcpActivity.connectionId, calls: count() })
        .from(mcpActivity)
        .where(
          and(
            inArray(
              mcpActivity.connectionId,
              visible.map((r) => r.id),
            ),
            gte(mcpActivity.createdAt, new Date(Date.now() - 30 * DAY_MS)),
          ),
        )
        .groupBy(mcpActivity.connectionId)
    : [];
  const callsBy = new Map(counts.map((c) => [c.connectionId, Number(c.calls)]));
  const validFrom = user[0]?.sessionsValidFrom ?? null;
  const summaries = visible.map<ConnectionSummary>((r) => ({
    id: r.id,
    name: r.name,
    access: r.access,
    workspace: r.workspaceId ? { id: r.workspaceId, name: r.workspaceName ?? "Workspace", icon: r.workspaceIcon } : null,
    status: r.revokedAt
      ? "revoked"
      : validFrom && r.secretIssuedAt.getTime() < validFrom.getTime()
        ? "signed_out"
        : "active",
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    lastClient: r.lastClient,
    createdAt: r.createdAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
    calls30d: callsBy.get(r.id) ?? 0,
  }));
  const rank = (s: ConnectionStatus) => (s === "active" ? 0 : s === "signed_out" ? 1 : 2);
  return summaries.sort((a, b) => rank(a.status) - rank(b.status));
}

/** Today's tool calls against the person's allowance. */
export async function getMcpUsage(userId: string): Promise<McpUsage> {
  const [callsToday, plan] = await Promise.all([dailyCallsUsed(userId), getBestPlanForUser(userId)]);
  return { callsToday, dailyLimit: MCP_DAILY_CALLS[plan], plan, connectionsMax: MCP_CONNECTIONS_MAX };
}

/**
 * Make a connection and return its URL (also copyable later). Pinned to one
 * workspace, or reaching all of them with the person's current workspace as
 * the default. At most `MCP_CONNECTIONS_MAX` live ones per person.
 */
export async function createConnection(userId: string, input: unknown, origin: string): Promise<{ id: string; url: string }> {
  const data = parseOrThrow(createSchema, input);
  if (data.workspaceId) await requireReachableWorkspace(userId, data.workspaceId);
  const db = getDb();
  const [live] = await db
    .select({ n: count() })
    .from(mcpConnections)
    .where(and(eq(mcpConnections.userId, userId), isNull(mcpConnections.revokedAt)));
  if (Number(live?.n ?? 0) >= MCP_CONNECTIONS_MAX) {
    throw new ApiError(
      403,
      "connection_limit",
      `You can have up to ${MCP_CONNECTIONS_MAX} connections. Revoke one you no longer use to make another.`,
    );
  }
  const settings = await getUserSettings(userId);
  const secret = newConnectionSecret();
  const [hash, sealed] = await Promise.all([secretHash(secret), sealConnectionSecret(secret)]);
  const [row] = await db
    .insert(mcpConnections)
    .values({
      userId,
      name: data.name,
      tokenHash: hash,
      tokenSealed: sealed,
      workspaceId: data.workspaceId,
      defaultWorkspaceId: data.workspaceId ?? settings.lastWorkspaceId ?? null,
      access: data.access,
    })
    .returning({ id: mcpConnections.id });
  return { id: row!.id, url: connectionUrl(origin, secret) };
}

async function ownLive(userId: string, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw notFound("Connection not found");
  const [row] = await getDb()
    .select({ id: mcpConnections.id, tokenSealed: mcpConnections.tokenSealed, revokedAt: mcpConnections.revokedAt })
    .from(mcpConnections)
    .where(and(eq(mcpConnections.id, id), eq(mcpConnections.userId, userId)))
    .limit(1);
  if (!row) throw notFound("Connection not found");
  if (row.revokedAt) throw new ApiError(409, "conflict", "This connection was revoked. Make a new one.");
  return row;
}

/**
 * A live connection's URL, for its owner to copy again. A null `url` means it
 * can't be shown (the sealing key changed) — regenerating makes a new one.
 */
export async function revealConnectionUrl(userId: string, id: string, origin: string): Promise<{ url: string | null }> {
  const row = await ownLive(userId, id);
  const secret = await unsealConnectionSecret(row.tokenSealed);
  return { url: secret ? connectionUrl(origin, secret) : null };
}

/** A new secret for a connection: the old URL stops working at once. Also brings back a signed-out one. */
export async function regenerateConnection(userId: string, id: string, origin: string): Promise<{ url: string }> {
  await ownLive(userId, id);
  const secret = newConnectionSecret();
  const [hash, sealed] = await Promise.all([secretHash(secret), sealConnectionSecret(secret)]);
  await getDb()
    .update(mcpConnections)
    .set({ tokenHash: hash, tokenSealed: sealed, secretIssuedAt: sql`now()` })
    .where(and(eq(mcpConnections.id, id), eq(mcpConnections.userId, userId)));
  return { url: connectionUrl(origin, secret) };
}

export async function updateConnection(userId: string, id: string, input: unknown): Promise<void> {
  const data = parseOrThrow(updateSchema, input);
  await ownLive(userId, id);
  if (data.workspaceId) await requireReachableWorkspace(userId, data.workspaceId);
  await getDb()
    .update(mcpConnections)
    .set({
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.access !== undefined ? { access: data.access } : {}),
      ...(data.workspaceId !== undefined
        ? { workspaceId: data.workspaceId, ...(data.workspaceId ? { defaultWorkspaceId: data.workspaceId } : {}) }
        : {}),
    })
    .where(and(eq(mcpConnections.id, id), eq(mcpConnections.userId, userId)));
}

/**
 * Stop a connection for good. Its activity stays readable (for 30 days in the
 * list, a year in the log); the sealed copy of its URL is wiped at once — it can
 * never be shown again — and the row goes with the last of its log.
 */
export async function revokeConnection(userId: string, id: string): Promise<void> {
  await ownLive(userId, id);
  await getDb()
    .update(mcpConnections)
    .set({ revokedAt: new Date(), tokenSealed: "" })
    .where(and(eq(mcpConnections.id, id), eq(mcpConnections.userId, userId), isNull(mcpConnections.revokedAt)));
}

export type ActivityItem = {
  id: string;
  tool: string;
  access: "read" | "write";
  ok: boolean;
  errorCode: string | null;
  targets: string[];
  workspace: string | null;
  durationMs: number | null;
  at: string;
};

export const ACTIVITY_PAGE = 50;

/** A connection's tool calls, newest first, `ACTIVITY_PAGE` at a time (`before` = the last item's id). */
export async function listConnectionActivity(
  userId: string,
  connectionId: string,
  before?: string | null,
): Promise<{ items: ActivityItem[]; hasMore: boolean }> {
  if (!z.string().uuid().safeParse(connectionId).success) throw notFound("Connection not found");
  if (before && !z.string().uuid().safeParse(before).success) throw notFound("Connection not found");
  const db = getDb();
  const [own] = await db
    .select({ id: mcpConnections.id })
    .from(mcpConnections)
    .where(and(eq(mcpConnections.id, connectionId), eq(mcpConnections.userId, userId)))
    .limit(1);
  if (!own) throw notFound("Connection not found");
  const rows = await db
    .select({
      id: mcpActivity.id,
      tool: mcpActivity.tool,
      access: mcpActivity.access,
      ok: mcpActivity.ok,
      errorCode: mcpActivity.errorCode,
      targets: mcpActivity.targets,
      workspaceName: workspaces.name,
      durationMs: mcpActivity.durationMs,
      createdAt: mcpActivity.createdAt,
    })
    .from(mcpActivity)
    .leftJoin(workspaces, eq(workspaces.id, mcpActivity.workspaceId))
    .where(
      and(
        eq(mcpActivity.connectionId, connectionId),
        eq(mcpActivity.userId, userId),
        // uuidv7 ids are time-ordered, so the id is the cursor.
        before ? lt(mcpActivity.id, before) : undefined,
      ),
    )
    .orderBy(desc(mcpActivity.id))
    .limit(ACTIVITY_PAGE + 1);
  return {
    items: rows.slice(0, ACTIVITY_PAGE).map((r) => ({
      id: r.id,
      tool: r.tool,
      access: r.access,
      ok: r.ok,
      errorCode: r.errorCode,
      targets: r.targets ?? [],
      workspace: r.workspaceName,
      durationMs: r.durationMs,
      at: r.createdAt.toISOString(),
    })),
    hasMore: rows.length > ACTIVITY_PAGE,
  };
}
