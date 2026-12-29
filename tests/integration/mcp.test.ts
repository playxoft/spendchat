import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectionsPanel } from "@/components/app/connections/connections-panel";
import McpDocsPage from "@/app/(marketing)/docs/mcp/page";
import { and, eq } from "drizzle-orm";
import { mcpActivity, mcpConnections, mcpDailyUsage, profiles, spaceMembers, transactions, users } from "@/db/schema";
import { newUploadSecret, secretHash } from "@/lib/mcp/tokens";
import { settleDeferred } from "@/lib/defer";
import { handleMcpHttp } from "@/lib/mcp/server";
import { ALL_TOOLS } from "@/lib/mcp/tools";
import { MCP_CONNECTIONS_MAX, MCP_DAILY_CALLS } from "@/lib/plans";
import {
  createConnection,
  getMcpUsage,
  listConnectionActivity,
  listConnections,
  regenerateConnection,
  revealConnectionUrl,
  revokeConnection,
} from "@/services/mcp-connections";
import { claimUploadTicket, createUploadTicket, purgeMcpRecords, utcDay } from "@/services/mcp-runtime";
import { createWorkspace } from "@/services/workspaces";
import { bootstrapUser, setWorkspacePlan, workspaceIdOf } from "./helpers/seed";
import { signInAs, uid } from "./helpers/session";
import { getTestDb } from "./helpers/test-db";

const ORIGIN = "https://spendchat.test";

type Rpc = { status: number; headers: Headers; body: Record<string, unknown> | null };

async function post(secret: string, message: unknown, opts: { session?: string; bearer?: boolean } = {}): Promise<Rpc> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (opts.session) headers["mcp-session-id"] = opts.session;
  if (opts.bearer) headers.authorization = `Bearer ${secret}`;
  const url = opts.bearer ? `${ORIGIN}/mcp` : `${ORIGIN}/mcp/${secret}`;
  const res = await handleMcpHttp(new Request(url, { method: "POST", headers, body: JSON.stringify(message) }), opts.bearer ? null : secret);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

let nextId = 1;
async function call(secret: string, name: string, args: Record<string, unknown> = {}, opts: { session?: string } = {}) {
  const res = await post(secret, { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }, opts);
  const result = res.body?.result as { content: { type: string; text: string }[]; isError?: boolean } | undefined;
  const text = result?.content?.[0]?.text ?? "";
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { res, isError: result?.isError === true, text, data: data as Record<string, unknown> };
}

async function setup(alias: string, input: { workspaceId?: string | null; access?: "read" | "write" } = {}) {
  signInAs(alias);
  await bootstrapUser(alias);
  const userId = uid(alias);
  const workspaceId = await workspaceIdOf(alias);
  const made = await createConnection(
    userId,
    { name: "Claude", workspaceId: input.workspaceId === undefined ? null : input.workspaceId, access: input.access ?? "write" },
    ORIGIN,
  );
  const secret = made.url.slice(made.url.lastIndexOf("/") + 1);
  return { userId, workspaceId, secret, connectionId: made.id, url: made.url };
}

describe("MCP endpoint", () => {
  it("initializes, lists every tool and hands out a session id", async () => {
    const { secret, url } = await setup("mcpa");
    expect(url).toMatch(new RegExp(`^${ORIGIN}/mcp/scm_`));
    const init = await post(secret, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get("mcp-session-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(init.body).toMatchObject({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "spendchat" } } });

    const ack = await post(secret, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(ack.status).toBe(202);

    const list = await post(secret, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((list.body!.result as { tools: unknown[] }).tools).toHaveLength(ALL_TOOLS.length);
  });

  it("adds and reads transactions through the shared services, and logs each call", async () => {
    const { secret, userId, workspaceId, connectionId } = await setup("mcpb");
    const overview = await call(secret, "get_workspace_overview");
    expect(overview.isError).toBe(false);
    const cats = overview.data.categories as { id: string; name: string; type: string }[];
    const food = cats.find((c) => c.type === "expense")!;

    const added = await call(secret, "add_transactions", {
      items: [
        { type: "expense", amount: 12.5, occurredOn: "2026-12-20", title: "Lunch", categoryId: food.id },
        { type: "income", amount: 1000, occurredOn: "2026-12-01", title: "Salary" },
      ],
    });
    expect(added.isError).toBe(false);
    expect(added.data.created).toHaveLength(2);
    expect((added.data.created as { amount: string }[])[0]!.amount).toBe("12.50");

    const rows = await getTestDb().select().from(transactions).where(eq(transactions.userId, userId));
    expect(rows.map((r) => r.amountMinor).sort((a, b) => a - b)).toEqual([1250, 100000]);

    const listed = await call(secret, "list_transactions", { type: "expense" });
    expect(listed.data.total).toBe(1);

    const report = await call(secret, "get_spending_report", { groupBy: "category", type: "expense" });
    expect(report.data).toMatchObject({ expense: "12.50", income: "1000.00" });

    const txnId = (listed.data.transactions as { id: string }[])[0]!.id;
    const edited = await call(secret, "update_transaction", { transactionId: txnId, amount: 15 });
    expect((edited.data.transaction as { amount: string; title: string }).amount).toBe("15.00");
    expect((edited.data.transaction as { title: string }).title).toBe("Lunch");

    const trashed = await call(secret, "delete_transactions", { transactionIds: [txnId] });
    expect(trashed.data.movedToTrash).toEqual([txnId]);
    const restored = await call(secret, "restore_from_trash", { transactionIds: [txnId] });
    expect(restored.isError).toBe(false);

    await settleDeferred();
    const activity = await getTestDb().select().from(mcpActivity).where(eq(mcpActivity.connectionId, connectionId));
    expect(activity.length).toBe(7);
    expect(activity.every((a) => a.ok && a.workspaceId === workspaceId)).toBe(true);
    // Names and ids only — never an amount or a title.
    expect(JSON.stringify(activity)).not.toMatch(/Lunch|Salary|12\.5|1250/);
    const page = await listConnectionActivity(userId, connectionId);
    expect(page.items[0]!.tool).toBe("restore_from_trash");
  });

  it("works with the secret as a bearer token on /mcp", async () => {
    const { secret } = await setup("mcpc");
    const res = await call(secret, "list_workspaces", {});
    expect(res.isError).toBe(false);
    const bearer = await post(secret, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_workspaces", arguments: {} } }, { bearer: true });
    expect(bearer.status).toBe(200);
    expect(bearer.body).toHaveProperty("result");
  });

  it("keeps a read-only connection to reads", async () => {
    const { secret, userId } = await setup("mcpd", { access: "read" });
    const list = await post(secret, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (list.body!.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }).tools;
    expect(tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
    const write = await call(secret, "add_transactions", { items: [{ type: "expense", amount: 1, occurredOn: "2026-12-20" }] });
    expect(write.isError).toBe(true);
    expect(write.text).toContain("read-only");
    expect(await getTestDb().select().from(transactions).where(eq(transactions.userId, userId))).toHaveLength(0);
  });

  it("keeps a pinned connection inside its workspace, and lets an open one switch per session", async () => {
    signInAs("mcpe");
    await bootstrapUser("mcpe");
    const userId = uid("mcpe");
    const home = await workspaceIdOf("mcpe");
    await setWorkspacePlan(home, "plus");
    const biz = await createWorkspace(userId, { name: "Business" });

    const pinned = await createConnection(userId, { name: "Home only", workspaceId: home, access: "write" }, ORIGIN);
    const pinnedSecret = pinned.url.slice(pinned.url.lastIndexOf("/") + 1);
    const pinnedList = await call(pinnedSecret, "list_workspaces");
    expect((pinnedList.data.workspaces as unknown[]).length).toBe(1);
    const outside = await call(pinnedSecret, "list_transactions", { workspaceId: biz.id });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain("pinned");
    const tools = await post(pinnedSecret, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(JSON.stringify(tools.body)).not.toContain("split");

    const open = await createConnection(userId, { name: "Everything", workspaceId: null, access: "write" }, ORIGIN);
    const openSecret = open.url.slice(open.url.lastIndexOf("/") + 1);
    // Two chats on the same URL each keep their own pick.
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const switched = await call(openSecret, "use_workspace", { workspaceId: home }, { session: a });
    expect(switched.data.remembered).toBe("for this session");
    await call(openSecret, "use_workspace", { workspaceId: biz.id }, { session: b });
    const inA = await call(openSecret, "get_workspace_overview", {}, { session: a });
    const inB = await call(openSecret, "get_workspace_overview", {}, { session: b });
    expect((inA.data.workspace as { id: string }).id).toBe(home);
    expect((inB.data.workspace as { id: string }).id).toBe(biz.id);
    // A workspaceId on the call wins over the session's pick.
    const explicit = await call(openSecret, "get_workspace_overview", { workspaceId: biz.id }, { session: a });
    expect((explicit.data.workspace as { id: string }).id).toBe(biz.id);
  });

  it("stops working when revoked, regenerated, or the password changed", async () => {
    const { secret, userId, connectionId, url } = await setup("mcpf");
    expect((await revealConnectionUrl(userId, connectionId, ORIGIN)).url).toBe(url);

    const fresh = await regenerateConnection(userId, connectionId, ORIGIN);
    const freshSecret = fresh.url.slice(fresh.url.lastIndexOf("/") + 1);
    expect((await post(secret, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    expect((await post(freshSecret, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

    await getTestDb().update(users).set({ sessionsValidFrom: new Date(Date.now() + 1000) }).where(eq(users.id, userId));
    expect((await post(freshSecret, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    expect((await listConnections(userId))[0]!.status).toBe("signed_out");
    await getTestDb().update(users).set({ sessionsValidFrom: null }).where(eq(users.id, userId));

    await revokeConnection(userId, connectionId);
    expect((await post(freshSecret, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
    expect((await listConnections(userId))[0]!.status).toBe("revoked");
  });

  it("refuses a suspended owner", async () => {
    const { secret, userId } = await setup("mcpg");
    await getTestDb().update(users).set({ bannedAt: new Date() }).where(eq(users.id, userId));
    const res = await post(secret, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(403);
  });

  it("stops at the daily allowance without counting or logging the refused call", async () => {
    const { secret, userId, connectionId } = await setup("mcph");
    const cap = MCP_DAILY_CALLS.free;
    await getTestDb().insert(mcpDailyUsage).values({ userId, day: utcDay(), calls: cap });
    const res = await call(secret, "list_workspaces");
    expect(res.isError).toBe(true);
    expect(res.text).toContain("mcp_daily_limit");
    await settleDeferred();
    const [usage] = await getTestDb()
      .select()
      .from(mcpDailyUsage)
      .where(and(eq(mcpDailyUsage.userId, userId), eq(mcpDailyUsage.day, utcDay())));
    expect(usage!.calls).toBe(cap);
    expect(await getTestDb().select().from(mcpActivity).where(eq(mcpActivity.connectionId, connectionId))).toHaveLength(0);
  });

  it("lists files for every profile or one, and reads nothing it can't reach", async () => {
    const { secret } = await setup("mcpn");
    const all = await call(secret, "list_files");
    expect(all.isError).toBe(false);
    expect(all.data).toHaveProperty("folders");
    const overview = await call(secret, "get_workspace_overview");
    const profileId = (overview.data.spaces as { profiles: { id: string }[] }[])[0]!.profiles[0]!.id;
    const one = await call(secret, "list_files", { profileId, folderId: null });
    expect(one.isError).toBe(false);
    const missing = await call(secret, "get_file", { fileId: crypto.randomUUID() });
    expect(missing.isError).toBe(true);
  });

  it("never deletes a Free plan's file for good", async () => {
    const { secret } = await setup("mcpi");
    const res = await call(secret, "delete_files", { fileIds: [crypto.randomUUID()] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("permanent_delete_blocked");
  });

  it("answers bad secrets and bodies cleanly", async () => {
    const { secret } = await setup("mcpj");
    const bogus = await post("scm_" + "x".repeat(43), { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(bogus.status).toBe(404);
    const malformed = await handleMcpHttp(new Request(`${ORIGIN}/mcp/nope`, { method: "POST", body: "{}" }), "nope");
    expect(malformed.status).toBe(404);
    const notJson = await handleMcpHttp(new Request(`${ORIGIN}/mcp/${secret}`, { method: "POST", body: "{" }), secret);
    expect(notJson.status).toBe(400);
    const get = await handleMcpHttp(new Request(`${ORIGIN}/mcp/${secret}`), secret);
    expect(get.status).toBe(405);
    const bad = await call(secret, "add_transactions", { items: [] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("invalid_arguments");
  });

  it(`allows ${MCP_CONNECTIONS_MAX} live connections per person`, async () => {
    const { userId } = await setup("mcpk");
    for (let i = 1; i < MCP_CONNECTIONS_MAX; i++) {
      await createConnection(userId, { name: `c${i}`, workspaceId: null, access: "read" }, ORIGIN);
    }
    await expect(createConnection(userId, { name: "one more", workspaceId: null, access: "read" }, ORIGIN)).rejects.toMatchObject({
      code: "connection_limit",
    });
  });

  it("never shows one person's connection or activity to another", async () => {
    const { connectionId } = await setup("mcpl");
    signInAs("mcpm");
    await bootstrapUser("mcpm");
    await expect(revealConnectionUrl(uid("mcpm"), connectionId, ORIGIN)).rejects.toMatchObject({ code: "not_found" });
    await expect(listConnectionActivity(uid("mcpm"), connectionId)).rejects.toMatchObject({ code: "not_found" });
    expect(await listConnections(uid("mcpm"))).toEqual([]);
  });

  it("renders the Settings panel and the public guide", async () => {
    const { userId } = await setup("mcpo");
    await createConnection(userId, { name: "Read only one", workspaceId: null, access: "read" }, ORIGIN);
    const connections = await listConnections(userId);
    const usage = await getMcpUsage(userId);
    const html = renderToStaticMarkup(
      createElement(ConnectionsPanel, { connections, usage, workspaces: [{ id: "w", name: "Home", icon: null }] }),
    );
    expect(html).toContain("AI connections");
    expect(html).toContain("Read only one");
    expect(html).toContain("Read &amp; write");
    expect(html).toContain(`of ${usage.dailyLimit} actions used today`);
    // The URL itself is never in the page — it's fetched when copied.
    expect(html).not.toContain("scm_");
    const empty = renderToStaticMarkup(createElement(ConnectionsPanel, { connections: [], usage, workspaces: [] }));
    expect(empty).toContain("No connections yet");

    const guide = renderToStaticMarkup(createElement(McpDocsPage));
    expect(guide).toContain("What it can never do");
    expect(guide).toContain("claude mcp add");
    expect(guide).toContain("&lt;your connection URL&gt;");
  });
});

describe("MCP review fixes", () => {
  it("moves a profile only between spaces shared with the same people", async () => {
    const { secret, workspaceId } = await setup("mcpq");
    await setWorkspacePlan(workspaceId, "pro");
    const home = await call(secret, "create_space", { name: "Home" });
    const family = await call(secret, "create_space", { name: "Family" });
    const homeId = home.data.id as string;
    const familyId = family.data.id as string;

    const first = await call(secret, "create_profile", { name: "Rent", spaceId: homeId });
    const moved = await call(secret, "move_profile_to_space", { profileId: first.data.id, spaceId: familyId });
    expect(moved.isError).toBe(false);
    expect(moved.data.spaceId).toBe(familyId);

    // Family is now shared with someone Home isn't: the move would change who sees the profile.
    await getTestDb().insert(spaceMembers).values({ spaceId: familyId, userId: uid("mcpqo"), role: "viewer" });
    const second = await call(secret, "create_profile", { name: "Savings", spaceId: homeId });
    const refused = await call(secret, "move_profile_to_space", { profileId: second.data.id, spaceId: familyId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("access_would_change");
    const [row] = await getTestDb().select({ spaceId: profiles.spaceId }).from(profiles).where(eq(profiles.id, second.data.id as string));
    expect(row!.spaceId).toBe(homeId);
  });

  it("refuses ids from elsewhere in add_transactions instead of swapping them", async () => {
    const { secret, userId } = await setup("mcpr");
    const elsewhere = "0190a000-0000-7000-8000-000000000001";
    const added = await call(secret, "add_transactions", {
      items: [
        { type: "expense", amount: 5, occurredOn: "2026-12-20", title: "Wrong profile", profileId: elsewhere },
        { type: "expense", amount: 6, occurredOn: "2026-12-20", title: "Wrong category", categoryId: elsewhere },
        { type: "expense", amount: 7, occurredOn: "2026-12-20", title: "Wrong tag", tagIds: [elsewhere] },
        { type: "expense", amount: 8, occurredOn: "2026-12-20", title: "Fine" },
      ],
    });
    expect(added.isError).toBe(false);
    expect((added.data.created as { title: string }[]).map((t) => t.title)).toEqual(["Fine"]);
    expect((added.data.failed as { index: number }[]).map((f) => f.index)).toEqual([0, 1, 2]);
    const rows = await getTestDb().select().from(transactions).where(eq(transactions.userId, userId));
    expect(rows).toHaveLength(1);
  });

  it("applies every filter to the monthly report", async () => {
    const { secret } = await setup("mcps");
    const overview = await call(secret, "get_workspace_overview");
    const expense = (overview.data.categories as { id: string; type: string }[]).filter((c) => c.type === "expense");
    await call(secret, "add_transactions", {
      items: [
        { type: "expense", amount: 10, occurredOn: "2026-11-03", title: "A", categoryId: expense[0]!.id },
        { type: "expense", amount: 99, occurredOn: "2026-11-04", title: "B", categoryId: expense[1]!.id },
      ],
    });
    const report = await call(secret, "get_spending_report", {
      groupBy: "month",
      from: "2026-01-01",
      categoryId: expense[0]!.id,
    });
    expect(report.isError).toBe(false);
    expect(report.data.expense).toBe("10.00");
    expect(report.data.byMonth).toEqual([{ month: "2026-11", income: "0.00", expense: "10.00" }]);
  });

  it("stops an upload link when its connection turns read-only, is re-pinned, regenerated or signed out", async () => {
    const { userId, workspaceId, connectionId } = await setup("mcpt");
    const ticket = async () => {
      const secret = newUploadSecret();
      await createUploadTicket(await secretHash(secret), {
        connectionId,
        userId,
        workspaceId,
        target: "vault",
        profileId: null,
        folderId: null,
        transactionId: null,
        fileName: "receipt.pdf",
        contentType: null,
        description: null,
      });
      return secret;
    };
    const db = getTestDb();
    const live = await ticket();
    expect(await claimUploadTicket(live)).not.toBeNull();

    await db.update(mcpConnections).set({ access: "read" }).where(eq(mcpConnections.id, connectionId));
    expect(await claimUploadTicket(await ticket())).toBeNull();
    await db.update(mcpConnections).set({ access: "write" }).where(eq(mcpConnections.id, connectionId));

    await setWorkspacePlan(workspaceId, "plus");
    const other = await createWorkspace(userId, { name: "Other" });
    await db.update(mcpConnections).set({ workspaceId: other.id }).where(eq(mcpConnections.id, connectionId));
    expect(await claimUploadTicket(await ticket())).toBeNull();
    await db.update(mcpConnections).set({ workspaceId: null }).where(eq(mcpConnections.id, connectionId));

    const beforeRegenerate = await ticket();
    await db
      .update(mcpConnections)
      .set({ secretIssuedAt: new Date(Date.now() + 1000) })
      .where(eq(mcpConnections.id, connectionId));
    expect(await claimUploadTicket(beforeRegenerate)).toBeNull();
    await db.update(mcpConnections).set({ secretIssuedAt: new Date(0) }).where(eq(mcpConnections.id, connectionId));

    await db.update(users).set({ sessionsValidFrom: new Date(Date.now() + 1000) }).where(eq(users.id, userId));
    expect(await claimUploadTicket(await ticket())).toBeNull();
  });

  it("wipes a revoked connection's sealed URL and deletes the row with the last of its log", async () => {
    const { userId, connectionId } = await setup("mcpu");
    await revokeConnection(userId, connectionId);
    const db = getTestDb();
    const [row] = await db.select().from(mcpConnections).where(eq(mcpConnections.id, connectionId));
    expect(row!.tokenSealed).toBe("");

    expect((await purgeMcpRecords()).connections).toBe(0);
    await db
      .update(mcpConnections)
      .set({ revokedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000) })
      .where(eq(mcpConnections.id, connectionId));
    expect((await purgeMcpRecords()).connections).toBe(1);
    expect(await db.select().from(mcpConnections).where(eq(mcpConnections.id, connectionId))).toHaveLength(0);
  });
});
