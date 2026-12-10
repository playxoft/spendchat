import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { DISPOSABLE_EMAIL_DOMAINS } from "@/lib/disposable-email";

/**
 * `emailKey()` (`lib/email-key.ts`) as a SQL expression, so a query can group
 * or match accounts by the inbox they deliver to — the site admin's "same
 * inbox" signal. The same steps, in the same order:
 *
 * 1. trim surrounding whitespace, lowercase;
 * 2. split on the **last** "@" (no "@", or nothing before it → the address as is);
 * 3. drop a `+tag` from the local part (only when something comes before the "+");
 * 4. for `gmail.com` / `googlemail.com`, drop the local part's dots and use `gmail.com`.
 *
 * A null email gives null. The two must agree — `tests/integration/admin-signals.test.ts`
 * runs both over one table of cases; change them together. Lowercasing is
 * ASCII-safe on any collation; non-ASCII letters may lowercase differently in
 * the database than in JS, which only ever splits a group, never merges two.
 *
 * One scalar subquery per row: the column is referenced once, and the steps
 * read top to bottom. Fine for the admin's lists (a full scan of `users` at
 * most); don't put it on a hot path.
 */
export function emailKeySql(email: SQLWrapper): SQL<string | null> {
  return sql<string | null>`(
    select case
      when k.lp is null then k.addr
      when k.dom in ('gmail.com', 'googlemail.com') then replace(k.bare, '.', '') || '@gmail.com'
      else k.bare || '@' || k.dom
    end
    from (
      select p.addr, p.lp, p.dom, regexp_replace(p.lp, '^([^+]+)\\+.*$', '\\1') as bare
      from (
        select a.addr,
          substring(a.addr from '^(.+)@[^@]*$') as lp,
          substring(a.addr from '^.+@([^@]*)$') as dom
        from (select lower(regexp_replace(${email}, '^\\s+|\\s+$', '', 'g')) as addr) a
      ) p
    ) k
  )`;
}

/** The listed throwaway domains as one text parameter (none contains a comma). */
const DISPOSABLE_DOMAINS_PARAM = DISPOSABLE_EMAIL_DOMAINS.join(",");

/**
 * `isDisposableEmail()` (`lib/disposable-email.ts`) as a SQL expression: the
 * address's domain (after the last "@", trimmed and lowercased) is a listed
 * domain, or ends in "." + one. Plain string comparison against the list —
 * no pattern is built from it. A null email gives false. The two are run
 * over one table of cases in `tests/integration/admin-signals.test.ts`.
 */
export function disposableEmailSql(email: SQLWrapper): SQL<boolean> {
  return sql<boolean>`(
    select coalesce(bool_or(
      d.domain = listed.domain
      or right(d.domain, length(listed.domain) + 1) = '.' || listed.domain
    ), false)
    from (select substring(lower(regexp_replace(${email}, '^\\s+|\\s+$', '', 'g')) from '@([^@]*)$') as domain) d
    cross join unnest(string_to_array(${DISPOSABLE_DOMAINS_PARAM}::text, ',')) as listed(domain)
  )`;
}
