import "server-only";
import type { AnyTool, McpConnectionInfo } from "../tool-kit";
import { FILE_TOOLS } from "./files";
import { INVOICE_TOOLS } from "./invoices";
import { ORGANISE_TOOLS } from "./organise";
import { SPLIT_TOOLS } from "./split";
import { TRANSACTION_TOOLS } from "./transactions";
import { WORKSPACE_TOOLS } from "./workspace";

/**
 * Every MCP tool, in the order `tools/list` shows them.
 *
 * **What is deliberately not here** (the owner's decision, 2026-12-26 — "almost
 * all features, but no sensitive operations"): deleting the account or anything
 * for good (emptying the trash, "delete all", deleting a draft, a client, an
 * attachment, a split expense, or a Free plan's file), deleting spaces or
 * profiles, billing, plans and promo codes, members, roles, invites and who
 * can see a space or profile (`move_profile_to_space` refuses a move between
 * spaces with different members), public share links, anything that sends email
 * (invoice send, split invites by email), changing a workspace's currency,
 * managing MCP connections themselves, the admin console, and SpendChat's own
 * AI features (the connected app is the AI). `tests/unit/mcp-tools.test.ts`
 * fails if a tool with such a name appears.
 *
 * The one permanent delete here is on the owner's list too: budgets,
 * categories and tags ("create, rename and delete") have no trash, so their
 * delete tools say they're permanent and tell the model to confirm first.
 */
export const ALL_TOOLS: AnyTool[] = [
  ...WORKSPACE_TOOLS,
  ...TRANSACTION_TOOLS,
  ...ORGANISE_TOOLS,
  ...FILE_TOOLS,
  ...INVOICE_TOOLS,
  ...SPLIT_TOOLS,
];

const BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));

/** The tools a connection is offered: read tools only on a read-only one; no account-wide tools on a pinned one. */
export function toolsFor(connection: Pick<McpConnectionInfo, "access" | "workspaceId">): AnyTool[] {
  return ALL_TOOLS.filter(
    (t) => (connection.access === "write" || t.kind === "read") && (!t.accountWide || connection.workspaceId === null),
  );
}

export function findTool(name: string): AnyTool | undefined {
  return BY_NAME.get(name);
}
