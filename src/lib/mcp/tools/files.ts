import "server-only";
import { z } from "zod";
import { ApiError, badRequest, notFound } from "@/lib/errors";
import { contentDisposition } from "@/lib/files";
import { isR2Configured, readObject, signedGetUrl } from "@/lib/r2";
import { ATTACHMENT_MAX_BYTES, FILE_MAX_BYTES, effectiveContentType, vaultDescriptionSchema } from "@/lib/validation";
import { createAttachments, getAttachmentForDownload } from "@/services/attachments";
import {
  createFolder,
  deleteFile,
  deleteFolder,
  getFileForDownload,
  getVaultWorkingSet,
  keepsFileTrash,
  updateFile,
  updateFolder,
  uploadVaultFiles,
} from "@/services/files";
import { createUploadTicket } from "@/services/mcp-runtime";
import { newUploadSecret, secretHash } from "../tokens";
import { defineTool, RichResult, workspaceIdArg, type McpToolContext } from "../tool-kit";
import { readRemoteFile } from "../remote-file";

/** How long a download link given to the model works. */
const DOWNLOAD_TTL_SECONDS = 300;
/** Inline content (base64 or text) an upload may carry — bigger files go through an upload link or a URL. */
export const INLINE_UPLOAD_MAX_BYTES = 1024 * 1024;
/** The largest image handed back for the model to look at. */
const IMAGE_INLINE_MAX_BYTES = 1024 * 1024;
/** The largest text file handed back as text. */
const TEXT_INLINE_MAX_BYTES = 200 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TEXT_TYPES = new Set(["text/plain", "text/csv", "text/markdown", "application/json"]);

function requireStorage(): void {
  if (!isR2Configured()) throw new ApiError(503, "storage_unavailable", "File storage isn't set up on this server.");
}

function base64ToBytes(raw: string): ArrayBuffer {
  const b64 = raw.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw badRequest("contentBase64 isn't valid base64");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

function textType(fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "csv") return "text/csv";
  if (ext === "md") return "text/markdown";
  if (ext === "json") return "application/json";
  return "text/plain";
}

/* ── Reading ─────────────────────────────────────────────────────────────── */

export const listFilesTool = defineTool({
  name: "list_files",
  title: "List files",
  description:
    "Folders and files in the workspace's Files (the vault), with ids for get_file and update_file. Narrow with profileId and/or folderId (folderId: null = a profile's top level). Receipts attached to transactions are listed separately under transactionFiles.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    profileId: z.string().uuid().optional(),
    folderId: z.string().uuid().nullable().optional().describe("Only this folder's contents; null = top level"),
    search: z.string().trim().max(100).optional().describe("Part of a file or folder name"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const set = await getVaultWorkingSet(ctx.user.id, ws.id, args.profileId);
    const q = args.search?.toLowerCase();
    const inFolder = <T extends { profileId: string }>(items: T[], parent: (t: T) => string | null) =>
      items.filter(
        (t) =>
          (args.folderId === undefined || parent(t) === args.folderId) &&
          (!args.profileId || t.profileId === args.profileId),
      );
    const folders = inFolder(set.folders, (f) => f.parentId).filter((f) => !q || f.name.toLowerCase().includes(q));
    const files = inFolder(set.files, (f) => f.folderId).filter((f) => !q || f.name.toLowerCase().includes(q));
    return {
      folders: folders.map((f) => ({
        id: f.id,
        name: f.name,
        profileId: f.profileId,
        parentId: f.parentId,
        description: f.description,
        system: f.system,
      })),
      files: files.slice(0, 200).map((f) => ({
        id: f.id,
        name: f.name,
        profileId: f.profileId,
        folderId: f.folderId,
        description: f.description,
        contentType: f.contentType,
        sizeBytes: f.sizeBytes,
        createdAt: f.createdAt,
      })),
      transactionFiles: args.folderId === undefined && !q ? set.transactionFiles.slice(0, 50) : undefined,
      truncated: files.length > 200 || set.filesCapped,
      storage: { usedBytes: set.storageUsedBytes },
    };
  },
});

export const getFileTool = defineTool({
  name: "get_file",
  title: "Open a file",
  description:
    "A vault file (fileId) or a transaction's attachment (attachmentId): its details and a download link that works for 5 minutes. With includeContent, an image up to 1 MB comes back as an image you can look at (receipts!), and a text or CSV file up to 200 KB as text.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    fileId: z.string().uuid().optional(),
    attachmentId: z.string().uuid().optional(),
    includeContent: z.boolean().default(false),
  }),
  async run(ctx, args) {
    requireStorage();
    if (!args.fileId === !args.attachmentId) throw badRequest("Pass exactly one of fileId or attachmentId");
    const ws = await ctx.workspace(args.workspaceId);
    let key: string;
    let name: string;
    let contentType: string;
    let sizeBytes: number;
    let meta: Record<string, unknown>;
    if (args.fileId) {
      const row = await getFileForDownload(ctx.user.id, ws.id, args.fileId);
      if (!row) throw notFound("File not found");
      key = row.r2Key;
      name = row.name;
      contentType = effectiveContentType(row.name, row.contentType);
      sizeBytes = row.sizeBytes;
      meta = { fileId: row.id, profileId: row.profileId, folderId: row.folderId, description: row.description };
      ctx.touch(`file:${row.id}`);
    } else {
      const row = await getAttachmentForDownload(ctx.user.id, ws.id, args.attachmentId!);
      if (!row) throw notFound("Attachment not found");
      key = row.r2Key;
      name = row.fileName;
      contentType = row.contentType;
      sizeBytes = row.sizeBytes;
      meta = { attachmentId: row.id, transactionId: row.transactionId, label: row.label, kind: row.kind };
      ctx.touch(`attachment:${row.id}`);
    }
    const url = await signedGetUrl(key, {
      expiresSeconds: DOWNLOAD_TTL_SECONDS,
      disposition: contentDisposition(name, true),
      contentType,
    });
    const details = { ...meta, name, contentType, sizeBytes, downloadUrl: url, downloadUrlExpiresInSeconds: DOWNLOAD_TTL_SECONDS };
    if (!args.includeContent) return details;

    const canImage = IMAGE_TYPES.has(contentType) && sizeBytes <= IMAGE_INLINE_MAX_BYTES;
    const canText = TEXT_TYPES.has(contentType) && sizeBytes <= TEXT_INLINE_MAX_BYTES;
    if (!canImage && !canText) {
      return { ...details, content: "Not included: only images up to 1 MB and text files up to 200 KB come back inline. Use downloadUrl." };
    }
    const bytes = await readObject(key);
    if (!bytes) throw notFound("The file's contents are missing");
    if (canImage) {
      return new RichResult([
        { type: "text", text: JSON.stringify(details) },
        { type: "image", data: bytesToBase64(bytes), mimeType: contentType },
      ]);
    }
    return new RichResult([
      { type: "text", text: JSON.stringify(details) },
      { type: "text", text: new TextDecoder().decode(bytes) },
    ]);
  },
});

/* ── Uploading ───────────────────────────────────────────────────────────── */

const destinationArgs = {
  transactionId: z.string().uuid().optional().describe("Attach it to this transaction as a receipt (max 2 per transaction)"),
  profileId: z.string().uuid().optional().describe("Or store it in this profile's Files"),
  folderId: z.string().uuid().nullable().optional().describe("Folder inside that profile; omit for its top level"),
};

type Destination = { transactionId?: string; profileId?: string; folderId?: string | null };

function checkDestination(d: Destination): "attachment" | "vault" {
  if (d.transactionId && d.profileId) throw badRequest("Pass transactionId or profileId, not both");
  if (d.transactionId) return "attachment";
  if (d.profileId) return "vault";
  throw badRequest("Say where the file goes: a transactionId (receipt) or a profileId (Files)");
}

async function store(
  ctx: McpToolContext,
  workspaceId: string,
  d: Destination,
  file: { fileName: string; contentType: string | null; bytes: ArrayBuffer; description?: string | null },
) {
  const target = checkDestination(d);
  const upload = { fileName: file.fileName, contentType: file.contentType, bytes: file.bytes, size: file.bytes.byteLength };
  if (target === "attachment") {
    if (upload.size > ATTACHMENT_MAX_BYTES) throw badRequest("Attachments are at most 5 MB");
    const [a] = await createAttachments(ctx.user.id, workspaceId, d.transactionId!, [upload]);
    ctx.touch(`txn:${d.transactionId}`, `attachment:${a!.id}`);
    return { attached: { attachmentId: a!.id, transactionId: d.transactionId, fileName: a!.fileName, sizeBytes: a!.sizeBytes } };
  }
  if (upload.size > FILE_MAX_BYTES) throw badRequest("Files are at most 5 MB");
  const [f] = await uploadVaultFiles(
    ctx.user.id,
    workspaceId,
    { profileId: d.profileId!, folderId: d.folderId ?? null, description: file.description ?? null },
    [upload],
  );
  ctx.touch(`file:${f!.id}`);
  return { stored: { fileId: f!.id, name: f!.name, profileId: f!.profileId, folderId: f!.folderId, sizeBytes: f!.sizeBytes } };
}

export const uploadFileTool = defineTool({
  name: "upload_file",
  title: "Upload a file",
  description:
    "Put a file into SpendChat — as a receipt on a transaction (transactionId) or into a profile's Files (profileId, optional folderId). Give the contents one way: text (for CSV, notes, Markdown), contentBase64 (up to 1 MB), or sourceUrl (an https link SpendChat downloads, up to 5 MB — e.g. a file link the chat app gave you). For bigger local files, use create_upload_link instead. Receipts accept images, PDF, Word, Excel, CSV and text.",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    fileName: z.string().trim().min(1).max(200).describe("Name with extension, e.g. receipt-2026-12-01.jpg"),
    text: z.string().max(INLINE_UPLOAD_MAX_BYTES).optional(),
    contentBase64: z.string().max(Math.ceil((INLINE_UPLOAD_MAX_BYTES * 4) / 3) + 200).optional(),
    sourceUrl: z.string().url().max(2000).optional(),
    contentType: z.string().max(120).optional().describe("MIME type; guessed from the name when omitted"),
    description: vaultDescriptionSchema.describe("What the file is (Files only, up to 250 characters)"),
    ...destinationArgs,
  }),
  async run(ctx, args) {
    requireStorage();
    const sources = [args.text !== undefined, args.contentBase64 !== undefined, args.sourceUrl !== undefined].filter(Boolean);
    if (sources.length !== 1) throw badRequest("Give the contents exactly one way: text, contentBase64 or sourceUrl");
    checkDestination(args);
    const ws = await ctx.workspace(args.workspaceId);
    let bytes: ArrayBuffer;
    let contentType = args.contentType ?? null;
    if (args.text !== undefined) {
      bytes = new TextEncoder().encode(args.text).buffer as ArrayBuffer;
      contentType ??= textType(args.fileName);
    } else if (args.contentBase64 !== undefined) {
      bytes = base64ToBytes(args.contentBase64);
      if (bytes.byteLength > INLINE_UPLOAD_MAX_BYTES) {
        throw badRequest("Inline content is at most 1 MB — use create_upload_link or sourceUrl for bigger files");
      }
    } else {
      const remote = await readRemoteFile(args.sourceUrl!, FILE_MAX_BYTES);
      bytes = remote.bytes;
      contentType ??= remote.contentType;
    }
    if (bytes.byteLength === 0) throw badRequest("The file is empty");
    return store(ctx, ws.id, args, { fileName: args.fileName, contentType, bytes, description: args.description });
  },
});

export const createUploadLinkTool = defineTool({
  name: "create_upload_link",
  title: "Get an upload link",
  description:
    "For files on your machine (agents that can run commands, like Codex or Claude Code): returns a one-time URL that works for 15 minutes. Send the raw file bytes to it with an HTTP PUT, e.g. curl -T ./receipt.pdf \"<uploadUrl>\". Where the file goes and its name are fixed here: a transaction's receipt (transactionId) or a profile's Files (profileId, optional folderId). Up to 5 MB.",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    fileName: z.string().trim().min(1).max(200),
    contentType: z.string().max(120).optional(),
    description: vaultDescriptionSchema,
    ...destinationArgs,
  }),
  async run(ctx, args) {
    requireStorage();
    const target = checkDestination(args);
    const ws = await ctx.workspace(args.workspaceId);
    const secret = newUploadSecret();
    const expiresAt = await createUploadTicket(await secretHash(secret), {
      connectionId: ctx.connection.id,
      userId: ctx.user.id,
      workspaceId: ws.id,
      target,
      profileId: args.profileId ?? null,
      folderId: args.folderId ?? null,
      transactionId: args.transactionId ?? null,
      fileName: args.fileName,
      contentType: args.contentType ?? null,
      description: args.description ?? null,
    });
    const uploadUrl = `${ctx.origin}/api/mcp/upload/${secret}`;
    if (args.transactionId) ctx.touch(`txn:${args.transactionId}`);
    return {
      uploadUrl,
      method: "PUT",
      expiresAt: expiresAt.toISOString(),
      maxBytes: FILE_MAX_BYTES,
      example: `curl -sS -T "./${args.fileName}" "${uploadUrl}"`,
      note: "The link works once. The response says where the file was stored.",
    };
  },
});

/* ── Organising ──────────────────────────────────────────────────────────── */

const colorArg = z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional().describe("Hex accent like #3b82f6; null clears it");

export const createFolderTool = defineTool({
  name: "create_folder",
  title: "Create a folder",
  description: "Make a folder in a profile's Files, at the top level or inside another folder (parentId).",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    profileId: z.string().uuid(),
    parentId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(60),
    description: vaultDescriptionSchema,
    color: colorArg,
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const f = await createFolder(ctx.user.id, ws.id, {
      profileId: args.profileId,
      parentId: args.parentId ?? null,
      name: args.name,
      description: args.description,
      color: args.color ?? null,
    });
    ctx.touch(`folder:${f.id}`);
    return { id: f.id, name: f.name, profileId: f.profileId, parentId: f.parentId };
  },
});

export const updateFolderTool = defineTool({
  name: "update_folder",
  title: "Rename or move a folder",
  description: "Rename a folder, change its description or colour, or move it (parentId; null = top level). Send only what changes.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    folderId: z.string().uuid(),
    name: z.string().trim().min(1).max(60).optional(),
    description: vaultDescriptionSchema,
    color: colorArg,
    parentId: z.string().uuid().nullable().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const f = await updateFolder(ctx.user.id, ws.id, {
      id: args.folderId,
      name: args.name,
      description: args.description,
      color: args.color,
      parentId: args.parentId,
    });
    ctx.touch(`folder:${f.id}`);
    return { id: f.id, name: f.name, profileId: f.profileId, parentId: f.parentId };
  },
});

export const updateFileTool = defineTool({
  name: "update_file",
  title: "Rename or move a file",
  description: "Rename a file, change its description, or move it to another folder (folderId; null = top level). Send only what changes.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    fileId: z.string().uuid(),
    name: z.string().trim().min(1).max(200).optional(),
    description: vaultDescriptionSchema,
    folderId: z.string().uuid().nullable().optional(),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const f = await updateFile(ctx.user.id, ws.id, {
      id: args.fileId,
      name: args.name,
      description: args.description,
      folderId: args.folderId,
    });
    ctx.touch(`file:${f.id}`);
    return { id: f.id, name: f.name, folderId: f.folderId, description: f.description };
  },
});

export const deleteFilesTool = defineTool({
  name: "delete_files",
  title: "Move files to the trash",
  description:
    "Move files and folders (with everything in them) to the trash, restorable for 30 days with restore_from_trash. Only on plans that keep a file trash (Plus and Pro); on Free a file delete is permanent, so it's done in the app, not here.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    fileIds: z.array(z.string().uuid()).max(50).default([]),
    folderIds: z.array(z.string().uuid()).max(20).default([]),
  }),
  async run(ctx, args) {
    if (args.fileIds.length + args.folderIds.length === 0) throw badRequest("Pass fileIds and/or folderIds");
    const ws = await ctx.workspace(args.workspaceId);
    if (!(await keepsFileTrash(ws.id))) {
      throw new ApiError(
        403,
        "permanent_delete_blocked",
        "This workspace's plan has no file trash, so deleting would be permanent. Permanent deletes aren't available over MCP — delete it in the SpendChat app.",
      );
    }
    const trashed: string[] = [];
    const notFoundIds: string[] = [];
    for (const id of args.folderIds) {
      const outcome = await deleteFolder(ctx.user.id, ws.id, id);
      (outcome ? trashed : notFoundIds).push(id);
      ctx.touch(`folder:${id}`);
    }
    for (const id of args.fileIds) {
      const outcome = await deleteFile(ctx.user.id, ws.id, id);
      (outcome ? trashed : notFoundIds).push(id);
      ctx.touch(`file:${id}`);
    }
    return { movedToTrash: trashed, notFound: notFoundIds, restorableForDays: 30 };
  },
});

export const FILE_TOOLS = [
  listFilesTool,
  getFileTool,
  uploadFileTool,
  createUploadLinkTool,
  createFolderTool,
  updateFolderTool,
  updateFileTool,
  deleteFilesTool,
];
