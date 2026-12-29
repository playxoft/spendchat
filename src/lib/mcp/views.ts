import { getCurrency } from "@/lib/currencies";
import type { AttachmentDTO } from "@/lib/attachments";
import type { TransactionRow } from "@/lib/queries";

/**
 * What MCP tools hand back, shaped for a model to read: amounts as decimal
 * strings in the workspace's currency (named once, beside them), names next to
 * ids so the model can talk about them, and nothing a person didn't need — no
 * other members' email addresses, no storage keys, no internal timestamps.
 */

/** Minor units → "1234.50" in `currency`'s own decimals. */
export function amountText(minor: number, currency: string): string {
  const decimals = getCurrency(currency).decimals;
  return (minor / 10 ** decimals).toFixed(decimals);
}

export type McpAttachment = {
  id: string;
  fileName: string;
  label: string | null;
  kind: string | null;
  contentType: string;
  sizeBytes: number;
};

export function attachmentView(a: AttachmentDTO): McpAttachment {
  return {
    id: a.id,
    fileName: a.fileName,
    label: a.label,
    kind: a.kind,
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
  };
}

export type McpTransaction = {
  id: string;
  type: "income" | "expense";
  amount: string;
  occurredOn: string;
  title: string | null;
  description: string | null;
  category: { id: string; name: string | null } | null;
  profile: { id: string; name: string | null };
  tags: { id: string; name: string }[];
  attachments: McpAttachment[];
  addedBy: string | null;
};

export function transactionView(row: TransactionRow, currency: string): McpTransaction {
  return {
    id: row.id,
    type: row.type,
    amount: amountText(row.amountMinor, currency),
    occurredOn: row.occurredOn,
    title: row.title || null,
    description: row.description || null,
    category: row.categoryId ? { id: row.categoryId, name: row.categoryName } : null,
    profile: { id: row.profileId, name: row.profileName },
    tags: row.tags.map((t) => ({ id: t.id, name: t.name })),
    attachments: row.attachments.map(attachmentView),
    addedBy: row.userName,
  };
}

/** The `currency` block every money-bearing result carries. */
export function currencyInfo(currency: string): { code: string; symbol: string; decimals: number } {
  const c = getCurrency(currency);
  return { code: c.code, symbol: c.symbol, decimals: c.decimals };
}
