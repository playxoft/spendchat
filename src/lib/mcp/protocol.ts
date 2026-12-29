/**
 * The Model Context Protocol's JSON-RPC layer, as one pure function: a parsed
 * request body in, the responses out. No transport, no database, no auth —
 * `lib/mcp/server.ts` wraps it in Streamable HTTP and supplies the tools.
 *
 * Written by hand rather than with the SDK on purpose: we only serve tools
 * (no resources, prompts, sampling or server-to-client streams), and this is
 * small enough to read in one sitting, runs unchanged on Workers, and is
 * tested directly (`tests/unit/mcp-protocol.test.ts`).
 *
 * Tool failures are results with `isError: true`, not JSON-RPC errors, so the
 * model sees the message and can correct itself; JSON-RPC errors are for
 * malformed requests, unknown methods and unknown tools — as the spec says.
 */

/** Newest first. A client asking for one of these gets it back; any other gets the newest. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export type JsonRpcId = string | number;

export type JsonRpcError = { code: number; message: string; data?: unknown };

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId | null; error: JsonRpcError };

/** JSON-RPC's own error codes. */
export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export type ToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type ToolDescriptor = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
};

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolCallResult = { content: ContentBlock[]; isError?: boolean };

/** Thrown by `callTool` for a protocol-level failure (unknown tool, bad params shape). */
export class McpProtocolError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "McpProtocolError";
    this.code = code;
    this.data = data;
  }
}

export type InitializeInfo = { protocolVersion: string; clientName: string | null; clientVersion: string | null };

/** What the transport hands the protocol: the server's identity and its tools. */
export interface McpServerSpec {
  serverInfo: { name: string; title?: string; version: string };
  instructions?: string;
  listTools(): ToolDescriptor[];
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
  onInitialize?(info: InitializeInfo): void;
}

/** The most messages one POST may carry (JSON-RPC batches were dropped in 2025-06-18; older clients may still send them). */
export const MAX_BATCH = 20;

export type HandledBody = {
  /** Responses to send, in order; empty when the body held only notifications. */
  responses: JsonRpcResponse[];
  /** Whether the body was an array (answer with an array). */
  batch: boolean;
  /** The negotiated version, when the body held an `initialize`. */
  initialized: InitializeInfo | null;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isId(v: unknown): v is JsonRpcId {
  return typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
}

function errorResponse(id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

/** The version to answer `initialize` with. */
export function negotiateVersion(requested: unknown): string {
  return typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
}

/**
 * Handle one message. Returns null for anything that gets no answer: a
 * notification, or a response to a request we never sent.
 */
async function handleMessage(
  message: unknown,
  server: McpServerSpec,
  onInit: (info: InitializeInfo) => void,
): Promise<JsonRpcResponse | null> {
  if (!isObject(message) || message.jsonrpc !== "2.0") {
    return errorResponse(isObject(message) && isId(message.id) ? message.id : null, RPC.invalidRequest, "Not a JSON-RPC 2.0 message");
  }
  const { id, method, params } = message;
  // A response from the client (we never send requests, so there's nothing to match it to).
  if (method === undefined && ("result" in message || "error" in message)) return null;
  if (typeof method !== "string") {
    return errorResponse(isId(id) ? id : null, RPC.invalidRequest, "Missing method");
  }
  // Notifications (no id) never get an answer — not even an error.
  if (id === undefined) return null;
  if (!isId(id)) return errorResponse(null, RPC.invalidRequest, "The id must be a string or a number");
  if (params !== undefined && !isObject(params)) {
    return errorResponse(id, RPC.invalidParams, "params must be an object");
  }
  const p = params ?? {};

  try {
    switch (method) {
      case "initialize": {
        const client = isObject(p.clientInfo) ? p.clientInfo : {};
        const info: InitializeInfo = {
          protocolVersion: negotiateVersion(p.protocolVersion),
          clientName: typeof client.name === "string" ? client.name.slice(0, 80) : null,
          clientVersion: typeof client.version === "string" ? client.version.slice(0, 40) : null,
        };
        onInit(info);
        server.onInitialize?.(info);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: info.protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: server.serverInfo,
            ...(server.instructions ? { instructions: server.instructions } : {}),
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: server.listTools() } };
      case "tools/call": {
        if (typeof p.name !== "string" || !p.name) {
          return errorResponse(id, RPC.invalidParams, "tools/call needs a tool name");
        }
        if (p.arguments !== undefined && !isObject(p.arguments)) {
          return errorResponse(id, RPC.invalidParams, "Tool arguments must be an object");
        }
        const result = await server.callTool(p.name, (p.arguments as Record<string, unknown> | undefined) ?? {});
        return { jsonrpc: "2.0", id, result };
      }
      // Not offered (no capability declared), but some clients ask anyway: an
      // empty list reads better in their logs than an error.
      case "resources/list":
        return { jsonrpc: "2.0", id, result: { resources: [] } };
      case "resources/templates/list":
        return { jsonrpc: "2.0", id, result: { resourceTemplates: [] } };
      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: [] } };
      case "logging/setLevel":
        return { jsonrpc: "2.0", id, result: {} };
      default:
        return errorResponse(id, RPC.methodNotFound, `Method not found: ${method}`);
    }
  } catch (err) {
    if (err instanceof McpProtocolError) return errorResponse(id, err.code, err.message, err.data);
    return errorResponse(id, RPC.internalError, "Internal error");
  }
}

/**
 * Handle a parsed POST body: one message or a batch. Messages in a batch run
 * one after another, in order (a tool call may depend on the one before it).
 */
export async function handleJsonRpcBody(body: unknown, server: McpServerSpec): Promise<HandledBody> {
  let initialized: InitializeInfo | null = null;
  const onInit = (info: InitializeInfo) => {
    initialized = info;
  };
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return { responses: [errorResponse(null, RPC.invalidRequest, "Empty batch")], batch: false, initialized };
    }
    if (body.length > MAX_BATCH) {
      return {
        responses: [errorResponse(null, RPC.invalidRequest, `At most ${MAX_BATCH} messages per request`)],
        batch: false,
        initialized,
      };
    }
    const responses: JsonRpcResponse[] = [];
    for (const message of body) {
      const response = await handleMessage(message, server, onInit);
      if (response) responses.push(response);
    }
    return { responses, batch: true, initialized };
  }
  const response = await handleMessage(body, server, onInit);
  return { responses: response ? [response] : [], batch: false, initialized };
}

/** A tool result carrying JSON, for the model to read. Compact: every byte is a token. */
export function jsonResult(data: unknown): ToolCallResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

/** A tool failure the model should read and act on. */
export function errorResult(message: string, code?: string): ToolCallResult {
  return { content: [{ type: "text", text: code ? `${message} (${code})` : message }], isError: true };
}
