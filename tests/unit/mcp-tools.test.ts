import { describe, expect, it } from "vitest";
import { ALL_TOOLS, toolsFor } from "@/lib/mcp/tools";
import { describeTool } from "@/lib/mcp/tool-kit";
import { TOOL_ACTIVITY_LABELS } from "@/lib/mcp/tool-labels";
import { serverInstructions } from "@/lib/mcp/server";
import { MCP_CAPABILITIES } from "@/lib/mcp/capabilities";

/**
 * The MCP tool list is a promise to the owner: "almost all features, but no
 * sensitive operations". These tests pin it.
 */

/** Words that would mean a tool does something MCP must never do. */
const FORBIDDEN = [
  /account/,
  /billing|checkout|subscription|plan_change|promo|redeem|topup/,
  /member(?!s_to)|invite|role|permission|access|override/,
  /share_link|file_share|invoice_share|publish/,
  /send|email/,
  /empty_trash|delete_forever|purge|destroy|delete_all/,
  /delete_(space|profile|workspace|invoice|client|seller|attachment|split|group|expense|settlement)/,
  /currency/,
  /connection|admin/,
  /ask|parse|transcribe/,
];

describe("MCP tools", () => {
  it("have unique names, a description, an object input schema and an activity label", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of ALL_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(tool.description.length).toBeGreaterThan(20);
      const d = describeTool(tool);
      expect(d.inputSchema.type).toBe("object");
      expect(d.inputSchema).not.toHaveProperty("$schema");
      // uuid regexes are stripped beside format: uuid.
      expect(JSON.stringify(d.inputSchema)).not.toContain("[0-9a-fA-F]{8}");
      expect(TOOL_ACTIVITY_LABELS[tool.name], `label for ${tool.name}`).toBeTruthy();
    }
  });

  it("include nothing sensitive", () => {
    for (const tool of ALL_TOOLS) {
      for (const pattern of FORBIDDEN) {
        // `add_split_members` adds people by name only; `use_workspace` and the
        // overview are not about access control.
        if (tool.name === "add_split_members" && pattern.source.startsWith("member")) continue;
        expect(tool.name, `${tool.name} matches ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("cover the core areas", () => {
    const names = new Set(ALL_TOOLS.map((t) => t.name));
    for (const n of [
      "list_workspaces",
      "use_workspace",
      "add_transactions",
      "list_transactions",
      "delete_transactions",
      "restore_from_trash",
      "upload_file",
      "create_upload_link",
      "create_budget",
      "create_invoice",
      "mark_invoice_paid",
      "add_split_expense",
    ]) {
      expect(names.has(n), n).toBe(true);
    }
  });

  it("mark reads read-only and deletes destructive", () => {
    for (const tool of ALL_TOOLS) {
      const d = describeTool(tool);
      expect(d.annotations?.readOnlyHint).toBe(tool.kind === "read");
      if (/^(delete|void)_/.test(tool.name)) expect(d.annotations?.destructiveHint, tool.name).toBe(true);
      if (tool.name.startsWith("list_") || tool.name.startsWith("get_")) expect(tool.kind, tool.name).toBe("read");
    }
  });

  it("offer a read-only connection read tools only, and a pinned one no split bills", () => {
    const readOnly = toolsFor({ access: "read", workspaceId: null });
    expect(readOnly.length).toBeGreaterThan(10);
    expect(readOnly.every((t) => t.kind === "read")).toBe(true);

    const pinned = toolsFor({ access: "write", workspaceId: "00000000-0000-4000-8000-000000000001" });
    expect(pinned.some((t) => t.name.includes("split"))).toBe(false);
    expect(pinned.some((t) => t.name === "add_transactions")).toBe(true);

    expect(toolsFor({ access: "write", workspaceId: null })).toHaveLength(ALL_TOOLS.length);
  });

  it("are all described in the public guide, each once", () => {
    const listed = MCP_CAPABILITIES.flatMap((g) => g.tools);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());
  });

  it("tell the model about its connection", () => {
    expect(serverInstructions("read", true)).toContain("read-only");
    expect(serverInstructions("read", true)).toContain("one workspace");
    expect(serverInstructions("write", false)).toContain("list_workspaces");
    expect(serverInstructions("write", false)).toContain("trash");
  });
});
