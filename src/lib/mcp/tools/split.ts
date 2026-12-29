import "server-only";
import { z } from "zod";
import { addMembers, createGroup, getGroupDetail, listGroups } from "@/services/split";
import {
  addShareToWorkspace,
  createExpense,
  getExpense,
  listExpenses,
  recordSettlement,
  updateExpense,
} from "@/services/split-ledger";
import { amountText } from "../views";
import { defineTool, idArg, workspaceIdArg } from "../tool-kit";

/**
 * Split bills — groups of people sharing costs, outside every workspace. Over
 * MCP people are added **by name only**: inviting by email sends mail, which
 * stays in the app. Nothing here deletes an expense, a payment or a person.
 * Listed only on connections that reach the whole account (a connection
 * pinned to one workspace never sees them — `accountWide`).
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DATE, "Use YYYY-MM-DD");
const money = z.number().positive().max(999_999_999.99);

export const listSplitGroupsTool = defineTool({
  name: "list_split_groups",
  title: "List split-bill groups",
  description:
    "Your split-bill groups (shared costs with other people, separate from workspaces), each with its currency, size and your balance (positive = you're owed).",
  kind: "read",
  input: z.object({}),
  async run(ctx) {
    const groups = await listGroups(ctx.user.id);
    return {
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.icon,
        currency: g.currency,
        people: g.peopleCount,
        youCreatedIt: g.isCreator,
        yourBalance: amountText(g.myNetMinor, g.currency),
        settledUp: g.myOpenPayments === 0,
      })),
    };
  },
});

export const getSplitGroupTool = defineTool({
  name: "get_split_group",
  title: "Open a split-bill group",
  description:
    "A group's people (with member ids and balances), who should pay whom to settle up, and its latest expenses. Member ids are what add_split_expense and record_split_settlement take.",
  kind: "read",
  input: z.object({ groupId: idArg("group"), expenses: z.number().int().min(0).max(50).default(20) }),
  async run(ctx, args) {
    const detail = await getGroupDetail(ctx.user.id, args.groupId);
    const cur = detail.group.currency;
    const names = new Map(detail.members.map((m) => [m.id, m.name]));
    const expenses = args.expenses > 0 ? await listExpenses(ctx.user.id, args.groupId, { limit: args.expenses, offset: 0 }) : null;
    ctx.touch(`split:${detail.group.id}`);
    return {
      group: { id: detail.group.id, name: detail.group.name, icon: detail.group.icon, currency: cur },
      youAre: detail.me.memberId,
      members: detail.members.map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        nameOnly: m.nameOnly,
        isYou: m.isYou,
        balance: amountText(m.netMinor, cur),
      })),
      settleUp: detail.suggestions.map((s) => ({
        from: { id: s.fromMemberId, name: names.get(s.fromMemberId) ?? null },
        to: { id: s.toMemberId, name: names.get(s.toMemberId) ?? null },
        amount: amountText(s.amountMinor, cur),
      })),
      expenses: expenses?.items.map((e) => ({
        id: e.id,
        title: e.title,
        amount: amountText(e.amountMinor, cur),
        occurredOn: e.occurredOn,
        splitType: e.splitType,
        paidBy: e.payers.map((p) => ({ name: p.name, amount: amountText(p.amountMinor, cur) })),
        shares: e.shares.map((s) => ({ memberId: s.memberId, name: s.name, amount: amountText(s.amountMinor, cur) })),
        yourShare: e.myShare ? amountText(e.myShare.amountMinor, cur) : null,
        canEdit: e.canEdit,
      })),
      totalExpenses: expenses?.total ?? null,
    };
  },
});

const namesArg = z
  .array(z.string().trim().min(1).max(40))
  .max(49)
  .describe("People to add by name (no email — nobody is contacted)");

export const createSplitGroupTool = defineTool({
  name: "create_split_group",
  title: "Create a split-bill group",
  description:
    "Start a split-bill group with you in it, optionally adding people by name. Up to 50 people; one currency per group. Inviting people by email is done in the app.",
  kind: "write",
  input: z.object({
    name: z.string().trim().min(1).max(40),
    currency: z.string().length(3).describe("ISO code, e.g. INR or USD"),
    icon: z.string().trim().max(16).optional(),
    people: namesArg.default([]),
  }),
  async run(ctx, args) {
    const result = await createGroup(ctx.user, {
      name: args.name,
      icon: args.icon,
      currency: args.currency.toUpperCase(),
      members: args.people.map((name) => ({ name, email: "" })),
    });
    ctx.touch(`split:${result.id}`);
    return { groupId: result.id, added: result.added.map((a) => ({ memberId: a.memberId, status: a.status })) };
  },
});

export const addSplitMembersTool = defineTool({
  name: "add_split_members",
  title: "Add people to a group",
  description: "Add people to a split-bill group by name. Nobody is emailed; email invites are sent from the app.",
  kind: "write",
  input: z.object({ groupId: idArg("group"), people: namesArg.min(1) }),
  async run(ctx, args) {
    const result = await addMembers(ctx.user.id, args.groupId, {
      members: args.people.map((name) => ({ name, email: "" })),
    });
    ctx.touch(`split:${args.groupId}`);
    return { added: result.added.map((a) => ({ memberId: a.memberId, status: a.status })) };
  },
});

/** One expense, as the app's form sends it: who paid, and how it divides. */
const expenseArgs = {
  title: z.string().trim().min(1).max(40),
  amount: money.describe("Total, in the group's currency (major units)"),
  occurredOn: day,
  paidBy: z.string().uuid().optional().describe("Member who paid it all"),
  payers: z
    .array(z.object({ memberId: z.string().uuid(), amount: money.optional() }))
    .max(50)
    .optional()
    .describe("Several payers: amounts for all (adding up to amount) or none (paid evenly)"),
  splitType: z.enum(["equal", "exact", "percent"]),
  memberIds: z.array(z.string().uuid()).max(50).optional().describe("equal: who it's divided between"),
  shares: z
    .array(z.object({ memberId: z.string().uuid(), amount: z.number().min(0).optional(), percent: z.number().min(0).max(100).optional() }))
    .max(50)
    .optional()
    .describe("exact: an amount per person; percent: a percent per person (adding to 100)"),
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- only its type is used
const expenseShape = z.object(expenseArgs);
type ExpenseArgs = z.output<typeof expenseShape>;

function expenseBody(a: ExpenseArgs): Record<string, unknown> {
  const base = { title: a.title, amount: a.amount, occurredOn: a.occurredOn, paidBy: a.paidBy, payers: a.payers };
  if (a.splitType === "equal") return { ...base, splitType: "equal", memberIds: a.memberIds };
  if (a.splitType === "exact") {
    return { ...base, splitType: "exact", shares: a.shares?.map((s) => ({ memberId: s.memberId, amount: s.amount })) };
  }
  return { ...base, splitType: "percent", shares: a.shares?.map((s) => ({ memberId: s.memberId, percent: s.percent })) };
}

export const addSplitExpenseTool = defineTool({
  name: "add_split_expense",
  title: "Add a shared expense",
  description:
    "Add an expense to a split-bill group: what it was, the total, who paid (paidBy, or payers), and how it divides — equal between memberIds, exact amounts, or percents. Member ids come from get_split_group.",
  kind: "write",
  input: z.object({ groupId: idArg("group"), ...expenseArgs }),
  async run(ctx, args) {
    const { groupId, ...rest } = args;
    const { id } = await createExpense(ctx.user.id, groupId, expenseBody(rest));
    ctx.touch(`split:${groupId}`, `split-expense:${id}`);
    const { expense, currency } = await getExpense(ctx.user.id, groupId, id);
    return { expenseId: id, title: expense.title, amount: amountText(expense.amountMinor, currency), currency };
  },
});

export const updateSplitExpenseTool = defineTool({
  name: "update_split_expense",
  title: "Edit a shared expense",
  description: "Replace a split-bill expense with corrected details (send the whole expense, as for add_split_expense).",
  kind: "write",
  idempotent: true,
  input: z.object({ groupId: idArg("group"), expenseId: idArg("expense"), ...expenseArgs }),
  async run(ctx, args) {
    const { groupId, expenseId, ...rest } = args;
    await updateExpense(ctx.user.id, groupId, expenseId, expenseBody(rest));
    ctx.touch(`split:${groupId}`, `split-expense:${expenseId}`);
    const { expense, currency } = await getExpense(ctx.user.id, groupId, expenseId);
    return { expenseId, title: expense.title, amount: amountText(expense.amountMinor, currency), currency };
  },
});

export const recordSplitSettlementTool = defineTool({
  name: "record_split_settlement",
  title: "Record a payment back",
  description: "Record that one member paid another back (settling up), in the group's currency.",
  kind: "write",
  input: z.object({
    groupId: idArg("group"),
    fromMemberId: z.string().uuid().describe("Who paid"),
    toMemberId: z.string().uuid().describe("Who received it"),
    amount: money,
    settledOn: day,
  }),
  async run(ctx, args) {
    const { groupId, ...body } = args;
    const { id } = await recordSettlement(ctx.user.id, groupId, body);
    ctx.touch(`split:${groupId}`, `split-settlement:${id}`);
    return { settlementId: id };
  },
});

export const addShareToWorkspaceTool = defineTool({
  name: "add_split_share_to_workspace",
  title: "Add my share to a workspace",
  description:
    "Copy your share of a split-bill expense into a workspace as an ordinary expense transaction (budgets count it), in a profile you can edit. amount, when given, is in the workspace's currency — needed when the group uses another currency.",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    groupId: idArg("group"),
    expenseId: idArg("expense"),
    profileId: z.string().uuid(),
    categoryId: z.string().uuid().nullable().optional(),
    title: z.string().trim().max(40).optional(),
    occurredOn: day.optional(),
    amount: money.optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, groupId, expenseId, ...body } = args;
    void _ws;
    const result = await addShareToWorkspace(ctx.user.id, ws, groupId, expenseId, body);
    ctx.touch(`split-expense:${expenseId}`);
    return result;
  },
});

export const SPLIT_TOOLS = [
  listSplitGroupsTool,
  getSplitGroupTool,
  createSplitGroupTool,
  addSplitMembersTool,
  addSplitExpenseTool,
  updateSplitExpenseTool,
  recordSplitSettlementTool,
  addShareToWorkspaceTool,
].map((tool) => ({ ...tool, accountWide: true as const }));
