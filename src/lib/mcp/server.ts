import "server-only";
import type { z } from "zod";
import { getUserSettings } from "@/lib/auth";
import { afterResponse } from "@/lib/defer";
import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError, notFound } from "@/lib/errors";
import { describeError, logger } from "@/lib/logger";
import { setLogContext } from "@/lib/log-context";
import { MCP_DAILY_CALLS, PLAN_NAMES, type PersonalPlan } from "@/lib/plans";
import { startRateLimit } from "@/lib/rate-limit";
import { readBodyCapped } from "@/lib/read-body";
import { withRequestContext } from "@/lib/request-context";
import { APP_VERSION } from "@/lib/version";
import { listUserWorkspaces, type WorkspaceSummary } from "@/lib/workspaces";
import {
  endSession,
  findConnectionBySecret,
  recordActivity,
  reserveDailyCall,
  sessionWorkspace,
  setConnectionDefaultWorkspace,
  setSessionWorkspace,
  stampConnectionUsed,
  type ResolvedConnection,
} from "@/services/mcp-runtime";
import {
  McpProtocolError,
  RPC,
  errorResult,
  handleJsonRpcBody,
  type JsonRpcResponse,
  type McpServerSpec,
  type ToolCallResult,
} from "./protocol";
import { describeTool, toToolResult, type AnyTool, type McpToolContext, type ToolKind } from "./tool-kit";
import { findTool, toolsFor } from "./tools";
import { isConnectionSecret } from "./tokens";

/**
 * The MCP endpoint over Streamable HTTP (MCP 2025-03-26 and later), stateless:
 * every POST carries JSON-RPC and gets JSON back (we never open an SSE stream,
 * which the spec allows), so it runs on Workers like any route.
 *
 * Who's calling: the connection secret — in the path (`/mcp/<secret>`, for
 * apps that only take a URL: Claude, ChatGPT) or as `Authorization: Bearer`
 * on `/mcp` (Codex, Claude Code, Cursor — keeps it out of URLs). Every tool
 * call then goes through, in order: the connection's access (read-only lists
 * and runs read tools only), the person's per-minute/hour rate limits (the
 * same buckets as the app: reads, writes), the MCP daily allowance
 * (`MCP_DAILY_CALLS`, by the person's best plan), the tool's own Zod input,
 * and the shared service it wraps — which applies workspace access, plan
 * limits and the trash exactly as the app does. Each call that ran is written
 * to the connection's activity log after the response.
 *
 * The secret is never logged: request logs carry the connection id instead.
 */

/** Largest request body: a 1 MB inline upload in base64 plus the JSON around it. */
const BODY_MAX_BYTES = 2 * 1024 * 1024;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

const BASE_HEADERS: Record<string, string> = {
  ...CORS_HEADERS,
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json", ...headers },
  });
}

function rpcError(status: number, code: number, message: string): Response {
  return json({ jsonrpc: "2.0", id: null, error: { code, message } }, status);
}

const INVALID_CONNECTION =
  "This SpendChat connection isn't valid any more — it was revoked or regenerated, or your password changed. Copy its URL again from SpendChat → Settings → AI connections.";

function bearer(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  return match ? match[1]! : null;
}

/**
 * Answer one HTTP request to the endpoint. `pathSecret` is the secret from
 * `/mcp/<secret>`, or null on `/mcp` (then the bearer token is used).
 */
export async function handleMcpHttp(request: Request, pathSecret: string | null): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (method === "GET" || method === "HEAD") {
    // No server-to-client stream: everything is answered on the POST.
    return new Response(null, { status: 405, headers: { ...BASE_HEADERS, allow: "POST, DELETE, OPTIONS" } });
  }
  if (method !== "POST" && method !== "DELETE") {
    return new Response(null, { status: 405, headers: { ...BASE_HEADERS, allow: "POST, DELETE, OPTIONS" } });
  }

  const secret = pathSecret ?? bearer(request);
  if (!secret) return rpcError(401, RPC.invalidRequest, "Missing connection secret: use your connection URL, or send it as a bearer token.");
  if (!isConnectionSecret(secret)) return rpcError(404, RPC.invalidRequest, INVALID_CONNECTION);

  return withRequestContext("mcp", async () => {
    let resolved: ResolvedConnection | null;
    try {
      resolved = await findConnectionBySecret(secret);
    } catch (err) {
      if (err instanceof ApiError) return rpcError(err.status, RPC.invalidRequest, err.message);
      throw err;
    }
    if (!resolved) return rpcError(404, RPC.invalidRequest, INVALID_CONNECTION);
    setLogContext({ userId: resolved.user.id });

    const rawSession = request.headers.get("mcp-session-id");
    const sessionId = rawSession && UUID_RE.test(rawSession) ? rawSession.toLowerCase() : null;

    if (method === "DELETE") {
      if (sessionId) await endSession(resolved.connection.id, sessionId);
      return new Response(null, { status: 204, headers: BASE_HEADERS });
    }

    const body = await readBodyCapped(request, BODY_MAX_BYTES);
    if (!body.ok) {
      return rpcError(body.reason === "too_large" ? 413 : 400, RPC.invalidRequest, body.reason === "too_large" ? "Request is over 2 MB" : "Couldn't read the request");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      return rpcError(400, RPC.parseError, "The request body isn't valid JSON");
    }

    const session = new McpRequest(resolved, sessionId, new URL(request.url).origin);
    const handled = await handleJsonRpcBody(parsed, session.spec());

    const headers: Record<string, string> = {};
    if (handled.initialized) {
      headers["mcp-session-id"] = sessionId ?? crypto.randomUUID();
      headers["mcp-protocol-version"] = handled.initialized.protocolVersion;
      const client = handled.initialized.clientName;
      afterResponse("MCP connection stamp", () => stampConnectionUsed(resolved.connection.id, client ?? "unknown"));
    } else {
      afterResponse("MCP connection stamp", () => stampConnectionUsed(resolved.connection.id, null));
    }
    if (handled.responses.length === 0) return new Response(null, { status: 202, headers: { ...BASE_HEADERS, ...headers } });
    const payload: JsonRpcResponse | JsonRpcResponse[] = handled.batch ? handled.responses : handled.responses[0]!;
    return json(payload, 200, headers);
  });
}

/** One HTTP request's worth of MCP: the connection, its workspace choice, and the tools. */
class McpRequest {
  private reachableList: Promise<WorkspaceSummary[]> | null = null;
  private plan: Promise<PersonalPlan> | null = null;

  constructor(
    private readonly resolved: ResolvedConnection,
    private readonly sessionId: string | null,
    private readonly origin: string,
  ) {}

  spec(): McpServerSpec {
    const { connection } = this.resolved;
    return {
      serverInfo: { name: "spendchat", title: "SpendChat", version: APP_VERSION },
      instructions: serverInstructions(connection.access, connection.workspaceId !== null),
      listTools: () => toolsFor(connection).map(describeTool),
      callTool: (name, args) => this.callTool(name, args),
    };
  }

  private bestPlan(): Promise<PersonalPlan> {
    this.plan ??= getBestPlanForUser(this.resolved.user.id);
    return this.plan;
  }

  /** The workspaces this connection reaches: all of the owner's, or just the pinned one. */
  private reachable(): Promise<WorkspaceSummary[]> {
    this.reachableList ??= listUserWorkspaces(this.resolved.user.id).then((all) => {
      const pinned = this.resolved.connection.workspaceId;
      return pinned ? all.filter((w) => w.id === pinned) : all;
    });
    return this.reachableList;
  }

  private async resolveWorkspace(requested: string | null | undefined): Promise<WorkspaceSummary> {
    const { connection, user } = this.resolved;
    const list = await this.reachable();
    let found: WorkspaceSummary | undefined;
    if (requested) {
      found = list.find((w) => w.id === requested);
      if (!found) {
        throw notFound(
          connection.workspaceId
            ? "This connection is pinned to one workspace and can't reach that one."
            : "Workspace not found — list_workspaces shows the ones you can use.",
        );
      }
    } else if (connection.workspaceId) {
      found = list[0];
      if (!found) throw notFound("You no longer have access to the workspace this connection is for.");
    } else {
      const picked = this.sessionId ? await sessionWorkspace(connection.id, this.sessionId) : null;
      found =
        (picked && list.find((w) => w.id === picked)) ||
        (connection.defaultWorkspaceId && list.find((w) => w.id === connection.defaultWorkspaceId)) ||
        undefined;
      if (!found) {
        const settings = await getUserSettings(user.id);
        found = list.find((w) => w.id === settings.lastWorkspaceId) ?? list[0];
      }
      if (!found) throw notFound("You don't have a workspace yet — open SpendChat once to create one.");
    }
    setLogContext({ workspaceId: found.id });
    return found;
  }

  /**
   * The per-minute/hour limits (the same buckets the app counts), then the
   * day's allowance. A refusal comes back as a tool result; a refused call
   * isn't counted or logged. A failure in the checks themselves (the limiter
   * or the database) is logged here, so it never reaches the client as a bare
   * "Internal error" nobody can trace.
   */
  private async admit(name: string, kind: ToolKind): Promise<ToolCallResult | null> {
    const { user, connection } = this.resolved;
    try {
      try {
        await startRateLimit(user.id, kind === "read" ? "read" : "create").enforce(() => this.bestPlan());
      } catch (err) {
        if (err instanceof ApiError && err.status === 429) return errorResult(err.message, "rate_limited");
        throw err;
      }
      const plan = await this.bestPlan();
      const cap = MCP_DAILY_CALLS[plan];
      if ((await reserveDailyCall(user.id, cap)) === null) {
        const next = plan === "free" ? " Plus raises it to 2,000 a day." : plan === "plus" ? " Pro raises it to 5,000 a day." : "";
        return errorResult(
          `You've used today's ${cap.toLocaleString("en-US")} SpendChat actions over MCP (${PLAN_NAMES[plan]}). They reset at 00:00 UTC.${next}`,
          "mcp_daily_limit",
        );
      }
      return null;
    } catch (err) {
      if (err instanceof ApiError) return errorResult(withDetails(err), err.code);
      logger.error(`MCP tool ${name} couldn't be checked against its limits: ${describeError(err)}`, {
        event: "mcp.admit_failed",
        tool: name,
        connectionId: connection.id,
        error: err,
      });
      return errorResult("Something went wrong on SpendChat's side. Try again in a moment.", "internal_error");
    }
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const { connection, user } = this.resolved;
    const tool = findTool(name);
    if (!tool) throw new McpProtocolError(RPC.invalidParams, `Unknown tool: ${name}`);
    if (!toolsFor(connection).includes(tool)) {
      return errorResult(
        tool.kind === "write" && connection.access === "read"
          ? "This SpendChat connection is read-only, so it can't change anything. Its owner can make a read & write one in Settings → AI connections."
          : "This tool isn't available on a connection pinned to one workspace.",
        "not_allowed",
      );
    }

    const refused = await this.admit(name, tool.kind);
    if (refused) return refused;

    const started = Date.now();
    const targets: string[] = [];
    let workspaceId: string | null = null;
    const ctx: McpToolContext = {
      user,
      connection,
      sessionId: this.sessionId,
      origin: this.origin,
      workspace: async (requested) => {
        const ws = await this.resolveWorkspace(requested);
        workspaceId = ws.id;
        return ws;
      },
      workspaces: () => this.reachable(),
      chooseWorkspace: async (id) => {
        if (this.sessionId) {
          await setSessionWorkspace(connection.id, this.sessionId, id);
          return "session";
        }
        await setConnectionDefaultWorkspace(connection.id, id);
        return "connection";
      },
      touch: (...t) => {
        targets.push(...t);
      },
    };

    let result: ToolCallResult;
    let errorCode: string | null = null;
    const parsed = (tool.input as z.ZodType).safeParse(args);
    if (!parsed.success) {
      errorCode = "invalid_arguments";
      result = errorResult(`Invalid arguments: ${formatIssues(parsed.error)}`, errorCode);
    } else {
      try {
        result = toToolResult(await (tool as AnyTool).run(ctx, parsed.data));
      } catch (err) {
        if (err instanceof ApiError) {
          errorCode = err.code;
          result = errorResult(withDetails(err), err.code);
        } else {
          errorCode = "internal_error";
          logger.error(`MCP tool ${name} failed: ${describeError(err)}`, {
            event: "mcp.tool_failed",
            tool: name,
            connectionId: connection.id,
            error: err,
          });
          result = errorResult("Something went wrong on SpendChat's side. Try again in a moment.", errorCode);
        }
      }
    }

    const durationMs = Date.now() - started;
    logger.info(`MCP tool ${name} ${errorCode ? `failed with ${errorCode}` : "succeeded"} in ${durationMs}ms`, {
      event: errorCode ? "mcp.tool_error" : "mcp.tool_ok",
      tool: name,
      connectionId: connection.id,
      errorCode,
      durationMs,
    });
    afterResponse("MCP activity log", () =>
      recordActivity({
        userId: user.id,
        connectionId: connection.id,
        workspaceId,
        tool: name,
        access: tool.kind,
        ok: errorCode === null,
        errorCode,
        targets,
        durationMs,
      }),
    );
    return result;
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

/** An error's message, plus what a plan limit says about upgrading (the model can tell the person). */
function withDetails(err: ApiError): string {
  if (err.code === "plan_limit" && err.details && typeof err.details === "object") {
    const d = err.details as { upgradeTo?: string | null };
    if (d.upgradeTo) return `${err.message} (The ${d.upgradeTo} plan raises this — upgrades are done in the SpendChat app.)`;
  }
  return err.message;
}

/** What `initialize` tells the model about this server. */
export function serverInstructions(access: "read" | "write", pinned: boolean): string {
  return [
    "SpendChat is a money tracker. Data lives in workspaces → spaces → profiles; every transaction belongs to one profile, and every workspace has one currency.",
    pinned
      ? "This connection reaches one workspace."
      : "This connection reaches all the person's workspaces: call list_workspaces when there's more than one, then pass workspaceId or call use_workspace.",
    "Start with get_workspace_overview: it gives the currency, profiles, categories and tags with their ids.",
    "Amounts are in major units of the workspace currency (12.50, not 1250).",
    access === "read"
      ? "This connection is read-only."
      : "Deleted transactions, files and folders go to the trash, restorable for 30 days; deleting a budget, category or tag is permanent. Confirm with the person before deleting or voiding anything.",
    "Billing, members and sharing, emails, emptying the trash and deleting spaces or profiles are done in the SpendChat app, not here.",
  ].join(" ");
}
