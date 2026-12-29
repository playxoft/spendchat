import { getBestPlanForUser } from "@/lib/entitlements";
import { ApiError } from "@/lib/errors";
import { describeError, logger } from "@/lib/logger";
import { setLogContext } from "@/lib/log-context";
import { isUploadSecret } from "@/lib/mcp/tokens";
import { startRateLimit } from "@/lib/rate-limit";
import { isR2Configured } from "@/lib/r2";
import { withRequestContext } from "@/lib/request-context";
import { FILE_MAX_BYTES } from "@/lib/validation";
import { createAttachments } from "@/services/attachments";
import { uploadVaultFiles } from "@/services/files";
import { claimUploadTicket, recordActivity, releaseUploadTicket, uploadOwner } from "@/services/mcp-runtime";

/**
 * PUT (or POST) /api/mcp/upload/<secret> — where an agent sends a file after
 * `create_upload_link`: the raw bytes as the body (`curl -T file URL`), or a
 * multipart form with one file (`curl -F file=@file URL`). The link fixed the
 * destination and the name; it works once, for 15 minutes, up to 5 MB, and
 * goes through the same service (type checks, storage quota, access) as an
 * upload in the app. Answers JSON either way, for the agent to read.
 */
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ secret: string }> };

function reply(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

/** Room for a multipart form's boundaries and part headers around the file. */
const MULTIPART_OVERHEAD = 64 * 1024;

/** The body's bytes, never more than `max` read — a missing or false Content-Length can't get past it. */
async function streamCapped(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | "too_large" | "empty"> {
  if (!request.body) return "empty";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(value);
  }
  if (total === 0) return "empty";
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function readCapped(request: Request): Promise<{ bytes: ArrayBuffer; type: string | null; name: string | null } | "too_large" | "empty"> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > FILE_MAX_BYTES + MULTIPART_OVERHEAD) return "too_large";
  const contentType = request.headers.get("content-type");
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? null;
  const multipart = type === "multipart/form-data";
  const raw = await streamCapped(request, multipart ? FILE_MAX_BYTES + MULTIPART_OVERHEAD : FILE_MAX_BYTES);
  if (typeof raw === "string") return raw;
  if (multipart) {
    // Parsed from the capped bytes, never from the open request stream.
    const form = await new Response(raw, { headers: { "content-type": contentType! } }).formData().catch(() => null);
    if (!form) return "empty";
    const file = [...form.values()].find((v): v is File => typeof v === "object" && v !== null && "arrayBuffer" in v);
    if (!file) return "empty";
    if (file.size > FILE_MAX_BYTES) return "too_large";
    return { bytes: await file.arrayBuffer(), type: file.type || null, name: file.name || null };
  }
  return { bytes: raw.buffer, type: type === "application/octet-stream" || type === "application/x-www-form-urlencoded" ? null : type, name: null };
}

async function handler(request: Request, ctx: Ctx): Promise<Response> {
  const { secret } = await ctx.params;
  if (!isUploadSecret(secret)) return reply({ ok: false, error: "This upload link isn't valid.", code: "not_found" }, 404);
  if (!isR2Configured()) return reply({ ok: false, error: "File storage isn't set up on this server.", code: "storage_unavailable" }, 503);

  return withRequestContext("mcp", async () => {
    const ticket = await claimUploadTicket(secret);
    if (!ticket) {
      return reply({ ok: false, error: "This upload link has expired or was already used — ask for a new one with create_upload_link.", code: "link_expired" }, 404);
    }
    setLogContext({ userId: ticket.userId, workspaceId: ticket.workspaceId });
    const started = Date.now();
    let stored = false;
    try {
      const owner = await uploadOwner(ticket.userId);
      if (!owner) throw new ApiError(404, "not_found", "This upload link's account no longer exists.");
      await startRateLimit(owner.id, "create").enforce(() => getBestPlanForUser(owner.id));

      const body = await readCapped(request);
      if (body === "too_large") throw new ApiError(413, "too_large", "Files are at most 5 MB.");
      if (body === "empty") throw new ApiError(400, "bad_request", "No file in the request — send the file's bytes as the body (curl -T ./file URL).");

      const upload = {
        fileName: ticket.fileName,
        contentType: ticket.contentType ?? body.type,
        bytes: body.bytes,
        size: body.bytes.byteLength,
      };
      let result: Record<string, unknown>;
      let target: string;
      if (ticket.target === "attachment") {
        const [a] = await createAttachments(owner.id, ticket.workspaceId, ticket.transactionId!, [upload]);
        target = `attachment:${a!.id}`;
        result = { attached: { attachmentId: a!.id, transactionId: ticket.transactionId, fileName: a!.fileName, sizeBytes: a!.sizeBytes } };
      } else {
        const [f] = await uploadVaultFiles(
          owner.id,
          ticket.workspaceId,
          { profileId: ticket.profileId!, folderId: ticket.folderId, description: ticket.description },
          [upload],
        );
        target = `file:${f!.id}`;
        result = { stored: { fileId: f!.id, name: f!.name, profileId: f!.profileId, folderId: f!.folderId, sizeBytes: f!.sizeBytes } };
      }
      stored = true;
      await recordActivity({
        userId: owner.id,
        connectionId: ticket.connectionId,
        workspaceId: ticket.workspaceId,
        tool: "upload_link",
        access: "write",
        ok: true,
        errorCode: null,
        targets: [target],
        durationMs: Date.now() - started,
      }).catch(() => {});
      return reply({ ok: true, ...result }, 201);
    } catch (err) {
      // Nothing was stored, so the link can be tried again until it expires.
      if (!stored) await releaseUploadTicket(ticket.id).catch(() => {});
      if (err instanceof ApiError) {
        return reply({ ok: false, error: err.message, code: err.code }, err.status);
      }
      logger.error(`MCP upload link failed: ${describeError(err)}`, { event: "mcp.upload_failed", error: err });
      return reply({ ok: false, error: "The upload failed on SpendChat's side. Try again.", code: "internal_error" }, 500);
    }
  });
}

export const PUT = handler;
export const POST = handler;
