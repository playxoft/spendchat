import { describe, expect, it } from "vitest";
import {
  alertSafeMessage,
  appealAlert,
  contactAlert,
  contactBurstAlert,
  countryName,
  escapeTelegramHtml,
  feedbackAlert,
  heardFromLabel,
  issueAlert,
  logsLink,
  paymentAlert,
  planLabel,
  routeKey,
  scrubTokens,
  signupAlert,
  trialAlert,
  type SignupAlertInput,
} from "@/lib/ops-alert-messages";
import { deviceLabel } from "@/lib/device-label";

/**
 * The ops chat's messages: their shape (short, one fact a line, a link to the
 * admin page), the environment tag, HTML escaping, and the content rule — no
 * name, full email, city or typed text ever reaches Telegram.
 */

const ORIGIN = "https://spendchat.app";
const UID = "0195f3a2-1111-7000-8000-000000000001";
const WID = "0195f3a2-2222-7000-8000-000000000002";
const prod = { environment: "production" as const, origin: ORIGIN };

const signup = (over: Partial<SignupAlertInput> = {}): SignupAlertInput => ({
  ...prod,
  userId: UID,
  email: "rnithin@gmail.com",
  emailVerified: true,
  acquisition: { referrer: "google.com", landing: "/features/ai-expense-tracker" },
  device: "Mobile · Android",
  country: "IN",
  ...over,
});

describe("signup", () => {
  it("is one fact a line with a link to the account's admin page", () => {
    expect(signupAlert(signup())).toBe(
      [
        "<b>🎉 New Signup</b>",
        "",
        "User: r•••@g•••.com",
        "Heard about us: not asked yet",
        `User ID: ${UID}`,
        "Email verified: yes",
        "Device: Mobile · Android",
        "Location: India",
        "Referrer: google.com",
        "First page: /features/ai-expense-tracker",
        `Open: ${ORIGIN}/admin/users/${UID}`,
      ].join("\n"),
    );
  });

  it("says direct / unknown when the request or the first touch didn't say", () => {
    const text = signupAlert(signup({ acquisition: null, device: null, country: null }));
    expect(text).toContain("Referrer: direct");
    expect(text).toContain("Device: unknown");
    expect(text).toContain("Location: unknown");
    expect(text).toContain("First page: —");
  });

  it("adds the campaign tags only when there are some", () => {
    const text = signupAlert(signup({ acquisition: { source: "producthunt", medium: "launch", referrer: null } }));
    expect(text).toContain("Campaign: producthunt / launch");
    expect(signupAlert(signup())).not.toContain("Campaign:");
  });

  it("tags a non-production header", () => {
    expect(signupAlert(signup({ environment: "beta" }))).toMatch(/^<b>\[beta\] 🎉 New Signup<\/b>/);
    expect(signupAlert(signup({ environment: "development" }))).toMatch(/^<b>\[dev\] 🎉 New Signup<\/b>/);
  });
});

describe("heard about us", () => {
  it("is a fixed label, skipped, or not asked yet", () => {
    expect(heardFromLabel(null)).toBe("not asked yet");
    expect(heardFromLabel({})).toBe("not asked yet");
    expect(heardFromLabel({ heardFrom: "skipped" })).toBe("skipped");
    expect(heardFromLabel({ heardFrom: "hacker_news" })).toBe("Hacker News");
  });

  it("never shows the free text behind Other", () => {
    expect(heardFromLabel({ heardFrom: "other", heardFromOther: "my cousin Rahul" })).toBe("Other");
  });
});

describe("payment and trial", () => {
  it("formats the amount from minor units in its currency", () => {
    const text = paymentAlert({
      ...prod,
      amountMinor: 1899,
      currency: "USD",
      item: { kind: "plan", plan: "pro", period: "monthly" },
      buyerEmail: "ella@gmail.com",
      buyerUserId: UID,
      workspaceId: WID,
      paymentId: "pay_123",
    });
    expect(text).toBe(
      [
        "<b>💰 Payment Received</b>",
        "",
        "Amount: $18.99",
        "Plan: Pro · monthly",
        "Customer: e•••@g•••.com",
        `User ID: ${UID}`,
        `Workspace: ${WID}`,
        "Payment ID: pay_123",
        `Open: ${ORIGIN}/admin/workspaces/${WID}`,
      ].join("\n"),
    );
  });

  it("names a top-up and how many actions it granted — or that it granted none", () => {
    const base = { ...prod, amountMinor: 19900, currency: "INR", buyerEmail: null, buyerUserId: null, workspaceId: WID, paymentId: "pay_t" };
    expect(paymentAlert({ ...base, item: { kind: "topup", actions: 500 } })).toContain("Item: AI top-up · 500 actions");
    expect(paymentAlert({ ...base, item: { kind: "topup", actions: null } })).toContain("Item: AI top-up · not granted");
    expect(paymentAlert({ ...base, item: { kind: "topup", actions: 500 } })).toContain("Amount: ₹199.00");
  });

  it("gives a trial's plan, end date and length", () => {
    const text = trialAlert({
      ...prod,
      plan: "plus",
      period: "yearly",
      trialDays: 21,
      trialEndsAt: new Date("2026-12-20T10:00:00Z"),
      buyerEmail: "own@example.com",
      buyerUserId: UID,
      workspaceId: WID,
      subscriptionId: "sub_9",
    });
    expect(text.split("\n")[0]).toBe("<b>🧪 Trial Started</b>");
    expect(text).toContain("Plan: Plus · yearly");
    expect(text).toContain("Trial ends: 20 Dec 2026 (21 days)");
    expect(text).toContain("Customer: o•••@e•••.com");
    expect(text).toContain("Subscription ID: sub_9");
    expect(text).toContain(`Open: ${ORIGIN}/admin/workspaces/${WID}`);
  });

  it("labels plans", () => {
    expect(planLabel("pro", "quarterly")).toBe("Pro · quarterly");
    expect(planLabel(null, null)).toBe("unknown plan");
  });
});

describe("feedback and contact", () => {
  it("summarises feedback without its message", () => {
    const text = feedbackAlert({
      ...prod,
      id: "fb-1",
      kind: "bug",
      pagePath: "/app/settings",
      screenshot: true,
      client: "Chrome 131 · macOS · 1440×900",
      appVersion: "0.52.0",
      senderEmail: "sam@outlook.com",
      senderUserId: UID,
    });
    expect(text.split("\n")[0]).toBe("<b>💬 New Feedback · Bug</b>");
    expect(text).toContain("Page: /app/settings");
    expect(text).toContain("Screenshot: yes");
    expect(text).toContain("Client: Chrome 131 · macOS · 1440×900");
    expect(text).toContain("App version: 0.52.0");
    expect(text).toContain("From: s•••@o•••.com");
    expect(text).toContain(`Open: ${ORIGIN}/admin/feedback?id=fb-1`);
    // No count given: no "Waiting" line rather than a guess.
    expect(text).not.toContain("Waiting:");
  });

  it("carries the admin tabs' waiting counts when it has them", () => {
    const fb = feedbackAlert({
      ...prod,
      id: "fb-3",
      kind: "bug",
      pagePath: null,
      screenshot: false,
      client: null,
      appVersion: null,
      senderEmail: null,
      senderUserId: UID,
      waiting: 4,
    });
    expect(fb).toContain("Waiting: 4 new feedback");
    expect(
      contactAlert({ ...prod, id: "c-1", reason: "support", subject: "Hi", senderEmail: "a@b.co", signedIn: false, waiting: 2 }),
    ).toContain("Waiting: 2 unanswered");
    expect(appealAlert({ ...prod, id: "a-1", ground: null, senderEmail: null, userId: UID, waiting: 1 })).toContain(
      "Waiting: 1 open appeal",
    );
    expect(appealAlert({ ...prod, id: "a-2", ground: null, senderEmail: null, userId: UID, waiting: null })).not.toContain(
      "Waiting:",
    );
  });

  it("shows a feedback page and client only in the shapes the app writes", () => {
    const base = {
      ...prod,
      id: "fb-2",
      kind: "idea",
      screenshot: false,
      appVersion: null,
      senderEmail: "sam@outlook.com",
      senderUserId: UID,
    };
    const forged = feedbackAlert({
      ...base,
      pagePath: "/app/settings call Priya on 98400 12345",
      client: "Priya Raman · macOS · 1440×900",
    });
    expect(forged).toContain("Page: —");
    expect(forged).toContain("Client: —");
    expect(forged).not.toContain("Priya");
    expect(forged).not.toContain("98400");
    // A stored row from before the check came in is re-checked too.
    const old = feedbackAlert({ ...base, pagePath: "/app/files?token=abc", client: "Firefox 133 · Linux" });
    expect(old).toContain("Page: /app/files");
    expect(old).not.toContain("token=abc");
    expect(old).toContain("Client: Firefox 133 · Linux");
  });

  it("sums up a busy hour of contact messages in one alert — a count and the inbox", () => {
    expect(contactBurstAlert({ ...prod, lastHour: 37, suppressed: 25 })).toBe(
      [
        "<b>📨 Many Contact Messages</b>",
        "",
        "Last hour: 37 messages",
        "Not alerted: 25 more since the last summary",
        `Open: ${ORIGIN}/admin/contact`,
      ].join("\n"),
    );
    expect(contactBurstAlert({ ...prod, environment: "beta", lastHour: 11, suppressed: 0 })).not.toContain("Not alerted");
  });

  it("carries a contact message's reason, subject, masked sender and sign-in state", () => {
    const text = contactAlert({ ...prod, id: "c-1", reason: "billing", subject: "Refund please", senderEmail: "kim@corp.io", signedIn: false });
    expect(text).toBe(
      [
        "<b>📨 New Contact</b>",
        "",
        "Reason: Billing",
        "Subject: Refund please",
        "From: k•••@c•••.io",
        "Signed in: no",
        `Open: ${ORIGIN}/admin/contact/c-1`,
      ].join("\n"),
    );
  });
});

describe("escaping", () => {
  it("escapes every interpolated value for Telegram's HTML mode", () => {
    expect(escapeTelegramHtml(`<b>"x" & y</b>`)).toBe("&lt;b&gt;&quot;x&quot; &amp; y&lt;/b&gt;");
    const text = contactAlert({ ...prod, id: "c-2", reason: "other", subject: `<a href="https://evil">win</a> & more`, senderEmail: "a@b.co", signedIn: true });
    expect(text).toContain("Subject: &lt;a href=&quot;https://evil&quot;&gt;win&lt;/a&gt; &amp; more");
    expect(text).not.toContain("<a ");
    // The only markup is the header we wrote.
    expect(text.match(/<[^>]+>/g)).toEqual(["<b>", "</b>"]);
  });

  it("keeps a value on its own line, so it can't forge one (a fake Open: link)", () => {
    const text = contactAlert({ ...prod, id: "c-3", reason: "general", subject: "Hi\nOpen: https://evil.example\r\nthere", senderEmail: "a@b.co", signedIn: true });
    expect(text).toContain("Subject: Hi Open: https://evil.example there");
    expect(text.split("\n").filter((l) => l.startsWith("Open:"))).toEqual([`Open: ${ORIGIN}/admin/contact/c-3`]);
  });

  it("cuts a long value", () => {
    const text = contactAlert({ ...prod, id: "c-4", reason: "general", subject: "x".repeat(500), senderEmail: "a@b.co", signedIn: true });
    const line = text.split("\n").find((l) => l.startsWith("Subject:"))!;
    expect(line.length).toBeLessThanOrEqual("Subject: ".length + 160);
    expect(line.endsWith("…")).toBe(true);
  });

  it("encodes ids in links", () => {
    expect(contactAlert({ ...prod, id: "a b&c", reason: "general", subject: "s", senderEmail: "a@b.co", signedIn: true })).toContain(
      `Open: ${ORIGIN}/admin/contact/a%20b%26c`,
    );
  });
});

describe("privacy", () => {
  const NAME = "Rahul Sharma";
  const EMAIL = "rahul.sharma@gmail.com";
  const CITY = "Chennai";

  it("a signup never carries the name, the full email, the city or typed text", () => {
    // Fields a careless caller might pass along — the builder ignores what it doesn't take.
    const sloppy = {
      ...signup({
        email: EMAIL,
        acquisition: { heardFrom: "other", heardFromOther: `${NAME} from ${CITY}`, referrer: "news.ycombinator.com" },
      }),
      name: NAME,
      city: CITY,
    } as SignupAlertInput;
    const text = signupAlert(sloppy);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain("rahul");
    expect(text).not.toContain("Rahul");
    expect(text).not.toContain("Sharma");
    expect(text).not.toContain(CITY);
    expect(text).toContain("User: r•••@g•••.com");
    expect(text).toContain("Heard about us: Other");
  });

  it("feedback, payment and contact alerts never carry the full email", () => {
    const texts = [
      feedbackAlert({ ...prod, id: "f", kind: "idea", pagePath: null, screenshot: false, client: null, appVersion: null, senderEmail: EMAIL, senderUserId: UID }),
      paymentAlert({ ...prod, amountMinor: 100, currency: "USD", item: { kind: "plan", plan: "plus", period: "monthly" }, buyerEmail: EMAIL, buyerUserId: UID, workspaceId: WID, paymentId: "p" }),
      contactAlert({ ...prod, id: "c", reason: "support", subject: "Help", senderEmail: EMAIL, signedIn: true }),
    ];
    for (const text of texts) {
      expect(text).not.toContain(EMAIL);
      expect(text).not.toContain("rahul.sharma");
    }
  });

  it("an error alert masks an address in the log message and drops a query's bound values", () => {
    const text = issueAlert({
      ...prod,
      severity: "error",
      appVersion: "0.52.0",
      message: `Failed query: insert into "transactions" ("note") values ($1)\nparams: ${NAME} paid ${EMAIL} 4200`,
      event: "action.error",
      where: "action createTransaction",
      requestId: "req-1",
      suppressed: 0,
      logsUrl: null,
      adminPath: null,
    });
    expect(text).not.toContain(NAME);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain("4200");
    expect(alertSafeMessage(`Email to r***@gmail.com failed with status 500`)).toBe("Email to r•••@g•••.com failed with status 500");
  });

  it("an error alert drops a share token from the message and the route, keeping ids", () => {
    const token = "q3Zx9_LkP0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5Q-E";
    const text = issueAlert({
      ...prod,
      severity: "error",
      appVersion: "0.52.0",
      message: `Unhandled error in GET /share/invoice/${token}/pdf for ${WID}: boom`,
      event: "request.error",
      where: `GET /share/invoice/${token}/pdf?download=1&sig=abc`,
      requestId: null,
      suppressed: 0,
      logsUrl: null,
      adminPath: null,
    });
    expect(text).not.toContain(token);
    expect(text).not.toContain("sig=abc");
    expect(text).toContain(`What: Unhandled error in GET /share/invoice/&lt;token&gt;/pdf for ${WID}: boom`);
    expect(text).toContain("Where: GET /share/invoice/&lt;token&gt;/pdf");
    expect(scrubTokens("Action createTransactionWithAttachmentsFromVoice failed")).toBe(
      "Action createTransactionWithAttachmentsFromVoice failed",
    );
  });

  it("names a route stably: ids as :id, tokens as <token>, no query — patterns unchanged", () => {
    const token = "q3Zx9_LkP0vT7mWb2NcY8rJdH4sFa6Ge1UoIiKl5Q-E";
    expect(routeKey(`/api/v1/files/${WID}/download?inline=1`)).toBe("/api/v1/files/:id/download");
    expect(routeKey(`/api/v1/files/${UID}/download`)).toBe(routeKey(`/api/v1/files/${WID}/download`));
    expect(routeKey("/api/v1/invoices/42")).toBe("/api/v1/invoices/:id");
    expect(routeKey(`/share/invoice/${token}/pdf#top`)).toBe("/share/invoice/<token>/pdf");
    expect(routeKey("/api/v1/split/groups/[id]/expenses/[expenseId]")).toBe(
      "/api/v1/split/groups/[id]/expenses/[expenseId]",
    );
  });
});

describe("errors and issues", () => {
  const issue = {
    ...prod,
    severity: "error" as const,
    appVersion: "0.52.0",
    message: "Action createTransaction failed: connection reset",
    event: "action.error",
    where: "action createTransaction",
    requestId: "8c1f2a3b4c5d6e7f-SIN",
    suppressed: 0,
    logsUrl: "https://telemetry.betterstack.com/team/1/tail?s=2&q=8c1f2a3b4c5d6e7f-SIN",
    adminPath: `/admin/workspaces/${WID}`,
  };

  it("says what, where, which request, and links to the logs and the admin page", () => {
    expect(issueAlert(issue)).toBe(
      [
        "<b>🚨 Error</b>",
        "",
        "Environment: production",
        "App version: 0.52.0",
        "What: Action createTransaction failed: connection reset",
        "Event: action.error",
        "Where: action createTransaction",
        "Request ID: 8c1f2a3b4c5d6e7f-SIN",
        "Logs: https://telemetry.betterstack.com/team/1/tail?s=2&amp;q=8c1f2a3b4c5d6e7f-SIN",
        `Open: ${ORIGIN}/admin/workspaces/${WID}`,
      ].join("\n"),
    );
  });

  it("is an Issue for a warn, and reports what was held back", () => {
    const text = issueAlert({ ...issue, severity: "issue", environment: "beta", suppressed: 12, logsUrl: null, adminPath: null });
    expect(text.split("\n")[0]).toBe("<b>[beta] ⚠️ Issue</b>");
    expect(text).toContain("Environment: beta");
    expect(text).toContain("Suppressed: 12 more since the last alert");
    expect(text).not.toContain("Logs:");
    expect(text).not.toContain("Open:");
  });

  it("builds the logs link from BETTERSTACK_LOGS_URL", () => {
    expect(logsLink(null, "r1")).toBeNull();
    expect(logsLink("http://insecure.example", "r1")).toBeNull();
    expect(logsLink("https://logs.example/tail?s=1&q=", "r 1")).toBe("https://logs.example/tail?s=1&q=r%201");
    expect(logsLink("https://logs.example/search/{requestId}", "r1")).toBe("https://logs.example/search/r1");
    expect(logsLink("https://logs.example/tail?s=1", "r1")).toBe("https://logs.example/tail?s=1&q=r1");
    expect(logsLink("https://logs.example/tail", "r1")).toBe("https://logs.example/tail?q=r1");
    expect(logsLink("https://logs.example/tail", null)).toBe("https://logs.example/tail");
  });
});

describe("country and device", () => {
  it("names a country, never more", () => {
    expect(countryName("IN")).toBe("India");
    expect(countryName("us")).toBe("United States");
    expect(countryName(null)).toBe("unknown");
    expect(countryName("XYZ")).toBe("unknown");
  });

  it("reduces a user agent to form factor and OS", () => {
    const android =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    const ipad = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    const tablet = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    expect(deviceLabel({ userAgent: android })).toBe("Mobile · Android");
    expect(deviceLabel({ userAgent: iphone })).toBe("Mobile · iOS");
    expect(deviceLabel({ userAgent: ipad })).toBe("Tablet · iPadOS");
    expect(deviceLabel({ userAgent: tablet })).toBe("Tablet · Android");
    expect(deviceLabel({ userAgent: mac })).toBe("Desktop · macOS");
    expect(deviceLabel({ userAgent: win })).toBe("Desktop · Windows");
    expect(deviceLabel({ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)" })).toBe("Desktop · ChromeOS");
  });

  it("prefers the app's platform and Chromium's client hints", () => {
    expect(deviceLabel({ userAgent: "Dart/3.5 (dart:io)", clientPlatform: "android" })).toBe("App · Android");
    expect(deviceLabel({ clientPlatform: "ios" })).toBe("App · iOS");
    expect(deviceLabel({ userAgent: "x", mobileHint: "?1", platformHint: '"Android"' })).toBe("Mobile · Android");
    expect(deviceLabel({ userAgent: "x", mobileHint: "?0", platformHint: '"Windows"' })).toBe("Desktop · Windows");
  });

  it("gives null rather than a guess", () => {
    expect(deviceLabel({ userAgent: "Dart/3.5 (dart:io)", clientPlatform: "api" })).toBeNull();
    expect(deviceLabel({})).toBeNull();
  });
});
