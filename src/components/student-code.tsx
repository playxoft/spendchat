"use client";

import * as React from "react";
import { toast } from "sonner";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The student's code, with a copy button. */
export function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = React.useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast.success("Code copied");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy — select the code and copy it instead.");
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="select-all rounded-lg border bg-background px-4 py-2.5 font-mono text-xl font-semibold tracking-widest">
        {code}
      </span>
      <Button type="button" variant="outline" onClick={copy}>
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
        {copied ? "Copied" : "Copy code"}
      </Button>
    </div>
  );
}
