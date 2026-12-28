"use client";

import * as React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CopyBlock } from "./copy";

/** The apps the guide covers, in the order it lists them. */
export const MCP_APPS = [
  { id: "claude", label: "Claude" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "codex", label: "Codex" },
  { id: "claude-code", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "other", label: "Other" },
] as const;

export type McpAppId = (typeof MCP_APPS)[number]["id"];

const PLACEHOLDER = "<your connection URL>";
const TRY = "“What did I spend on food last month?”";

function Em({ children }: { children: React.ReactNode }) {
  return <span className="font-medium text-foreground">{children}</span>;
}

/** One numbered step: the number in a circle, the words, then whatever is to be copied. */
function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums text-muted-foreground"
      >
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 pt-0.5 text-sm text-muted-foreground">{children}</div>
    </li>
  );
}

type Snippets = { u: string; base: string; secret: string };

/**
 * The steps for one app. `full` adds the alternatives (a config file instead
 * of a command, the secret as a header) — the public guide shows them; the
 * in-app dialog keeps to the one way that works.
 */
function stepsFor(app: McpAppId, { u, base, secret }: Snippets, full: boolean): React.ReactNode[] {
  const url = <CopyBlock value={u} label="Copy connection URL" />;
  switch (app) {
    case "claude":
      return [
        <>
          In Claude (web or desktop), open <Em>Settings → Connectors</Em> and choose <Em>Add custom connector</Em>.
        </>,
        <>
          <p>
            Name it <Em>SpendChat</Em> and paste this URL:
          </p>
          {url}
        </>,
        <>
          In a chat, turn on <Em>SpendChat</Em> from the tools menu, then try {TRY}
        </>,
      ];
    case "chatgpt":
      return [
        <>
          In ChatGPT, open <Em>Settings → Apps &amp; Connectors → Advanced settings</Em> and turn on{" "}
          <Em>Developer mode</Em>.
        </>,
        <>
          <p>
            Choose <Em>Create</Em>, name it <Em>SpendChat</Em>, paste this URL and pick <Em>No authentication</Em>:
          </p>
          {url}
        </>,
        <>
          In a chat, pick <Em>SpendChat</Em> from the tools menu, then try {TRY}
        </>,
      ];
    case "codex":
      return [
        <>
          <p>Run this in a terminal:</p>
          <CopyBlock value={`codex mcp add spendchat --url "${u}"`} label="Copy command" />
        </>,
        ...(full
          ? [
              <>
                <p>
                  Or add it to <Em>~/.codex/config.toml</Em> yourself — the CLI, the IDE extension and the app all read it:
                </p>
                <CopyBlock multiline value={`[mcp_servers.spendchat]\nurl = "${u}"`} label="Copy config" />
              </>,
            ]
          : []),
        <>Start Codex and try {TRY}</>,
      ];
    case "claude-code":
      return [
        <>
          <p>Run this in a terminal:</p>
          <CopyBlock value={`claude mcp add --transport http --scope user spendchat "${u}"`} label="Copy command" />
        </>,
        ...(full
          ? [
              <>
                <p>Or keep the secret out of the URL by sending it as a header:</p>
                <CopyBlock
                  value={`claude mcp add --transport http --scope user spendchat ${base} --header "Authorization: Bearer ${secret}"`}
                  label="Copy command"
                />
              </>,
            ]
          : []),
        <>Start a new Claude Code session and try {TRY}</>,
      ];
    case "cursor":
      return [
        <>
          <p>
            Open <Em>Cursor Settings → MCP → Add new MCP server</Em>, or edit <Em>~/.cursor/mcp.json</Em>, and paste:
          </p>
          <CopyBlock multiline value={JSON.stringify({ mcpServers: { spendchat: { url: u } } }, null, 2)} label="Copy config" />
        </>,
        <>Ask Cursor&apos;s agent {TRY}</>,
      ];
    case "other":
      return [
        <>
          <p>
            Give your app this URL. Any app that speaks MCP over <Em>Streamable HTTP</Em> can use it:
          </p>
          {url}
        </>,
        <>
          <p>If it asks for a server and a header instead, use these:</p>
          <CopyBlock multiline value={`URL:    ${base}\nHeader: Authorization: Bearer ${secret}`} label="Copy URL and header" />
        </>,
      ];
  }
}

function Steps({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="space-y-4">
      {items.map((item, i) => (
        <Step key={i} n={i + 1}>
          {item}
        </Step>
      ))}
    </ol>
  );
}

/**
 * How to add a connection to an app, with the URL already in every snippet.
 * `url` null shows a placeholder (the public guide, before a URL exists).
 * In the app it shows one app at a time, picked from a list; `stacked` shows
 * every app, each under its own heading, alternatives included.
 */
export function SetupGuide({
  url,
  initialApp = "claude",
  stacked = false,
}: {
  url: string | null;
  initialApp?: McpAppId;
  stacked?: boolean;
}) {
  const [app, setApp] = React.useState<McpAppId>(initialApp);
  const u = url ?? PLACEHOLDER;
  // The header form keeps the secret out of the URL an app stores and logs.
  const cut = url ? url.lastIndexOf("/mcp/") : -1;
  const snippets: Snippets = {
    u,
    base: url && cut > 0 ? url.slice(0, cut + 4) : "https://spendchat.app/mcp",
    secret: url && cut > 0 ? url.slice(cut + 5) : "<secret>",
  };

  if (stacked) {
    return (
      <div className="space-y-8">
        {MCP_APPS.map((a) => (
          <section key={a.id} aria-labelledby={`setup-${a.id}`} className="space-y-4">
            <h3 id={`setup-${a.id}`} className="font-medium">
              {a.id === "other" ? "Other MCP apps" : a.label}
            </h3>
            <Steps items={stepsFor(a.id, snippets, true)} />
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/50 py-1.5 pr-1.5 pl-3">
        <label htmlFor="setup-app" className="text-sm text-muted-foreground">
          Your app
        </label>
        <Select value={app} onValueChange={(v) => setApp(v as McpAppId)}>
          <SelectTrigger id="setup-app" className="w-40 bg-background data-[size=default]:h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MCP_APPS.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Steps items={stepsFor(app, snippets, false)} />
    </div>
  );
}
