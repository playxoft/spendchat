import "server-only";
import { after } from "next/server";
import { getLogContext } from "@/lib/log-context";

/**
 * Structured application logger.
 *
 * Every event is written to the console (so `wrangler tail` in production and
 * the terminal in dev show everything) and, when BetterStack is configured, the
 * same event is shipped to BetterStack Telemetry over HTTP.
 *
 * ## `message` is prose, `event` is the slug
 *
 * BetterStack's list view shows only `message`, so the message MUST read as a
 * sentence describing what actually happened — the thing you'd want to read
 * without expanding the row:
 *
 *   logger.info(`Action ${action} succeeded in ${ms}ms`, { event: "action.ok", action });
 *   logger.warn(`Email skipped for ${to} — no token configured`, { event: "email.skipped" });
 *
 * Never pass a slug as the message (`logger.info("db.write", …)`) — a list of
 * identical "db.write" rows is unreadable and forces a click per row. The stable
 * machine-readable name goes in `event` instead, which is what you filter and
 * chart on (`event:"db.write"`), and keeps that filtering working even as the
 * prose is reworded.
 *
 * Message text is interpolated, so keep user data out of it (or redact it —
 * `redactEmail()`); ids and other structured values belong in `meta`.
 *
 * ## Every log carries the request identity
 *
 * `requestId`, `platform`, `host`, `userId`, `workspaceId`, and `profileId` are
 * attached to every event automatically from the per-request `AsyncLocalStorage`
 * context (`src/lib/log-context.ts`), so you never pass them by hand — they're
 * always present (null when outside a request or not yet resolved). Explicit
 * `meta` wins over the context for the same key. The static deploy `environment`
 * (see APP_ENV below) is attached to shipped events separately.
 *
 * Configuration (managed in Doppler / wrangler — all optional; shipping is
 * simply skipped when the token/host are absent, so local dev needs nothing):
 *   BETTERSTACK_SOURCE_TOKEN   – the source's ingest token (sent as Bearer)
 *   BETTERSTACK_INGESTING_HOST – e.g. s1234567.eu-nbg-2.betterstackdata.com
 *   LOG_LEVEL                  – debug | info | warn | error | silent (default: info)
 *   APP_ENV                    – deploy env shipped as `environment`: "production"
 *                                / "beta" (set per env in wrangler.toml
 *                                [env.*.vars]); absent locally → "development".
 *   TELEGRAM_BOT_TOKEN + TELEGRAM_ALERTS_CHAT_ID – every `error`, and the warns
 *                                in `ISSUE_EVENTS`, also go to the ops chat
 *                                (`services/ops-alerts.ts`, de-duplicated there).
 *
 * Shipping is deferred with next/server `after()` so it never adds latency to a
 * response (on Cloudflare Workers this maps to `waitUntil`), and every failure
 * is swallowed — logging must never break or slow a request.
 *
 * This module is intentionally excluded from the coverage gate (see
 * vitest.config.ts): it is thin I/O wiring, like the Firebase client adapter.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogMeta = Record<string, unknown> & {
  /**
   * Stable dot-separated event name (`db.write`, `action.ok`) to filter and
   * chart on. Never put this in the message — see the note above.
   */
  event?: string;
  /**
   * Ops chat override (see `ISSUE_EVENTS` below): `true` sends a warn as an
   * issue, `false` keeps an error out. Unset = errors go, warns only when listed.
   */
  alert?: boolean;
};

const RANK: Record<LogLevel | "silent", number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

// Tests run this module directly under Node; stay silent there unless a level is
// explicitly requested, so the suite output isn't drowned in query logs.
const configuredLevel =
  (process.env.LOG_LEVEL as LogLevel | "silent" | undefined) ??
  (process.env.VITEST ? "silent" : "info");
const MIN_RANK = RANK[configuredLevel] ?? RANK.info;

const SOURCE_TOKEN = process.env.BETTERSTACK_SOURCE_TOKEN;
const INGEST_HOST = process.env.BETTERSTACK_INGESTING_HOST;
const SERVICE = "spendchat";

/**
 * `text` with a Drizzle query error's bound values cut off. A failed query
 * reads `Failed query: <sql>\nparams: <values>` (`DrizzleQueryError`): the SQL
 * is ours and worth keeping, the values are whatever was bound — anyone's
 * note, amount or email — and never go to the log vendor or the ops chat (the
 * privacy policy promises as much). Shared by every log line
 * (`describeError`, Error values in `meta`) and the Telegram alerts
 * (`lib/ops-alert-messages.ts`).
 */
export function withoutQueryParams(text: string): string {
  // `[ \t]*`, not `\s*`: `\s` also matches "\n", which makes the search
  // quadratic on a string of many newlines.
  const cut = text.search(/\n[ \t]*params:/);
  return cut === -1 ? text : text.slice(0, cut);
}

/**
 * Render a thrown value as a short string for a log `message`. Non-Error throws
 * are stringified rather than interpolated, so a raw object can't spill its
 * internals into the message (`String({})` is just "[object Object]"); the full
 * value still goes to `meta.error`, which is normalized and scrubbed. A failed
 * query keeps its SQL and loses its bound values (`withoutQueryParams`).
 */
export function describeError(err: unknown): string {
  if (err instanceof Error) return withoutQueryParams(err.message || err.name);
  return withoutQueryParams(String(err));
}

/**
 * Expand Error values into plain, queryable fields (name/message/stack). A
 * failed query's bound values are cut from the message, and from the stack's
 * first line, which repeats it (`withoutQueryParams`).
 */
function normalize(meta?: LogMeta): LogMeta | undefined {
  if (!meta) return undefined;
  const out: LogMeta = {};
  for (const [key, value] of Object.entries(meta)) {
    if (!(value instanceof Error)) {
      out[key] = value;
      continue;
    }
    const message = withoutQueryParams(value.message);
    const stack =
      value.stack && message !== value.message ? value.stack.replace(value.message, message) : value.stack;
    out[key] = { name: value.name, message, stack };
  }
  return out;
}

function toConsole(level: LogLevel, message: string, meta?: LogMeta): void {
  // One line per entry (a message can't forge a second, fake log line), and
  // the text passed as an argument to a fixed "%s" format, so a "%o"/"%c" in
  // it is printed as is rather than read as a format directive.
  const line = `[${level}] ${message.replace(/[\r\n]+/g, " ⏎ ")}`;
  const write =
    level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (meta && Object.keys(meta).length > 0) write("%s", line, meta);
  else write("%s", line);
}

/**
 * What leaves the process for the external vendor: keep error name/message but
 * drop stack traces (frames can embed file paths and, via driver messages
 * interpolated into them, query values). The console keeps the full detail.
 */
function scrubForShipping(meta?: LogMeta): LogMeta | undefined {
  if (!meta) return undefined;
  const out: LogMeta = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value && typeof value === "object" && "stack" in value) {
      const rest = { ...(value as Record<string, unknown>) };
      delete rest.stack;
      out[key] = rest;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function ship(level: LogLevel, message: string, meta?: LogMeta): void {
  if (!SOURCE_TOKEN || !INGEST_HOST) return;
  const event = {
    ...scrubForShipping(meta),
    dt: new Date().toISOString(),
    level,
    message,
    service: SERVICE,
    // Deploy env (production/beta), not NODE_ENV — which is "production" on both
    // deployed workers. Sourced from the APP_ENV var set per env in wrangler.toml;
    // absent locally, so dev/tests report "development".
    environment: process.env.APP_ENV ?? "development",
  };
  const send = () =>
    fetch(`https://${INGEST_HOST}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SOURCE_TOKEN}`,
      },
      body: JSON.stringify(event),
    }).catch(() => {
      // Never surface a logging/network failure to the caller.
    });
  try {
    // Defer until the response is flushed (waitUntil on Workers).
    after(send);
  } catch {
    // Called outside a request scope (scripts/tests) — just fire and forget.
    void send();
  }
}

/**
 * Prepend the current request's identity (requestId/platform/user/workspace/
 * profile) so every log line carries it. The context is the base; an explicit
 * `meta` value for the same key wins.
 */
function withRequestFields(meta?: LogMeta): LogMeta {
  const ctx = getLogContext();
  return {
    requestId: ctx.requestId,
    platform: ctx.platform,
    host: ctx.host,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    profileId: ctx.profileId,
    ...meta,
  };
}

// ── Ops alerts (Telegram) ──────────────────────────────────────────────────

/**
 * Warn-level events that are operational issues someone has to act on — sent
 * to the ops chat as "⚠️ Issue" (`services/ops-alerts.ts`). Every `error` is
 * sent as "🚨 Error". A call site can also decide for itself: `alert: true`
 * escalates any warn, `alert: false` keeps an error out of the chat. Each key
 * is de-duplicated there (one message per 15 minutes, with a count of the rest).
 */
const ISSUE_EVENTS = new Set([
  // The provider's delivery is answered 503 — it can't be applied yet.
  "billing.webhook_retry",
  // A cancellation we owe failed, and its fallback after a refused event.
  "billing.cancel_failed",
  "billing.fallback_failed",
  // Money arrived and nothing was granted, or a plan had nobody paying for it.
  "billing.topup_rejected",
  "billing.orphan_settled",
  // A dispute made a workspace view-only, or blocked a buyer's purchases.
  "billing.dispute_hold",
  "billing.purchases_blocked",
  // Billing is switched off by its config, or the provider's API failed.
  "billing.bad_config",
  "dodo.request_failed",
  // The rate limiter failed closed (AI refused), or its binding is missing on a deployed Worker.
  "rate_limit.failed_closed",
  "rate_limit.unavailable",
  // A ban's Firebase half (disable + revoke) didn't go through.
  "admin.ban_firebase_failed",
]);

function alertSeverity(level: LogLevel, meta?: LogMeta): "error" | "issue" | null {
  if (meta?.alert === false) return null;
  if (level === "error") return "error";
  if (level === "warn" && (meta?.alert === true || (typeof meta?.event === "string" && ISSUE_EVENTS.has(meta.event)))) {
    return "issue";
  }
  return null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * Hand an error/issue to the ops alerts. Imported lazily — that module reads
 * the database, which imports this logger — and only when Telegram is
 * configured, so dev and tests never load it. The alert path's own logs
 * (`ops_alert.*`) are never forwarded, and it ignores anything logged while
 * one of its tasks runs, so a failing alert can't alert about itself.
 */
function forwardToOps(severity: "error" | "issue", message: string, meta: LogMeta): void {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_ALERTS_CHAT_ID) return;
  const event = str(meta.event);
  if (event?.startsWith("ops_alert.")) return;
  void import("@/services/ops-alerts")
    .then(({ notifyOpsIssue }) =>
      notifyOpsIssue({
        severity,
        event,
        message,
        action: str(meta.action),
        task: str(meta.task),
        method: str(meta.method),
        path: str(meta.path),
        requestId: str(meta.requestId),
        userId: str(meta.userId),
        workspaceId: str(meta.workspaceId),
      }),
    )
    .catch(() => {
      // An alert must never break or slow the request that logged it.
    });
}

function emit(level: LogLevel, message: string, meta?: LogMeta): void {
  // Alerts don't follow LOG_LEVEL: silencing the logs mustn't silence the pager.
  const severity = alertSeverity(level, meta);
  const logged = RANK[level] >= MIN_RANK;
  if (!logged && !severity) return;
  const clean = withRequestFields(normalize(meta));
  if (logged) {
    toConsole(level, message, clean);
    ship(level, message, clean);
  }
  if (severity) forwardToOps(severity, message, clean);
}

export const logger = {
  debug: (message: string, meta?: LogMeta) => emit("debug", message, meta),
  info: (message: string, meta?: LogMeta) => emit("info", message, meta),
  warn: (message: string, meta?: LogMeta) => emit("warn", message, meta),
  error: (message: string, meta?: LogMeta) => emit("error", message, meta),
};
