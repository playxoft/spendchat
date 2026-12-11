/**
 * Ways into the app from a page outside it.
 *
 * Marketing, auth and admin pages send `Permissions-Policy: microphone=()`;
 * the app sends `microphone=(self)`. A policy belongs to the document, so a
 * client-side navigation (`<Link>`, `router.push`) from one of those pages into
 * the app keeps the closed policy, and the tracker's mic is refused without a
 * prompt. Crossing that line is therefore a full page load — `AppEntryLink`
 * for links, `enterApp` for code. `MicPolicyReload` in the app layout is the
 * safety net for any way in that doesn't use these. See `appHeaders` in
 * `next.config.ts`.
 */

/** `/app`, or anything under it (path, query or hash). */
export function isAppPath(href: string): boolean {
  return /^\/app(?:[/?#]|$)/.test(href);
}

type RouterLike = { push(href: string): void; replace(href: string): void };

/**
 * Navigate from outside the app: a full load when `href` is in the app, the
 * router otherwise. `replace` keeps the current page out of history, as
 * `router.replace` does.
 */
export function enterApp(href: string, router: RouterLike, opts: { replace?: boolean } = {}): void {
  if (isAppPath(href)) {
    if (opts.replace) window.location.replace(href);
    else window.location.assign(href);
    return;
  }
  if (opts.replace) router.replace(href);
  else router.push(href);
}
