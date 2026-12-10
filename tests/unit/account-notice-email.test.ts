import { describe, expect, it } from "vitest";
import { getNoticeTemplate } from "@/lib/account-notices";
import { accountNoticeEmail, siteUrl } from "@/lib/email-templates";
import { siteConfig } from "@/lib/site";

/**
 * The account-notice email (`accountNoticeEmail`): the admin's plain text,
 * escaped into the shared layout, the placeholders filled — the links ours,
 * as anchors in HTML and as URLs in the text twin — and for a suspension the
 * one button, "Appeal this decision".
 */

const APPEAL = `${siteUrl("/appeal/")}v1.abc.def`;

function suspension(body?: string) {
  const t = getNoticeTemplate("suspension_spam_abuse")!;
  return accountNoticeEmail({
    kind: "suspension",
    subject: t.subject,
    body: body ?? t.body,
    name: "Asha Rao",
    appealUrl: APPEAL,
    recipientEmail: "asha@example.com",
  });
}

describe("account notice email", () => {
  it("fills the name and the links, in both bodies, and leaves no placeholder behind", () => {
    const email = suspension();
    expect(email.subject).toBe("Your SpendChat account has been suspended");
    for (const body of [email.html, email.text]) {
      expect(body).toContain("Hi Asha,");
      expect(body).not.toContain("{{");
      expect(body).not.toContain("Rao");
    }
    expect(email.text).toContain(`you can appeal within 30 days: ${APPEAL}`);
    expect(email.text).toContain(siteUrl("/terms"));
    expect(email.text).toContain(siteConfig.supportEmail);
    expect(email.html).toContain(`href="${APPEAL}"`);
    expect(email.html).toContain(`href="mailto:${siteConfig.supportEmail}"`);
    expect(email.html).toContain(`href="${siteUrl("/terms")}"`);
  });

  it("has one button — Appeal this decision — for a suspension only, and says the page never asks for a password", () => {
    const email = suspension();
    expect(email.html.match(/Appeal this decision/g)).toHaveLength(1);
    expect(email.text).toContain(`Appeal this decision: ${APPEAL}`);
    expect(email.text).toContain("never asks for your password or payment details");

    const t = getNoticeTemplate("reinstated")!;
    const restored = accountNoticeEmail({
      kind: "reinstatement",
      subject: t.subject,
      body: t.body,
      name: null,
      recipientEmail: "asha@example.com",
    });
    expect(restored.html).not.toContain("Appeal this decision");
    expect(restored.text).toContain("Hi there,");
    expect(restored.subject).toBe("Your SpendChat account has been restored");
  });

  it("escapes everything the admin wrote and the person's name, and keeps paragraphs and line breaks", () => {
    const email = accountNoticeEmail({
      kind: "warning",
      subject: "A warning about {{name}}'s account",
      body: 'Hi {{name}},\n\n<a href="https://evil.example">Verify</a> & <script>x</script>\nsecond line',
      name: '<img src=x onerror="alert(1)">',
      recipientEmail: "asha@example.com",
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain('<a href="https://evil.example">');
    expect(email.html).not.toContain("<img src=x");
    expect(email.html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;Verify&lt;/a&gt; &amp; &lt;script&gt;");
    expect(email.html).toContain("&lt;/script&gt;<br>second line");
    expect(email.html.match(/<p style="margin:0 0 16px;font-size:15px/g)).toHaveLength(2);
    expect(email.text).toContain('<a href="https://evil.example">Verify</a> & <script>x</script>\nsecond line');
    expect(email.subject).toBe(`A warning about <img's account`);
  });

  it("links only to our own site, and says why it arrived and that it isn't a newsletter", () => {
    const email = suspension();
    const hrefs = [...email.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href.startsWith(siteConfig.url) || href.startsWith("mailto:") || href.startsWith(siteConfig.links.playxoft), href).toBe(
        true,
      );
    }
    expect(email.text).toContain("This is a service notice about the SpendChat account for asha@example.com, not a newsletter");
    expect(email.html).toContain("not a newsletter");
  });

  it("refuses to render a placeholder it doesn't know", () => {
    expect(() => suspension("Hi {{nmae}}")).toThrow();
  });
});
