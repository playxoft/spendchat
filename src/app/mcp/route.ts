import { handleMcpHttp } from "@/lib/mcp/server";

/**
 * The MCP endpoint for apps that send the connection secret as
 * `Authorization: Bearer scm_…` (Codex, Claude Code, Cursor) — it stays out
 * of URLs and logs. Apps that only take a URL use `/mcp/<secret>`.
 * See `lib/mcp/server.ts`.
 */
export const dynamic = "force-dynamic";

const handler = (request: Request) => handleMcpHttp(request, null);

export const POST = handler;
export const GET = handler;
export const DELETE = handler;
export const OPTIONS = handler;
