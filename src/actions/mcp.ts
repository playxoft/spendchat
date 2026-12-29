"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { runAction, type ActionResult } from "@/lib/action-result";
import { returnOrigin } from "@/lib/payments";
import * as mcp from "@/services/mcp-connections";
import type { ActivityItem } from "@/services/mcp-connections";

/**
 * Settings → AI connections. Every action acts on the signed-in person's own
 * connections only (the service checks ownership on each one). Copying a URL
 * and reading activity are reads; everything else counts as a create.
 */

const PAGE = "/app/settings/connections";

export async function createMcpConnection(input: {
  name: string;
  workspaceId: string | null;
  access: "read" | "write";
}): Promise<ActionResult<{ id: string; url: string }>> {
  const user = await requireUser();
  return runAction(
    "createMcpConnection",
    async () => {
      const created = await mcp.createConnection(user.id, input, await returnOrigin());
      revalidatePath(PAGE);
      return created;
    },
    { userId: user.id },
  );
}

export async function revealMcpConnectionUrl(id: string): Promise<ActionResult<{ url: string | null }>> {
  const user = await requireUser();
  return runAction("revealMcpConnectionUrl", async () => mcp.revealConnectionUrl(user.id, id, await returnOrigin()), {
    userId: user.id,
    rateLimit: "read",
  });
}

export async function regenerateMcpConnection(id: string): Promise<ActionResult<{ url: string }>> {
  const user = await requireUser();
  return runAction(
    "regenerateMcpConnection",
    async () => {
      const result = await mcp.regenerateConnection(user.id, id, await returnOrigin());
      revalidatePath(PAGE);
      return result;
    },
    { userId: user.id },
  );
}

export async function updateMcpConnection(
  id: string,
  input: { name?: string; access?: "read" | "write"; workspaceId?: string | null },
): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "updateMcpConnection",
    async () => {
      await mcp.updateConnection(user.id, id, input);
      revalidatePath(PAGE);
      return {};
    },
    { userId: user.id },
  );
}

export async function revokeMcpConnection(id: string): Promise<ActionResult> {
  const user = await requireUser();
  return runAction(
    "revokeMcpConnection",
    async () => {
      await mcp.revokeConnection(user.id, id);
      revalidatePath(PAGE);
      return {};
    },
    { userId: user.id },
  );
}

export async function loadMcpActivity(
  connectionId: string,
  before: string | null = null,
): Promise<ActionResult<{ items: ActivityItem[]; hasMore: boolean }>> {
  const user = await requireUser();
  return runAction("loadMcpActivity", async () => mcp.listConnectionActivity(user.id, connectionId, before), {
    userId: user.id,
    rateLimit: "read",
  });
}
