import "server-only";
import { z } from "zod";
import { utcMonthKey } from "@/lib/budgets";
import { ApiError, notFound } from "@/lib/errors";
import { TAG_COLORS } from "@/lib/tags";
import {
  budgetDescriptionSchema,
  budgetMonthSchema,
  budgetTitleSchema,
  categoryInputSchema,
  createSpaceSchema,
  profileInputSchema,
} from "@/lib/validation";
import { getEffectiveProfileRole, requireSpaceInWorkspace } from "@/lib/workspaces";
import { createBudget, deleteBudget, getBudget, listBudgets, updateBudget } from "@/services/budgets";
import { createCategory, deleteCategory, updateCategory } from "@/services/categories";
import { createProfile, listProfiles, updateProfile } from "@/services/profiles";
import { createSpace, listSpaces, moveProfileToSpace, spacesShareMembers, updateSpace } from "@/services/spaces";
import { createTxnTag, deleteTxnTag, updateTxnTag } from "@/services/tags";
import type { BudgetView } from "@/services/budgets";
import { amountText, currencyInfo } from "../views";
import { defineTool, idArg, workspaceIdArg, type McpToolContext } from "../tool-kit";

/* ── Budgets ─────────────────────────────────────────────────────────────── */

function budgetView(b: BudgetView, currency: string) {
  return {
    id: b.id,
    scope: b.scope,
    appliesTo: b.label,
    spaceId: b.spaceId,
    profileId: b.profileId,
    categoryId: b.categoryId,
    title: b.title,
    description: b.description,
    monthlyLimit: amountText(b.amountMinor, currency),
    month: b.month,
    spent: amountText(b.spentMinor, currency),
    percentUsed: b.percent,
    status: b.status,
    emailAlerts: b.emailAlerts,
    youCanManage: b.canManage,
  };
}

const monthArg = budgetMonthSchema.optional().describe("YYYY-MM; omit for this month (UTC)");

export const listBudgetsTool = defineTool({
  name: "list_budgets",
  title: "List budgets",
  description:
    "Monthly spending limits in the workspace and how much of each is spent in a month: whole workspace, one space, one profile or one expense category. status is ok, warn (80%+) or over.",
  kind: "read",
  input: z.object({ workspaceId: workspaceIdArg, month: monthArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const month = args.month ?? utcMonthKey();
    const rows = await listBudgets(ctx.user.id, ws.id, month);
    return { currency: currencyInfo(ws.currency), month, budgets: rows.map((b) => budgetView(b, ws.currency)) };
  },
});

const amountArg = z.number().positive().max(999_999_999.99).describe("Monthly limit in major units, e.g. 500");

export const createBudgetTool = defineTool({
  name: "create_budget",
  title: "Create a budget",
  description:
    "Set a monthly spending limit. scope: workspace (everything), space (needs spaceId), profile (needs profileId) or category (an expense category, needs categoryId). One budget per scope. Alerts go out at 80% and 100%.",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    scope: z.enum(["workspace", "space", "profile", "category"]),
    spaceId: z.string().uuid().optional(),
    profileId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    amount: amountArg,
    title: budgetTitleSchema.optional(),
    description: budgetDescriptionSchema.optional(),
    emailAlerts: z.boolean().optional().describe("Email admins when it's nearly or fully spent (default on)"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, ...body } = args;
    void _ws;
    const { id } = await createBudget(ctx.user.id, ws.id, body);
    ctx.touch(`budget:${id}`);
    const created = await getBudget(ctx.user.id, ws.id, id, utcMonthKey());
    return created ? { currency: currencyInfo(ws.currency), budget: budgetView(created, ws.currency) } : { id };
  },
});

export const updateBudgetTool = defineTool({
  name: "update_budget",
  title: "Change a budget",
  description: "Change a budget's monthly limit, title, note or email alerts. Send only what changes.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    budgetId: idArg("budget"),
    amount: amountArg.optional(),
    title: budgetTitleSchema.optional(),
    description: budgetDescriptionSchema.optional(),
    emailAlerts: z.boolean().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, budgetId, ...changes } = args;
    void _ws;
    if (!(await updateBudget(ctx.user.id, ws.id, budgetId, changes))) throw notFound("Budget not found");
    ctx.touch(`budget:${budgetId}`);
    const updated = await getBudget(ctx.user.id, ws.id, budgetId, utcMonthKey());
    if (!updated) throw notFound("Budget not found");
    return { currency: currencyInfo(ws.currency), budget: budgetView(updated, ws.currency) };
  },
});

export const deleteBudgetTool = defineTool({
  name: "delete_budget",
  title: "Delete a budget",
  description:
    "Remove a budget (the limit only — no transactions are touched). Permanent: budgets have no trash, so confirm with the person first.",
  kind: "write",
  destructive: true,
  input: z.object({ workspaceId: workspaceIdArg, budgetId: idArg("budget") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    if (!(await deleteBudget(ctx.user.id, ws.id, args.budgetId))) throw notFound("Budget not found");
    ctx.touch(`budget:${args.budgetId}`);
    return { id: args.budgetId, deleted: true };
  },
});

/* ── Categories ──────────────────────────────────────────────────────────── */

export const createCategoryTool = defineTool({
  name: "create_category",
  title: "Create a category",
  description: "Add an income or expense category to the workspace (shared by everyone in it). icon is an optional emoji.",
  kind: "write",
  input: categoryInputSchema.extend({ workspaceId: workspaceIdArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const c = await createCategory(ctx.user.id, ws.id, { name: args.name, kind: args.kind, icon: args.icon });
    ctx.touch(`category:${c.id}`);
    return { id: c.id, name: c.name, type: c.kind, icon: c.icon };
  },
});

export const updateCategoryTool = defineTool({
  name: "update_category",
  title: "Rename a category",
  description: "Rename a category or change its emoji. Every transaction in it follows.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    categoryId: idArg("category"),
    name: z.string().trim().min(1).max(40).optional(),
    icon: z.string().trim().max(16).nullable().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const c = await updateCategory(ctx.user.id, ws.id, args.categoryId, { name: args.name, icon: args.icon });
    if (!c) throw notFound("Category not found");
    ctx.touch(`category:${c.id}`);
    return { id: c.id, name: c.name, type: c.kind, icon: c.icon };
  },
});

export const deleteCategoryTool = defineTool({
  name: "delete_category",
  title: "Delete a category",
  description:
    "Remove a category. Its transactions stay, uncategorised; a budget on it is removed. Permanent: categories have no trash and restore_from_trash can't bring it back, so confirm with the person first.",
  kind: "write",
  destructive: true,
  input: z.object({ workspaceId: workspaceIdArg, categoryId: idArg("category") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    if (!(await deleteCategory(ctx.user.id, ws.id, args.categoryId))) throw notFound("Category not found");
    ctx.touch(`category:${args.categoryId}`);
    return { id: args.categoryId, deleted: true };
  },
});

/* ── Tags ────────────────────────────────────────────────────────────────── */

const colorArg = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, "A hex colour like #3b82f6")
  .optional()
  .describe("Hex colour like #3b82f6; omit for one from the app's palette");

export const createTagTool = defineTool({
  name: "create_tag",
  title: "Create a tag",
  description: "Add a transaction tag (short label, up to 20 characters) to the workspace.",
  kind: "write",
  input: z.object({ workspaceId: workspaceIdArg, name: z.string().trim().min(1).max(20), color: colorArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const color = args.color ?? TAG_COLORS[Math.floor(Math.random() * TAG_COLORS.length)]!;
    const t = await createTxnTag(ctx.user.id, ws.id, { name: args.name, color });
    ctx.touch(`tag:${t.id}`);
    return { id: t.id, name: t.name, color: t.color };
  },
});

export const updateTagTool = defineTool({
  name: "update_tag",
  title: "Rename a tag",
  description: "Rename a tag or change its colour; every tagged transaction follows.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    tagId: idArg("tag"),
    name: z.string().trim().min(1).max(20).optional(),
    color: colorArg,
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const t = await updateTxnTag(ctx.user.id, ws.id, args.tagId, { name: args.name, color: args.color });
    if (!t) throw notFound("Tag not found");
    ctx.touch(`tag:${t.id}`);
    return { id: t.id, name: t.name, color: t.color };
  },
});

export const deleteTagTool = defineTool({
  name: "delete_tag",
  title: "Delete a tag",
  description:
    "Remove a tag from the workspace and from every transaction carrying it. The transactions stay. Permanent: tags have no trash, so confirm with the person first.",
  kind: "write",
  destructive: true,
  input: z.object({ workspaceId: workspaceIdArg, tagId: idArg("tag") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    if (!(await deleteTxnTag(ctx.user.id, ws.id, args.tagId))) throw notFound("Tag not found");
    ctx.touch(`tag:${args.tagId}`);
    return { id: args.tagId, deleted: true };
  },
});

/* ── Spaces and profiles ─────────────────────────────────────────────────── */

/** A profile reached by id must live in the workspace the call acts in (a pinned connection reaches no other). */
async function profileInWorkspace(ctx: McpToolContext, workspaceId: string, profileId: string): Promise<void> {
  const access = await getEffectiveProfileRole(ctx.user.id, profileId);
  if (!access || access.workspaceId !== workspaceId) throw notFound("Profile not found");
}

export const createSpaceTool = defineTool({
  name: "create_space",
  title: "Create a space",
  description:
    "Add a space (a group of profiles, e.g. \"Home\" or \"Business\") to the workspace. Who can see it is managed in the app, not here.",
  kind: "write",
  input: createSpaceSchema.extend({ workspaceId: workspaceIdArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const s = await createSpace(ctx.user.id, ws.id, { name: args.name, icon: args.icon });
    ctx.touch(`space:${s.id}`);
    return { id: s.id, name: s.name, icon: s.icon };
  },
});

export const updateSpaceTool = defineTool({
  name: "update_space",
  title: "Rename a space",
  description: "Rename a space or change its emoji (icon: \"\" clears it).",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    spaceId: idArg("space"),
    name: z.string().trim().min(1).max(40).optional(),
    icon: z.string().trim().max(16).nullable().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const id = await requireSpaceInWorkspace(ws.id, args.spaceId);
    await updateSpace(ctx.user.id, id, { name: args.name, icon: args.icon });
    ctx.touch(`space:${id}`);
    const s = (await listSpaces(ctx.user.id, ws.id)).find((x) => x.id === id);
    if (!s) throw notFound("Space not found");
    return { id: s.id, name: s.name, icon: s.icon };
  },
});

export const createProfileTool = defineTool({
  name: "create_profile",
  title: "Create a profile",
  description:
    "Add a profile (one person's or one purpose's ledger, e.g. \"Rent\" or \"Alex\") to a space — the workspace's first space when spaceId is omitted.",
  kind: "write",
  input: profileInputSchema.extend({ workspaceId: workspaceIdArg }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    if (args.spaceId) await requireSpaceInWorkspace(ws.id, args.spaceId);
    const p = await createProfile(ctx.user.id, ws.id, {
      name: args.name,
      icon: args.icon,
      color: args.color,
      spaceId: args.spaceId,
    });
    ctx.touch(`profile:${p.id}`);
    return { id: p.id, name: p.name, icon: p.icon, spaceId: p.spaceId };
  },
});

export const updateProfileTool = defineTool({
  name: "update_profile",
  title: "Rename a profile",
  description: "Rename a profile or change its emoji or colour.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    profileId: idArg("profile"),
    name: z.string().trim().min(1).max(20).optional(),
    icon: z.string().trim().max(16).nullable().optional(),
    color: z.string().trim().max(32).nullable().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    await profileInWorkspace(ctx, ws.id, args.profileId);
    const p = await updateProfile(ctx.user.id, args.profileId, { name: args.name, icon: args.icon, color: args.color });
    if (!p) throw notFound("Profile not found");
    ctx.touch(`profile:${p.id}`);
    return { id: p.id, name: p.name, icon: p.icon, color: p.color, spaceId: p.spaceId };
  },
});

export const moveProfileTool = defineTool({
  name: "move_profile_to_space",
  title: "Move a profile to another space",
  description:
    "Move a profile (with all its transactions and files) into another space of the same workspace. Only between spaces shared with exactly the same people, so nobody gains or loses access; any other move is done in the SpendChat app.",
  kind: "write",
  idempotent: true,
  input: z.object({ workspaceId: workspaceIdArg, profileId: idArg("profile"), spaceId: idArg("destination space") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    await profileInWorkspace(ctx, ws.id, args.profileId);
    await requireSpaceInWorkspace(ws.id, args.spaceId);
    const current = (await listProfiles(ctx.user.id, ws.id)).find((x) => x.id === args.profileId);
    if (!current) throw notFound("Profile not found");
    // A connected app never changes who can see something (the owner's rule):
    // moving into a space shared with different people would.
    if (current.spaceId && !(await spacesShareMembers(current.spaceId, args.spaceId))) {
      throw new ApiError(
        409,
        "access_would_change",
        "That space is shared with different people, so moving the profile would change who can see it. Move it in the SpendChat app.",
      );
    }
    await moveProfileToSpace(ctx.user.id, args.profileId, { spaceId: args.spaceId });
    ctx.touch(`profile:${args.profileId}`, `space:${args.spaceId}`);
    const p = (await listProfiles(ctx.user.id, ws.id)).find((x) => x.id === args.profileId);
    if (!p) throw notFound("Profile not found");
    return { id: p.id, name: p.name, spaceId: p.spaceId };
  },
});

export const ORGANISE_TOOLS = [
  listBudgetsTool,
  createBudgetTool,
  updateBudgetTool,
  deleteBudgetTool,
  createCategoryTool,
  updateCategoryTool,
  deleteCategoryTool,
  createTagTool,
  updateTagTool,
  deleteTagTool,
  createSpaceTool,
  updateSpaceTool,
  createProfileTool,
  updateProfileTool,
  moveProfileTool,
];
