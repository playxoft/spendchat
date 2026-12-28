import "server-only";
import { z } from "zod";
import { getCurrency } from "@/lib/currencies";
import { notFound } from "@/lib/errors";
import type { InvoiceDTO } from "@/lib/invoice-doc";
import type { InvoiceSummaryDTO } from "@/lib/invoice-queries";
import {
  convertQuote,
  createClient,
  createInvoice,
  createSeller,
  finaliseInvoice,
  getInvoice,
  listClients,
  listInvoices,
  listSellers,
  markInvoicePaid,
  updateClient,
  updateInvoice,
  updateSeller,
  voidInvoice,
} from "@/services/invoices";
import { amountText } from "../views";
import { defineTool, idArg, workspaceIdArg, type McpToolContext } from "../tool-kit";

/**
 * Invoices and quotes. Drafts have no number; finalising takes the next one;
 * a finalised document is never deleted (void it). Over MCP a draft can't be
 * deleted either, and nothing is emailed or shared publicly — those stay in
 * the app.
 */

function appUrl(ctx: McpToolContext, id: string): string {
  return `${ctx.origin}/app/invoices/${id}`;
}

function summaryView(ctx: McpToolContext, i: InvoiceSummaryDTO) {
  return {
    id: i.id,
    kind: i.kind,
    status: i.status,
    number: i.number,
    client: i.clientName || null,
    profile: i.profileName,
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    currency: i.currency,
    total: amountText(i.totalMinor, i.currency),
    openInApp: appUrl(ctx, i.id),
  };
}

function invoiceView(ctx: McpToolContext, i: InvoiceDTO) {
  const money = (minor: number) => amountText(minor, i.currency);
  return {
    id: i.id,
    kind: i.kind,
    status: i.status,
    number: i.number,
    profileId: i.profileId,
    clientId: i.clientId,
    client: i.client,
    sellerId: i.sellerId,
    seller: i.seller,
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    currency: i.currency,
    items: i.items.map((it) => ({
      description: it.description,
      quantity: it.quantity,
      unitPrice: money(it.unitPriceMinor),
      amount: money(it.amountMinor),
    })),
    discount:
      i.discountType === "percent" ? { type: "percent", rate: i.discountRate } : { type: "fixed", amount: money(i.discountFixedMinor) },
    tax: { label: i.taxLabel, rate: i.taxRate },
    subtotal: money(i.subtotalMinor),
    discountTotal: money(i.discountMinor),
    taxTotal: money(i.taxMinor),
    total: money(i.totalMinor),
    notes: i.notes,
    terms: i.terms,
    paidOn: i.paidOn,
    paidTransactionId: i.paidTransactionId,
    voidedAt: i.voidedAt,
    openInApp: appUrl(ctx, i.id),
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DATE, "Use YYYY-MM-DD");

const partyText = z.string().trim().max(500).nullable().optional();
const clientDetails = z
  .object({
    name: z.string().trim().max(200),
    email: z.string().trim().max(160).nullable().optional(),
    address: partyText,
    taxId: partyText,
    phone: partyText,
    contactPerson: partyText,
  })
  .describe("Who it's billed to — or pass a saved clientId instead");
const sellerDetails = z
  .object({
    name: z.string().trim().max(200),
    address: partyText,
    contact: partyText,
    taxId: partyText,
    phone: partyText,
    website: partyText,
    registrationNumber: partyText,
    bankDetails: partyText,
  })
  .describe("Your business details — or pass a saved sellerId instead");
const itemArg = z.object({
  description: z.string().trim().max(500),
  quantity: z.number().min(0).max(1_000_000_000),
  unitPrice: z.number().min(0).describe("Major units of the document's currency, e.g. 1500"),
});

/** The fields of a document the model writes (the service's own schema checks them again). */
const contentArgs = {
  clientId: z.string().uuid().nullable().optional(),
  client: clientDetails.optional(),
  sellerId: z.string().uuid().nullable().optional(),
  seller: sellerDetails.optional(),
  issueDate: day.optional().describe("YYYY-MM-DD; today when omitted"),
  dueDate: day.nullable().optional(),
  currency: z.string().length(3).optional().describe("ISO code; the workspace currency when omitted"),
  items: z.array(itemArg).max(100).optional(),
  discountType: z.enum(["percent", "fixed"]).optional(),
  discount: z.number().min(0).optional().describe("Percent (0–100) or a fixed amount, per discountType"),
  taxLabel: z.string().trim().max(40).nullable().optional(),
  taxRate: z.number().min(0).max(100).optional().describe("Percent"),
  notes: z.string().trim().max(2000).nullable().optional(),
  terms: z.string().trim().max(2000).nullable().optional(),
  quoteTitle: z.enum(["quotation", "estimate"]).optional(),
  upiId: z.string().trim().max(100).nullable().optional(),
};

type ContentArgs = { [K in keyof typeof contentArgs]?: z.output<(typeof contentArgs)[K]> };

const today = () => new Date().toISOString().slice(0, 10);

/** A stored document back as the content its editor would send — the base an edit is applied to. */
function contentOf(i: InvoiceDTO) {
  const scale = 10 ** getCurrency(i.currency).decimals;
  return {
    clientId: i.clientId,
    client: i.client,
    sellerId: i.sellerId,
    seller: i.seller,
    upiId: i.upiId,
    quoteTitle: i.quoteTitle,
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    currency: i.currency,
    items: i.items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: it.unitPriceMinor / scale })),
    discountType: i.discountType,
    discount: i.discountType === "percent" ? i.discountRate : i.discountFixedMinor / scale,
    taxLabel: i.taxLabel,
    taxRate: i.taxRate,
    notes: i.notes,
    terms: i.terms,
    template: i.template,
  };
}

function definedOnly(a: ContentArgs): Record<string, unknown> {
  return Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined));
}

export const listInvoicesTool = defineTool({
  name: "list_invoices",
  title: "List invoices and quotes",
  description: "Invoices and quotes in the workspace, newest first. Filter by kind, status (draft, sent, paid, void, accepted…), profile or client.",
  kind: "read",
  input: z.object({
    workspaceId: workspaceIdArg,
    kind: z.enum(["invoice", "quote"]).optional(),
    status: z.string().max(20).optional(),
    profileId: z.string().uuid().optional(),
    clientId: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const rows = await listInvoices(
      ctx.user.id,
      ws.id,
      { kind: args.kind, status: args.status, profileId: args.profileId, clientId: args.clientId },
      { limit: args.limit, offset: args.offset },
    );
    return { invoices: rows.map((r) => summaryView(ctx, r)) };
  },
});

export const getInvoiceTool = defineTool({
  name: "get_invoice",
  title: "Get an invoice",
  description: "One invoice or quote with its lines and totals.",
  kind: "read",
  input: z.object({ workspaceId: workspaceIdArg, invoiceId: idArg("invoice") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const inv = await getInvoice(ctx.user.id, ws.id, args.invoiceId);
    if (!inv) throw notFound("Invoice not found");
    ctx.touch(`invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const createInvoiceTool = defineTool({
  name: "create_invoice",
  title: "Draft an invoice or quote",
  description:
    "Start a draft invoice or quote in a profile. Drafts have no number until finalise_invoice. Bill a saved client (clientId) or type client details; the same for your business (sellerId or seller). Prices are in major units; the server works out every total.",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    kind: z.enum(["invoice", "quote"]).default("invoice"),
    profileId: z.string().uuid(),
    ...contentArgs,
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, kind, profileId, ...content } = args;
    void _ws;
    const inv = await createInvoice(ctx.user.id, ws.id, {
      kind,
      profileId,
      issueDate: today(),
      currency: ws.currency,
      ...definedOnly(content),
    });
    ctx.touch(`invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const updateInvoiceTool = defineTool({
  name: "update_invoice",
  title: "Edit an invoice",
  description:
    "Change a draft, or a finalised invoice that isn't paid or void (it keeps its number). Send only the fields to change; items, when sent, replace all the lines.",
  kind: "write",
  idempotent: true,
  input: z.object({ workspaceId: workspaceIdArg, invoiceId: idArg("invoice"), ...contentArgs }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, invoiceId, ...changes } = args;
    void _ws;
    const existing = await getInvoice(ctx.user.id, ws.id, invoiceId);
    if (!existing) throw notFound("Invoice not found");
    const inv = await updateInvoice(ctx.user.id, ws.id, invoiceId, { ...contentOf(existing), ...definedOnly(changes) });
    ctx.touch(`invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const finaliseInvoiceTool = defineTool({
  name: "finalise_invoice",
  title: "Finalise an invoice",
  description:
    "Give a draft its number (the next INV-/QUO- in the series) and store its PDF. After this it can't be deleted, only voided. Nothing is sent to the client.",
  kind: "write",
  input: z.object({ workspaceId: workspaceIdArg, invoiceId: idArg("invoice") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const inv = await finaliseInvoice(ctx.user.id, ws.id, args.invoiceId);
    ctx.touch(`invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const markInvoicePaidTool = defineTool({
  name: "mark_invoice_paid",
  title: "Mark an invoice paid",
  description:
    "Record a finalised invoice as paid: adds one income transaction in its profile (in the workspace currency) and marks it paid — once, however often it's called. amount is what arrived, in the workspace currency; required when the invoice is in another currency.",
  kind: "write",
  idempotent: true,
  input: z.object({
    workspaceId: workspaceIdArg,
    invoiceId: idArg("invoice"),
    amount: z.number().positive().max(999_999_999.99).optional(),
    paidOn: day.optional().describe("YYYY-MM-DD; today when omitted"),
    categoryId: z.string().uuid().nullable().optional().describe("Income category for the transaction"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const result = await markInvoicePaid(ctx.user.id, ws, args.invoiceId, {
      amount: args.amount,
      paidOn: args.paidOn,
      categoryId: args.categoryId,
    });
    ctx.touch(`invoice:${args.invoiceId}`, ...(result.transactionId ? [`txn:${result.transactionId}`] : []));
    return { invoice: invoiceView(ctx, result.invoice), transactionId: result.transactionId, alreadyPaid: result.alreadyPaid };
  },
});

export const voidInvoiceTool = defineTool({
  name: "void_invoice",
  title: "Void an invoice",
  description: "Cancel a finalised invoice or quote. It keeps its number and stays on record, marked void; it can't be un-voided.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({ workspaceId: workspaceIdArg, invoiceId: idArg("invoice") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const inv = await voidInvoice(ctx.user.id, ws.id, args.invoiceId);
    ctx.touch(`invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const convertQuoteTool = defineTool({
  name: "convert_quote_to_invoice",
  title: "Turn a quote into an invoice",
  description: "Make a draft invoice from a finalised quote, with the same client, lines and totals.",
  kind: "write",
  input: z.object({ workspaceId: workspaceIdArg, quoteId: idArg("quote") }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const inv = await convertQuote(ctx.user.id, ws.id, args.quoteId);
    ctx.touch(`invoice:${args.quoteId}`, `invoice:${inv.id}`);
    return invoiceView(ctx, inv);
  },
});

export const listInvoiceContactsTool = defineTool({
  name: "list_invoice_contacts",
  title: "List clients and business details",
  description:
    "Saved clients (who you bill) and saved business details (who's billing — your seller profiles), optionally for one profile. A client's notes are private to the workspace and never printed.",
  kind: "read",
  input: z.object({ workspaceId: workspaceIdArg, profileId: z.string().uuid().optional() }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const [clients, sellers] = await Promise.all([
      listClients(ctx.user.id, ws.id, args.profileId ?? null),
      listSellers(ctx.user.id, ws.id, args.profileId ?? null),
    ]);
    return {
      clients: clients.map((c) => ({
        id: c.id,
        profileId: c.profileId,
        name: c.name,
        email: c.email,
        address: c.address,
        taxId: c.taxId,
        phone: c.phone,
        contactPerson: c.contactPerson,
        notes: c.notes,
      })),
      sellers: sellers.map((s) => ({
        id: s.id,
        profileId: s.profileId,
        name: s.name,
        address: s.address,
        contact: s.contact,
        taxId: s.taxId,
        phone: s.phone,
        website: s.website,
        upiId: s.upiId,
      })),
    };
  },
});

const contactText = z.string().trim().max(500).nullable().optional();

export const saveInvoiceClientTool = defineTool({
  name: "save_invoice_client",
  title: "Save a client",
  description: "Add a client to a profile (give profileId and name), or change a saved one (give clientId and only the fields to change).",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    clientId: z.string().uuid().optional(),
    profileId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().max(160).nullable().optional(),
    address: contactText,
    taxId: contactText,
    phone: contactText,
    contactPerson: contactText,
    notes: z.string().trim().max(1000).nullable().optional().describe("Private, never printed"),
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, clientId, profileId, ...fields } = args;
    void _ws;
    const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const saved = clientId
      ? await updateClient(ctx.user.id, ws.id, clientId, body)
      : await createClient(ctx.user.id, ws.id, { profileId, ...body });
    if (!saved) throw notFound("Client not found");
    ctx.touch(`client:${saved.id}`);
    return { id: saved.id, profileId: saved.profileId, name: saved.name, email: saved.email };
  },
});

export const saveInvoiceSellerTool = defineTool({
  name: "save_invoice_seller",
  title: "Save business details",
  description:
    "Add business details (the seller printed on invoices) to a profile (profileId and name), or change saved ones (sellerId and only the fields to change).",
  kind: "write",
  input: z.object({
    workspaceId: workspaceIdArg,
    sellerId: z.string().uuid().optional(),
    profileId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    address: contactText,
    contact: z.string().trim().max(160).nullable().optional().describe("Email line"),
    taxId: contactText,
    upiId: z.string().trim().max(100).nullable().optional(),
    phone: contactText,
    website: contactText,
    registrationNumber: contactText,
    bankDetails: contactText,
  }),
  async run(ctx, args) {
    const ws = await ctx.workspace(args.workspaceId);
    const { workspaceId: _ws, sellerId, profileId, ...fields } = args;
    void _ws;
    const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const saved = sellerId
      ? await updateSeller(ctx.user.id, ws.id, sellerId, body)
      : await createSeller(ctx.user.id, ws.id, { profileId, ...body });
    if (!saved) throw notFound("Business details not found");
    ctx.touch(`seller:${saved.id}`);
    return { id: saved.id, profileId: saved.profileId, name: saved.name };
  },
});

export const INVOICE_TOOLS = [
  listInvoicesTool,
  getInvoiceTool,
  createInvoiceTool,
  updateInvoiceTool,
  finaliseInvoiceTool,
  markInvoicePaidTool,
  voidInvoiceTool,
  convertQuoteTool,
  listInvoiceContactsTool,
  saveInvoiceClientTool,
  saveInvoiceSellerTool,
];
