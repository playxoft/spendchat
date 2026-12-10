/**
 * What we tell a person when a site admin acts on their account — the
 * grounds a suspension or a warning can rest on, the notice templates the
 * admin starts from, and the placeholder rules every notice follows.
 *
 * Terms §11 / §18.2 (and the EU DSA's "statement of reasons") promise that a
 * suspension, a warning or a restore comes with a notice saying what we did
 * and why, and that a suspension notice carries a link to appeal within 30
 * days. The admin picks a ground and a template here, edits the words, and
 * the server fills the placeholders when it sends (`services/account-notices.ts`).
 *
 * Pure — no env, no DB — so the admin's composer (a client component), the
 * email template and the services all read the same list.
 *
 * **Placeholders** are `{{name}}` (the account's first name, or "there" —
 * filled by the server, so the admin never sees it), `{{appeal_link}}`
 * (suspensions only: a signed link to `/appeal/<token>`), `{{terms_link}}` and
 * `{{support_email}}`. Anything else in double braces is refused, so a typo
 * can't reach someone's inbox as `{{nmae}}`. A `[[…]]` fill-in marks words the
 * admin must write themselves (the "Other" ground, a warning's specifics); a
 * notice that still has one is refused too.
 */

/* ------------------------------------------------------------------------- */
/* Grounds                                                                    */
/* ------------------------------------------------------------------------- */

export type BanGroundInfo = {
  /** Shown to the person — on the suspended page, the appeal page and in the notice. */
  label: string;
  /** "We've suspended your account because …" — completes that sentence. */
  because: string;
};

export const BAN_GROUNDS = {
  spam_abuse: {
    label: "Spam or abuse",
    because:
      "it was used to send spam or to abuse other people — for example, unwanted invitations or messages sent through SpendChat, or automated use that strains the service",
  },
  payment_fraud: {
    label: "Payment fraud or chargeback abuse",
    because:
      "of payments on it that look fraudulent — for example, a card used without its owner's permission, or chargebacks filed for purchases that were delivered",
  },
  illegal_content: {
    label: "Illegal content",
    because: "it was used to store or share content that appears to be illegal",
  },
  security: {
    label: "A risk to the security of SpendChat or its users",
    because:
      "of activity on it that put the security of SpendChat or its users at risk — for example, trying to get into accounts or systems without permission",
  },
  impersonation: {
    label: "Impersonation or a fake account",
    because: "it appears to impersonate another person or organisation, or to have been set up with false details",
  },
  terms_breach: {
    label: "Another breach of our Terms",
    because: "of use that breaks our Terms of Service",
  },
  other: {
    label: "Other",
    because: "[[say what happened, in plain words]]",
  },
} as const satisfies Record<string, BanGroundInfo>;

export type BanGround = keyof typeof BAN_GROUNDS;

export const BAN_GROUND_KEYS = Object.keys(BAN_GROUNDS) as BanGround[];

export function isBanGround(value: unknown): value is BanGround {
  return typeof value === "string" && Object.hasOwn(BAN_GROUNDS, value);
}

/** The label the person sees, or null for a missing / retired ground. */
export function banGroundLabel(ground: string | null | undefined): string | null {
  return isBanGround(ground) ? BAN_GROUNDS[ground].label : null;
}

/* ------------------------------------------------------------------------- */
/* Limits                                                                     */
/* ------------------------------------------------------------------------- */

/** A suspension can be appealed for this long after its notice (Terms §11). */
export const APPEAL_WINDOW_DAYS = 30;
export const NOTICE_SUBJECT_MAX = 200;
export const NOTICE_BODY_MAX = 5000;
export const APPEAL_MESSAGE_MIN = 20;
export const APPEAL_MESSAGE_MAX = 5000;
/** Appeals one account may send in 24 hours (one may be open at a time). */
export const APPEALS_PER_DAY = 3;
/** What the confirmation promises. */
export const APPEAL_REPLY_DAYS_TEXT = "usually within 3 business days";

/* ------------------------------------------------------------------------- */
/* Kinds and outcomes                                                         */
/* ------------------------------------------------------------------------- */

/** Mirrors `ACCOUNT_NOTICE_KINDS` in the schema (kept here so client code needn't import it). */
export type NoticeKind = "suspension" | "warning" | "reinstatement" | "appeal_reply";

export const NOTICE_KIND_LABELS: Record<NoticeKind, string> = {
  suspension: "Suspension",
  warning: "Warning",
  reinstatement: "Restored",
  appeal_reply: "Appeal reply",
};

export const APPEAL_RESOLUTIONS = ["upheld", "unbanned", "unbanned_warned"] as const;
export type AppealResolution = (typeof APPEAL_RESOLUTIONS)[number];

export const APPEAL_RESOLUTION_LABELS: Record<AppealResolution, string> = {
  upheld: "Suspension kept",
  unbanned: "Account restored",
  unbanned_warned: "Restored with a warning",
};

export type AppealStatus = "open" | "answered" | "closed";

export const APPEAL_STATUS_LABELS: Record<AppealStatus, string> = {
  open: "Open",
  answered: "Answered",
  closed: "Closed",
};

/* ------------------------------------------------------------------------- */
/* Placeholders                                                               */
/* ------------------------------------------------------------------------- */

export const NOTICE_PLACEHOLDERS = ["name", "appeal_link", "terms_link", "support_email"] as const;
export type NoticePlaceholder = (typeof NOTICE_PLACEHOLDERS)[number];

export const PLACEHOLDER_HINTS: Record<NoticePlaceholder, string> = {
  name: "Their first name, or “there”",
  appeal_link: "The link to appeal (suspensions only)",
  terms_link: "Our Terms of Service",
  support_email: "Our support address",
};

function isPlaceholder(value: string): value is NoticePlaceholder {
  return (NOTICE_PLACEHOLDERS as readonly string[]).includes(value);
}

/** Anything between double braces — checked against the list, so a typo is caught. */
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;
/** A fill-in the admin still has to write. */
const FILL_IN_RE = /\[\[[^\]]*\]\]/;

export type NoticeSegment = { text: string } | { placeholder: NoticePlaceholder };

/**
 * Split notice text into literal runs and placeholders, in order. Throws on an
 * unknown placeholder — `noticeProblems` is the friendly check to run first.
 */
export function splitNotice(text: string): NoticeSegment[] {
  const out: NoticeSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const key = m[1]!.trim();
    if (!isPlaceholder(key)) throw new Error(`Unknown placeholder {{${key}}}`);
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ placeholder: key });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** The placeholders a field may use, by notice kind. */
function allowedIn(kind: NoticeKind, field: "subject" | "body"): readonly NoticePlaceholder[] {
  if (field === "subject") return ["name"];
  return kind === "suspension" ? NOTICE_PLACEHOLDERS : ["name", "terms_link", "support_email"];
}

/**
 * The first thing wrong with a notice's subject or body, as a sentence the
 * admin can act on — or null when it can be sent.
 */
export function noticeProblems(
  text: string,
  { kind, field }: { kind: NoticeKind; field: "subject" | "body" },
): string | null {
  const allowed = allowedIn(kind, field);
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const key = m[1]!.trim();
    if (!isPlaceholder(key)) {
      return `{{${key}}} isn't a placeholder we can fill. Use ${allowed.map((p) => `{{${p}}}`).join(", ")}.`;
    }
    if (!allowed.includes(key)) {
      return field === "subject"
        ? `A subject can only use {{name}}.`
        : `{{${key}}} only works in a suspension notice.`;
    }
  }
  if (FILL_IN_RE.test(text)) return "Replace the [[…]] part with your own words before sending.";
  return null;
}

export type NoticeValues = Partial<Record<NoticePlaceholder, string>>;

/**
 * Substitute the placeholders. Throws on an unknown one or one with no value —
 * an email must never go out with `{{…}}` left in it.
 */
export function fillNotice(text: string, values: NoticeValues): string {
  return splitNotice(text)
    .map((seg) => {
      if ("text" in seg) return seg.text;
      const value = values[seg.placeholder];
      if (value === undefined) throw new Error(`No value for {{${seg.placeholder}}}`);
      return value;
    })
    .join("");
}

/** The person's first name for `{{name}}`, or "there" ("Hi there,"). */
export function greetingName(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first && first.length <= 40 ? first : "there";
}

/* ------------------------------------------------------------------------- */
/* Templates                                                                  */
/* ------------------------------------------------------------------------- */

export type NoticeTemplate = {
  key: string;
  kind: NoticeKind;
  /** The ground it's written for; none = usable with any. */
  ground?: BanGround;
  /** For appeal replies: the outcome it announces. */
  outcome?: AppealResolution;
  /** "Restore with a warning" (for `warning` templates that also lift a suspension). */
  restores?: boolean;
  /** Shown in the template picker. */
  label: string;
  subject: string;
  body: string;
};

const SIGN_OFF = "— The SpendChat team";
const QUESTIONS = "If you have questions, reply to this email or write to {{support_email}}.";
const RULES = "The rules we applied are in our Terms of Service: {{terms_link}}";

function lines(...parts: string[]): string {
  return parts.join("\n\n");
}

const SUSPENSION_SUBJECT = "Your SpendChat account has been suspended";
const WARNING_SUBJECT = "A warning about your SpendChat account";
const RESTORED_SUBJECT = "Your SpendChat account has been restored";
const RESTORED_WARNED_SUBJECT = "Your SpendChat account has been restored, with a warning";

function suspensionBody(because: string): string {
  return lines(
    "Hi {{name}},",
    `We've suspended your SpendChat account because ${because}.`,
    [
      "What this means:",
      "- You can't sign in to SpendChat while the account is suspended.",
      "- Your data is kept as it is. Nothing in your account has been deleted or changed.",
      "- A paid plan on the account isn't cancelled by this. If you'd like it cancelled, or a copy of your data, reply to this email and we'll help.",
    ].join("\n"),
    `If you think we got this wrong, you can appeal within ${APPEAL_WINDOW_DAYS} days: {{appeal_link}}`,
    "A person on our team reviews every appeal, and we'll reply to you by email.",
    RULES,
    QUESTIONS,
    SIGN_OFF,
  );
}

function warningBody(because: string): string {
  return lines(
    "Hi {{name}},",
    `We're writing about your SpendChat account because ${because}.`,
    "This is a warning. Your account is not suspended, and you can keep using SpendChat as usual. If it happens again, we may suspend the account.",
    "If you think we've got this wrong, reply to this email and a person on our team will look at it again.",
    RULES,
    QUESTIONS,
    SIGN_OFF,
  );
}

const RESTORED_LINE =
  "We've lifted the suspension on your SpendChat account. You can sign in again as usual, and everything in your account is as you left it.";
const WARNING_LINE =
  "We're restoring it with a warning: [[say what must not happen again]]. If it happens again, we may suspend the account again.";

const groundTemplates: NoticeTemplate[] = BAN_GROUND_KEYS.flatMap((ground): NoticeTemplate[] => [
  {
    key: `suspension_${ground}`,
    kind: "suspension",
    ground,
    label: BAN_GROUNDS[ground].label,
    subject: SUSPENSION_SUBJECT,
    body: suspensionBody(BAN_GROUNDS[ground].because),
  },
  {
    key: `warning_${ground}`,
    kind: "warning",
    ground,
    label: BAN_GROUNDS[ground].label,
    subject: WARNING_SUBJECT,
    body: warningBody(BAN_GROUNDS[ground].because),
  },
]);

export const NOTICE_TEMPLATES: readonly NoticeTemplate[] = [
  ...groundTemplates,
  {
    key: "suspension_custom",
    kind: "suspension",
    label: "Write your own",
    subject: SUSPENSION_SUBJECT,
    body: suspensionBody("[[say what happened, in plain words]]"),
  },
  {
    key: "warning_custom",
    kind: "warning",
    label: "Write your own",
    subject: WARNING_SUBJECT,
    body: warningBody("[[say what happened, in plain words]]"),
  },
  {
    key: "reinstated",
    kind: "reinstatement",
    label: "Account restored",
    subject: RESTORED_SUBJECT,
    body: lines("Hi {{name}},", RESTORED_LINE, "Thank you for your patience while we looked into this.", QUESTIONS, SIGN_OFF),
  },
  {
    key: "reinstated_warned",
    kind: "warning",
    restores: true,
    label: "Restored with a warning",
    subject: RESTORED_WARNED_SUBJECT,
    body: lines("Hi {{name}},", RESTORED_LINE, WARNING_LINE, RULES, QUESTIONS, SIGN_OFF),
  },
  {
    key: "appeal_upheld",
    kind: "appeal_reply",
    outcome: "upheld",
    label: "Keep the suspension",
    subject: "We've reviewed your appeal",
    body: lines(
      "Hi {{name}},",
      "Thank you for your appeal. A person on our team has reviewed it, together with the reasons for the suspension, and we've decided to keep your SpendChat account suspended.",
      "[[say why, in plain words — what the review found]]",
      "Your data is still kept as it is. If you'd like a copy of it, or a paid plan on the account cancelled, reply to this email and we'll help.",
      "If you have new information, reply to this email and we'll look at it. You can also take the decision to a court or, where one is available to you, an out-of-court dispute settlement body.",
      SIGN_OFF,
    ),
  },
  {
    key: "appeal_reinstated",
    kind: "appeal_reply",
    outcome: "unbanned",
    label: "Restore the account",
    subject: "We've reviewed your appeal: your SpendChat account is restored",
    body: lines(
      "Hi {{name}},",
      "Thank you for your appeal. A person on our team has reviewed it, and we've lifted the suspension on your SpendChat account. You can sign in again as usual, and everything in your account is as you left it.",
      "We're sorry for the trouble.",
      QUESTIONS,
      SIGN_OFF,
    ),
  },
  {
    key: "appeal_reinstated_warned",
    kind: "appeal_reply",
    outcome: "unbanned_warned",
    label: "Restore with a warning",
    subject: "We've reviewed your appeal: your SpendChat account is restored, with a warning",
    body: lines(
      "Hi {{name}},",
      "Thank you for your appeal. A person on our team has reviewed it, and we've lifted the suspension on your SpendChat account. You can sign in again, and everything in your account is as you left it.",
      WARNING_LINE,
      RULES,
      QUESTIONS,
      SIGN_OFF,
    ),
  },
];

export function getNoticeTemplate(key: string | null | undefined): NoticeTemplate | null {
  return NOTICE_TEMPLATES.find((t) => t.key === key) ?? null;
}

/** Suspension templates for a ground: its own first, then "Write your own". */
export function suspensionTemplates(ground: BanGround): NoticeTemplate[] {
  // "Other" is already a write-your-own; offering both would list one text twice.
  return NOTICE_TEMPLATES.filter(
    (t) => t.kind === "suspension" && (t.ground === ground || (!t.ground && ground !== "other")),
  );
}

/** Warning templates (no restore) for a ground, its own first. */
export function warningTemplates(ground: BanGround): NoticeTemplate[] {
  return NOTICE_TEMPLATES.filter(
    (t) => t.kind === "warning" && !t.restores && (t.ground === ground || (!t.ground && ground !== "other")),
  );
}

/** The templates for lifting a suspension, with or without a warning. */
export function restoreTemplates(withWarning: boolean): NoticeTemplate[] {
  return NOTICE_TEMPLATES.filter((t) => (withWarning ? t.kind === "warning" && t.restores : t.kind === "reinstatement"));
}

/** The appeal-reply starter for an outcome. */
export function appealReplyTemplate(outcome: AppealResolution): NoticeTemplate {
  return NOTICE_TEMPLATES.find((t) => t.kind === "appeal_reply" && t.outcome === outcome)!;
}
