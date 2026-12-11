"use client";

import { useEffect } from "react";
import { MIC_RELOAD_KEY, documentBlocksMic, shouldReloadForMic } from "@/lib/mic-policy";

/**
 * The safety net under "every way into the app is a full page load" (see
 * `appHeaders` in `next.config.ts`): if this document still arrived with a
 * policy that refuses the microphone — a client navigation in from a page
 * that closes it — reload once, so the app's own header applies before anyone
 * has typed anything. Renders nothing; mounted once in the app layout, so it
 * runs on entering the app, not on every in-app navigation.
 */
export function MicPolicyReload() {
  useEffect(() => {
    let last: number | null = null;
    try {
      const raw = window.sessionStorage.getItem(MIC_RELOAD_KEY);
      last = raw ? Number(raw) : null;
      if (last !== null && !Number.isFinite(last)) last = null;
    } catch {
      // Storage unavailable (private mode, partitioned): without the loop guard,
      // don't reload at all.
      return;
    }
    const now = Date.now();
    if (!shouldReloadForMic(documentBlocksMic(), last, now)) return;
    try {
      window.sessionStorage.setItem(MIC_RELOAD_KEY, String(now));
    } catch {
      return;
    }
    window.location.reload();
  }, []);
  return null;
}
