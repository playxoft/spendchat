import "server-only";
import { z } from "zod";
import { serializeUsage } from "@/lib/api-serializers";
import { getBestPlanForUser, getUsage } from "@/lib/entitlements";
import { MCP_DAILY_CALLS } from "@/lib/plans";
import { profileRolesFor } from "@/lib/workspaces";
import { listCategories } from "@/services/categories";
import { dailyCallsUsed } from "@/services/mcp-runtime";
import { listProfiles } from "@/services/profiles";
import { listSpaces } from "@/services/spaces";
import { listTxnTags } from "@/services/tags";
import { currencyInfo } from "../views";
import { defineTool, workspaceIdArg } from "../tool-kit";

const roleAccess = (role: string | null | undefined) => (role === "admin" ? "admin" : role === "editor" ? "write" : "read");

export const listWorkspaces = defineTool({
  name: "list_workspaces",
  title: "List workspaces",
  description:
    "The SpendChat workspaces this connection can reach, with each one's currency, plan and your role. Call this first when the person has more than one workspace, then pass workspaceId to other tools or call use_workspace.",
  kind: "read",
  input: z.object({}),
  async run(ctx) {
    const [list, current] = await Promise.all([ctx.workspaces(), ctx.workspace()]);
    return {
      pinned: ctx.connection.workspaceId !== null,
      currentWorkspaceId: current.id,
      workspaces: list.map((w) => ({
        id: w.id,
        name: w.name,
        icon: w.icon,
        currency: w.currency,
        plan: w.plan,
        yourRole: w.role ?? "member",
        current: w.id === current.id,
      })),
    };
  },
});

export const useWorkspace = defineTool({
  name: "use_workspace",
  title: "Switch workspace",
  description:
    "Make a workspace the default for the rest of this conversation, so later tools act in it without a workspaceId. Use the id from list_workspaces.",
  // Changes no money data, so read-only connections may switch too.
  kind: "read",
  input: z.object({ workspaceId: z.string().uuid().describe("The workspace to use from now on") }),
  async run(ctx, args) {
    const workspace = await ctx.workspace(args.workspaceId);
    const remembered = await ctx.chooseWorkspace(workspace.id);
    return {
      workspace: { id: workspace.id, name: workspace.name, currency: workspace.currency },
      remembered:
        remembered === "session"
          ? "for this session"
          : "as this connection's default (this app doesn't keep MCP sessions)",
    };
  },
});

export const getWorkspaceOverview = defineTool({
  name: "get_workspace_overview",
  title: "Workspace overview",
  description:
    "Everything needed to work in a workspace in one call: its currency and plan, its spaces with their profiles (and your access to each), every category and tag with ids, what the plan allows and how much is used, and how many MCP calls you have left today. Amounts elsewhere are in this currency.",
  kind: "read",
  input: z.object({ workspaceId: workspaceIdArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const [spaces, profiles, roles, categories, tags, usage, plan, callsToday] = await Promise.all([
      listSpaces(ctx.user.id, ws.id),
      listProfiles(ctx.user.id, ws.id),
      profileRolesFor(ctx.user.id, ws.id),
      listCategories(ws.id),
      listTxnTags(ws.id),
      getUsage(ws.id),
      getBestPlanForUser(ctx.user.id),
      dailyCallsUsed(ctx.user.id),
    ]);
    const u = serializeUsage(usage);
    return {
      workspace: {
        id: ws.id,
        name: ws.name,
        currency: currencyInfo(ws.currency),
        plan: ws.plan,
        yourRole: ws.role ?? "member",
        viewOnly: u.readOnly,
        viewOnlyReason: u.readOnlyReason,
      },
      spaces: spaces.map((s) => ({
        id: s.id,
        name: s.name,
        icon: s.icon,
        profiles: profiles
          .filter((p) => p.spaceId === s.id)
          .map((p) => ({ id: p.id, name: p.name, icon: p.icon, access: roleAccess(roles.get(p.id)) })),
      })),
      categories: categories.map((c) => ({ id: c.id, name: c.name, type: c.kind, icon: c.icon })),
      tags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
      limits: {
        storage: { usedBytes: u.storage.usedBytes, limitBytes: u.storage.limitBytes },
        categories: u.categories,
        tags: u.tags,
        budgets: u.budgets,
        spaces: u.spaces,
        profilesPerSpace: u.profilesPerSpace,
      },
      mcp: { callsToday, dailyLimit: MCP_DAILY_CALLS[plan], resetsAt: "00:00 UTC" },
    };
  },
});

export const WORKSPACE_TOOLS = [listWorkspaces, useWorkspace, getWorkspaceOverview];
