import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import type { WorkspaceSummary } from "@/lib/workspaces";
import type { ContentBlock, ToolCallResult, ToolDescriptor } from "./protocol";

/**
 * How an MCP tool is declared. Each tool is one shared service call (the
 * same one the app and the REST API make), wrapped in a Zod input — so access,
 * plan limits, trash and budget alerts behave exactly as they do everywhere
 * else. `kind` decides whether a read-only connection lists it at all, which
 * rate-limit bucket a call counts against, and the hints clients show
 * (ChatGPT and Claude ask before running a non-read-only tool).
 */

export type ToolKind = "read" | "write";

/** The connection a request came through (`lib/mcp/server.ts` resolves it). */
export type McpConnectionInfo = {
  id: string;
  name: string;
  access: ToolKind;
  /** Pinned to this workspace, or null for every workspace the owner can reach. */
  workspaceId: string | null;
  defaultWorkspaceId: string | null;
};

export type McpToolContext = {
  user: SessionUser;
  connection: McpConnectionInfo;
  /** The `Mcp-Session-Id` the client sent, when it keeps sessions. */
  sessionId: string | null;
  /** This deployment's public origin, for links (`https://spendchat.app`). */
  origin: string;
  /**
   * The workspace a call acts in: the one it names (it must be reachable, and
   * be the pinned one on a pinned connection), else the session's pick, else
   * the connection's default, else the owner's last-opened one.
   */
  workspace(requested?: string | null): Promise<WorkspaceSummary>;
  /** Every workspace this connection can reach (one, when pinned). */
  workspaces(): Promise<WorkspaceSummary[]>;
  /** Remember the workspace for this session (or, without one, as the connection's default). */
  chooseWorkspace(workspaceId: string): Promise<"session" | "connection">;
  /** Note ids the call touched, for the activity log (`txn:…`, `file:…`). Names and ids only. */
  touch(...targets: string[]): void;
};

/** A result that isn't plain JSON — an image the model should see, say. */
export class RichResult {
  constructor(readonly content: ContentBlock[]) {}
}

export type McpTool<S extends z.ZodType = z.ZodType> = {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  /** Changes or removes something that can't be undone with another tool (still never "delete forever"). */
  destructive?: boolean;
  /** Calling it twice with the same arguments leaves things as one call would. */
  idempotent?: boolean;
  /**
   * Reaches past workspaces (split bills belong to the person, not to any
   * workspace), so it's offered only on connections that reach the whole
   * account — never on one pinned to a single workspace.
   */
  accountWide?: boolean;
  input: S;
  run(ctx: McpToolContext, args: z.output<S>): Promise<unknown>;
};

// Each tool keeps its own argument types; the registry only needs the shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = McpTool<any>;

export function defineTool<S extends z.ZodType>(tool: McpTool<S>): McpTool<S> {
  return tool;
}

/** `workspaceId`, accepted by every tool that acts inside a workspace. */
export const workspaceIdArg = z
  .string()
  .uuid()
  .optional()
  .describe("Workspace to act in (from list_workspaces). Omit to use the session's or connection's default.");

export const idArg = (what: string) => z.string().uuid().describe(`The ${what}'s id`);

const UUID_FORMAT = "uuid";

/**
 * A Zod input as the JSON Schema `tools/list` publishes: input types (so a
 * defaulted field is optional), no `$schema`, and no regex beside a
 * `format: "uuid"` — Zod spells every uuid as a 200-character pattern, and
 * the model reads the schema on every turn.
 */
export function toolInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return slim(json) as Record<string, unknown>;
}

function slim(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(slim);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  const obj = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (key === "pattern" && obj.format === UUID_FORMAT) continue;
    out[key] = slim(value);
  }
  return out;
}

export function describeTool(tool: AnyTool): ToolDescriptor {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toolInputSchema(tool.input),
    annotations: {
      title: tool.title,
      readOnlyHint: tool.kind === "read",
      destructiveHint: tool.kind === "write" ? tool.destructive === true : false,
      idempotentHint: tool.kind === "read" ? true : tool.idempotent === true,
      openWorldHint: false,
    },
  };
}

/** What a tool's return value becomes on the wire. */
export function toToolResult(value: unknown): ToolCallResult {
  if (value instanceof RichResult) return { content: value.content };
  return { content: [{ type: "text", text: JSON.stringify(value ?? { ok: true }) }] };
}
