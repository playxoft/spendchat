import { describe, expect, it, vi } from "vitest";
import {
  LATEST_PROTOCOL_VERSION,
  MAX_BATCH,
  McpProtocolError,
  RPC,
  handleJsonRpcBody,
  negotiateVersion,
  type McpServerSpec,
} from "@/lib/mcp/protocol";

function server(overrides: Partial<McpServerSpec> = {}): McpServerSpec {
  return {
    serverInfo: { name: "spendchat", version: "1.0.0" },
    instructions: "Use the tools.",
    listTools: () => [{ name: "ping_me", description: "d", inputSchema: { type: "object" } }],
    callTool: async (name, args) => {
      if (name !== "ping_me") throw new McpProtocolError(RPC.invalidParams, `Unknown tool: ${name}`);
      return { content: [{ type: "text", text: JSON.stringify({ echo: args }) }] };
    },
    ...overrides,
  };
}

describe("MCP JSON-RPC handling", () => {
  it("answers initialize with the requested version when supported, the newest otherwise", async () => {
    const onInitialize = vi.fn();
    const ok = await handleJsonRpcBody(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "codex", version: "1" } } },
      server({ onInitialize }),
    );
    expect(ok.responses[0]).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "spendchat" }, instructions: "Use the tools." },
    });
    expect(ok.initialized).toEqual({ protocolVersion: "2025-03-26", clientName: "codex", clientVersion: "1" });
    expect(onInitialize).toHaveBeenCalledOnce();

    const future = await handleJsonRpcBody({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } }, server());
    expect(future.responses[0]).toMatchObject({ result: { protocolVersion: LATEST_PROTOCOL_VERSION } });
    expect(negotiateVersion(undefined)).toBe(LATEST_PROTOCOL_VERSION);
  });

  it("lists and calls tools; an unknown tool is a JSON-RPC error", async () => {
    const list = await handleJsonRpcBody({ jsonrpc: "2.0", id: "a", method: "tools/list" }, server());
    expect(list.responses[0]).toMatchObject({ id: "a", result: { tools: [{ name: "ping_me" }] } });

    const call = await handleJsonRpcBody(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping_me", arguments: { x: 1 } } },
      server(),
    );
    expect(call.responses[0]).toMatchObject({ result: { content: [{ type: "text", text: '{"echo":{"x":1}}' }] } });

    const unknown = await handleJsonRpcBody({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } }, server());
    expect(unknown.responses[0]).toMatchObject({ id: 4, error: { code: RPC.invalidParams } });
  });

  it("never answers a notification, and answers unknown methods with method-not-found", async () => {
    const note = await handleJsonRpcBody({ jsonrpc: "2.0", method: "notifications/initialized" }, server());
    expect(note.responses).toEqual([]);
    const unknown = await handleJsonRpcBody({ jsonrpc: "2.0", id: 5, method: "sampling/createMessage" }, server());
    expect(unknown.responses[0]).toMatchObject({ error: { code: RPC.methodNotFound } });
    const ping = await handleJsonRpcBody({ jsonrpc: "2.0", id: 6, method: "ping" }, server());
    expect(ping.responses[0]).toEqual({ jsonrpc: "2.0", id: 6, result: {} });
  });

  it("rejects malformed messages and bad params without throwing", async () => {
    const bad = await handleJsonRpcBody({ id: 1, method: "ping" }, server());
    expect(bad.responses[0]).toMatchObject({ error: { code: RPC.invalidRequest } });
    const badParams = await handleJsonRpcBody({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping_me", arguments: [1] } }, server());
    expect(badParams.responses[0]).toMatchObject({ error: { code: RPC.invalidParams } });
    const crash = await handleJsonRpcBody(
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ping_me" } },
      server({ callTool: async () => { throw new Error("db down"); } }),
    );
    expect(crash.responses[0]).toMatchObject({ error: { code: RPC.internalError, message: "Internal error" } });
  });

  it("handles a batch in order and caps its size", async () => {
    const batch = await handleJsonRpcBody(
      [
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ],
      server(),
    );
    expect(batch.batch).toBe(true);
    expect(batch.responses.map((r) => r.id)).toEqual([1, 2]);
    const huge = await handleJsonRpcBody(Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })), server());
    expect(huge.responses[0]).toMatchObject({ error: { code: RPC.invalidRequest } });
  });
});
