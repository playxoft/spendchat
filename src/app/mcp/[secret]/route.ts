import { handleMcpHttp } from "@/lib/mcp/server";

/**
 * The MCP endpoint with the connection secret in the path — the "connection
 * URL" people paste into Claude, ChatGPT and other apps that only take a URL.
 * The route pattern (`/mcp/[secret]`), never the path, is what request logs
 * record. See `lib/mcp/server.ts`.
 */
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ secret: string }> };

async function handler(request: Request, ctx: Ctx): Promise<Response> {
  const { secret } = await ctx.params;
  return handleMcpHttp(request, secret);
}

export const POST = handler;
export const GET = handler;
export const DELETE = handler;
export const OPTIONS = handler;
