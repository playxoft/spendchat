/**
 * Whether this *document's* Permissions-Policy refuses the microphone.
 *
 * A policy is fixed by the response that loaded the page and survives every
 * client-side navigation after it — so a visitor who opened a marketing or
 * sign-in page (`microphone=()`) and reached the app through `<Link>` or
 * `router.push` carries a closed mic into the tracker, and `getUserMedia`
 * fails without a prompt however the browser's site setting reads. See
 * `appHeaders` in `next.config.ts`.
 *
 * Only Chromium can say (`document.permissionsPolicy`, formerly
 * `featurePolicy`); everywhere else this answers `false` — "not known to be
 * blocked" — so the caller never acts on a guess.
 */
type PolicyReader = { allowsFeature(feature: string): boolean };

export function documentBlocksMic(doc: Document | undefined = globalThis.document): boolean {
  if (!doc) return false;
  const withPolicy = doc as Document & {
    permissionsPolicy?: PolicyReader;
    featurePolicy?: PolicyReader;
  };
  const policy = withPolicy.permissionsPolicy ?? withPolicy.featurePolicy;
  if (!policy || typeof policy.allowsFeature !== "function") return false;
  try {
    return !policy.allowsFeature("microphone");
  } catch {
    return false;
  }
}

/** How long a reload made for the mic suppresses another one (a loop guard). */
export const MIC_RELOAD_GUARD_MS = 30_000;
export const MIC_RELOAD_KEY = "sc_mic_policy_reload";

/**
 * Whether to reload so the app's own header (`microphone=(self)`) applies:
 * only when the document is known to block the mic, and not again within
 * `MIC_RELOAD_GUARD_MS` of the last such reload — if the server itself ever
 * sent a closed policy for an app page, a reload would land the same way and
 * this must not loop.
 */
export function shouldReloadForMic(blocked: boolean, lastReloadAt: number | null, now: number): boolean {
  if (!blocked) return false;
  if (lastReloadAt === null) return true;
  // A stamp from the future (a clock change) counts as stale.
  return now < lastReloadAt || now - lastReloadAt >= MIC_RELOAD_GUARD_MS;
}
