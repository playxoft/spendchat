import { afterEach, describe, expect, it, vi } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describeError, withoutQueryParams } from "@/lib/logger";
import { alertSafeMessage } from "@/lib/ops-alert-messages";

/**
 * A failed query's bound values (anyone's note, amount or email) never reach a
 * log line or the ops chat; its SQL does.
 */

const SQL = 'insert into "transactions" ("note", "amount_minor") values ($1, $2)';

function failedQuery() {
  return new DrizzleQueryError(SQL, ["dinner with asha@example.com", 129900], new Error("boom"));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("withoutQueryParams", () => {
  it("cuts the params tail and keeps the SQL", () => {
    expect(withoutQueryParams(`Failed query: ${SQL}\nparams: secret note,129900`)).toBe(`Failed query: ${SQL}`);
    expect(withoutQueryParams(`Failed query: ${SQL}\n  params: x`)).toBe(`Failed query: ${SQL}`);
  });

  it("leaves anything else as it was", () => {
    expect(withoutQueryParams("Email to a***@x.com failed with status 500")).toBe(
      "Email to a***@x.com failed with status 500",
    );
    expect(withoutQueryParams("")).toBe("");
  });
});

describe("describeError", () => {
  it("a Drizzle query error keeps its SQL and loses its bound values", () => {
    const text = describeError(failedQuery());
    expect(text).toBe(`Failed query: ${SQL}`);
    expect(text).not.toContain("asha@example.com");
    expect(text).not.toContain("129900");
  });

  it("is unchanged for other errors and non-Error throws", () => {
    expect(describeError(new Error("plain"))).toBe("plain");
    expect(describeError(new TypeError(""))).toBe("TypeError");
    expect(describeError("oops")).toBe("oops");
    expect(describeError({ a: 1 })).toBe("[object Object]");
  });
});

describe("an Error in meta", () => {
  it("loses the bound values from its message and stack", async () => {
    // LOG_LEVEL is read when the module loads (silent under vitest), so load a
    // fresh copy that prints errors, and read what it hands the console.
    vi.resetModules();
    vi.stubEnv("LOG_LEVEL", "error");
    const fresh = await import("@/lib/logger");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fresh.logger.error("Query failed", { event: "test.query", error: failedQuery() });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(spy).toHaveBeenCalledTimes(1);
    const [format, line, meta] = spy.mock.calls[0]! as [string, string, { error: { message: string; stack?: string } }];
    // A fixed format, the text as its argument: a "%o" in a message is printed, not read.
    expect(format).toBe("%s");
    expect(line).toBe("[error] Query failed");
    expect(meta.error.message).toBe(`Failed query: ${SQL}`);
    expect(meta.error.stack).toContain(`Failed query: ${SQL}`);
    expect(JSON.stringify(meta)).not.toContain("asha@example.com");
    expect(JSON.stringify(meta)).not.toContain("129900");
  });
});

describe("console lines", () => {
  it("keep one entry per line — a newline in a message can't forge another", async () => {
    vi.resetModules();
    vi.stubEnv("LOG_LEVEL", "error");
    const fresh = await import("@/lib/logger");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fresh.logger.error("Upload failed\n[error] forged line\r\nmore", { event: "test.forge" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(spy.mock.calls[0]!.slice(0, 2)).toEqual(["%s", "[error] Upload failed ⏎ [error] forged line ⏎ more"]);
  });
});

describe("pattern cost", () => {
  it("stays linear on hostile input", () => {
    const newlines = "\n".repeat(50_000);
    const bangs = "!".repeat(50_000);
    const started = performance.now();
    expect(withoutQueryParams(newlines)).toBe(newlines);
    expect(alertSafeMessage(bangs)).toBe(bangs);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("the ops chat uses the same helper", () => {
  it("alertSafeMessage cuts the tail too", () => {
    expect(alertSafeMessage(`Failed query: ${SQL}\nparams: secret note,129900`)).toBe(`Failed query: ${SQL}`);
  });
});
