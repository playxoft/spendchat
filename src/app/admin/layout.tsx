import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { requireAdminPage } from "@/lib/admin";
import { readBillingConfig } from "@/lib/billing-config";
import { getVersionInfo } from "@/lib/version";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/logo";
import { AdminNav } from "@/components/admin/admin-nav";

// Auth + DB on every request.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  // `absolute` keeps the root's "— SpendChat" suffix off; children get "Users · Admin".
  title: { absolute: "Admin · SpendChat", template: "%s · Admin" },
  robots: { index: false, follow: false },
};

/**
 * The site admin's console (`ADMIN_EMAILS` only — everyone else gets the 404
 * page). It lives outside `/app` on purpose: no workspace context, no sidebar,
 * nothing that reads a workspace's data. The root layout already supplies the
 * theme, the tooltip provider and the toaster the console's dialogs use.
 *
 * A layout doesn't re-run on every client navigation, so each page calls
 * `requireAdminPage()` again (deduped per request), and every service asserts
 * the admin itself.
 */
export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireAdminPage();
  const env = adminEnvironment();

  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background">
        <div className="mx-auto w-full max-w-6xl px-4">
          <div className="flex h-14 items-center gap-3">
            <Link href="/admin" className="flex min-w-0 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              <Logo showText={false} className="[&_svg]:size-6" />
              <span className="truncate font-semibold tracking-tight">SpendChat Admin</span>
            </Link>
            <span
              className={cn(
                "shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none",
                env.production ? "text-muted-foreground" : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
              )}
              title="Which database this console reads, and whether payments here are real"
            >
              {env.label}
            </span>
            <div className="ml-auto flex min-w-0 items-center gap-3">
              <span
                className="hidden truncate text-xs text-muted-foreground sm:inline"
                title="Signed in as"
              >
                {user.email}
              </span>
              {/* A full load: this console closes the mic and the app opens it
                  (see `lib/app-entry.ts`). */}
              <a
                href="/app"
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-sm transition-colors hover:bg-accent"
              >
                Back to app <ArrowUpRight aria-hidden className="size-3.5" />
              </a>
            </div>
          </div>
          <AdminNav />
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}

/**
 * "production · live payments", "dev · test payments", … — so data on a local
 * or beta console (test-card subscriptions, plans set by hand) is never read as
 * real customers. Amber off production.
 */
function adminEnvironment(): { label: string; production: boolean } {
  const environment = getVersionInfo().environment;
  const billing = readBillingConfig();
  const payments = billing.ok ? (billing.config.liveMode ? "live payments" : "test payments") : "no payments";
  const name = environment === "development" ? "dev" : environment;
  return { label: `${name} · ${payments}`, production: environment === "production" };
}
