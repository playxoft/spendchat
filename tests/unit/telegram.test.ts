import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import { TELEGRAM_TIMEOUT_MS, sendTelegramMessage, telegramConfigured } from "@/lib/telegram";

/**
 * The Telegram transport: off without both secrets, the request it sends, one
 * retry on a short 429, a 5 s timeout, and that it never throws and never
 * logs the bot token.
 */

const TOKEN = "123456:SECRET-bot-token";
const CHAT = "-1001234567890";

const ok = () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
const tooMany = (retryAfter: number) =>
  new Response(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: retryAfter } }), {
    status: 429,
  });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN);
  vi.stubEnv("TELEGRAM_ALERTS_CHAT_ID", CHAT);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sendTelegramMessage", () => {
  it("is disabled — sends nothing — unless both secrets are set", async () => {
    vi.stubEnv("TELEGRAM_ALERTS_CHAT_ID", "");
    expect(telegramConfigured()).toBe(false);
    expect(await sendTelegramMessage("hi")).toBe(false);
    vi.stubEnv("TELEGRAM_ALERTS_CHAT_ID", CHAT);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "  ");
    expect(await sendTelegramMessage("hi")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts HTML to the chat with link previews off", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    expect(await sendTelegramMessage("<b>Hello</b>")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      chat_id: CHAT,
      text: "<b>Hello</b>",
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  it("retries once on a 429 whose retry_after is short, after waiting it out", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(tooMany(2)).mockResolvedValueOnce(ok());
    const sent = sendTelegramMessage("x");
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("doesn't wait out a long retry_after, and retries only once", async () => {
    fetchMock.mockResolvedValueOnce(tooMany(30));
    expect(await sendTelegramMessage("x")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(tooMany(1)).mockResolvedValueOnce(tooMany(1)).mockResolvedValue(ok());
    const sent = sendTelegramMessage("x");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await sent).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up after 5 seconds without an answer", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const warn = vi.spyOn(logger, "warn");
    const sent = sendTelegramMessage("x");
    await vi.advanceTimersByTimeAsync(TELEGRAM_TIMEOUT_MS);
    expect(await sent).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`no answer within ${TELEGRAM_TIMEOUT_MS}ms`), {
      event: "ops_alert.telegram_failed",
    });
  });

  it("never throws, and never logs the token", async () => {
    const warn = vi.spyOn(logger, "warn");
    fetchMock.mockRejectedValueOnce(new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`));
    await expect(sendTelegramMessage("x")).resolves.toBe(false);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }), { status: 400 }),
    );
    await expect(sendTelegramMessage("<b>x")).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain("<token>");
    expect(logged).toContain("status 400 (Bad Request: can't parse entities)");
  });
});

describe("setupHint", () => {
  it("tells you to press Start when the bot can't message you yet", async () => {
    const { setupHint } = await import("@/lib/telegram");
    expect(setupHint(403, "Forbidden: bot can't initiate conversation with a user")).toContain("press Start");
    expect(setupHint(403, "Forbidden: bot was blocked by the user")).toContain("press Start");
  });
  it("points at the chat id for 'chat not found' and the token for 401", async () => {
    const { setupHint } = await import("@/lib/telegram");
    expect(setupHint(400, "Bad Request: chat not found")).toContain("TELEGRAM_ALERTS_CHAT_ID");
    expect(setupHint(401, "Unauthorized")).toContain("TELEGRAM_BOT_TOKEN");
    expect(setupHint(500, "Internal Server Error")).toBe("");
  });
});
