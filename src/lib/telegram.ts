import "server-only";
import { describeError, logger } from "@/lib/logger";

/**
 * The one way out to Telegram: a message to the team's private ops chat
 * (`services/ops-alerts.ts` builds what goes in it — read the content rule
 * there before sending anything else through this).
 *
 * Configured by two secrets, both or nothing (Doppler + `wrangler secret put`,
 * never wrangler.toml — the repo is public):
 *   TELEGRAM_BOT_TOKEN       – the bot's token from @BotFather
 *   TELEGRAM_ALERTS_CHAT_ID  – where alerts go: **your own Telegram user id**
 *                              (alerts arrive as direct messages from the bot —
 *                              a one-to-one chat's id is the person's user id;
 *                              they must have pressed Start in the bot once), or
 *                              a private group's id (negative, e.g. -100…)
 * Unset = disabled: nothing is sent and a debug line says so.
 *
 * Plain `fetch` (Workers-safe), 5 s per attempt, one retry on a 429 when
 * Telegram's `retry_after` is at most 5 s. It **never throws** — an alert is a
 * side effect of something that already happened — and never logs the token:
 * it's part of the request URL, so it's scrubbed from any error text too.
 * Its own failures log under `ops_alert.*`, which the logger never forwards
 * back here (no alert about the alert).
 */

const API_BASE = "https://api.telegram.org";
export const TELEGRAM_TIMEOUT_MS = 5000;
/** A longer `retry_after` than this isn't waited out — the alert is dropped. */
export const TELEGRAM_MAX_RETRY_AFTER_S = 5;
/** Telegram's limit for one message's text. */
export const TELEGRAM_TEXT_MAX = 4096;

type Config = { token: string; chatId: string };

/**
 * What to fix, for the two mistakes everyone makes once: a bot can't message a
 * person who never pressed Start in it (403), and a wrong id is "chat not
 * found" (400). Appended to the logged reason so the log line says it.
 */
export function setupHint(status: number, description: string | null): string {
  const d = description?.toLowerCase() ?? "";
  if (status === 403 && (d.includes("initiate conversation") || d.includes("blocked by the user"))) {
    return " — open the bot in Telegram and press Start (or unblock it), then try again";
  }
  if (status === 400 && d.includes("chat not found")) {
    return " — check TELEGRAM_ALERTS_CHAT_ID: your numeric user id, after pressing Start in the bot";
  }
  if (status === 401) return " — TELEGRAM_BOT_TOKEN is wrong or was revoked in @BotFather";
  return "";
}

function readConfig(): Config | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_ALERTS_CHAT_ID?.trim();
  return token && chatId ? { token, chatId } : null;
}

/** Whether both secrets are set — callers skip building an alert when not. */
export function telegramConfigured(): boolean {
  return readConfig() !== null;
}

type Attempt =
  | { kind: "sent" }
  | { kind: "rate_limited"; retryAfter: number | null }
  | { kind: "failed"; reason: string };

async function attempt(config: Config, body: string): Promise<Attempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}/bot${config.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: controller.signal,
    });
    // Read the body to the end either way (it's small), so the connection is released.
    const text = await res.text().catch(() => "");
    if (res.ok) return { kind: "sent" };
    let description: string | null = null;
    let retryAfter: number | null = null;
    try {
      const json = JSON.parse(text) as { description?: unknown; parameters?: { retry_after?: unknown } };
      if (typeof json.description === "string") description = json.description.slice(0, 200);
      if (typeof json.parameters?.retry_after === "number") retryAfter = json.parameters.retry_after;
    } catch {
      // Not JSON — the status says enough.
    }
    if (res.status === 429) return { kind: "rate_limited", retryAfter };
    return {
      kind: "failed",
      reason: `status ${res.status}${description ? ` (${description})` : ""}${setupHint(res.status, description)}`,
    };
  } catch (err) {
    const reason = controller.signal.aborted ? `no answer within ${TELEGRAM_TIMEOUT_MS}ms` : describeError(err);
    return { kind: "failed", reason };
  } finally {
    clearTimeout(timer);
  }
}

function scrub(text: string, token: string): string {
  return text.split(token).join("<token>");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Send `html` (Telegram's HTML parse mode — every interpolated value must
 * already be escaped) with link previews off. Resolves to whether it was
 * delivered; never rejects.
 */
export async function sendTelegramMessage(html: string): Promise<boolean> {
  const config = readConfig();
  if (!config) {
    logger.debug("Ops alert not sent: Telegram isn't configured here", { event: "ops_alert.telegram_disabled" });
    return false;
  }
  try {
    const body = JSON.stringify({
      chat_id: config.chatId,
      text: html.length > TELEGRAM_TEXT_MAX ? `${html.slice(0, TELEGRAM_TEXT_MAX - 1)}…` : html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    let result = await attempt(config, body);
    if (result.kind === "rate_limited") {
      const wait = result.retryAfter;
      if (wait !== null && wait >= 0 && wait <= TELEGRAM_MAX_RETRY_AFTER_S) {
        await sleep(wait * 1000);
        result = await attempt(config, body);
      }
    }
    if (result.kind === "sent") return true;
    const reason =
      result.kind === "rate_limited"
        ? `rate limited${result.retryAfter !== null ? ` (retry after ${result.retryAfter}s)` : ""}`
        : result.reason;
    logger.warn(`Ops alert to Telegram failed: ${scrub(reason, config.token)}`, {
      event: "ops_alert.telegram_failed",
    });
    return false;
  } catch (err) {
    logger.warn(`Ops alert to Telegram failed: ${scrub(describeError(err), config.token)}`, {
      event: "ops_alert.telegram_failed",
    });
    return false;
  }
}
