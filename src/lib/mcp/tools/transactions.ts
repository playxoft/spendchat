import "server-only";
import { z } from "zod";
import { ApiError, notFound } from "@/lib/errors";
import { fromMinorUnits } from "@/lib/money";
import {
  countTransactions,
  getCategoryBreakdown,
  getMonthlyTotals,
  getSummary,
  getTransactionById,
  listTransactions,
  type TxnFilters,
} from "@/lib/queries";
import { transactionInputSchema, txnTagIdsSchema } from "@/lib/validation";
import { listCategories } from "@/services/categories";
import { listTxnTags } from "@/services/tags";
import {
  createTransactionId,
  deleteTransactions,
  updateTransaction,
  updateTransactions,
} from "@/services/transactions";
import { listTrashTransactions, listTrashVault, restoreFromTrash } from "@/services/trash";
import { TRASH_DAYS, purgeAt } from "@/lib/trash";
import { amountText, currencyInfo, transactionView } from "../views";
import { defineTool, idArg, workspaceIdArg } from "../tool-kit";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (what: string) => z.string().regex(DATE, "Use YYYY-MM-DD").describe(what);

/** The filters every list/report takes — the web table's, by name. */
const filterArgs = {
  type: z.enum(["income", "expense"]).optional().describe("Only income or only expenses"),
  from: day("First day to include (YYYY-MM-DD)").optional(),
  to: day("Last day to include (YYYY-MM-DD)").optional(),
  categoryId: z.string().uuid().optional().describe("Only this category"),
  profileId: z.string().uuid().optional().describe("Only this profile"),
  tagIds: z.array(z.string().uuid()).max(10).optional().describe("Only transactions with any of these tags"),
  search: z.string().trim().max(100).optional().describe("Text to find in titles and descriptions"),
};

type FilterArgs = { [K in keyof typeof filterArgs]?: z.output<(typeof filterArgs)[K]> };

function toFilters(a: FilterArgs): TxnFilters {
  return {
    type: a.type,
    from: a.from,
    to: a.to,
    categoryId: a.categoryId,
    profileId: a.profileId,
    tagIds: a.tagIds?.length ? a.tagIds : undefined,
    search: a.search || undefined,
  };
}

const PAGE_MAX = 100;

export const listTransactionsTool = defineTool({
  name: "list_transactions",
  title: "List transactions",
  description:
    "Income and expenses in the workspace, newest first, with category, profile, tags and attachments. Filter by type, date range, category, profile, tags or text; page with limit/offset (total says how many match). Amounts are decimal strings in the workspace currency.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    ...filterArgs,
    limit: z.number().int().min(1).max(PAGE_MAX).default(50).describe(`Rows to return (1–${PAGE_MAX})`),
    offset: z.number().int().min(0).max(100_000).default(0),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const filters = toFilters(args);
    const [rows, total] = await Promise.all([
      listTransactions(ctx.user.id, ws.id, { ...filters, limit: args.limit, offset: args.offset }),
      countTransactions(ctx.user.id, ws.id, filters),
    ]);
    return {
      currency: currencyInfo(ws.currency),
      total,
      offset: args.offset,
      hasMore: args.offset + rows.length < total,
      transactions: rows.map((r) => transactionView(r, ws.currency)),
    };
  },
});

export const getTransactionTool = defineTool({
  name: "get_transaction",
  title: "Get a transaction",
  description: "One transaction by id, with its attachments (use get_file with an attachmentId to read one).",
  kind: "read",
  input: z.object({ workspaceId: workspaceIdArg, transactionId: idArg("transaction") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const row = await getTransactionById(ctx.user.id, ws.id, args.transactionId);
    if (!row) throw notFound("Transaction not found");
    ctx.touch(`txn:${row.id}`);
    return { currency: currencyInfo(ws.currency), transaction: transactionView(row, ws.currency) };
  },
});

/** One new transaction — the app's own input, field for field. */
const newTransaction = transactionInputSchema.omit({ note: true });

export const ADD_TRANSACTIONS_MAX = 50;

export const addTransactionsTool = defineTool({
  name: "add_transactions",
  title: "Add transactions",
  description: `Add 1–${ADD_TRANSACTIONS_MAX} income or expense entries. Amounts are in the workspace currency, in major units (12.50, not 1250). Use category, profile and tag ids from get_workspace_overview; without a profileId the entry goes to the workspace's first profile you can edit; a profileId you can't add to fails that item. Each item is added on its own: the result lists what was created and what failed and why.`,
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    items: z.array(newTransaction).min(1).max(ADD_TRANSACTIONS_MAX),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const created: ReturnType<typeof transactionView>[] = [];
    const failed: { index: number; error: string }[] = [];
    // The app's create quietly drops a category or tag id from another
    // workspace; a model that kept ids from the wrong one should hear about it.
    const needsIds = args.items.some((i) => i.categoryId || i.tagIds?.length);
    const [categoryIds, tagIds] = needsIds
      ? await Promise.all([listCategories(ws.id), listTxnTags(ws.id)]).then(
          ([cs, ts]) => [new Set(cs.map((c) => c.id)), new Set(ts.map((t) => t.id))] as const,
        )
      : [new Set<string>(), new Set<string>()];
    for (const [index, item] of args.items.entries()) {
      if (item.categoryId && !categoryIds.has(item.categoryId)) {
        failed.push({ index, error: "categoryId isn't a category of this workspace (see get_workspace_overview)" });
        continue;
      }
      if (item.tagIds?.some((id) => !tagIds.has(id))) {
        failed.push({ index, error: "A tagId isn't a tag of this workspace (see get_workspace_overview)" });
        continue;
      }
      try {
        // A named profile is honoured or refused — never swapped for another one.
        const { id } = await createTransactionId(
          ctx.user.id,
          ws.id,
          item,
          { currency: ws.currency, locale: ws.locale },
          { strictProfile: Boolean(item.profileId) },
        );
        ctx.touch(`txn:${id}`);
        const row = await getTransactionById(ctx.user.id, ws.id, id);
        if (row) created.push(transactionView(row, ws.currency));
      } catch (err) {
        // One profile the person can't add to fails that item only.
        if (err instanceof ApiError && err.code === "forbidden" && item.profileId) {
          failed.push({ index, error: `${err.message} (profileId ${item.profileId})` });
          continue;
        }
        // A plan or permission refusal applies to every item alike: stop rather than repeat it 50 times.
        if (err instanceof ApiError && (err.status === 403 || err.status === 429)) {
          if (created.length === 0) throw err;
          failed.push({ index, error: err.message });
          break;
        }
        failed.push({ index, error: err instanceof ApiError ? err.message : "Couldn't add this one" });
      }
    }
    return { currency: currencyInfo(ws.currency), created, failed };
  },
});

export const updateTransactionTool = defineTool({
  name: "update_transaction",
  title: "Edit a transaction",
  description:
    "Change one transaction. Send only the fields to change; the rest stay as they are. categoryId: null makes it uncategorised; tagIds replaces its tags (send [] to clear).",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    transactionId: idArg("transaction"),
    type: z.enum(["income", "expense"]).optional(),
    amount: z.number().positive().max(999_999_999.99).optional().describe("Major units, e.g. 12.50"),
    occurredOn: day("YYYY-MM-DD").optional(),
    title: z.string().max(40).optional(),
    description: z.string().max(150).optional(),
    categoryId: z.string().uuid().nullable().optional(),
    profileId: z.string().uuid().optional().describe("Move it to another profile you can edit"),
    tagIds: txnTagIdsSchema.optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const existing = await getTransactionById(ctx.user.id, ws.id, args.transactionId);
    if (!existing) throw notFound("Transaction not found");
    // The service takes a whole transaction; fill what wasn't sent from the row.
    const merged = {
      type: args.type ?? existing.type,
      amount: args.amount ?? fromMinorUnits(existing.amountMinor, ws.currency),
      occurredOn: args.occurredOn ?? existing.occurredOn,
      title: args.title ?? existing.title ?? "",
      description: args.description ?? existing.description ?? "",
      categoryId: args.categoryId !== undefined ? args.categoryId : existing.categoryId,
      profileId: args.profileId ?? existing.profileId,
      tagIds: args.tagIds,
    };
    const updated = await updateTransaction(ctx.user.id, ws.id, existing.id, merged);
    if (!updated) throw notFound("Transaction not found");
    ctx.touch(`txn:${updated.id}`);
    return { currency: currencyInfo(ws.currency), transaction: transactionView(updated, ws.currency) };
  },
});

export const updateTransactionsTool = defineTool({
  name: "update_transactions",
  title: "Edit many transactions",
  description:
    "Apply one change to up to 500 transactions at once: move them to a profile, set a category (null = uncategorised), add tags or remove tags. Rows you can't edit are skipped and counted.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    transactionIds: z.array(z.string().uuid()).min(1).max(500),
    profileId: z.string().uuid().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    addTagIds: z.array(z.string().uuid()).max(10).optional(),
    removeTagIds: z.array(z.string().uuid()).max(100).optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { transactionIds, workspaceId: _ws, ...change } = args;
    void _ws;
    const result = await updateTransactions(ctx.user.id, ws.id, { ids: transactionIds, ...change });
    ctx.touch(...transactionIds.slice(0, 10).map((id) => `txn:${id}`));
    return result;
  },
});

export const deleteTransactionsTool = defineTool({
  name: "delete_transactions",
  title: "Move transactions to the trash",
  description:
    "Move up to 100 transactions to the trash. Nothing is deleted for good: they can be restored for 30 days with restore_from_trash, and budgets stop counting them meanwhile.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    transactionIds: z.array(z.string().uuid()).min(1).max(100),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const result = await deleteTransactions(ctx.user.id, ws.id, { ids: args.transactionIds });
    ctx.touch(...result.deletedIds.slice(0, 10).map((id) => `txn:${id}`));
    return { movedToTrash: result.deletedIds, skipped: result.skipped, restorableForDays: TRASH_DAYS };
  },
});

export const listTrashTool = defineTool({
  name: "list_trash",
  title: "List the trash",
  description:
    "What's in the trash and can still be restored: transactions (newest deletions first, up to 100), or files and folders. Items are deleted for good 30 days after they were trashed.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    kind: z.enum(["transactions", "files"]).default("transactions"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    if (args.kind === "files") {
      const vault = await listTrashVault(ctx.user.id, ws.id);
      return {
        folders: vault.folders.map((f) => ({ id: f.id, name: f.name, deletedAt: f.deletedAt, purgeAt: f.purgeAt })),
        files: vault.files.map((f) => ({ id: f.id, name: f.name, sizeBytes: f.sizeBytes, deletedAt: f.deletedAt, purgeAt: f.purgeAt })),
        capped: vault.filesCapped,
      };
    }
    const page = await listTrashTransactions(ctx.user.id, ws.id, { limit: 100 });
    return {
      currency: currencyInfo(ws.currency),
      transactions: page.rows.map((t) => ({
        id: t.id,
        type: t.type,
        amount: amountText(t.amountMinor, ws.currency),
        occurredOn: t.occurredOn,
        title: t.title || null,
        category: t.categoryName,
        profile: t.profileName,
        deletedAt: t.deletedAt.toISOString(),
        purgeAt: purgeAt(t.deletedAt).toISOString(),
        canRestore: t.canRestore,
      })),
      hasMore: page.nextCursor !== null,
    };
  },
});

export const restoreFromTrashTool = defineTool({
  name: "restore_from_trash",
  title: "Restore from the trash",
  description: "Put trashed transactions, files or folders back where they were. Ids come from list_trash.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    transactionIds: z.array(z.string().uuid()).max(500).default([]),
    fileIds: z.array(z.string().uuid()).max(500).default([]),
    folderIds: z.array(z.string().uuid()).max(500).default([]),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const result = await restoreFromTrash(ctx.user.id, ws.id, {
      transactionIds: args.transactionIds,
      fileIds: args.fileIds,
      folderIds: args.folderIds,
      profileIds: [],
    });
    ctx.touch(...args.transactionIds.slice(0, 5).map((id) => `txn:${id}`), ...args.fileIds.slice(0, 5).map((id) => `file:${id}`));
    return result;
  },
});

export const spendingReportTool = defineTool({
  name: "get_spending_report",
  title: "Spending report",
  description:
    "Totals for a period: income, expenses and balance, optionally broken down by category (groupBy: category; type picks income or expense, expense by default) or by month (groupBy: month, from a start date). Use it to answer \"how much did I spend on…\" without paging through transactions.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    ...filterArgs,
    groupBy: z.enum(["none", "category", "month"]).default("none"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const filters = toFilters(args);
    // By month counts from 1 January when no start is given — the totals too, so the two agree.
    if (args.groupBy === "month" && !filters.from) filters.from = `${new Date().getUTCFullYear()}-01-01`;
    const money = (minor: number) => amountText(minor, ws.currency);
    // The totals always show income and expense side by side; `type` only picks the breakdown.
    const summary = await getSummary(ctx.user.id, ws.id, { ...filters, type: undefined });
    const base = {
      currency: currencyInfo(ws.currency),
      period: { from: filters.from ?? null, to: filters.to ?? null },
      income: money(summary.income),
      expense: money(summary.expense),
      balance: money(summary.balance),
    };
    if (args.groupBy === "category") {
      const type = args.type ?? "expense";
      const rows = await getCategoryBreakdown(ctx.user.id, ws.id, type, filters);
      return {
        ...base,
        byCategory: {
          type,
          rows: rows.map((r) => ({ categoryId: r.categoryId, category: r.categoryName ?? "Uncategorised", total: money(r.total) })),
        },
      };
    }
    if (args.groupBy === "month") {
      // Every filter applies (category, tags, search, profile, exact dates), like the totals above.
      const months = await getMonthlyTotals(ctx.user.id, ws.id, { ...filters, type: undefined });
      return {
        ...base,
        byMonth: months.map((m) => ({ month: m.month, income: money(m.income), expense: money(m.expense) })),
      };
    }
    return base;
  },
});

export const TRANSACTION_TOOLS = [
  listTransactionsTool,
  getTransactionTool,
  addTransactionsTool,
  updateTransactionTool,
  updateTransactionsTool,
  deleteTransactionsTool,
  listTrashTool,
  restoreFromTrashTool,
  spendingReportTool,
];
