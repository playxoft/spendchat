"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { answerAiAge } from "@/actions/settings";
import { AI_MIN_AGE, type AgeGroup } from "@/lib/ai-age-rules";
import { cn } from "@/lib/utils";

/**
 * Settings → Account: the person's answer to "Are you 18 or older?", which
 * decides whether the AI features are on (`lib/ai-age.ts`). Saves on click.
 */
export function AiAgeSetting({ initial }: { initial: AgeGroup | null }) {
  const [value, setValue] = useState<AgeGroup | null>(initial);
  const [pending, startTransition] = useTransition();

  function choose(next: AgeGroup) {
    if (next === value) return;
    const before = value;
    setValue(next);
    startTransition(async () => {
      const res = await answerAiAge({ adult: next === "adult" }).catch(() => null);
      if (res?.ok) {
        toast.success(next === "adult" ? "AI features are on" : "AI features are off");
      } else {
        setValue(before);
        toast.error(res?.error ?? "Couldn't save that. Try again.");
      }
    });
  }

  const options: { value: AgeGroup; label: string }[] = [
    { value: "adult", label: `${AI_MIN_AGE} or older` },
    { value: "minor", label: `Under ${AI_MIN_AGE}` },
  ];

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Your age" className="inline-flex rounded-lg border bg-muted/40 p-1">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            disabled={pending}
            onClick={() => choose(o.value)}
            className={cn(
              "h-8 rounded-md px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              value === o.value
                ? "bg-background font-medium shadow-sm ring-1 ring-foreground/10"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {value === "adult"
          ? "AI entry, voice entry and SpendChat AI are on."
          : value === "minor"
            ? `AI entry, voice entry and SpendChat AI are off until you're ${AI_MIN_AGE}. Everything else works the same.`
            : `Not answered yet. AI features ask the first time you use one.`}
      </p>
    </div>
  );
}
