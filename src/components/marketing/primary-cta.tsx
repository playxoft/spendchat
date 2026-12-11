"use client";

import { useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { AppEntryLink } from "@/components/app-entry-link";
import { Button } from "@/components/ui/button";
import {
  getHandoffServerSnapshot,
  getHandoffSnapshot,
  subscribeHandoff,
} from "@/lib/app-redirect";
import { SIGNED_IN_LABEL, primaryCta } from "@/lib/landing-cta";
import { cn } from "@/lib/utils";

/**
 * Whether this browser carries a session hint (`lib/app-redirect.ts`).
 *
 * Read on the client from a cookie, because the marketing pages are statically
 * rendered — asking the server would cost them their caching. It reads "signed
 * out" during hydration (the store's server snapshot), so the prerendered HTML
 * and the first client render agree, and the signed-in state lands on the
 * render straight after. A client-side navigation onto a page mounts with the
 * real value at once.
 */
export function useSignedInHint(): boolean {
  return useSyncExternalStore(subscribeHandoff, getHandoffSnapshot, getHandoffServerSnapshot)
    .signedIn;
}

/** One state's contents: the label and whatever rides with it (an arrow, a key chip). */
const LAYER = "col-start-1 row-start-1 inline-flex items-center justify-center gap-2";

/**
 * A CTA's contents in either state, without moving anything when they swap.
 *
 * The signed-out contents are what the server rendered. Once the signed-in ones
 * replace them they stay in the box as an invisible spacer, stacked in the same
 * grid cell — so the button keeps the width it was first drawn at, and nothing
 * beside it shifts when the label changes after hydration. `invisible` is
 * `visibility: hidden`: the spacer takes up room but is neither seen nor read
 * out, so the link's name is the visible label alone. The server HTML holds only
 * the signed-out label, so crawlers see exactly what they always did.
 *
 * `reserveWidth={false}` lets the button take the signed-in label's own width —
 * for a CTA below the fold, where nothing is on screen to be pushed about.
 */
export function CtaContents({
  signedIn,
  signedOut,
  signedInContent,
  reserveWidth = true,
}: {
  signedIn: boolean;
  signedOut: ReactNode;
  signedInContent: ReactNode;
  reserveWidth?: boolean;
}) {
  if (signedIn && !reserveWidth) return <span className={LAYER}>{signedInContent}</span>;
  return (
    <span className="grid">
      <span className={cn(LAYER, signedIn && "invisible")}>{signedOut}</span>
      {signedIn ? <span className={LAYER}>{signedInContent}</span> : null}
    </span>
  );
}

/**
 * A page's primary CTA button: its own signed-out wording ("Start tracking
 * free", "Create your free account") to `/sign-up`, and "Open app" to `/app` for a
 * visitor this browser says is signed in. See `lib/landing-cta.ts`. Every
 * "start free" button on the marketing site is one of these, so a signed-in
 * visitor is never sent round through `/sign-up` to reach the app.
 *
 * Tracked through the delegated `data-track-*` attributes, like the rest of the
 * landing page, with a different `label` per state.
 */
export function PrimaryCtaButton({
  label,
  trackLabel,
  location,
  icon,
  className,
  variant,
  reserveWidth = true,
}: {
  /** The signed-out label. */
  label: string;
  /** The signed-out `cta_click` label; the signed-in one is `open_app`. */
  trackLabel: string;
  /** The `cta_click` location, e.g. "hero". */
  location: string;
  /** Drawn after the label in both states, e.g. an arrow. */
  icon?: ReactNode;
  className?: string;
  /** The button's look; the default (filled) when omitted. */
  variant?: ComponentProps<typeof Button>["variant"];
  reserveWidth?: boolean;
}) {
  const signedIn = useSignedInHint();
  const cta = primaryCta(signedIn);
  return (
    <Button asChild variant={variant} className={className}>
      <AppEntryLink
        href={cta.href}
        data-track-event="cta_click"
        data-track-params={JSON.stringify({
          location,
          label: signedIn ? cta.trackLabel : trackLabel,
        })}
      >
        <CtaContents
          signedIn={signedIn}
          reserveWidth={reserveWidth}
          signedOut={
            <>
              {label}
              {icon}
            </>
          }
          signedInContent={
            <>
              {SIGNED_IN_LABEL}
              {icon}
            </>
          }
        />
      </AppEntryLink>
    </Button>
  );
}
