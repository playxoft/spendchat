"use client";

import type { ReactNode } from "react";
import { AppEntryLink } from "@/components/app-entry-link";
import { Heart } from "lucide-react";
import { GithubIcon } from "@/components/icons/github";
import { useSignedInHint } from "@/components/marketing/primary-cta";
import { trackEvent } from "@/lib/analytics";
import { SIGNED_IN_LABEL, primaryCta } from "@/lib/landing-cta";
import { reopenConsentBanner } from "@/lib/consent";
import { FEATURE_GROUPS, featurePath, featuresInGroup } from "@/lib/features";
import { siteConfig } from "@/lib/site";
import { TOOL_GROUPS, toolPath, toolsInGroup } from "@/lib/tools";
import { cn } from "@/lib/utils";

type FooterLink = {
  href: string;
  label: string;
  /**
   * Opens in a new tab. The feature and tool pages do — the footer is a
   * directory people browse from, and the page they were on stays where it was.
   * A plain `<a>` rather than `<Link>` for these: a new tab never uses the
   * router's cache, so prefetching forty pages the moment the footer scrolls
   * into view would only be traffic.
   */
  newTab?: boolean;
};

type FooterGroup = { title: string; links: FooterLink[] };

const product: FooterGroup = {
  title: "Product",
  links: [
    { href: "/features", label: "Features" },
    { href: "/compare", label: "Compare" },
    { href: "/tools", label: "Free tools" },
    { href: "/pricing", label: "Pricing" },
    { href: "/student", label: "Student discount" },
    { href: "/docs", label: "Docs" },
    { href: "/blog", label: "Blog" },
    { href: "/app", label: SIGNED_IN_LABEL },
  ],
};

/**
 * Every feature page and every free tool, straight from their registries
 * (`lib/features.ts`, `lib/tools.ts` — the same ones the nav menus, the hubs and
 * the sitemap read), so a newly published page is in the footer the day it
 * ships. Each in its menu's order: features by group, tools in the hub's group
 * order.
 */
const features: FooterGroup = {
  title: "Features",
  links: FEATURE_GROUPS.flatMap((group) => featuresInGroup(group.id)).map((feature) => ({
    href: featurePath(feature.slug),
    label: feature.label,
    newTab: true,
  })),
};

const tools: FooterGroup = {
  title: "Free tools",
  links: TOOL_GROUPS.flatMap((group) => toolsInGroup(group.id)).map((tool) => ({
    href: toolPath(tool.slug),
    label: tool.label,
    newTab: true,
  })),
};

const legal: FooterGroup = {
  title: "Legal",
  links: [
    { href: "/privacy", label: "Privacy" },
    { href: "/terms", label: "Terms" },
    { href: "/billing-policy", label: "Billing & refunds" },
    { href: "/cookie-policy", label: "Cookie Policy" },
  ],
};

const LINK_CLASS =
  "text-[15px] leading-snug text-muted-foreground transition-colors hover:text-foreground";

function FooterLinkItem({ link, group }: { link: FooterLink; group: string }) {
  const onClick = () => trackEvent("footer_link_click", { label: link.label, group });
  if (link.newTab) {
    return (
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        className={LINK_CLASS}
      >
        {link.label}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return (
    <AppEntryLink href={link.href} onClick={onClick} className={LINK_CLASS}>
      {link.label}
    </AppEntryLink>
  );
}

function FooterColumn({
  group,
  twoColumns = false,
  className,
  children,
}: {
  group: FooterGroup;
  /** Flow the list down two columns — for the long ones. */
  twoColumns?: boolean;
  className?: string;
  /** Extra items after the links (the cookie-settings button). */
  children?: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <h3 className="mb-3 text-base font-medium">{group.title}</h3>
      {/* `mb-2` per item rather than `space-y-2` on the list: in a multi-column
          list the second column's first item would keep its top margin and sit
          lower than the first column's. */}
      <ul className={cn(twoColumns && "columns-2 gap-x-6")}>
        {group.links.map((link) => (
          <li key={link.href} className="mb-2 break-inside-avoid">
            <FooterLinkItem link={link} group={group.title} />
          </li>
        ))}
        {children}
      </ul>
    </div>
  );
}

/**
 * The marketing footer: the badge and maker links, the site's directory —
 * Product, Features, Free tools, Company, Legal — and a full-width wordmark.
 *
 * Every link is in the server-rendered HTML (crawlable, no interaction needed),
 * so the layout stays plain columns at every width rather than collapsing:
 * two columns on a phone with the tool list flowing down both, four on a
 * tablet, and on a desktop one row with the tools given double width and
 * Company stacked over Legal.
 *
 * Company's last link is the primary CTA: "Get started" for a stranger, "Open
 * app" for a visitor this browser says is signed in — a door labelled "sign up"
 * is the one thing they don't need. Like the nav's CTA, it's a client-side hint
 * (`useSignedInHint`), so the server renders the signed-out footer and the link
 * changes after hydration. It changes in place rather than leaving: dropping a
 * row from Company would pull Legal, stacked under it on a desktop, up a line.
 */
export function SiteFooter() {
  const year = new Date().getFullYear();
  const signedIn = useSignedInHint();
  const cta = primaryCta(signedIn);
  const company: FooterGroup = {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/faq", label: "FAQ" },
      { href: "/contact", label: "Contact" },
      { href: cta.href, label: cta.label },
    ],
  };

  return (
    <footer className="border-t">
      <div className="mx-auto max-w-6xl px-4 py-12">
        <div className="flex flex-col items-center gap-5 border-b pb-8 sm:flex-row sm:justify-between">
          <a
            href="https://builtbyindies.com/products/spendchat?utm_source=badge&utm_medium=embed&utm_campaign=live"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() =>
              trackEvent("outbound_click", { destination: "builtbyindies", location: "footer" })
            }
            className="inline-block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {/* Load the provider's live SVGs directly; CSS follows the site theme. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://builtbyindies.com/badge/142b7cbe-e8fc-4cf7-83a4-2370b7ccf0e1.svg?count=0"
              alt="BuiltByIndies"
              height={60}
              loading="lazy"
              decoding="async"
              className="h-[60px] w-auto dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://builtbyindies.com/badge/142b7cbe-e8fc-4cf7-83a4-2370b7ccf0e1.svg?theme=dark&count=0"
              alt="BuiltByIndies"
              height={60}
              loading="lazy"
              decoding="async"
              className="hidden h-[60px] w-auto dark:block"
            />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          <div className="flex flex-col items-center gap-2 text-[15px] text-muted-foreground sm:items-end">
            <a
              href={siteConfig.links.github}
              target="_blank"
              rel="noreferrer"
              onClick={() =>
                trackEvent("outbound_click", { destination: "github", location: "footer" })
              }
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              <GithubIcon className="size-4" /> Open source on GitHub
            </a>
            <p>
              A product by{" "}
              <a
                href={siteConfig.links.playxoft}
                target="_blank"
                rel="noreferrer"
                onClick={() =>
                  trackEvent("outbound_click", { destination: "playxoft", location: "footer" })
                }
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                {siteConfig.author}
              </a>
            </p>
          </div>
        </div>

        <nav
          aria-label="Footer"
          className="mt-10 grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2.6fr)_minmax(0,1fr)]"
        >
          <FooterColumn group={product} />
          {features.links.length > 0 && <FooterColumn group={features} />}
          {tools.links.length > 0 && (
            <FooterColumn group={tools} twoColumns className="col-span-2 lg:col-span-1" />
          )}
          {/* Side by side under the rest on a phone and a tablet (lined up with
              the first two columns there), stacked in the last column on a
              desktop. */}
          <div className="col-span-2 grid grid-cols-2 gap-x-6 gap-y-10 md:col-span-4 md:grid-cols-4 lg:col-span-1 lg:grid-cols-1 lg:content-start">
            <FooterColumn group={company} />
            <FooterColumn group={legal}>
              <li className="mb-2">
                <button
                  type="button"
                  onClick={reopenConsentBanner}
                  className={LINK_CLASS}
                >
                  Cookie settings
                </button>
              </li>
            </FooterColumn>
          </div>
        </nav>
      </div>
      <div className="border-t">
        {/* Three columns rather than `justify-between`, so the middle item is
            centred on the *page* rather than on whatever gap the two sentences
            either side happen to leave — those are different lengths, and with
            `justify-between` the link drifts left. Still a single centred
            column on mobile, where the three stack. */}
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-2 px-4 py-6 text-[15px] text-muted-foreground sm:grid sm:grid-cols-3">
          <p className="sm:justify-self-start">
            © {year} {siteConfig.name}. Open source under {siteConfig.license}.
          </p>
          {/* Plain anchor, not <Link>: it's a text file, not a page to prefetch. */}
          <a
            href="/llms.txt"
            onClick={() => trackEvent("footer_link_click", { label: "llms.txt", group: "Meta" })}
            className="underline-offset-4 transition-colors hover:text-foreground hover:underline sm:justify-self-center"
          >
            llms.txt
          </a>
          <p className="inline-flex items-center gap-1.5 sm:justify-self-end">
            Made with <Heart className="size-3.5 fill-current text-foreground" /> for the
            modern web
          </p>
        </div>
      </div>
      <div className="mx-auto max-w-6xl px-4 pt-8 pb-12 text-center sm:pt-12 sm:pb-16">
        <div className="[container-type:inline-size]">
          <p className="bg-linear-to-b from-foreground via-foreground/80 to-foreground/20 bg-clip-text text-[20.5cqw] leading-none font-semibold tracking-[-0.06em] text-transparent">
            {siteConfig.name}
          </p>
        </div>
        <p className="mt-4 text-sm text-muted-foreground sm:mt-6 sm:text-base">
          {siteConfig.tagline}
        </p>
      </div>
    </footer>
  );
}
