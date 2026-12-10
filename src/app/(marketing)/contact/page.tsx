import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  CircleHelp,
  Clock,
  Mail,
  MessageSquare,
  ShieldCheck,
  ShieldAlert,
  Tag,
  UserRound,
} from "lucide-react";
import { JsonLd } from "@/components/json-ld";
import { ContactForm } from "@/components/marketing/contact-form";
import { createMetadata } from "@/lib/seo";
import { siteConfig } from "@/lib/site";

const description =
  "Questions, billing, partnerships or a privacy request? Send the SpendChat team a message — a real person replies by email, usually within two business days.";

export const metadata = createMetadata({
  title: "Contact",
  description,
  path: "/contact",
});

const expectations = [
  {
    icon: Clock,
    title: "A reply within about two business days",
    body: "Business days are Monday to Friday. We're a small team, and we read every message.",
  },
  {
    icon: UserRound,
    title: "From a person, by email",
    body: "We write back to the address you give us. There's no ticket portal to sign in to.",
  },
  {
    icon: ShieldCheck,
    title: "Used only to answer you",
    body: "No newsletter sign-up, no sales follow-ups. Messages are deleted after two years.",
  },
];

const quickLinks: { href: string; label: string; body: string; icon: typeof BookOpen; external?: boolean }[] = [
  { href: "/docs", label: "Docs", body: "How every feature works", icon: BookOpen },
  { href: "/faq", label: "FAQ", body: "Quick answers to common questions", icon: CircleHelp },
  { href: "/pricing", label: "Pricing", body: "Plans, trials and what's included", icon: Tag },
  {
    href: "/privacy#your-rights",
    label: "Privacy requests",
    body: "Your rights — or pick “Privacy & data request” in the form",
    icon: ShieldCheck,
  },
  {
    href: `${siteConfig.links.github}/security/policy`,
    label: "Report a security issue",
    body: "Private disclosure through our security policy",
    icon: ShieldAlert,
    external: true,
  },
];

/**
 * The contact page: the form (`ContactForm`, posting to `/api/contact`) beside
 * what to expect, quick links and the support address. Static — nothing here
 * depends on who's looking; the form fetches its own token when it mounts.
 */
export default function ContactPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-10 sm:pt-16">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "ContactPage",
          name: `Contact ${siteConfig.name}`,
          description,
          url: `${siteConfig.url}/contact`,
          mainEntity: {
            "@type": "Organization",
            name: siteConfig.name,
            url: siteConfig.url,
            email: siteConfig.supportEmail,
            contactPoint: {
              "@type": "ContactPoint",
              contactType: "customer support",
              email: siteConfig.supportEmail,
              availableLanguage: ["English"],
            },
          },
        }}
      />

      <header className="max-w-2xl">
        <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-muted-foreground">
          <MessageSquare aria-hidden className="size-3.5" /> Contact
        </span>
        <h1 className="mt-5 text-balance text-4xl font-semibold tracking-tight sm:text-5xl">Get in touch</h1>
        <p className="mt-5 text-pretty text-lg text-muted-foreground">
          A question about {siteConfig.name}, help with your account, billing for a team, a partnership or a press
          enquiry — tell us what you need and we&apos;ll get back to you.
        </p>
      </header>

      <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-12">
        <section aria-labelledby="contact-form-heading" className="min-w-0 rounded-3xl border bg-card p-5 sm:p-8">
          <h2 id="contact-form-heading" className="text-xl font-semibold tracking-tight">
            Send us a message
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">Every field is required unless it says otherwise.</p>
          <div className="mt-6">
            <ContactForm />
          </div>
        </section>

        <aside className="space-y-8">
          <section aria-labelledby="expect-heading">
            <h2 id="expect-heading" className="text-sm font-semibold">
              What to expect
            </h2>
            <ul className="mt-4 space-y-4">
              {expectations.map((e) => (
                <li key={e.title} className="flex gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
                    <e.icon aria-hidden className="size-4" />
                  </span>
                  <div>
                    <p className="text-sm font-medium">{e.title}</p>
                    <p className="mt-0.5 text-sm text-muted-foreground">{e.body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="links-heading">
            <h2 id="links-heading" className="text-sm font-semibold">
              You might find the answer here
            </h2>
            <ul className="mt-3 divide-y rounded-2xl border bg-card">
              {quickLinks.map((l) => {
                const body = (
                  <>
                    <l.icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{l.label}</span>
                      <span className="block text-xs text-muted-foreground">{l.body}</span>
                    </span>
                    <ArrowUpRight
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                    />
                  </>
                );
                const cls =
                  "group flex items-start gap-3 px-4 py-3 outline-none transition-colors first:rounded-t-2xl last:rounded-b-2xl hover:bg-muted/50 focus-visible:bg-muted/60";
                return (
                  <li key={l.href}>
                    {l.external ? (
                      <a href={l.href} target="_blank" rel="noreferrer" className={cls}>
                        {body}
                      </a>
                    ) : (
                      <Link href={l.href} className={cls}>
                        {body}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-labelledby="email-heading" className="rounded-2xl border p-4">
            <h2 id="email-heading" className="flex items-center gap-2 text-sm font-semibold">
              <Mail aria-hidden className="size-4" /> Prefer email?
            </h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Write to{" "}
              <a
                href={`mailto:${siteConfig.supportEmail}`}
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                {siteConfig.supportEmail}
              </a>
              . The form is quicker for us to sort, but either reaches the same people.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
