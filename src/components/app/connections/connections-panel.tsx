"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  CircleCheck,
  CircleX,
  Copy,
  Eye,
  Loader2,
  Lock,
  Pencil,
  PencilLine,
  Plug,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Segmented } from "@/components/pricing/segmented";
import {
  createMcpConnection,
  loadMcpActivity,
  regenerateMcpConnection,
  revealMcpConnectionUrl,
  revokeMcpConnection,
  updateMcpConnection,
} from "@/actions/mcp";
import { clientLabel, toolActivityLabel } from "@/lib/mcp/tool-labels";
import { radioGroupKeys } from "@/lib/radio-group-keys";
import { cn } from "@/lib/utils";
import type { ActivityItem, ConnectionSummary, McpUsage } from "@/services/mcp-connections";
import { copyWhenReady, useCopied } from "./copy";
import { MCP_APPS, SetupGuide, type McpAppId } from "./setup-guide";

export type WorkspaceChoice = { id: string; name: string; icon: string | null };

/**
 * A dialog's body is one grid column; `minmax(0,1fr)` stops anything wide in
 * it (a long URL, a config file) from stretching the box past the screen.
 */
const DIALOG_FIT = "grid-cols-[minmax(0,1fr)]";

/* ── Dates ───────────────────────────────────────────────────────────────── */

// The server and the browser differ in clock and locale, so the first render
// (server, then hydration) shows a fixed UTC date; "5 minutes ago" comes after.
const FIXED_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const RTF = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const subscribeNothing = () => () => {};

function useMounted(): boolean {
  return React.useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
}

function ago(iso: string): string {
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 45) return "just now";
  if (abs < 3600) return RTF.format(Math.round(s / 60), "minute");
  if (abs < 86400) return RTF.format(Math.round(s / 3600), "hour");
  if (abs < 86400 * 30) return RTF.format(Math.round(s / 86400), "day");
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function When({ iso, relative = true }: { iso: string; relative?: boolean }) {
  const mounted = useMounted();
  return (
    <time dateTime={iso} title={mounted ? new Date(iso).toLocaleString() : undefined}>
      {mounted && relative ? ago(iso) : FIXED_DATE.format(new Date(iso))}
    </time>
  );
}

const ERROR_TEXT: Record<string, string> = {
  plan_limit: "plan limit",
  forbidden: "not allowed",
  not_found: "not found",
  validation_error: "invalid input",
  invalid_arguments: "invalid input",
  billing_hold: "workspace on hold",
  permanent_delete_blocked: "would delete for good",
  access_would_change: "would change who can see it",
  conflict: "conflict",
  rate_limited: "rate limited",
  internal_error: "server error",
};

const URL_GONE = "This URL can't be shown any more. Regenerate it to get a new one.";

/* ── The panel ───────────────────────────────────────────────────────────── */

/**
 * Settings → AI connections: the person's MCP connections as an accordion
 * list (Copy URL and Activity on every row; open a row for its details, latest
 * actions and every other action), plus today's usage and what apps can never do.
 */
export function ConnectionsPanel({
  connections,
  usage,
  workspaces,
}: {
  connections: ConnectionSummary[];
  usage: McpUsage;
  workspaces: WorkspaceChoice[];
}) {
  const [creating, setCreating] = React.useState(false);
  const live = connections.filter((c) => c.status !== "revoked");
  const atLimit = live.length >= usage.connectionsMax;

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI connections</CardTitle>
        <CardDescription>
          Use SpendChat from Claude, ChatGPT, Codex and other AI apps.{" "}
          <Link href="/docs/mcp" className="text-foreground underline-offset-4 hover:underline">
            How it works
          </Link>
        </CardDescription>
        {connections.length > 0 ? (
          <CardAction>
            <Button size="lg" onClick={() => setCreating(true)} disabled={atLimit}>
              <Plus aria-hidden /> New connection
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-4">
        {connections.length === 0 ? (
          <EmptyState onCreate={() => setCreating(true)} />
        ) : (
          <ul className="@container divide-y rounded-lg border">
            {connections.map((c) => (
              <ConnectionRow key={c.id} connection={c} workspaces={workspaces} defaultOpen={connections.length === 1} />
            ))}
          </ul>
        )}

        <div className="space-y-1.5 text-xs text-muted-foreground">
          <p>
            <span className="font-medium text-foreground tabular-nums">{usage.callsToday.toLocaleString()}</span> of{" "}
            {usage.dailyLimit.toLocaleString()} actions used today · resets at 00:00 UTC
          </p>
          {atLimit ? (
            <p>You have {usage.connectionsMax} connections, the most you can have. Revoke one to add another.</p>
          ) : null}
          <p className="flex gap-1.5">
            <ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0" />
            Apps act as you, but can&apos;t empty the trash, change billing, members or sharing, or send email.
          </p>
        </div>
      </CardContent>

      <CreateConnectionDialog open={creating} onOpenChange={setCreating} workspaces={workspaces} />
    </Card>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed px-6 py-10 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-muted">
        <Plug aria-hidden className="size-5 text-muted-foreground" />
      </div>
      <div className="space-y-1">
        <p className="font-medium">No connections yet</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Connect an AI app, then ask it things like “What did I spend on food last month?”
        </p>
      </div>
      <Button size="lg" onClick={onCreate}>
        <Plus aria-hidden /> New connection
      </Button>
    </div>
  );
}

/* ── One connection ──────────────────────────────────────────────────────── */

/**
 * A connection as an accordion row. Closed, it shows what it is (name, status,
 * reach, access, last use) with Copy URL and Activity at hand; open, it adds
 * the details, its latest actions and a button for everything else.
 */
function ConnectionRow({
  connection: c,
  workspaces,
  defaultOpen,
}: {
  connection: ConnectionSummary;
  workspaces: WorkspaceChoice[];
  defaultOpen: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(defaultOpen);
  const [pending, startTransition] = React.useTransition();
  const [copied, markCopied] = useCopied();
  const [dialog, setDialog] = React.useState<"edit" | "regenerate" | "revoke" | null>(null);
  const [activityOpen, setActivityOpen] = React.useState(false);
  const [shown, setShown] = React.useState<{ url: string; fresh: boolean } | null>(null);
  const active = c.status === "active";
  const revoked = c.status === "revoked";
  const app = clientLabel(c.lastClient);
  const panelId = `conn-panel-${c.id}`;
  const toggle = () => setOpen((o) => !o);

  async function copyUrl() {
    const url = revealMcpConnectionUrl(c.id).then((res) => {
      if (!res.ok) {
        toast.error(res.error);
        return null;
      }
      if (!res.url) {
        toast.error(URL_GONE);
        return null;
      }
      return res.url;
    });
    if (await copyWhenReady(url)) {
      markCopied();
      toast.success("Connection URL copied");
    }
  }

  function openSetup() {
    startTransition(async () => {
      const res = await revealMcpConnectionUrl(c.id);
      if (!res.ok) return void toast.error(res.error);
      if (!res.url) return void toast.error(URL_GONE);
      setShown({ url: res.url, fresh: false });
    });
  }

  function toggleAccess() {
    const access = c.access === "write" ? "read" : "write";
    startTransition(async () => {
      const res = await updateMcpConnection(c.id, { access });
      if (!res.ok) return void toast.error(res.error);
      toast.success(access === "read" ? `${c.name} is now read-only` : `${c.name} can now make changes`);
      router.refresh();
    });
  }

  function regenerate() {
    startTransition(async () => {
      const res = await regenerateMcpConnection(c.id);
      setDialog(null);
      if (!res.ok) return void toast.error(res.error);
      setShown({ url: res.url, fresh: true });
      router.refresh();
    });
  }

  function revoke() {
    startTransition(async () => {
      const res = await revokeMcpConnection(c.id);
      setDialog(null);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${c.name} is revoked. Its URL no longer works.`);
      router.refresh();
    });
  }

  const reach = c.workspace ? `${c.workspace.icon ? `${c.workspace.icon} ` : ""}${c.workspace.name}` : "All workspaces";

  return (
    <li className={cn("transition-colors", open && "bg-muted/25")}>
      {/* Header: the left part opens and closes the row; the buttons act at once. */}
      <div className="flex items-center gap-3 px-3 py-3 sm:px-4">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background",
              !active && "text-muted-foreground/60",
            )}
          >
            <Plug aria-hidden className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn("truncate font-medium", revoked && "text-muted-foreground")}>{c.name}</span>
              <StatusPill connection={c} />
            </span>
            <span className="mt-0.5 flex flex-wrap gap-x-1 text-xs text-muted-foreground">
              {revoked ? (
                <Detail>Revoked {c.revokedAt ? <When iso={c.revokedAt} relative={false} /> : null}</Detail>
              ) : (
                <>
                  <Detail truncate>{reach}</Detail>
                  <Detail>{c.access === "write" ? "Read & write" : "Read only"}</Detail>
                  <Detail>
                    {c.lastUsedAt ? (
                      <>
                        Used <When iso={c.lastUsedAt} />
                        {app ? ` in ${app}` : ""}
                      </>
                    ) : (
                      "Not used yet"
                    )}
                  </Detail>
                </>
              )}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {active ? (
            <Button variant="outline" size="lg" onClick={copyUrl} disabled={pending} aria-label="Copy URL">
              {copied ? <Check aria-hidden className="text-emerald-600" /> : <Copy aria-hidden />}
              <span className="hidden @md:inline">{copied ? "Copied" : "Copy URL"}</span>
            </Button>
          ) : c.status === "signed_out" ? (
            <Button variant="outline" size="lg" onClick={() => setDialog("regenerate")} disabled={pending}>
              <RefreshCw aria-hidden /> Regenerate
            </Button>
          ) : null}
          <Button variant="outline" size="lg" onClick={() => setActivityOpen(true)} aria-label="Activity">
            <Activity aria-hidden />
            <span className="hidden @lg:inline">Activity</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-lg"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={open ? `Hide details of ${c.name}` : `Show details of ${c.name}`}
            tabIndex={-1}
          >
            <ChevronDown aria-hidden className={cn("transition-transform duration-200", open && "rotate-180")} />
          </Button>
        </div>
      </div>

      {open ? (
        <div id={panelId} className="space-y-4 border-t px-3 py-4 sm:px-4">
          {c.status === "signed_out" ? (
            <p className="flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              Stopped when your password changed, like every signed-in device. Regenerate the URL and paste the new one
              into your apps.
            </p>
          ) : null}

          <div className="grid gap-5 @2xl:grid-cols-2">
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
              <dt className="text-muted-foreground">Workspaces</dt>
              <dd className="min-w-0">
                <p className="truncate">{reach}</p>
                <p className="text-xs text-muted-foreground">
                  {c.workspace ? "Sees nothing outside it." : "Switches per chat. Split bills too."}
                </p>
              </dd>
              <dt className="text-muted-foreground">Access</dt>
              <dd>
                <p>{c.access === "write" ? "Read & write" : "Read only"}</p>
                <p className="text-xs text-muted-foreground">
                  {c.access === "write" ? "Adds, changes and organises. Deleted entries and files go to the trash." : "Looks things up. Changes nothing."}
                </p>
              </dd>
              <dt className="text-muted-foreground">Last used</dt>
              <dd>
                {c.lastUsedAt ? (
                  <>
                    <When iso={c.lastUsedAt} />
                    {app ? <span className="text-muted-foreground"> in {app}</span> : null}
                  </>
                ) : (
                  <span className="text-muted-foreground">Not yet</span>
                )}
              </dd>
              <dt className="text-muted-foreground">Last 30 days</dt>
              <dd className="tabular-nums">
                {c.calls30d.toLocaleString()} {c.calls30d === 1 ? "action" : "actions"}
              </dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd>
                <When iso={c.createdAt} relative={false} />
              </dd>
            </dl>

            <div className="min-w-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">Latest activity</p>
                <Button variant="link" size="sm" className="h-auto px-0" onClick={() => setActivityOpen(true)}>
                  View all
                </Button>
              </div>
              <RecentActivity connectionId={c.id} />
            </div>
          </div>

          {!revoked ? (
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              {active ? (
                <Button variant="outline" size="lg" onClick={openSetup} disabled={pending}>
                  <BookOpen aria-hidden /> Setup steps
                </Button>
              ) : null}
              <Button variant="outline" size="lg" onClick={() => setDialog("edit")} disabled={pending}>
                <Pencil aria-hidden /> Edit
              </Button>
              <Button variant="outline" size="lg" onClick={toggleAccess} disabled={pending}>
                {c.access === "write" ? (
                  <>
                    <Eye aria-hidden /> Make read-only
                  </>
                ) : (
                  <>
                    <PencilLine aria-hidden /> Allow changes
                  </>
                )}
              </Button>
              <span aria-hidden className="hidden flex-1 sm:block" />
              {active ? (
                <Button variant="outline" size="lg" onClick={() => setDialog("regenerate")} disabled={pending}>
                  <RefreshCw aria-hidden /> Regenerate URL
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="lg"
                onClick={() => setDialog("revoke")}
                disabled={pending}
                className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 aria-hidden /> Revoke
              </Button>
              {pending ? <Loader2 aria-label="Working" className="size-4 animate-spin text-muted-foreground" /> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <ActivitySheet open={activityOpen} onOpenChange={setActivityOpen} connection={c} />

      <EditDialog
        open={dialog === "edit"}
        onOpenChange={(o) => setDialog(o ? "edit" : null)}
        connection={c}
        workspaces={workspaces}
        onSaved={() => router.refresh()}
      />

      <AlertDialog
        open={dialog === "regenerate" || dialog === "revoke"}
        onOpenChange={(o) => !o && setDialog(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog === "revoke" ? `Revoke ${c.name}?` : `Regenerate the URL for ${c.name}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {dialog === "revoke"
                ? "Its URL stops working at once, in every app it was added to. You can make a new connection any time."
                : "The current URL stops working at once. You'll get a new one to paste into your apps."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} className="h-9">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                if (dialog === "revoke") revoke();
                else regenerate();
              }}
              className={cn("h-9", dialog === "revoke" && "bg-destructive/10 text-destructive hover:bg-destructive/20")}
            >
              {pending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {dialog === "revoke" ? "Revoke" : "Regenerate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={shown !== null} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent className={cn(DIALOG_FIT, "sm:max-w-lg")}>
          {shown ? (
            <SetupBody
              title={shown.fresh ? "Your new URL" : `Set up ${c.name}`}
              description={
                shown.fresh
                  ? "The old URL has stopped working. Add this one to your apps."
                  : "The same URL works in as many apps as you like."
              }
              url={shown.url}
              initialApp={appIdFor(c.lastClient, c.name)}
              onDone={() => setShown(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </li>
  );
}

function StatusPill({ connection: c }: { connection: ConnectionSummary }) {
  const [label, dot] =
    c.status === "revoked"
      ? ["Revoked", "bg-muted-foreground/40"]
      : c.status === "signed_out"
        ? ["Stopped", "bg-amber-500"]
        : c.lastUsedAt
          ? ["Active", "bg-emerald-500"]
          : ["Ready", "bg-sky-500"];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-px text-[11px] text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 rounded-full", dot)} />
      {label}
    </span>
  );
}

/**
 * One piece of a row's details line. Pieces never break inside, so a narrow
 * row wraps between them; the dot after each but the last stays on its line.
 */
function Detail({ children, truncate = false }: { children: React.ReactNode; truncate?: boolean }) {
  return (
    <span className="inline-flex max-w-full min-w-0 whitespace-nowrap after:ml-1 after:content-['·'] last:after:content-none">
      <span className={cn(truncate && "max-w-48 truncate")}>{children}</span>
    </span>
  );
}

/** The app a connection is for: the one it last connected from, else one its name mentions. */
function appIdFor(client: string | null, name: string): McpAppId {
  const label = clientLabel(client);
  const byClient = MCP_APPS.find((a) => a.label === label);
  if (byClient) return byClient.id;
  const lower = name.toLowerCase();
  const byName = [...MCP_APPS].sort((a, b) => b.label.length - a.label.length).find((a) => lower.includes(a.label.toLowerCase()));
  return byName?.id ?? "claude";
}

/** The URL's set-up steps for one app — after making a connection, regenerating it, or from the menu. */
function SetupBody({
  title,
  description,
  url,
  initialApp,
  onDone,
  icon,
}: {
  title: string;
  description: string;
  url: string;
  initialApp: McpAppId;
  onDone: () => void;
  icon?: React.ReactNode;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {icon}
          {title}
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <SetupGuide url={url} initialApp={initialApp} />
      <p className="flex gap-1.5 text-xs text-muted-foreground">
        <Lock aria-hidden className="mt-px size-3.5 shrink-0" />
        Keep this URL private: anyone with it can use this connection. You can copy it again here any time.
      </p>
      <DialogFooter>
        <Button size="lg" onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}

/* ── Activity ────────────────────────────────────────────────────────────── */

/** A connection's activity, newest first, a page at a time; the first page loads on mount. */
function useActivity(connectionId: string) {
  const [items, setItems] = React.useState<ActivityItem[] | null>(null);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // State is set only once the page arrives, never synchronously here.
  React.useEffect(() => {
    let cancelled = false;
    void loadMcpActivity(connectionId, null).then((res) => {
      if (cancelled) return;
      if (!res.ok) return void setError(res.error);
      setItems(res.items);
      setHasMore(res.hasMore);
    });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  async function loadOlder() {
    const last = items?.[items.length - 1];
    if (!last) return;
    setLoading(true);
    const res = await loadMcpActivity(connectionId, last.id);
    setLoading(false);
    if (!res.ok) return void toast.error(res.error);
    setItems((prev) => [...(prev ?? []), ...res.items]);
    setHasMore(res.hasMore);
  }

  return { items, hasMore, loading, error, loadOlder };
}

function activityDetails(a: ActivityItem): string {
  return [
    a.workspace,
    a.targets.length ? `${a.targets.length} ${a.targets.length === 1 ? "item" : "items"}` : null,
    !a.ok && a.errorCode ? (ERROR_TEXT[a.errorCode] ?? a.errorCode.replace(/_/g, " ")) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function ActivityIcon({ ok }: { ok: boolean }) {
  return ok ? (
    <CircleCheck aria-label="Done" className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
  ) : (
    <CircleX aria-label="Failed" className="mt-0.5 size-4 shrink-0 text-destructive" />
  );
}

function Loading({ error }: { error: string | null }) {
  return (
    <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
      {error ?? (
        <>
          <Loader2 aria-hidden className="size-3.5 animate-spin" /> Loading…
        </>
      )}
    </div>
  );
}

/** The latest few actions, inside an open row. */
function RecentActivity({ connectionId }: { connectionId: string }) {
  const { items, error } = useActivity(connectionId);
  if (items === null) return <Loading error={error} />;
  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
        Nothing yet. Every action an app takes shows up here.
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-lg border bg-background">
      {items.slice(0, 4).map((a) => (
        <li key={a.id} className="flex items-start gap-2.5 px-3 py-2 text-sm">
          <ActivityIcon ok={a.ok} />
          <span className="min-w-0 flex-1 truncate">{toolActivityLabel(a.tool)}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <When iso={a.at} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function dayLabel(d: Date): string {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Everything a connection has done, by day, in a panel on the right. */
function ActivitySheet({
  open,
  onOpenChange,
  connection: c,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionSummary;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        closeOnOutsideClick
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="border-b pr-12">
          <SheetTitle>Activity</SheetTitle>
          <SheetDescription>
            {c.name} · {c.calls30d.toLocaleString()} {c.calls30d === 1 ? "action" : "actions"} in 30 days · kept for 12
            months
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {/* Content mounts while open, so each opening loads the latest. */}
          <ActivityFeed connectionId={c.id} />
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ActivityFeed({ connectionId }: { connectionId: string }) {
  const { items, hasMore, loading, error, loadOlder } = useActivity(connectionId);
  if (items === null) return <Loading error={error} />;
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <Activity aria-hidden className="size-5 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">Nothing yet. Every action an app takes shows up here.</p>
      </div>
    );
  }

  const groups: { label: string; items: ActivityItem[] }[] = [];
  for (const a of items) {
    const label = dayLabel(new Date(a.at));
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(a);
    else groups.push({ label, items: [a] });
  }

  return (
    <div className="space-y-5">
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{g.label}</h3>
          <ul className="divide-y rounded-lg border">
            {g.items.map((a) => {
              const details = activityDetails(a);
              return (
                <li key={a.id} className="flex items-start gap-2.5 px-3 py-2.5 text-sm">
                  <ActivityIcon ok={a.ok} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5">
                      <span className="truncate">{toolActivityLabel(a.tool)}</span>
                      {a.access === "write" ? (
                        <span className="shrink-0 rounded border px-1 text-[10px] tracking-wide text-muted-foreground uppercase">
                          write
                        </span>
                      ) : null}
                    </p>
                    {details ? <p className="truncate text-xs text-muted-foreground">{details}</p> : null}
                  </div>
                  <time
                    dateTime={a.at}
                    title={new Date(a.at).toLocaleString()}
                    className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  >
                    {new Date(a.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                  </time>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {hasMore ? (
        <Button variant="outline" size="lg" className="w-full" disabled={loading} onClick={loadOlder}>
          {loading ? <Loader2 aria-hidden className="animate-spin" /> : null} Show older
        </Button>
      ) : null}
    </div>
  );
}

/* ── Fields shared by the forms ──────────────────────────────────────────── */

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      {htmlFor ? (
        <Label htmlFor={htmlFor}>{label}</Label>
      ) : (
        <span className="text-sm font-medium">{label}</span>
      )}
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function WorkspaceSelect({
  id,
  value,
  onChange,
  workspaces,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  workspaces: WorkspaceChoice[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All workspaces</SelectItem>
        {workspaces.map((w) => (
          <SelectItem key={w.id} value={w.id}>
            {w.icon ? `${w.icon} ` : ""}
            {w.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function reachHint(value: string): string {
  return value === "all"
    ? "The app can switch between your workspaces, and see your split bills."
    : "The app only sees this workspace.";
}

/* ── Edit ────────────────────────────────────────────────────────────────── */

function EditDialog({
  open,
  onOpenChange,
  connection,
  workspaces,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionSummary;
  workspaces: WorkspaceChoice[];
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(DIALOG_FIT, "sm:max-w-md")}>
        {/* Content unmounts while closed, so the form starts from the saved values each time. */}
        <EditForm connection={connection} workspaces={workspaces} onDone={() => onOpenChange(false)} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  connection,
  workspaces,
  onDone,
  onSaved,
}: {
  connection: ConnectionSummary;
  workspaces: WorkspaceChoice[];
  onDone: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = React.useState(connection.name);
  const [reach, setReach] = React.useState<string>(connection.workspace?.id ?? "all");
  const [pending, startTransition] = React.useTransition();

  function save(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await updateMcpConnection(connection.id, {
        name: name.trim(),
        workspaceId: reach === "all" ? null : reach,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Connection updated");
      onDone();
      onSaved();
    });
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <DialogHeader>
        <DialogTitle>Edit connection</DialogTitle>
        <DialogDescription>The URL stays the same.</DialogDescription>
      </DialogHeader>
      <Field label="Name" htmlFor={`conn-name-${connection.id}`}>
        <Input id={`conn-name-${connection.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      </Field>
      <Field label="Workspaces" htmlFor={`conn-reach-${connection.id}`} hint={reachHint(reach)}>
        <WorkspaceSelect id={`conn-reach-${connection.id}`} value={reach} onChange={setReach} workspaces={workspaces} />
      </Field>
      <DialogFooter>
        <Button size="lg" type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="lg" type="submit" disabled={pending || !name.trim()}>
          {pending ? <Loader2 aria-hidden className="animate-spin" /> : null} Save
        </Button>
      </DialogFooter>
    </form>
  );
}

/* ── New connection ──────────────────────────────────────────────────────── */

const APP_IDS = MCP_APPS.map((a) => a.id);

function CreateConnectionDialog({
  open,
  onOpenChange,
  workspaces,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: WorkspaceChoice[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(DIALOG_FIT, "sm:max-w-lg")}>
        {/* Content unmounts while closed, so every opening starts a fresh form. */}
        <CreateConnectionForm workspaces={workspaces} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function CreateConnectionForm({ workspaces, onClose }: { workspaces: WorkspaceChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [app, setApp] = React.useState<McpAppId>("claude");
  const [name, setName] = React.useState("Claude");
  const [nameEdited, setNameEdited] = React.useState(false);
  const [reach, setReach] = React.useState<string>("all");
  const [access, setAccess] = React.useState<"write" | "read">("write");
  const [made, setMade] = React.useState<string | null>(null);

  const appKeys = radioGroupKeys(APP_IDS, app);

  function pickApp(next: McpAppId) {
    setApp(next);
    if (!nameEdited) setName(next === "other" ? "My AI app" : (MCP_APPS.find((a) => a.id === next)?.label ?? ""));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await createMcpConnection({
        name: name.trim(),
        workspaceId: reach === "all" ? null : reach,
        access,
      });
      if (!res.ok) return void toast.error(res.error);
      setMade(res.url);
      router.refresh();
    });
  }

  if (made) {
    return (
      <SetupBody
        icon={<CircleCheck aria-hidden className="size-5 text-emerald-600" />}
        title={`${name.trim()} is ready`}
        description="Add it to your app and start asking."
        url={made}
        initialApp={app}
        onDone={onClose}
      />
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <DialogHeader>
        <DialogTitle>New connection</DialogTitle>
        <DialogDescription>Get a private URL that lets an AI app work in SpendChat as you.</DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <span id="conn-app-label" className="text-sm font-medium">
          App
        </span>
        <div
          role="radiogroup"
          aria-labelledby="conn-app-label"
          onKeyDown={(e) => appKeys.onKeyDown(e, pickApp)}
          className="flex flex-wrap gap-1.5"
        >
          {MCP_APPS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={app === a.id}
              tabIndex={appKeys.tabIndexFor(a.id)}
              onClick={() => pickApp(a.id)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[13px] transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                app === a.id
                  ? "border-foreground bg-foreground text-background"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>

      <Field label="Name" htmlFor="conn-name">
        <Input
          id="conn-name"
          value={name}
          maxLength={60}
          onChange={(e) => {
            setName(e.target.value);
            setNameEdited(true);
          }}
          placeholder="Claude on my laptop"
        />
      </Field>

      <Field label="Workspaces" htmlFor="conn-reach" hint={reachHint(reach)}>
        <WorkspaceSelect id="conn-reach" value={reach} onChange={setReach} workspaces={workspaces} />
      </Field>

      <Field
        label="Access"
        hint={
          access === "write"
            ? "The app can add, change and organise things. Deleted entries and files go to the trash."
            : "The app can look things up, but can't change anything."
        }
      >
        <Segmented
          label="Access"
          value={access}
          onChange={setAccess}
          options={[
            { value: "write", label: "Read & write" },
            { value: "read", label: "Read only" },
          ]}
        />
      </Field>

      <DialogFooter>
        <Button size="lg" type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="lg" type="submit" disabled={pending || !name.trim()}>
          {pending ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Create
        </Button>
      </DialogFooter>
    </form>
  );
}
