import Link from "next/link";
import { ArrowRight, Ban, Plug, ShieldCheck } from "lucide-react";
import { JsonLd } from "@/components/json-ld";
import { AppEntryLink } from "@/components/app-entry-link";
import { Button } from "@/components/ui/button";
import { SetupGuide } from "@/components/app/connections/setup-guide";
import { MCP_CAPABILITIES, MCP_LIMITS, MCP_NEVER } from "@/lib/mcp/capabilities";
import { marketingCta } from "@/lib/marketing";
import { PLAN_NAMES } from "@/lib/plans";
import { createMetadata, faqJsonLd } from "@/lib/seo";
import { siteConfig } from "@/lib/site";

export const metadata = createMetadata({
  title: "Connect SpendChat to Claude, ChatGPT and Codex (MCP)",
  description:
    "Use SpendChat from Claude, ChatGPT, Codex or Cursor over MCP: add transactions, attach receipts, set budgets and draft invoices by asking. Free on every plan.",
  path: "/docs/mcp",
});

const n = (v: number) => v.toLocaleString("en-US");

const faqs = [
  {
    q: "Is it free?",
    a: `Yes — every plan, Free included, gets every tool. What differs is how many actions a day: ${n(MCP_LIMITS.daily.free)} on ${PLAN_NAMES.free}, ${n(MCP_LIMITS.daily.plus)} on ${PLAN_NAMES.plus} and ${n(MCP_LIMITS.daily.pro)} on ${PLAN_NAMES.pro}, reset at midnight UTC. ${siteConfig.name} doesn't run a model for these: your AI app does the thinking.`,
  },
  {
    q: "Can I connect more than one workspace?",
    a: "Yes. A connection can reach all your workspaces — ask the app to switch (“use my Business workspace”) and each chat keeps its own choice — or be pinned to one workspace, so you can add one per workspace as separate servers.",
  },
  {
    q: "Is my connection URL safe to share?",
    a: "No — treat it like a password. Anyone with it can act as you within that connection. You can copy it again, regenerate it (the old one stops at once) or revoke it in Settings → AI connections, and a password change stops every connection (from your first sign-in with the new password) until you regenerate it. If the URL may have leaked, revoke or regenerate it straight away.",
  },
  {
    q: "What does SpendChat keep about what the app did?",
    a: "Every action is listed in the connection's activity: which tool, in which workspace, the ids it touched, whether it worked, and when — never amounts, notes or file contents. It's kept for a year and only you can see it.",
  },
];

/**
 * The public guide to connecting AI apps over MCP. The capability list comes
 * from `lib/mcp/capabilities.ts`, which a test keeps in step with the real
 * tools; the setup steps are the same component Settings shows.
 */
export default function McpDocsPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 pb-24 pt-10 sm:pt-16">
      <JsonLd data={faqJsonLd(faqs)} />
      <Link href="/docs" className="text-sm text-muted-foreground hover:text-foreground">
        ← Docs
      </Link>
      <div className="mt-6 max-w-2xl">
        <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm text-muted-foreground">
          <Plug className="size-3.5" /> MCP
        </span>
        <h1 className="mt-5 text-balance text-4xl font-semibold tracking-tight sm:text-5xl">
          Use {siteConfig.name} from your AI app
        </h1>
        <p className="mt-4 text-pretty text-lg text-muted-foreground">
          Connect Claude, ChatGPT, Codex, Cursor — any app that speaks the Model Context Protocol — and ask it to work
          with your money: “Add ₹450 for lunch”, “What did I spend on food last month?”, “Attach this receipt to
          Monday’s taxi”. On every plan, Free included.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button asChild className={marketingCta}>
            <AppEntryLink href="/app/settings/connections">
              Make a connection <ArrowRight />
            </AppEntryLink>
          </Button>
        </div>
      </div>

      <section className="mt-16" aria-labelledby="how">
        <h2 id="how" className="text-2xl font-semibold tracking-tight">
          Connect in a minute
        </h2>
        <ol className="mt-4 space-y-2 text-muted-foreground">
          <li>
            1. In {siteConfig.name}, open <span className="text-foreground">Settings → AI connections</span> and make a
            connection: choose whether it reaches all your workspaces or one, and whether it can change things or only
            read.
          </li>
          <li>2. Copy its URL and add it to your app — the steps for each are below.</li>
          <li>3. Ask. The app shows you each action, and asks before anything that writes.</li>
        </ol>
        <div className="mt-6 rounded-2xl border bg-card p-4 sm:p-6">
          <SetupGuide url={null} stacked />
        </div>
      </section>

      <section className="mt-16" aria-labelledby="can">
        <h2 id="can" className="text-2xl font-semibold tracking-tight">
          What it can do
        </h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {MCP_CAPABILITIES.map((g) => (
            <div key={g.title} className="rounded-2xl border bg-card p-5">
              <h3 className="font-medium">{g.title}</h3>
              <p className="mt-1.5 text-sm text-muted-foreground">{g.summary}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-16" aria-labelledby="never">
        <h2 id="never" className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <ShieldCheck className="size-6" /> What it can never do
        </h2>
        <p className="mt-3 text-muted-foreground">
          Apps act as you, with your access in each workspace — and the sensitive things stay in the app:
        </p>
        <ul className="mt-4 space-y-2">
          {MCP_NEVER.map((item) => (
            <li key={item} className="flex gap-2.5 text-muted-foreground">
              <Ban className="mt-1 size-4 shrink-0" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-16" aria-labelledby="limits">
        <h2 id="limits" className="text-2xl font-semibold tracking-tight">
          Limits
        </h2>
        <ul className="mt-4 list-inside list-disc space-y-2 text-muted-foreground">
          <li>
            Actions a day: {n(MCP_LIMITS.daily.free)} on {PLAN_NAMES.free}, {n(MCP_LIMITS.daily.plus)} on{" "}
            {PLAN_NAMES.plus}, {n(MCP_LIMITS.daily.pro)} on {PLAN_NAMES.pro} — your best plan counts, reset at midnight
            UTC.
          </li>
          <li>Up to {MCP_LIMITS.connections} connections per person; one URL works in as many apps as you like.</li>
          <li>Your plan’s own limits still apply — storage, budgets, categories and the rest.</li>
          <li>Uploads are up to 5 MB, like everywhere in {siteConfig.name}.</li>
        </ul>
      </section>

      <section className="mt-16" aria-labelledby="faq">
        <h2 id="faq" className="text-2xl font-semibold tracking-tight">
          Questions
        </h2>
        <dl className="mt-6 space-y-6">
          {faqs.map((f) => (
            <div key={f.q}>
              <dt className="font-medium">{f.q}</dt>
              <dd className="mt-1.5 text-muted-foreground">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
