import { MCP_CONNECTIONS_MAX, MCP_DAILY_CALLS } from "@/lib/plans";

/**
 * What a connected AI app can and can't do, in words — for the public guide
 * (`/docs/mcp`) and the Privacy Policy. Pure and client-safe. Every MCP tool
 * belongs to exactly one group (`tests/unit/mcp-tools.test.ts` checks it
 * against `lib/mcp/tools`), so the guide can't promise a tool that isn't
 * there or hide one that is.
 */
export const MCP_CAPABILITIES: { title: string; summary: string; tools: string[] }[] = [
  {
    title: "Workspaces",
    summary: "See your workspaces and switch between them mid-conversation; read a workspace's profiles, categories, tags and limits.",
    tools: ["list_workspaces", "use_workspace", "get_workspace_overview"],
  },
  {
    title: "Transactions",
    summary: "Add many entries at once, search and filter, edit one or hundreds, move them to the trash and restore them.",
    tools: [
      "list_transactions",
      "get_transaction",
      "add_transactions",
      "update_transaction",
      "update_transactions",
      "delete_transactions",
      "list_trash",
      "restore_from_trash",
    ],
  },
  {
    title: "Reports and budgets",
    summary:
      "Totals by period, category or month, and monthly budgets for the workspace, a space, a profile or a category. Deleting a budget is permanent.",
    tools: ["get_spending_report", "list_budgets", "create_budget", "update_budget", "delete_budget"],
  },
  {
    title: "Organising",
    summary:
      "Create, rename and delete categories and tags (deleting one is permanent: there is no trash for them), create and rename spaces and profiles, and move a profile between spaces shared with the same people.",
    tools: [
      "create_category",
      "update_category",
      "delete_category",
      "create_tag",
      "update_tag",
      "delete_tag",
      "create_space",
      "update_space",
      "create_profile",
      "update_profile",
      "move_profile_to_space",
    ],
  },
  {
    title: "Files and receipts",
    summary:
      "Upload files and receipts (from text, a link, or a one-time upload link for files on your computer), look at receipt images, and organise folders.",
    tools: ["list_files", "get_file", "upload_file", "create_upload_link", "create_folder", "update_folder", "update_file", "delete_files"],
  },
  {
    title: "Invoices and quotes",
    summary: "Draft, edit and finalise invoices and quotes, mark them paid (booking the income), void them, and save clients and business details.",
    tools: [
      "list_invoices",
      "get_invoice",
      "create_invoice",
      "update_invoice",
      "finalise_invoice",
      "mark_invoice_paid",
      "void_invoice",
      "convert_quote_to_invoice",
      "list_invoice_contacts",
      "save_invoice_client",
      "save_invoice_seller",
    ],
  },
  {
    title: "Split bills",
    summary: "Create groups, add people by name, add shared expenses and payments back, and copy your share into a workspace.",
    tools: [
      "list_split_groups",
      "get_split_group",
      "create_split_group",
      "add_split_members",
      "add_split_expense",
      "update_split_expense",
      "record_split_settlement",
      "add_split_share_to_workspace",
    ],
  },
];

/** What no connection can ever do — the sensitive actions stay in the app. */
export const MCP_NEVER: string[] = [
  "Delete your account, or delete transactions or files for good (they go to the trash for 30 days)",
  "Delete spaces or profiles",
  "Buy, change or cancel a plan, or redeem a code",
  "Invite, remove or change the role of anyone, or change who can see a space",
  "Make public share links",
  "Send email — invoices, invitations or anything else",
  "Change a workspace's currency",
  "Make, change or revoke connections",
];

export const MCP_LIMITS = {
  daily: MCP_DAILY_CALLS,
  connections: MCP_CONNECTIONS_MAX,
} as const;
