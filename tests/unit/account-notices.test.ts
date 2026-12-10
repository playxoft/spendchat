import { describe, expect, it } from "vitest";
import {
  APPEAL_WINDOW_DAYS,
  BAN_GROUNDS,
  BAN_GROUND_KEYS,
  NOTICE_TEMPLATES,
  appealReplyTemplate,
  banGroundLabel,
  fillNotice,
  getNoticeTemplate,
  greetingName,
  isBanGround,
  noticeProblems,
  restoreTemplates,
  splitNotice,
  suspensionTemplates,
  warningTemplates,
} from "@/lib/account-notices";
import { appealAlert } from "@/lib/ops-alert-messages";

/**
 * The account-notice rules (`lib/account-notices.ts`): the grounds a person is
 * told, the templates an admin starts from, and the placeholder checks that
 * keep `{{typos}}` and unfinished `[[fill-ins]]` out of anyone's inbox.
 */

const ALL = { name: "Asha", appeal_link: "https://spendchat.app/appeal/x", terms_link: "https://spendchat.app/terms", support_email: "support@spendchat.app" };

describe("grounds", () => {
  it("are the seven the person can be told, each with a label", () => {
    expect(BAN_GROUND_KEYS).toEqual([
      "spam_abuse",
      "payment_fraud",
      "illegal_content",
      "security",
      "impersonation",
      "terms_breach",
      "other",
    ]);
    expect(banGroundLabel("payment_fraud")).toBe("Payment fraud or chargeback abuse");
    expect(banGroundLabel("security")).toBe("A risk to the security of SpendChat or its users");
    expect(banGroundLabel("nope")).toBeNull();
    expect(banGroundLabel(null)).toBeNull();
    expect(isBanGround("other")).toBe(true);
    expect(isBanGround("toString")).toBe(false);
  });
});

describe("placeholders", () => {
  it("split a text into runs and placeholders, tolerating inner spaces", () => {
    expect(splitNotice("Hi {{name}}, see {{ terms_link }}.")).toEqual([
      { text: "Hi " },
      { placeholder: "name" },
      { text: ", see " },
      { placeholder: "terms_link" },
      { text: "." },
    ]);
    expect(() => splitNotice("Hi {{nmae}}")).toThrow(/Unknown placeholder/);
  });

  it("are filled, and an unknown one or one with no value is refused", () => {
    expect(fillNotice("Hi {{name}} — {{support_email}}", ALL)).toBe("Hi Asha — support@spendchat.app");
    expect(() => fillNotice("Hi {{first_name}}", ALL)).toThrow();
    expect(() => fillNotice("Appeal: {{appeal_link}}", { name: "Asha" })).toThrow(/No value/);
  });

  it("are checked per kind: the appeal link only in a suspension, only the name in a subject", () => {
    expect(noticeProblems("Appeal: {{appeal_link}}", { kind: "suspension", field: "body" })).toBeNull();
    expect(noticeProblems("Appeal: {{appeal_link}}", { kind: "warning", field: "body" })).toMatch(/only works in a suspension/);
    expect(noticeProblems("Hi {{name}}", { kind: "suspension", field: "subject" })).toBeNull();
    expect(noticeProblems("{{terms_link}}", { kind: "suspension", field: "subject" })).toMatch(/subject can only use/);
    expect(noticeProblems("Hi {{nmae}}", { kind: "warning", field: "body" })).toMatch(/isn't a placeholder/);
    expect(noticeProblems("Because [[say what]].", { kind: "warning", field: "body" })).toMatch(/Replace the \[\[…\]\]/);
  });

  it("fill the greeting with a first name, or 'there'", () => {
    expect(greetingName("Nitheesh Kumar")).toBe("Nitheesh");
    expect(greetingName("  ")).toBe("there");
    expect(greetingName(null)).toBe("there");
    expect(greetingName("x".repeat(41))).toBe("there");
  });
});

describe("templates", () => {
  it("have unique keys, and every one is valid apart from the [[fill-ins]] it asks the admin to write", () => {
    const keys = NOTICE_TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of NOTICE_TEMPLATES) {
      const body = t.body.replace(/\[\[[^\]]*\]\]/g, "the specifics");
      expect(noticeProblems(t.subject, { kind: t.kind, field: "subject" }), t.key).toBeNull();
      expect(noticeProblems(body, { kind: t.kind, field: "body" }), t.key).toBeNull();
      expect(t.body.startsWith("Hi {{name}},"), t.key).toBe(true);
      expect(() => fillNotice(body, ALL)).not.toThrow();
    }
  });

  it("make the admin write the specifics for 'Other' and for a warning that restores", () => {
    for (const key of ["suspension_other", "warning_other", "suspension_custom", "reinstated_warned", "appeal_upheld", "appeal_reinstated_warned"]) {
      const t = getNoticeTemplate(key)!;
      expect(noticeProblems(t.body, { kind: t.kind, field: "body" }), key).toMatch(/\[\[/);
    }
    for (const key of ["suspension_spam_abuse", "warning_security", "reinstated", "appeal_reinstated"]) {
      const t = getNoticeTemplate(key)!;
      expect(noticeProblems(t.body, { kind: t.kind, field: "body" }), key).toBeNull();
    }
  });

  it("give each ground a suspension: what happened, what it means, how to appeal and by when", () => {
    for (const ground of BAN_GROUND_KEYS) {
      const [own, ...rest] = suspensionTemplates(ground);
      expect(own!.ground).toBe(ground);
      expect(rest.map((t) => t.key)).toEqual(ground === "other" ? [] : ["suspension_custom"]);
      expect(own!.subject).toBe("Your SpendChat account has been suspended");
      expect(own!.body).toContain(BAN_GROUNDS[ground].because);
      expect(own!.body).toContain("{{appeal_link}}");
      expect(own!.body).toContain(`within ${APPEAL_WINDOW_DAYS} days`);
      expect(own!.body).toContain("Nothing in your account has been deleted");
      expect(own!.body).toContain("can't sign in");
      expect(own!.body).toContain("{{terms_link}}");
      expect(own!.body).toContain("{{support_email}}");
    }
  });

  it("offer warnings per ground, restores with and without a warning, and a starter per appeal outcome", () => {
    expect(warningTemplates("spam_abuse").map((t) => t.key)).toEqual(["warning_spam_abuse", "warning_custom"]);
    expect(warningTemplates("other").map((t) => t.key)).toEqual(["warning_other"]);
    expect(restoreTemplates(false).map((t) => t.key)).toEqual(["reinstated"]);
    expect(restoreTemplates(true).map((t) => t.key)).toEqual(["reinstated_warned"]);
    expect(appealReplyTemplate("upheld").key).toBe("appeal_upheld");
    expect(appealReplyTemplate("unbanned").key).toBe("appeal_reinstated");
    expect(appealReplyTemplate("unbanned_warned").key).toBe("appeal_reinstated_warned");
    for (const t of NOTICE_TEMPLATES.filter((t) => t.kind !== "suspension")) {
      expect(t.body, t.key).not.toContain("{{appeal_link}}");
    }
  });

  it("read calmly: no shouting, urgency or 'verify your account' phrasing", () => {
    for (const t of NOTICE_TEMPLATES) {
      const words = `${t.subject} ${t.body}`;
      expect(words, t.key).not.toMatch(/\b[A-Z]{4,}\b/);
      expect(words, t.key).not.toMatch(/urgent|immediately|verify your|click here|act now|password|!/i);
    }
  });
});

describe("the ops alert for a new appeal", () => {
  it("carries the ground, a masked email, the user id and a link — never the appeal text", () => {
    const text = appealAlert({
      environment: "beta",
      origin: "https://beta.spendchat.app",
      id: "0195f3a2-0000-7000-8000-000000000001",
      ground: "spam_abuse",
      senderEmail: "rnithin@gmail.com",
      userId: "0195f3a2-0000-7000-8000-000000000002",
    });
    expect(text).toContain("<b>[beta] ⚖️ New Appeal</b>");
    expect(text).toContain("Ground: Spam or abuse");
    expect(text).toContain("From: r•••@g•••.com");
    expect(text).toContain("User ID: 0195f3a2-0000-7000-8000-000000000002");
    expect(text).toContain("Open: https://beta.spendchat.app/admin/appeals/0195f3a2-0000-7000-8000-000000000001");
    expect(text).not.toContain("rnithin");
    expect(appealAlert({ environment: "production", origin: "https://spendchat.app", id: "a", ground: null, senderEmail: null, userId: "u" })).toContain(
      "Ground: unknown",
    );
  });
});
