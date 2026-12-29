/**
 * How each MCP tool reads in the activity feed (Settings → AI connections):
 * what the connected app did, in the past tense. Pure and client-safe; every
 * tool in `lib/mcp/tools` must have one (`tests/unit/mcp-tools.test.ts`).
 */
export const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  list_workspaces: "Listed your workspaces",
  use_workspace: "Switched workspace",
  get_workspace_overview: "Read the workspace overview",
  list_transactions: "Read transactions",
  get_transaction: "Opened a transaction",
  add_transactions: "Added transactions",
  update_transaction: "Edited a transaction",
  update_transactions: "Edited transactions in bulk",
  delete_transactions: "Moved transactions to the trash",
  list_trash: "Looked in the trash",
  restore_from_trash: "Restored from the trash",
  get_spending_report: "Made a spending report",
  list_budgets: "Read budgets",
  create_budget: "Created a budget",
  update_budget: "Changed a budget",
  delete_budget: "Deleted a budget",
  create_category: "Created a category",
  update_category: "Renamed a category",
  delete_category: "Deleted a category",
  create_tag: "Created a tag",
  update_tag: "Renamed a tag",
  delete_tag: "Deleted a tag",
  create_space: "Created a space",
  update_space: "Renamed a space",
  create_profile: "Created a profile",
  update_profile: "Renamed a profile",
  move_profile_to_space: "Moved a profile",
  list_files: "Listed files",
  get_file: "Opened a file",
  upload_file: "Uploaded a file",
  create_upload_link: "Made an upload link",
  upload_link: "Uploaded a file by link",
  create_folder: "Created a folder",
  update_folder: "Renamed or moved a folder",
  update_file: "Renamed or moved a file",
  delete_files: "Moved files to the trash",
  list_invoices: "Read invoices",
  get_invoice: "Opened an invoice",
  create_invoice: "Drafted an invoice",
  update_invoice: "Edited an invoice",
  finalise_invoice: "Finalised an invoice",
  mark_invoice_paid: "Marked an invoice paid",
  void_invoice: "Voided an invoice",
  convert_quote_to_invoice: "Turned a quote into an invoice",
  list_invoice_contacts: "Read clients and business details",
  save_invoice_client: "Saved a client",
  save_invoice_seller: "Saved business details",
  list_split_groups: "Read split-bill groups",
  get_split_group: "Opened a split-bill group",
  create_split_group: "Created a split-bill group",
  add_split_members: "Added people to a group",
  add_split_expense: "Added a shared expense",
  update_split_expense: "Edited a shared expense",
  record_split_settlement: "Recorded a payment back",
  add_split_share_to_workspace: "Added a share to a workspace",
};

export function toolActivityLabel(tool: string): string {
  return TOOL_ACTIVITY_LABELS[tool] ?? tool.replace(/_/g, " ");
}

/** The apps people connect, by what `initialize` calls itself, as a person would name them. */
export function clientLabel(raw: string | null): string | null {
  if (!raw || raw === "unknown") return null;
  const c = raw.toLowerCase();
  if (c.includes("claude-code") || c === "claude code") return "Claude Code";
  if (c.includes("claude")) return "Claude";
  if (c.includes("openai") || c.includes("chatgpt")) return "ChatGPT";
  if (c.includes("codex")) return "Codex";
  if (c.includes("cursor")) return "Cursor";
  if (c.includes("vscode") || c.includes("visual studio code")) return "VS Code";
  if (c.includes("windsurf")) return "Windsurf";
  if (c.includes("inspector")) return "MCP Inspector";
  return raw.slice(0, 40);
}
