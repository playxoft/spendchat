<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# SpendChat — project notes

A minimal, chat-style money tracker. Next.js 16 (App Router) + TS + Tailwind v4 + shadcn/ui,
deployed to Cloudflare Workers via OpenNext. Neon Postgres (Drizzle), Firebase
Authentication, secrets via Doppler.

## Commands (secrets come from Doppler)
- `doppler run -- pnpm dev` — local dev
- `pnpm typecheck` / `pnpm lint` — must stay clean
- `pnpm db:generate` (no DB — writes SQL only), then `pnpm db:migrate:dev` /
  `pnpm db:migrate:prod` — schema changes. Every DB script names its env
  explicitly (`:dev` = config `dev`, `:prod` = config `prd`) — there is no bare
  default. Each already wraps its own `doppler run --config <env>`, so **don't**
  prefix another `doppler run --` (that nests and the inner config wins).
  `db:push:dev` / `db:push:prod` push the schema directly, bypassing migration
  files — reserve them for dev; prefer `db:migrate:prod` for prod so prod stays a
  reviewed, replayable migration history. `db:studio:dev` / `db:studio:prod`
  open Studio.
- `pnpm db:health:dev` / `db:health:prod` — storage headroom against Neon's hard
  `neon.max_cluster_size` cap (writes fail at the cap with no warning shoulder),
  largest tables, slowest statements. Exits 1 past `--warn-at` (default 80%), so
  it can gate a cron. **It also deletes** `ai_usage_log` / `email_send_log` /
  `split_rate_log` / `billing_request_log` rows past `--retention-days` (default 30; `ai_usage_log`
  never below 62, since the monthly AI allowance is counted from it; `split_rate_log` never below 7),
  and `billing_trial_ledger` rows past 400 days, unless
  you pass `-- --no-prune`.
- `pnpm growth:report:dev` / `growth:report:prod` — read-only signup report:
  per day, per channel (`users.acquisition`, rules in `src/lib/attribution.ts`),
  per "how did you hear about us" answer, with activation (≥1 transaction).
- `pnpm preview` / `pnpm deploy:dev` / `pnpm deploy:prod` — Worker build / deploy
- **The Worker entry is `worker.ts`** (`wrangler.toml` `main`), wrapping OpenNext's generated
  `.open-next/worker.js` with what it doesn't generate: the daily cron's `scheduled()` (and
  Durable Object exports). Keep it thin and excluded from tsconfig — its runtime types and the
  generated file exist only after a build — and import only dependency-free `src/lib` modules
  into it: wrangler bundles it outside Next's `react-server` condition, where any
  `import "server-only"` throws at startup and takes the fetch handler down too. Cron jobs
  therefore run **through the app**: `scheduled()` calls the fetch handler in-process on a token-
  guarded internal route (`lib/cron-dispatch.ts`, `lib/cron-token.ts`,
  `app/api/internal/cron/*`), so they get Hyperdrive, `after()` log shipping and
  `withRequestContext` like any request. Each env's `vars` carries `APP_ORIGIN` for that request.
  Test a run locally with `wrangler dev --env beta --test-scheduled` and `curl /__scheduled`.

## Conventions
- **Money** is stored as integer minor units (`amount_minor`). Convert with `src/lib/money.ts`
  (`toMinorUnits` / `fromMinorUnits` / `formatMoney`). Never use floats for amounts.
- **Single currency + number format per workspace** (`workspaces.currency` / `.locale`, admin-
  editable via `updateWorkspaceCurrency`). Every member of a workspace sees amounts in that
  currency; read it from the *workspace* (`getAppContext`/`getApiContext` → `workspace`, or
  `getWorkspaceMoneyFormat`), never from `user_settings`. Don't introduce per-transaction
  currency. A new user's default workspace is seeded with a geo-detected currency/locale
  (`src/lib/geo.ts` + `geo.server.ts`: Cloudflare `cf-ipcountry`, then `Accept-Language` region)
  at bootstrap only; a new workspace an existing user creates inherits their current one.
  `user_settings` holds only per-user prefs that follow the user across workspaces: `theme`
  and `input_mode`.
- **Ids are UUIDv7** (`uuid` columns, Postgres 18's `uuidv7()` as the DB default). No text
  or v4 ids for anything we mint — including `user_id`: `users.id` is our own uuidv7, and
  the provider's identifier is confined to `users.firebase_uid` (see the auth bullet).
- **Organisations → workspaces → spaces → profiles, + RBAC.** Every user owns one personal
  organisation and a default workspace in it ("<name>'s Workspace", with a "Main" space and a
  "Personal" profile, created at bootstrap). Profiles live in spaces; spaces in workspaces.
  Roles viewer < editor < admin. Effective role on a profile (`resolveProfileRole` in
  `src/lib/rbac.ts`, the same rules in SQL in `accessibleProfileIds` /
  `getEffectiveProfileRole` in `src/lib/workspaces.ts` — keep them in step): workspace
  **admin** (`workspace_members.role`; the owner always is one) sees everything; otherwise a
  member's per-profile **override** (`profile_overrides`: none/read/write — it can *lower*
  access) decides; otherwise the higher of their **space role** (`space_members`, members
  only) and any legacy single-profile **grant** (`profile_access`, which only ever adds).
  Non-admin members see only the spaces they're in. In a single-table Drizzle select a raw
  `sql` field renders columns unqualified — build correlated subqueries with the query
  builder, never `` sql`(select … where x = ${table.col})` ``.
- **Plans are per workspace** (`workspaces.plan`: free | plus | pro). Every number a plan
  promises lives in `src/lib/plans.ts` (prices in `src/lib/pricing.ts`); the server checks
  them in `src/lib/entitlements.ts`, which throws 403 `plan_limit` (stable code + `details`
  for an upgrade prompt). Limits gate *adding* only — over a cap (after a downgrade) you
  keep everything and can't add more; nothing is ever deleted. They apply from the day plans
  ship — there is no grace period. The UI reads `getAddLimits` to show a limit *before* a
  create form is submitted. AI actions are a monthly allowance per workspace counted from
  `ai_usage_log.units` (less `topup_units`). `pnpm plan:set:dev` still changes a dev workspace's
  plan by hand (no subscription behind it — billing treats it as having none).
  Analytics' "Insights & trends" (`advancedAnalytics`, Plus+) is a read gate, not an add
  limit: `getAdvancedAnalytics` (`src/lib/insights-queries.ts`) asserts it before reading
  anything, the judgement maths (projection, unusual, recurring) is pure in `src/lib/insights.ts`,
  and Free sees the same section over `insights-sample.ts` numbers, locked.
  Transaction/profile reads scope to accessible profiles in the *current* workspace
  (`user_settings.last_workspace_id`, `X-Workspace-Id` header on the API); `transactions.user_id`
  is attribution, not access. Categories and tags are **per-workspace** (shared by every member;
  seeded from `DEFAULT_CATEGORIES` — 7 expense + 3 income — and `DEFAULT_TAGS` — 2 — when a
  workspace is created); reads need workspace access; adding needs edit access to some profile,
  renaming/deleting needs admin or edit access to every profile. Member invites go through ZeptoMail
  (`src/lib/email.ts`, `ZEPTOMAIL_TOKEN`/`MAIL_FROM_ADDRESS` in Doppler); unknown emails become
  `workspace_invites` rows — carrying a shared secret `token` — accepted at the invitee's first
  bootstrap *or* from the `/invite/<token>` join page (`acceptInviteByToken`), which binds
  acceptance to the invited email. Email bodies are built only in `src/lib/email-templates.ts`
  (pure, unit-tested, one shared layout: neutral, plain-text twin; the only image is the logo
  (`public/email/logo.png`) — anything that looks like the app is drawn in HTML tables, in the
  reader's own currency, never a picture); the one-time
  welcome email goes out when a new account confirms its country + currency (the one required
  onboarding step, `confirmOnboardingCurrency`) and is claimed via `users.welcomed_at` in
  `src/lib/welcome-email.ts`. Split
  invites (`src/services/split-invites.ts`) email only people **without** an account, **once per
  group per address, ever** (claimed on `split_members.invite_emailed_at`), inside a per-sender
  daily cap and a per-inbox weekly cap (`reserveInviteEmails`, both in `split_rate_log` — **not**
  the shared hourly pool, whose 429 would expose who was emailed), only after the add itself
  succeeded; account holders get an in-app invitation instead. **Never let a response say
  whether an address has an account** — adds answer `invited` either way. ZeptoMail is
  transactional-only — don't add newsletters or drip campaigns to this pipe.
- **Billing (Dodo Payments, merchant of record)** buys plans and AI top-ups per workspace.
  Config is four env values plus one optional (`DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_KEY`,
  `DODO_PAYMENTS_LIVE_MODE` — `true`/`false`, optional `DODO_BRAND_ID` — our brand on a provider
  account shared with other brands, `DODO_PRODUCTS` — from `pnpm billing:products:dev|prod`, built
  from `src/lib/billing-catalog.ts`); unset = 503 `billing_unavailable`, never a crash. Every
  provider call goes through `src/lib/dodo.ts` (mocked in tests) and counts against a per-person
  hourly cap (`reserveBillingCall`). Rules a change must keep:
  **what a workspace pays for changes only in the webhook** (`services/billing-webhook.ts`, route
  `/api/webhooks/dodo`) — never on checkout, the return page or a change request (those only ask
  the provider) — and `workspaces.plan` is written only by `settleWorkspacePlan` (see the next
  bullet); webhooks are **signature-verified, applied once** (`billing_webhook_events`, in
  the same transaction as the change) and **placed through our rows** (the checkout session we
  recorded, or the known subscription/payment), never through metadata alone; **another brand's events
  are a 200 and dropped** (`isOurs` — the provider account sells for other brands too and endpoints
  filter by event type only; judged strongest-first: our rows, the `metadata.app` mark our checkouts
  carry, our products, then a payment's brand vs `DODO_BRAND_ID` — a wrong brand id never drops a
  payment our rows can place); **anything of ours it can't
  apply yet is a 503 and isn't recorded** (unplaced events, an unknown product, a refund/dispute for
  an unseen payment), so retries and dashboard replays work (`pnpm billing:reprocess:*` forgets an
  applied one); a checkout always records its session (workspace, buyer, **expected amount**)
  before the URL is returned, and a top-up is granted only when the amount received ≥ that and the
  workspace matches (**A3** — top-up checkouts take no discount code; plans are granted by product).
  **The currency is the request country's** (`checkoutCurrency`, by `cf-ipcountry`): pricing pages
  price in it (no currency chip) and checkout pins it — a currency picker exists only in `next dev`.
  One live subscription per workspace — a paid workspace changes plan (`changePlan`: up now and
  prorated, down at renewal, C3) instead of a second checkout. **A plan belongs to its buyer:**
  each checkout is a new provider customer; only the buyer gets the portal, invoice PDFs and
  changes that could charge their card (upgrade, keep, undo a downgrade, any change that renews
  at a higher list price — `nonBuyerMayChange`) — any admin can lower the bill; a checkout paid
  after its buyer or workspace is gone is voided and cancelled (sessions are kept for that); a buyer removed from a workspace keeps paying until they cancel (shown on their Billing
  page). **Trials (B1) fail closed:** products carry 0 trial days; a checkout grants 21 only when
  eligible, decided under the buyer's lock (namespace 91); the webhook voids and cancels a trial no
  checkout granted; trials are counted from `billing_trial_ledger` (hashed email, kept after account
  deletion). **Cancellations we owe** (`cancel_wanted`: void/duplicate subscriptions, account
  deletion, lost disputes) are retried on every later event until the subscription isn't live.
  **View-only from billing** is `workspaces.billing_hold` + `billing_hold_from`, folded into
  `readOnlyWorkspaceSql` (one definition for every read-only check): a renewal that finally fails
  (`on_hold`) holds after 7 days, once per 3 months per workspace, else at once (**B3**); a dispute
  holds at once, a buyer's second blocks their purchases (`users.purchases_blocked_at`), a lost one
  cancels the plan (**B2**). Writes into a held workspace get 403 `billing_hold`, not `plan_limit`.
  Top-ups (`ai_topups`) are spent only after the monthly allowance, oldest-expiring first, under the
  allowance lock in `ai-quota.ts`; `ai_usage_log.topup_units` keeps them out of the monthly count
  (**C4**). Billing rows have no FK to `workspaces` except `ai_topups`; `deleteAccount` stops every
  plan the person pays for (cancel at period end — reversible — before erasing; not-running ones
  after) and nulls the buyer instead of deleting rows of surviving workspaces.
- **Plans given away: site admins and promo codes.** `workspaces.plan` is the **higher of** the
  live subscription's plan and the best active `plan_grants` row (not revoked, `ends_at` null or
  ahead), decided in one place — `settleWorkspacePlan` (`services/workspace-plan.ts`), under the
  workspace's billing lock (namespace 90, shared with the webhook). The webhook's settle and
  orphan fallback, an admin grant/revoke, a redemption and the daily grant sweep
  (`/api/internal/cron/plan-grants`, `settleEndedGrants` — a grant ends up to a day late) all go
  through it; never write `workspaces.plan` anywhere else. **Site admins** are `ADMIN_EMAILS`
  (Doppler + Worker secret, never wrangler.toml — the repo is public), matched to the signed-in
  account's verified email (`lib/admin.ts`); `/admin` and every `services/admin*.ts` function
  answer 404 to anyone else (`assertAdmin` *inside* the service, so a future caller can't skip
  it), and every change lands in `admin_audit_log` in the same transaction. **Promo codes**
  (`services/promo-codes.ts`, pure rules in `lib/promo-codes.ts`) give a plan with **no card and
  no provider**: looked up by a keyed hash, and kept sealed (`lib/secret-box.ts`) so site admins can
  show and copy it again in the list (codes from before 0.56.0 have only the hash and their hint), redeemed by a workspace admin, once per code
  per workspace and per person (partial unique indexes on `plan_grants`), never for a workspace
  with a live subscription or already on that plan or higher, `CODE_ATTEMPTS_PER_HOUR` (10) tries
  per person, one `promo_code_invalid` answer for missing/disabled/expired/used up.
  `redeemPromoCode(userId, workspaceId, input)` is shaped for the mobile API's future
  `POST /billing/redeem` — adding that route is an API change (bump the spec). **Provider discount
  codes** (`lib/discounts.ts`, admin page) are the *card-required* way: restricted to our plan
  products and marked `metadata.app`, listed/deleted only when ours. Don't make them card-free
  at the provider (its card-optional $0 subscriptions go `on_hold` when the discount runs out,
  which trips B3) — card-free is what promo codes are for. **B1:** a given plan doesn't cost the
  first paid plan its trial (`trialBasisPlan`).
- **The site admin console (`/admin`) shows people, never their money.** Top-level route with its
  own layout (`requireAdminPage` — 404 for anyone else); the old `/app/admin` redirects. An item
  (account, workspace, appeal, contact message, feedback) never gets a page of its own: it opens in
  a non-modal side panel over the list, `?view=<kind>:<id>` on whatever console page is open
  (`lib/admin-view.ts`, `components/admin/detail-panel.tsx`; links via `AdminViewLink` /
  `ClickableRow`), and the old detail URLs redirect there. Reads live
  in `services/admin-monitor.ts`, whose doc comment is the **privacy contract** — keep it when you
  add a field (the repo is public, and the Privacy Policy describes exactly this view): site admins
  see an account's **real email and name** (the owner's decision 2026-12-01, for support and to
  catch fake/duplicate accounts and trial abuse — abuse signals: same inbox via `emailKey`,
  disposable domains in `lib/disposable-email.ts`, trials used per inbox), plus counts, dates,
  plans and statuses; **no money** (no amounts, balances, budget or invoice totals, prices),
  nothing anyone records (notes, titles, file names, chats) and no workspace/space/profile names —
  except what people *send to us*: feedback, appeals and contact messages. **Plans** (`/admin/plans`)
  lists every purchase (`listPurchases`: buyer, workspace id, plan, period, one status label from
  `purchaseState`, dates, a paid-charge count, a dispute flag, the provider subscription id) and
  every plan given away (`listGivenPlans`) — never an amount, currency, tax, refund, invoice link or
  customer/product id (the charge count's `total_amount_minor > 0` / not-fully-refunded test is a
  `where` condition only, never selected); `tests/integration/admin-purchases.test.ts` walks every
  row and the rendered tables for money. The overview tiles and the Plans tiles count with the same
  predicates as the lists they link to (`payingSubscription()`, grant rows) — keep them in step.
  **Tab badges** (`lib/admin-attention.ts`, `services/admin-attention.ts`): Feedback/Contact/Appeals
  count what's still waiting (`new`/`new`/`open`); Users/Workspaces count rows created, and Plans
  subscriptions that started paying, since this browser last opened the tab (stamps in `localStorage`, sent as action arguments — not a
  cookie, which would re-render the page on every poll). The numbers come from
  `services/attention-counts.ts`, which the Telegram alerts read too, so the two agree.
  Search takes an id or a
  partial email/name; anything containing `@` goes through a server action
  (`actions/admin-search.ts`), so an address never sits in a URL. **Telegram stays masked** (see the alerts bullet). **Bans** (`services/admin-bans.ts`) are two locks: `users.banned_at`
  — `resolveUser` refuses it on every session path with 403 `account_suspended` (web → `/suspended`,
  which signs the browser out) — and, with `FIREBASE_SERVICE_ACCOUNT` set, the Firebase login
  disabled + refresh tokens revoked through Identity Toolkit (`lib/firebase-admin.ts`, `fetch` +
  `jose`, no firebase-admin). The DB lock alone is enough; Firebase failing is shown and retried,
  never rolled back. Site admins and yourself can't be banned; nothing in the account is deleted
  or changed (its share links just stop resolving until it's restored).
  `users.last_seen_at` is stamped by the session route and the REST API (`lib/last-seen.ts`, at most
  every 10 minutes, the throttle in the UPDATE's WHERE) — don't stamp it anywhere hotter.
  **Feedback** (`feedback` table, `services/feedback.ts`, `POST /api/feedback`) is private to its
  sender and the admins; the optional screenshot is taken in the browser (`modern-screenshot`) and
  stored in R2 under `feedback/` — not workspace storage — and `deleteAccount` deletes them.
- **Account notices and appeals.** Terms §11 promises we say what we restricted and why, so a
  suspension carries a person-facing ground (`users.ban_ground`, `BAN_GROUNDS` in
  `lib/account-notices.ts`) and a notice from an admin-edited template
  (`{{name}}` is filled server-side at send, so the stored notice keeps the words the admin wrote).
  A suspension or warning notice is always recorded, and emailed when the account has an address
  and mail is set up; the suspended page says "we've emailed you" only then, else points to
  `/contact` — what the Privacy Policy and Terms §11/§18 promise. A restore may be quiet. Every
  notice — suspension, warning, reinstatement, appeal reply — is stored exactly as written in
  `account_notices`. A suspended person appeals through the signed, 30-day link in that email
  (`lib/appeal-token.ts`, `/appeal/<token>`, `account_appeals`), since they can't sign in; admins answer at
  `/admin/appeals` (uphold / restore / restore with a warning). `ban_reason` stays admin-only.
  While an owner is suspended their share links resolve as not found.
- **Contact form (`/contact`, `services/contact.ts`, `POST /api/contact`)** is public — no account,
  and it sets no cookies itself; consented analytics (GA4, Clarity) load there like on any
  marketing page, and the form is masked from Clarity's recordings. Spam layers: a honeypot (a
  hit with a valid token is stored as `spam`, not dropped), a signed form token
  (`lib/contact-guard.ts`, ≥ 3 s old, valid 2 hours, **single-use** — the spent id is claimed in
  `ops_alert_log` as `contact-form:<id>` in the insert's transaction; `CONTACT_FORM_SECRET` optional),
  5/hour + 20/day per sender (`ip_hash` = HMAC of the IP — IPv6 by /48 — + UTC day, cleared after
  2 days; advisory-lock namespace 97) and 100/hour site-wide; bodies are read with `readBodyCapped`
  (`lib/read-body.ts`), never `request.text()`, on every public route; a dropped message still answers 200. `/admin/contact` shows the sender's
  name and email so we can reply. Contact messages and feedback are
  deleted after 730 days by the daily `messageRetention` cron job; `deleteAccount` unlinks contact
  messages and erases feedback.
- **Telegram ops alerts (`services/ops-alerts.ts`, `lib/telegram.ts`, builders in
  `lib/ops-alert-messages.ts`)** go to a private chat (`TELEGRAM_BOT_TOKEN`, and
  `TELEGRAM_ALERTS_CHAT_ID` = the owner's own Telegram user id, so the bot DMs them — or a private
  group's id; unset = off, and blank in `vitest.config.ts` so tests never send).
  **Content rule (the owner's decision, in the Privacy Policy):** ids, `maskEmail`, country (never
  city), device type, referrer host, first page, plan, amount and a link to `/admin/...` — never a
  name, full email, screenshot or typed text (a contact subject is the one exception). A new alert
  follows the same rule. The policy's "kept at most 12 months" is the chat's auto-delete timer,
  set by the owner — an operational duty, not code. Every notify* runs after the response and never throws. Signup fires on
  the welcome-email claim, payment/trial only for webhook events actually applied (after commit),
  feedback/contact/appeal alerts carry the waiting count and a signup alert today's signups
  (`services/attention-counts.ts`, the admin tabs' numbers), every `logger.error` alerts (warns only on an allowlist or `alert: true`), deduped per
  `error:<event>` (plus method + scrubbed route for `api.error`/`request.error`) for 15 minutes
  through `ops_alert_log`; past 10 contact messages an hour, one hourly summary replaces them.
- **Split groups live outside workspaces.** ("Split bills" in the UI — nav, titles, copy;
  routes, files, code, tables and the API keep `split`, like Ask.) `split_groups` and everything under them
  are user-scoped: no `workspace_id`, no plan (50 people per group, the creator included,
  on every plan — `SPLIT_GROUP_MAX_PEOPLE`), and nothing in them is a transaction.
  A person's email is optional: one added by name only is an `invited` row with no email,
  account or invite token (`isNameOnly`) — on expenses and balances like any invitee, but
  nothing that invites can find them; they still count toward the cap and the daily adds. Each
  group has one currency; amounts are minor units in it, divided by `src/lib/split-math.ts`
  on the server (equal: leftovers to the payer first, then join order; percent: to the
  largest remainders first). Who may do what is
  `src/lib/split-access.ts`; only a *joined* member sees a group — everyone else gets
  404 — and members' emails are shown only to the group's creator. Member rows are never
  deleted while the group exists (leave/remove/decline = `left`), balances are always
  computed, never stored. Adds take the group row `FOR UPDATE` before counting. The
  only bridge into a workspace is "add my share", which writes one ordinary expense through
  `createTransactionId` (so budget checks fire) and links it on `split_shares.transaction_id`;
  "Update my entry" / "Remove from my workspace" go through `updateTransaction` /
  `deleteTransaction` (the trash). A trashed linked entry still counts as added.
- **Budgets** — monthly spending limits for the whole workspace, one space (its live profiles as
  they are now — a moved profile takes its month along), one profile, or one expense category
  (across every profile); one per scope, each with a title and an optional note; a space budget is
  deleted with its space; capped per plan (`PLAN_LIMITS.budgets`). Rules
  are pure in `src/lib/budgets.ts`, CRUD in `src/services/budgets.ts`. **Every budget number comes
  from `getMonthExpenseMatrix` (`src/lib/budget-spend.ts`)** — its one `where` decides which
  transactions count (expenses only, the calendar month of `occurred_on`, every profile of the
  workspace, trashed rows and trashed profiles excluded); never sum spending for a budget anywhere
  else. A budget is shown only to admins and people who can read **every** live profile it covers;
  a budget on a trashed profile is hidden from everyone (and not counted toward the plan) until the
  profile is restored. Managing it needs edit access to every covered profile. **Every
  transaction write that can raise spending calls `scheduleBudgetCheck` after it writes**
  (`src/services/budget-alerts.ts`; in the service layer, so web and API are both covered; trash
  restore calls it too) — a new write path must as well.
  The check runs after the response through `afterResponse` (`src/lib/defer.ts`: Next's `after()`,
  `ctx.waitUntil` on Workers) and claims each alert once per budget × threshold × month in
  `budget_alerts` (never deleted; it fires again only for a higher amount; a claim that didn't fit
  the pool or whose check failed before committing is retried, a failed send isn't). Alert emails
  come from the workspace's own monthly pool (`budgetAlertEmailsLeft`, `email-quota.ts`), filled
  claim by claim, never the writer's. In-app alerts are computed live — there is no
  notifications table. Put any other post-response DB work through `afterResponse` too.
- **Invoices and quotes** (`src/services/invoices.ts`, reads in `src/lib/invoice-queries.ts`, rules in
  `src/lib/invoices.ts`). Every invoice row — `invoice_clients`, `invoice_sellers`, `invoices`,
  `invoice_items`, `invoice_shares` — carries `workspace_id` + `profile_id`, so **access is the
  profile's**: read through `accessibleProfileIds` (viewer reads; a trashed profile hides them), write
  only with editor on the profile; an id outside that scope is a 404. A draft has **no number**;
  finalising takes the next one from `invoice_counters` (per workspace × kind, `INV-0001` / `QUO-0001`)
  **in the same DB transaction** as the status change — never number a draft, never mint numbers
  elsewhere, or the series gets gaps/duplicates. Only drafts are deleted; **a finalised
  document is never deleted** — void it (it keeps its number). A finalised one that isn't paid or
  void can still be edited (`canEdit`): it keeps its number, `edited_at` records when, and
  `updateInvoice` clears and redraws its stored PDF (deleting the old copy after). Paid and void
  documents never change — a paid invoice's income is booked. The PDF is drawn **on the server**
  with the free generator's own engine and renderer (`src/lib/business-doc/*`, shared with
  `/tools/invoice-generator` — extend them, don't fork) and stored at finalise in R2 under
  `invoices/` or `quotations/` — the hidden "Invoices"/"Quotations" storage: counted in
  `getWorkspaceStorageUsage` and the usage breakdown, never in the Files browser, collected by
  `collectProfileObjectKeys`; seller logos are stored once per seller. A saved client's `notes` are private to
  the workspace — never copied onto a document, printed or shared; everything else on a client or a
  seller is printable and is copied into the invoice's own columns when it's picked. "Mark as paid" writes one income
  transaction through `createTransactionId` (`withinInsert` claims the invoice in the same DB
  transaction — exactly once) in the workspace's currency. Limits come from `INVOICE_LIMITS` for the
  workspace's invoice tier (`invoiceTierOf` in `entitlements.ts` — the add-on's hook): 20 a month
  (rows created this UTC month), 20 clients, 3 sellers (a profile may hold several), 5 templates, the
  footer — on Free, Plus and Pro alike — `plan_limit` with `upgradeTo: null`, gating adding only. No
  plan lifts them: the UI points to the **invoicing add-on** (`InvoiceLimitMeter` / `InvoiceAddonDialog`
  in `components/app/invoices/invoice-limits.tsx` — 200 a month, no client cap, 10 sellers), and past
  the add-on's 200 to a Business plan, coming soon. The add-on isn't sold yet (no billing SKU), so its
  dialog's buy button says "Coming soon". Share links follow the file share-link pattern
  (`mintShareToken`, `/share/invoice/<token>`).
- **MCP — AI apps connected by URL (`lib/mcp/*`, Settings → AI connections).** Claude, ChatGPT,
  Codex, Cursor… reach SpendChat over MCP Streamable HTTP, stateless JSON (no SSE), served by a
  hand-written JSON-RPC layer (`lib/mcp/protocol.ts`, no SDK — Workers-safe and unit-tested) at
  `/mcp/<secret>` (apps that only take a URL) or `/mcp` + `Authorization: Bearer <secret>`.
  A connection (`mcp_connections`) is a `scm_` secret found by SHA-256, kept sealed
  (`lib/secret-box.ts`, `MCP_SECRET`) so its **owner** can copy the URL again (the owner's
  decision, 2026-12-26); it reaches all the owner's workspaces or is pinned to one, and is
  `read` or `write`. It stops on revoke, a ban, or a password change (`secret_issued_at` before
  `users.sessions_valid_from`). **Every tool is one shared service call** (the REST API's twin),
  so access, plan limits, trash and budget alerts apply unchanged; ids reached by id only
  (profiles, spaces) are checked to be in the call's workspace. Workspace per call: the tool's
  `workspaceId`, else the MCP session's `use_workspace` pick (`mcp_sessions`, keyed by our
  `Mcp-Session-Id`), else the connection default, else the last-opened one. Split tools are
  `accountWide` — never on a pinned connection. **On every plan**; each call counts against the
  person's `read`/`create` rate limits and the daily `MCP_DAILY_CALLS` (500/2,000/5,000 by best
  plan, `mcp_daily_usage`, one atomic upsert); refused calls aren't logged. Every call that ran
  is in `mcp_activity` — tool, workspace, ids, ok/error code — **never amounts, notes or file
  contents**, shown only to its owner, swept after `MCP_ACTIVITY_RETENTION_DAYS` (365) by the
  daily message-retention cron. **Never add a sensitive tool** (the owner's rule: "almost all
  features, but no sensitive operations"): nothing that deletes for good (a Free plan's file
  delete included — `delete_files` checks `keepsFileTrash`) — except budgets, categories and
  tags, which have no trash and which the owner chose to allow (their tools say "permanent,
  confirm first") — deletes spaces/profiles, touches billing/plans/codes, members/roles/access
  (`move_profile_to_space` only between spaces with identical members, `spacesShareMembers`),
  share links, sends email (split people are added by name only), changes currency, manages
  connections, or runs our own AI.
  `tests/unit/mcp-tools.test.ts` pins the list, and `lib/mcp/capabilities.ts` (the public
  `/docs/mcp` guide) must name every tool. Uploads: inline text/base64 (≤ 1 MB), an https
  `sourceUrl` (`lib/mcp/remote-file.ts`), or a one-time 15-minute upload link
  (`/api/mcp/upload/<scu_…>`, `mcp_upload_tickets`) for agents with a shell.
- **AI features are 18+ (`lib/ai-age.ts`).** Google's Gemini terms (Vertex AI §20(d), the
  Gemini API's "Age Requirements") bar use by under-18s; SpendChat stays open from 13
  (`AGE_RULES`), so every charged AI call checks `users.age_group` in `chargeUnderLocks`
  (web and API) and `askQuestion` checks it too (sample answers aren't charged): null →
  403 `ai_age_required`, `minor` → `ai_age_restricted`. The app's `PlanProvider.reportFailure`
  opens the age dialog on either code; the answer is set by `answerAiAge` / `POST /api/v1/me/age`
  and in Settings → Account. A new AI feature must charge through `ai-quota.ts` or call
  `assertAiAge` itself. Self-declared — not a substitute for the app-wide age decision.
- **Student discount: once per person, ever (`services/students.ts`, `/student`).** Students 18+
  (`STUDENT_MIN_AGE`) apply on `/app/student` (signed in; `/student` links through sign-in) —
  `services/student-applications.ts`, `POST /api/student/apply`. We email a link to the address they
  give (`/student/confirm/<token>`; the page only reads, its button POSTs `/api/student/confirm`, so a
  mail scanner can't confirm). A college email the bundled open lists recognise (`lib/academic-domains`,
  generated by `pnpm students:domains` from JetBrains/swot + Hipo, MIT — high-school endings, swot's
  stoplist and abused domains excluded) is **approved on its own** at confirmation: the code is made
  at the provider (40%, a year of the chosen period, one use, `STUDENT_CODE_VALID_DAYS`), recorded and
  emailed; if that fails it waits for an admin. Anything else needs a student ID photo, checked on
  /admin/students. The photo is **encrypted** (`sealBytes`) under `student-ids/` in R2, has no URL
  (admins open it via `/admin/students/photo/<id>`), and is deleted on decision or by the daily sweep
  within `STUDENT_PHOTO_MAX_DAYS` (7) — the Privacy Policy promises exactly this. Whether an address
  already had the discount is checked only after it's confirmed (never answerable before). Every
  code — this form or the admin's Student preset (`createDiscount` with `student`) — is recorded in
  `student_verifications` (proof or account email, lowercased); rows outlive the account (`user_id` set
  null) and are swept after `STUDENT_RECORD_YEARS` (5) by the message-retention cron, which also sweeps
  applications (unconfirmed ones deleted after 48 h, ended ones after 90 days, dated `student-ids/<day>/`
  folders past 7 days as a backstop) and retries confirmed college emails whose code couldn't be made
  (`retryWaitingStudentCodes`). The owner wants this **generous and flexible** (2026-12-30): students can
  withdraw a waiting application and switch an unused code to another period; limits refuse only on the
  person's own sends (an inbox cap across accounts silently holds the email instead). The confirmation
  email goes to an unconfirmed address, so it never carries what the applicant typed.
- **Trash: every read excludes trashed rows.** `transactions`, `files`, `folders` and `profiles`
  carry `deleted_at` (`timestamptz(3)`): deleting a transaction, a profile, or (Plus/Pro) a file or
  folder moves it to the trash for `TRASH_DAYS` (30), and a daily cron purges it (`lib/trash-purge.ts`).
  "Live" has two halves: the **row** — `notTrashed(table)` from `lib/trash-scope.ts`, which
  `buildConditions` applies first for every transaction read — and its **profile** — the access
  layer (`accessibleProfileIds` / `getEffectiveProfileRole`) skips trashed profiles, which hides
  everything in them. A new read of one of these tables uses one of those, or carries a
  `// trash: <reason>` comment saying why it reads everything (the storage sum — trashed bytes count
  until purged, abuse rule C6 — destroy paths, sweeps); `tests/unit/trash-coverage.test.ts` fails
  otherwise, and `tests/integration/trash-reads.test.ts` runs every read in `queries.ts` against
  seeded trash. Attachments have no trash state of their own — always read it through the parent
  transaction. Keep the literal `deleted_at is null` in feed queries: the feed index is partial.
- **Rate limits are per person** (abuse rule C8; numbers in `RATE_LIMITS`, `src/lib/plans.ts`).
  Every authenticated request counts against one bucket — `create`, `read` or `ai` — over 1-,
  5- and 60-minute windows, judged by the plan of the workspace in context (with no workspace,
  the best plan among the person's workspaces). It's enforced at the two seams, so a new route
  needs nothing. **A new server action does need a bucket if it isn't a create:** a read-only
  action, or a write of the person's own UI prefs, passes `rateLimit: "read"` in its `runAction`
  meta; an AI call passes `"ai"`.
  - `runAction`: the bucket comes from `meta.rateLimit` (default `create`).
  - The REST API: the check runs in `getApiContext` / `requireApiUser`. `/api/v1/ai/*` → ai,
    `GET`/`HEAD` → read, else create.
  - A cookie-auth route handler outside both seams calls `rateLimitedResponse()`.
  - A heavy read can weigh more than one request: a CSV export counts as `EXPORT_WEIGHT` (20)
    reads, on the API (`rateOfApiRequest`) and the web route alike.
  - Over the limit: 429 `rate_limited`, with `Retry-After` on the API and
    `details.retryAfterSeconds` from an action.
  - The counts live in one SQLite-backed Durable Object per user (`src/lib/rate-limit/`). It's
    exported from the Worker entry **`worker.ts`** (`main` in wrangler.toml) and bound as
    `RATE_LIMITER` in each env, not at the top level, which `next dev` reads.
  - The limiter **fails open** when the binding is missing (`next dev`, tests), and when the
    object errors or is slow — **except for AI**, which then fails closed (429, retry in 5 s):
    nothing else bounds paid provider calls.
  - After a `wrangler.toml` change, run `pnpm cf-typegen`: `cloudflare-env.d.ts` is generated
    and gitignored, and typecheck needs the new binding types.
- **Every query is scoped to the authenticated user's access.** Reads live in `src/lib/queries.ts`,
  mutations in `src/actions/*` (server actions), both validated with Zod (`src/lib/validation.ts`).
- **Auth: Firebase Authentication** (Google + email/password). Sign-in happens in the browser
  via the Firebase Web SDK (`src/lib/firebase.ts`; config parsed from the single
  `NEXT_PUBLIC_FIREBASE_CONFIG` JSON env var in `firebase-config.ts`). The resulting **ID token**
  is bridged to an httpOnly `__session` cookie (plus `__refresh`) by `POST /api/auth/session`
  (`src/app/api/auth/session/route.ts`) so server components can read it. Tokens are verified
  **statelessly with `jose`** against Google's JWKS in `src/lib/firebase-verify.ts` — no
  `firebase-admin`, which is Node-only and unfit for Workers — pinning `alg=RS256`, issuer, and
  audience to the project. `src/lib/identity.ts` (`resolveUser`) is the **only** place a Firebase
  UID becomes an internal id: `users.firebase_uid` → our own `uuidv7` `users.id`, which is what
  every table stores. Helpers `getCurrentUser()` / `requireUser()` / `getAppContext()` live in
  `src/lib/auth.ts`; the mobile API takes the same ID token as `Authorization: Bearer` via
  `requireApiUser`. Route protection is enforced in the `(app)` layout via `requireUser()`
  (no `proxy.ts`/middleware — OpenNext on Workers can't run Next 16's Node-only middleware).
- DB client is lazy via `getDb()` so env is read inside the request context (Workers-safe).
  Driver is **node-postgres** (`drizzle-orm/node-postgres`). In the deployed Worker it connects
  through the Cloudflare **Hyperdrive** binding (`env.HYPERDRIVE`, defined in `wrangler.toml`),
  which pools warm connections to Neon; the in-Worker pool is created **per request** (keyed on the
  execution context) because Workers forbid reusing a socket across requests. Everywhere else (local
  `next dev`, tests, `drizzle-kit` migrations) it falls back to a direct Neon connection via
  `NEON_POSTGRES_DATABASE_URL`. Hyperdrive **query caching is disabled** (create the config with
  `--caching-disabled`) so a just-written balance is never served stale. `[placement] mode = "smart"`
  co-locates the Worker with Neon's region to cut round-trip latency.
- **AI models are configured, never hard-coded.** No model id appears anywhere in
  `src/`. Every model lives in **one** env var, `AI_MODEL_LIST` — a JSON object of
  named entries (`{model_id, api_key, provider?, base_url?}`, plus Google's
  `project_id?`, `location?`, `thinking_level?`) — and each AI feature
  names the entry it uses in its own `_CURRENT` var, resolved by
  `resolveModelFromEnv()` in `src/lib/ai-model-registry.ts`:
  `AI_PARSE_MODEL_CURRENT` for text→drafts, `AI_TRANSCRIBE_MODEL_CURRENT` for
  voice→text, `AI_CHAT_MODEL_CURRENT` for SpendChat AI (questions answered in Markdown
  from a data summary, `src/lib/ai-chat.ts`). Several may name the same entry, but
  they're **independent on purpose** and never fall back to one another: parsing runs
  on any chat model, transcription needs one that accepts audio (Anthropic has no
  speech model at all). Don't add a second list. Adding a feature means adding a
  `_CURRENT` var, an adapter in `ai-provider.ts` if the protocol is new, and the
  secret to the `wrangler.toml` list — unset simply disables that feature.
  **The Playxoft AI proxy** (`ai-proxy.playxoft.com`): once `AI_PROXY_KEY` is
  set, every `gemini`, `openai` and `anthropic` entry without a `base_url` is
  called through it. The proxy calls the provider from a region it serves and
  fails over to the next, so a Worker placed in Cloudflare's Hong Kong colo still
  works. It's bring-your-own-key — the entry's `api_key` stays in the provider's
  key header, `AI_PROXY_KEY` rides in `x-px-key` (added in `post`, and only for
  the proxy's own origin), and the proxy project needs `allowByok` plus every
  model in its allowlist. The proxy fronts the **Gemini API**, not Vertex, so a
  Gemini entry joins it by naming `"provider": "gemini"` with an AI Studio key; a
  bare `gemini*` id is Vertex either way. Keep it that way: the route and the
  kind of key live in the same entry, so adding or removing `AI_PROXY_KEY` never
  pairs a key with an API that refuses it. A `base_url` entry (a host the proxy
  doesn't serve, like Grok's) and a Vertex one (`provider: "vertex"`, a bare
  `gemini*` id, or `project_id`/`location`) stay direct and never see the proxy
  key. Don't add region pinning or location retries; the proxy owns those, and
  failures log its `x-px-request-id` (`pxRequestId`) — including a 200 whose
  reply is unusable. Vertex and the Gemini API share one adapter
  — `geminiUrl` is the only difference. Gemini 3+ never gets `thinkingBudget`
  (Google: intermittent 400s), and Vertex 429/503s are retried inside the
  feature's timeout.
- **Voice entry** (`m`, held) records in the browser, transcribes server-side, and
  drops the text into the AI note for the user to check — it never creates
  transactions directly, so the existing parse→review→confirm path is unchanged
  and a misheard merchant is caught by a human. Audio is transcribed and
  discarded; nothing is stored. **It's on every plan** (since 0.55.0 — there is no
  plan gate; don't add one back without the owner): a clip costs one AI action per
  started minute from the workspace's allowance, and a note with a dictated clip in
  it (`source: "voice"`) may run to `VOICE_NOTE_MAX_CHARS` whatever the plan's
  typed-note cap, so a two-minute transcript always fits. The languages the model is told to expect are a
  per-user setting (`user_settings.voice_languages`, Settings → Voice) and a
  *list*, because the transcription prompt can name several at once — that's what
  makes code-mixed speech work. Whisper-style hosts take a single language code,
  so the same list degrades to a vocabulary hint there; don't add a `language`
  parameter to that adapter, since pinning one language transliterates the rest.
  **The mic header is app-wide:** `Permissions-Policy: microphone=(self)` on `/app` and
  everything under it, `microphone=()` everywhere else (`next.config.ts`). A policy belongs to
  the *document*, so a client navigation keeps the first page's — which is why every way into
  the app from outside it is a full page load (`AppEntryLink` / `enterApp`, `lib/app-entry.ts`;
  never `<Link>` or `router.push` to `/app…` from marketing, auth or admin), and
  `MicPolicyReload` in the app layout reloads once if a closed policy still got in.
- **SpendChat AI** (`/app/ask`, `c`; "Ask" in code — routes, tables, actions and
  file names keep that name, only the text people see says SpendChat AI) answers
  questions about the workspace's money. The
  model never queries anything: `gatherChatData` (`src/services/ai-chat.ts`) builds
  a bounded summary through `src/lib/queries.ts` — so access scoping and the trash
  rule come for free — and it rides in the system prompt. One question = one AI
  action (`chargeAiChat`): refunded when the data read or the model call fails;
  a failed *save* after the model answered keeps the charge. Chats (`ai_chats` /
  `ai_chat_messages`) are **private to their author within a workspace** — admins
  can't open them; anything else is a 404. Asking needs edit access (it spends the
  workspace's shared AI actions). Removal from a workspace — `removeCollaborator`
  (Settings → Remove / Leave) and `removeMember`, both through `forgetAskChats` in
  `src/services/workspaces.ts` — deletes the person's chats there; **narrowing access does not** — a
  space, profile or role change keeps the chat history, answers included, built
  from what they could see at the time. Answers are untrusted Markdown: render
  them only through `AnswerMarkdown` (no HTML, no images, safe links that show
  their host). **No model, same page:** in local dev, tests and on beta
  (`sampleAnswersAllowed`: `NODE_ENV` isn't "production", or `APP_ENV` is exactly
  "beta") a question gets `buildSampleAnswer` — this month's numbers from the same
  data, stored with `units = 0`, never charged; anywhere else (an unset `APP_ENV`
  on a deployed Worker included) a plain "Couldn't answer right now" on that
  question. Never a "not set up" banner.
- **The website's smallest text is 14px (`text-sm`)** — the owner's rule, 2026-12-29: never
  `text-xs`, `text-[≤12px]` or a chart `fontSize` ≤ 12 on a public page
  (`tests/unit/website-font-size.test.ts` scans the website's folders). App components and `ui`
  primitives shown on the website are raised by one rule in `globals.css`, keyed on the
  `data-website` attribute every public layout puts on its root; the signed-in app keeps its sizes.
- Keep the design minimal and neutral (no gradients); income uses a single emerald accent.
  **One exception:** AI affordances (the composer's Manual/AI toggle, AI mode's
  primary actions and SpendChat AI's send button) use a blue→violet gradient, so "this calls a model" is visually
  distinct from ordinary entry. Don't extend it to anything else, and don't add a
  second gradient — if a new surface needs one, it reuses this one.

## Logging — the message is prose, the slug goes in `event`
Logs ship to BetterStack (`src/lib/logger.ts`), whose list view shows **only the
`message` field**. So `message` MUST be a sentence that reads on its own — the
whole point is to scan the list without clicking into every row. The stable
machine-readable name goes in `event`:

```ts
logger.info(`Action ${action} succeeded in ${durationMs}ms`, {
  event: "action.ok",        // filter/chart on this — event:"action.ok"
  action,
  durationMs,
});
```

**Never pass a slug as the message** (`logger.info("db.write", { op })`) — it
renders as a wall of identical `db.write` rows. Keeping the slug in `event` also
means filters and dashboards survive a reworded message.

- Write the message at the level's altitude: `warn`/`error` messages should say
  what went wrong (`` `Email to ${to} failed with status ${res.status}` ``),
  since those are what you scan for.
- Use `describeError(err)` from `@/lib/logger` to interpolate a thrown value —
  it stringifies non-Errors so a raw object can't spill internals into the text.
- **Keep user data out of the message.** It's interpolated free text: no notes,
  amounts, names, or raw emails (redact with `redactEmail()`). Ids and
  structured values belong in `meta`, which is normalized and scrubbed.

**Every log automatically carries the request identity** — `requestId`,
`platform`, `userId`, `workspaceId`, `profileId` — merged in from a per-request
`AsyncLocalStorage` context (`src/lib/log-context.ts`). You never pass these by
hand; they're always present (null outside a request or before auth resolves).
The context is established at the two entry seams — `handle()` for the REST API
and `runAction()` for server actions (`withRequestContext` in
`src/lib/request-context.ts`) — and enriched as identity is resolved
(`getApiContext` stamps user+workspace; the transaction service stamps the
resolved `profileId`; `runAction` seeds from the action's `meta`). If you add a
new request entry point outside those seams, wrap it in `withRequestContext(...)`
so its logs aren't identity-less — and because the same scope carries the
per-request read memo (`src/lib/request-cache.ts`), which is what stands in for
React's `cache()` everywhere outside an RSC render (React silently stops
memoizing there). `requestId` is Cloudflare's `cf-ray` in prod
(a generated uuid in dev); `platform` comes from the `X-Client-Platform` header
(`web` for server actions, `api` when a mobile request omits it) — documented in
the mobile API contract (`_developer/flutter/*`), so a change there follows the
API-docs lockstep rule below.

## SEO — every new public page must be indexable
**Every new page under `(marketing)` (or any other publicly reachable route) MUST
export metadata built with `createMetadata()` from `src/lib/seo.ts`:**

```ts
import { createMetadata } from "@/lib/seo";

export const metadata = createMetadata({
  title: "Features",          // no site name — the root template appends " — SpendChat"
  description: "50–160 chars; this is the Google snippet and the chat preview subtitle.",
  path: "/features",          // REQUIRED — sets the canonical URL
});
```

Never hand-write a bare `Metadata` object for a public page. **Metadata is
inherited in Next**, so a page that omits `alternates` silently inherits the root
layout's `canonical: "/"` and tells Google it's a duplicate of the homepage —
which deindexes it. Omitting `openGraph.url` likewise makes the page report the
homepage as its `og:url`. `createMetadata` takes `path` as a required argument so
neither can be forgotten. If a page needs extra `alternates` (e.g. an RSS feed),
**spread** the result and merge — don't replace `alternates` wholesale, or you
drop the canonical (see `(marketing)/blog/page.tsx`).

Also for each new public page:
- **Add it to `src/app/sitemap.ts`** — it isn't automatic. Give it a sensible
  `priority`/`changeFrequency`. Private/auth routes instead go in the `disallow`
  list in `src/app/robots.ts`.
- **One `<h1>` per page**, matching the page's search intent; use real heading
  levels rather than styled `<div>`s.
- Add **JSON-LD** via `<JsonLd data={...} />` (`src/components/json-ld.tsx`) when a
  schema.org type genuinely fits (`FAQPage`, `BlogPosting`, `WebApplication`, …).
  Don't mark up content that isn't visible on the page — Google treats that as spam.
- Use `noIndex: true` for pages that shouldn't rank (thank-you, gated pages).

**Social/chat previews (WhatsApp, Telegram, X, Slack)** come from the branded
`public/opengraph-image.png` (1200×630), declared once as `ogImage` in
`src/lib/seo.ts` and used by both `createMetadata` and the root layout. Pages get
it automatically: `createMetadata` sets it, and pages without their own
`openGraph` inherit the root layout's.

Three constraints to respect if you touch it:
- **Keep it a static PNG in `public/`.** Generating it with `next/og`/`ImageResponse`
  makes OpenNext bundle `@vercel/og` + `resvg.wasm` (~2.2 MB) into the Worker, and
  Next's `opengraph-image` file convention serves it from a route handler (a Worker
  invocation) instead of straight off Cloudflare's CDN.
- **Always restate `images` when you define `openGraph` on a page.** Next replaces
  `openGraph` per segment rather than deep-merging it, so a page that defines
  `openGraph` without `images` ships with **no preview image at all** — it fails
  silently, and only a crawler or `curl | grep og:image` will tell you.
- **Keep it under ~300 KB**, or WhatsApp falls back to a small thumbnail.

Regenerate from `scripts/og-image.html` (the command is in its header comment).

## Mobile API (`/api/v1`) — keep docs in lockstep
The Flutter app consumes the versioned REST API under `src/app/api/v1/*`. Its
contract is documented in three files that MUST stay in sync with the code:
- **`_developer/flutter/openapi.yaml`** — the **canonical** machine-readable spec
  (OpenAPI 3.1). `info.version` is the API version. (An older `_developer/api/`
  spec used to sit alongside it; it was deleted — this is now the only spec.)
- **`_developer/flutter/01-api-reference.md`** — the human-readable contract
  (endpoint tables, models); its "API spec version" line mirrors the spec version.
- **`_developer/flutter/_changelog.md`** — per-version history of API changes.

**Whenever you change anything under `src/app/api/v1/**` (or the request/response
shape it serializes) — even a one-line tweak — you MUST, in the same change:**
1. **bump the version** in `openapi.yaml` (`info.version`), the "API spec
   version" line in `01-api-reference.md`, *and* `API_VERSION` in
   `src/lib/version.ts` (what `GET /version` reports). Semver-ish: **major** =
   breaking (removed/renamed/retyped field, changed status) → Flutter must
   change; **minor** = backward-compatible addition (new endpoint/optional
   field); **patch** = docs/clarification only.
2. **add a `_changelog.md` entry** (newest first) with the version, date, what
   changed, and a **Flutter impact** line.
3. **update `openapi.yaml` + `01-api-reference.md`** to match the new behaviour.

No API change ships without these three docs updated. If you're unsure whether a
change is "API-visible", it is if a mobile client could observe it (path, method,
status, headers, or JSON shape).

## Versioning — every user-visible change ships a version
The deployment answers **`GET /version`** (alias of `GET /api/v1/version`) with
what it is: app release, API contract version, environment, Worker build, and
links to both changelogs. For that answer to be worth anything, the version has
to move when the app moves.

**So every user-visible change MUST, in the same change:**
1. **bump `version` in `package.json`** — **patch** for a fix or an internal
   tweak someone could notice, **minor** for a new capability, **major** for a
   break. (Pure refactors, comments, and test-only edits don't count.)
   **Dependency bumps don't count either** — a Dependabot PR that only moves
   `package.json` ranges and `pnpm-lock.yaml` ships no version, even when the
   upgrade changes rendered output (Next 16.3.4 re-enabling AVIF, lucide-react
   redrawing an icon). The line is who wrote the change: `CHANGELOG.md` is for
   decisions we made, and padding it with upstream patch notes is how it stops
   being read. A bump we take *deliberately* — adopting a new capability, or
   pulling a fix we were waiting on — is a change we made, and ships a version
   like anything else.
2. **add that version's section to `CHANGELOG.md`** — a `## [x.y.z] — YYYY-MM-DD`
   heading directly under `## [Unreleased]`, with Keep-a-Changelog subsections
   (`Added` / `Changed` / `Fixed` / `Security`). Write for someone deciding
   whether to care, not a commit log.
3. **leave `/version` alone** — it reads `package.json`, so it updates itself.
   Only touch `src/lib/version.ts` to change the *shape* of the payload, which
   is an API change (see the mobile-API rule above) and bumps `API_VERSION` too.

`package.json` and `CHANGELOG.md` are the app release; `API_VERSION` /
`openapi.yaml` are the REST contract — **two independent versions**, bumped on
their own rules. A change can move one, the other, or both.

`tests/unit/version.test.ts` is the enforcement: it fails if `APP_VERSION`
disagrees with the newest `CHANGELOG.md` heading, or if `API_VERSION`, the spec,
the API reference, and `_changelog.md` drift apart. When it fails, it's telling
you which file you forgot — don't relax the test.

Keep `GET /version` itself as it is: the **only** endpoint with no bearer token
(a client must be able to read the contract version before it has one), no
per-user data, no DB, and nothing in the payload that isn't already public.

## Git
- Write commit messages and PR bodies as a normal engineering project. Do **not** add AI
  attribution: no `Co-Authored-By: Claude …` trailer and no "Generated with Claude Code" line.
