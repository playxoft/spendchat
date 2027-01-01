import Link from "next/link";

type DirectoryBadge = {
  id: string;
  href: string;
  alt: string;
  light: string;
  dark: string;
  width: number;
  height: number;
  homepage?: boolean;
  rel?: string;
  companion?: { href: string; label: string };
};

// Keep these links and image URLs in server HTML: several directories verify
// without running JavaScript.
const badges: DirectoryBadge[] = [
  {
    id: "builtbyindies",
    href: "https://builtbyindies.com/products/spendchat?utm_source=badge&utm_medium=embed&utm_campaign=live",
    alt: "Featured on BuiltByIndies",
    light: "https://builtbyindies.com/badge/142b7cbe-e8fc-4cf7-83a4-2370b7ccf0e1.svg?count=0",
    dark: "https://builtbyindies.com/badge/142b7cbe-e8fc-4cf7-83a4-2370b7ccf0e1.svg?theme=dark&count=0",
    width: 201,
    height: 60,
    homepage: true,
  },
  {
    id: "launchator",
    href: "https://launchator.com",
    alt: "Featured on Launchator",
    light: "https://launchator.com/badge/light",
    dark: "https://launchator.com/badge/dark",
    width: 200,
    height: 54,
    homepage: true,
  },
  {
    id: "lots-directory",
    href: "https://lots.directory/products/spendchat",
    alt: "Verified on LotsDirectory",
    light: "https://lots.directory/badge/spendchat/verified.svg?theme=light",
    dark: "https://lots.directory/badge/spendchat/verified.svg",
    width: 210,
    height: 52,
    homepage: true,
  },
  {
    id: "awesome-indie",
    homepage: true,
    href: "https://awesomeindie.com/product/spend-chat?ref=badge",
    alt: "SpendChat — Launching soon on Awesome Indie",
    light: "https://awesomeindie.com/images/badges/awesome-indie-launching-soon-light.svg",
    dark: "https://awesomeindie.com/images/badges/awesome-indie-launching-soon-dark.svg",
    width: 184,
    height: 54,
  },
  {
    id: "startupbase",
    homepage: true,
    href: "https://startupbase.io/products/spendchat?utm_source=startupbase&utm_medium=badge&utm_campaign=launch-badge-light",
    alt: "Launched on StartupBase",
    light: "https://statics.startupbase.io/site/badges/launched-on-sb.svg",
    dark: "https://statics.startupbase.io/site/badges/launched-on-sb-dark.svg",
    width: 200,
    height: 55,
  },
  {
    id: "saas-page",
    // Saaspa.ge checks for its badge on the homepage itself, not About.
    homepage: true,
    href: "https://saaspa.ge/product/cmxujdzwq0043jv08ekuygs97",
    alt: "Featured on Saaspa.ge",
    light: "https://saaspa.ge/api/embed/product/cmxujdzwq0043jv08ekuygs97/badge.png?theme=gray",
    dark: "https://saaspa.ge/api/embed/product/cmxujdzwq0043jv08ekuygs97/badge.png?theme=dark",
    width: 200,
    height: 60,
    rel: "nofollow noopener noreferrer",
  },
  {
    id: "awesome-tools",
    href: "https://awesome.tools/apps/spendchat",
    alt: "SpendChat on Awesome Tools",
    light: "https://awesome.tools/apps/spendchat/badge.svg",
    dark: "https://awesome.tools/apps/spendchat/badge.svg?theme=dark",
    width: 230,
    height: 54,
  },
  {
    id: "smol-launch",
    href: "https://smollaunch.com",
    alt: "SpendChat — Featured on Smol Launch",
    light: "https://smollaunch.com/badges/featured.svg",
    dark: "https://smollaunch.com/badges/featured-dark.svg",
    width: 250,
    height: 60,
    homepage: true,
  },
  {
    id: "launch-llama",
    href: "https://tools.launchllama.co?utm_source=badge&utm_medium=referral",
    alt: "Launch Llama Tools",
    light: "https://tools.launchllama.co/featured-badge-white.jpg?v=5",
    dark: "https://tools.launchllama.co/featured-badge.png?v=2",
    width: 200,
    height: 52,
    homepage: true,
    companion: {
      href: "https://mcpshelf.co/?utm_source=badge&utm_medium=referral",
      label: "Launch MCP",
    },
  },
  {
    id: "startup-fame",
    href: "https://startupfa.me/s/spendchat?utm_source=spendchat.app",
    alt: "SpendChat - Featured on Startup Fame",
    light: "https://startupfa.me/badge?t=classic&theme=light",
    dark: "https://startupfa.me/badge?t=classic&theme=dark",
    width: 171,
    height: 54,
    homepage: true,
  },
  {
    id: "fazier",
    href: "https://fazier.com",
    alt: "Featured on Fazier",
    // The double slash is in Fazier's own embed code; kept so its checker matches.
    light: "https://fazier.com/api/v1//public/badges/launch_badges.svg?badge_type=featured&theme=light",
    dark: "https://fazier.com/api/v1//public/badges/launch_badges.svg?badge_type=featured&theme=dark",
    width: 250,
    height: 59,
    homepage: true,
  },
];

export function DirectoryBadges({ homepage = false }: { homepage?: boolean }) {
  const collection = homepage ? badges.filter((badge) => badge.homepage) : badges;

  return (
    <section
      id="community"
      aria-labelledby="community-heading"
      className={homepage ? "mx-auto max-w-6xl px-4 pb-14" : "mt-16 border-t pt-10"}
    >
      <h2
        id="community-heading"
        className={homepage ? "text-center text-sm font-medium text-muted-foreground" : "text-2xl font-semibold tracking-tight"}
      >
        Find us in the maker community
      </h2>
      <ul className="mt-6 flex flex-wrap items-start justify-center gap-x-6 gap-y-5">
        {collection.map((badge) => (
          <li key={badge.id} className="flex flex-col items-center gap-1.5">
            <a
              href={badge.href}
              target="_blank"
              rel={badge.rel ?? "noopener noreferrer"}
              className="flex h-[60px] items-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              data-track-event="outbound_click"
              data-track-params={JSON.stringify({
                destination: badge.id,
                location: homepage ? "homepage_community" : "about_community",
              })}
            >
              {/* CSS follows the app's theme, including a manual override of
                  the OS theme. Keep the original provider URLs for checkers. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={badge.light}
                alt={badge.alt}
                width={badge.width}
                height={badge.height}
                loading="lazy"
                decoding="async"
                className="block h-auto max-h-[60px] max-w-full dark:hidden"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={badge.dark}
                alt={badge.alt}
                width={badge.width}
                height={badge.height}
                loading="lazy"
                decoding="async"
                className="hidden h-auto max-h-[60px] max-w-full dark:block"
              />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            {badge.companion && (
              <a
                href={badge.companion.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-muted-foreground underline-offset-4 hover:underline"
              >
                {badge.companion.label}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </li>
        ))}
      </ul>
      {homepage && (
        <p className="mt-5 text-center text-sm text-muted-foreground">
          <Link href="/about#community" className="underline underline-offset-4 hover:text-foreground">
            Explore all our community links
          </Link>
        </p>
      )}
    </section>
  );
}
