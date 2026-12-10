/**
 * A cheap per-sender throttle for a public route with no account behind it
 * (`/api/appeal`): a fixed window per sender key — `senderKey` from
 * `contact-guard.ts`, so an IPv4 address or an IPv6 /48 — counted in this
 * isolate's memory. No I/O, so a flood costs a map lookup, not a query or a
 * Durable Object per address.
 *
 * Per isolate on purpose, and so only a first line: a sender spread across
 * many isolates gets each one's allowance. The route's own checks (a signed
 * link, the per-account caps in the database) remain the real limit; this
 * keeps one address from hammering them. Memory only — nothing is stored.
 */

export type IpThrottle = {
  /** Count one request from `key`: null when it's allowed, else the seconds until it would be. */
  hit(key: string, now?: number): number | null;
  /** Tests only: forget every count. */
  reset(): void;
};

export function createIpThrottle(opts: { limit: number; windowMs: number; maxKeys?: number }): IpThrottle {
  const { limit, windowMs, maxKeys = 5_000 } = opts;
  const windows = new Map<string, { start: number; count: number }>();

  function sweep(now: number): void {
    for (const [key, w] of windows) if (now - w.start >= windowMs) windows.delete(key);
    // Still full of live windows (a spray of addresses): start over rather than grow.
    if (windows.size >= maxKeys) windows.clear();
  }

  return {
    hit(key, now = Date.now()) {
      let w = windows.get(key);
      if (!w || now - w.start >= windowMs) {
        if (!w && windows.size >= maxKeys) sweep(now);
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      if (w.count <= limit) return null;
      return Math.max(1, Math.ceil((w.start + windowMs - now) / 1000));
    },
    reset() {
      windows.clear();
    },
  };
}
