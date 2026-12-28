import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { listUserWorkspaces } from "@/lib/workspaces";
import { getMcpUsage, listConnections } from "@/services/mcp-connections";
import { ConnectionsPanel } from "@/components/app/connections/connections-panel";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AI connections",
  robots: { index: false, follow: false },
};

/**
 * Settings → AI connections: MCP connection URLs for Claude, ChatGPT, Codex
 * and other apps, and everything they've done. A person's own connections
 * only — nobody else sees them, admins included.
 */
export default async function ConnectionsSettingsPage() {
  const user = await requireUser();
  const [connections, usage, workspaces] = await Promise.all([
    listConnections(user.id),
    getMcpUsage(user.id),
    listUserWorkspaces(user.id),
  ]);
  return (
    <ConnectionsPanel
      connections={connections}
      usage={usage}
      workspaces={workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon }))}
    />
  );
}
