import { describe, expect, it } from "vitest";
import { classifyStudentEmail, emailDomain, isCollegeEmail } from "@/lib/academic-domains";
import { ACADEMIC_DOMAINS, ACADEMIC_ENDINGS, ACADEMIC_SOURCES } from "@/lib/academic-domains/data";
import { seal, sealBytes, unsealBytes } from "@/lib/secret-box";
import { studentCodeEmail, studentConfirmEmail, studentRejectedEmail } from "@/lib/email-templates";
import { STUDENT_ADMIN_REJECT_REASONS, STUDENT_APPLY_HREF, STUDENT_REJECT_REASONS } from "@/lib/students";

/**
 * The student discount form's pure parts (2026-12-29): which addresses count
 * as college ones, the photo encryption, and the three emails.
 */

describe("college email lists", () => {
  it("ship tens of thousands of domains from both sources, with no school-level endings", () => {
    expect(ACADEMIC_DOMAINS.split("\n").length).toBeGreaterThan(25_000);
    expect(ACADEMIC_SOURCES.swot).toMatch(/^[0-9a-f]{7,} \d{4}-\d{2}-\d{2}$/);
    expect(ACADEMIC_SOURCES.hipo).toMatch(/^[0-9a-f]{7,} \d{4}-\d{2}-\d{2}$/);
    const endings = ACADEMIC_ENDINGS.split("\n");
    expect(endings).toContain("ac.za");
    for (const e of endings) {
      expect(e).not.toMatch(/^(k12|sch|school|hs|ms|sc|es|g12)\./);
      expect(e).not.toBe("ed.jp");
    }
  });

  it("recognises universities worldwide, including their subdomains", () => {
    for (const email of [
      "a@iitb.ac.in",
      "b@mit.edu",
      "c@ox.ac.uk",
      "d@student.uq.edu.au",
      "e@live.unc.edu",
      "f@mail.ustc.edu.cn",
      "G@MIT.EDU",
    ]) {
      expect(classifyStudentEmail(email).kind, email).toBe("college");
    }
    expect(isCollegeEmail("x@uct.ac.za")).toBe(true); // an ending where every domain is academic
  });

  it("never counts personal mailboxes, throwaways, school-level or unknown domains", () => {
    expect(classifyStudentEmail("a@gmail.com").kind).toBe("personal");
    expect(classifyStudentEmail("a@yahoo.co.in").kind).toBe("personal");
    expect(classifyStudentEmail("a@mailinator.com").kind).toBe("disposable");
    expect(classifyStudentEmail("a@lincoln.k12.ne.us").kind).toBe("other");
    expect(classifyStudentEmail("a@example-startup.io").kind).toBe("other");
    expect(classifyStudentEmail("not an email").kind).toBe("invalid");
    expect(classifyStudentEmail("a@").kind).toBe("invalid");
  });

  it("drops what swot stopped trusting, even under an academic parent", () => {
    // swot's abused.txt lists this subdomain while its university stays trusted.
    expect(classifyStudentEmail("a@2011.cqut.edu.cn").kind).toBe("other");
    expect(classifyStudentEmail("a@cqut.edu.cn").kind).toBe("college");
  });

  it("reads the domain of an address", () => {
    expect(emailDomain("  Someone@Sub.Example.AC.IN ")).toBe("sub.example.ac.in");
    expect(emailDomain("nope")).toBeNull();
  });
});

describe("photo encryption", () => {
  const SECRET = "a-test-secret-of-enough-length";
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

  it("round-trips, and the stored bytes aren't the image", async () => {
    const sealed = await sealBytes(bytes, "student-id-photo", SECRET);
    expect(sealed.byteLength).toBe(12 + bytes.byteLength + 16);
    expect(Array.from(sealed.slice(12, 16))).not.toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(Array.from((await unsealBytes(sealed, "student-id-photo", SECRET))!)).toEqual(Array.from(bytes));
  });

  it("refuses another key, another purpose, or tampered bytes", async () => {
    const sealed = await sealBytes(bytes, "student-id-photo", SECRET);
    expect(await unsealBytes(sealed, "student-id-photo", `${SECRET}-other`)).toBeNull();
    expect(await unsealBytes(sealed, "student-code", SECRET)).toBeNull();
    const tampered = sealed.slice();
    tampered[tampered.length - 1]! ^= 1;
    expect(await unsealBytes(tampered, "student-id-photo", SECRET)).toBeNull();
    expect(await unsealBytes(new Uint8Array(10), "student-id-photo", SECRET)).toBeNull();
    // Text sealing is unchanged beside it.
    expect(await seal("X", "p", SECRET)).toMatch(/^v1\./);
  });
});

describe("student emails", () => {
  it("asks to confirm, naming only the masked account (nothing the applicant typed), with a plain-text twin", () => {
    const mail = studentConfirmEmail({
      accountHint: "a•••@g•••.com",
      confirmUrl: "https://spendchat.app/student/confirm/scs_abc",
      hours: 48,
      needsReview: true,
      reviewWorkingDays: 3,
      recipientEmail: "asha@iitb.ac.in",
    });
    expect(mail.subject).toContain("student discount");
    expect(mail.html).toContain("https://spendchat.app/student/confirm/scs_abc");
    // Which account is asking, so a student can tell it isn't theirs.
    expect(mail.text).toContain("a•••@g•••.com");
    expect(mail.text).toContain("Not your account");
    expect(mail.text).toContain("Confirm my email: https://spendchat.app/student/confirm/scs_abc");
    expect(mail.text).toContain("within 3 working days");
  });

  it("sends the code with how to use it", () => {
    const mail = studentCodeEmail({
      name: "Asha",
      code: "STU4XYZ",
      billed: "billed monthly",
      offer: "40% off",
      months: 12,
      validUntil: "29 March 2027",
      recipientEmail: "asha@example.com",
    });
    expect(mail.html).toContain("STU4XYZ");
    expect(mail.text).toContain("STU4XYZ");
    expect(mail.text).toContain("29 March 2027");
    expect(mail.text).toContain("billed monthly");
  });

  it("says why it was turned down, escapes the note, and offers to try again unless it was already used", () => {
    const mail = studentRejectedEmail({
      name: null,
      reason: STUDENT_REJECT_REASONS.unreadable,
      note: "Blurry <img src=x>",
      hadPhoto: true,
      applyUrl: "https://spendchat.app/app/student",
      recipientEmail: "a@example.com",
    });
    expect(mail.html).not.toContain("<img src=x>");
    expect(mail.text).toContain("A note from our team: Blurry <img src=x>");
    expect(mail.text).toContain("We've deleted the photo you sent.");
    expect(mail.text).toContain("Apply again: https://spendchat.app/app/student");
    const used = studentRejectedEmail({
      name: null,
      reason: STUDENT_REJECT_REASONS.already_used,
      note: null,
      hadPhoto: false,
      applyUrl: null,
      recipientEmail: "a@example.com",
    });
    expect(used.text).not.toContain("Apply again");
  });

  it("keeps already_used for the server: admins can't pick it", () => {
    expect(STUDENT_ADMIN_REJECT_REASONS).not.toContain("already_used");
    expect(STUDENT_APPLY_HREF).toBe("/sign-in?next=%2Fapp%2Fstudent");
  });
});
