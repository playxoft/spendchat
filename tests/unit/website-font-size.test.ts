import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The owner's rule (2026-12-29): **no text on the public website at 12px or
 * smaller** — it's too small to read. The smallest size is `text-sm` (14px).
 *
 * Tripwire over the website's own source: Tailwind's `text-xs` (12px), any
 * arbitrary `text-[…px]` / `text-[…rem]` of 12px or less, with or without a
 * breakpoint prefix, and a chart's `fontSize: 12` or less. The signed-in app,
 * the admin console and the shared `components/ui` primitives aren't the
 * website and aren't scanned (the marketing pages pass a `text-sm` class where
 * they use one). The invoice
 * paper's `em` sizes are document typography, scaled with the page, and aren't
 * pixel sizes.
 */
const ROOT = join(__dirname, "..", "..");
const WEBSITE = [
  "src/app/(marketing)",
  "src/app/(auth)",
  "src/app/share",
  "src/components/marketing",
  "src/components/pricing",
  "src/components/tools",
  "src/components/legal",
  "src/components/not-found-experience.tsx",
  "src/components/not-found-hero.tsx",
];

function files(path: string): string[] {
  const full = join(ROOT, path);
  if (statSync(full).isFile()) return /\.(tsx?|css)$/.test(full) ? [full] : [];
  return readdirSync(full).flatMap((name) => files(join(path, name)));
}

const SMALL =
  /(?<![\w-])text-xs(?![\w-])|(?<![\w-])text-\[(\d+(?:\.\d+)?)(px|rem)\]|fontSize:\s*(\d+(?:\.\d+)?)\b/g;

function tooSmall(match: RegExpExecArray): boolean {
  if (match[0].endsWith("text-xs")) return true;
  if (match[3] !== undefined) return Number(match[3]) <= 12; // a chart's `fontSize: 12` (px)
  const value = Number(match[1]);
  return match[2] === "px" ? value <= 12 : value <= 0.75;
}

describe("website font sizes", () => {
  it("never go below 14px (no text-xs, no 12px or smaller)", () => {
    const offenders: string[] = [];
    for (const file of WEBSITE.flatMap(files)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(SMALL)) {
          if (tooSmall(m as RegExpExecArray)) offenders.push(`${relative(ROOT, file)}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
