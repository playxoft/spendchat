import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings, workspaces } from "@/db/schema";
import {
  hasVerifiedEmail,
  refreshFirebaseIdToken,
  verifyFirebaseIdToken,
  type FirebaseTokenClaims,
} from "@/lib/firebase-verify";
import { resolveUser } from "@/lib/identity";
import { ApiError, isAccountSuspended } from "@/lib/errors";
import { FIREBASE_USER_DISABLED_CODE, SUSPENDED_PATH } from "@/lib/auth-errors";
import { logger } from "@/lib/logger";
import { REFRESH_COOKIE, SESSION_COOKIE } from "@/lib/session-cookie";
import { detectSettingsDefaults } from "./geo.server";
import { findUserById } from "./directory";
import { sendWelcomeEmailOnce } from "./welcome-email";
import { bindSplitInvitesOnSignup } from "./split-signup";
import {
  acceptPendingInvites,
  createWorkspaceWithDefaults,
  listUserWorkspaces,
  type WorkspaceSummary,
} from "./workspaces";
import {
  NEW_API_USER_UI_PREFS,
  NEW_USER_INPUT_MODE,
  NEW_USER_UI_PREFS,
  WORKSPACE_NAME_MAX,
} from "./validation";

export type SessionUser = {
  id: string;
  email: string | null;
  name: string | null;
};

/**
 * What the browser's session cookies amount to: a signed-in user, an account a
 * site admin has suspended (`users.banned_at` — `resolveUser` refuses it — or
 * a Firebase login the ban disabled), or no session at all. `getCurrentUser`
 * folds the middle case into null; `requireUser` tells it apart, so a
 * suspended person lands on `/suspended` instead of a sign-in form that can't
 * let them in.
 */
export type SessionState =
  | { status: "active"; user: SessionUser }
  | {
      status: "suspended";
      /**
       * Whose session it was (a verified token's uid and verified email), so
       * `/suspended` can show them their own ground — null when the server
       * couldn't tell. Nothing to authorise with.
       */
      account: { firebaseUid: string; email: string | null } | null;
    }
  | { status: "none" };

const NO_SESSION: SessionState = { status: "none" };

/** The session cookie lives 30 days; an expired token in it is read (for `/suspended` only) up to that age. */
const EXPIRED_SESSION_GRACE_SECONDS = 31 * 86_400;

/**
 * The session state, deduped per request with React `cache()` so the (app)
 * layout and the page it renders resolve the session once, not twice.
 *
 * Reads the httpOnly `__session` cookie (a Firebase ID token, written by
 * `POST /api/auth/session`) and verifies it statelessly with `jose` against
 * Google's public keys (no network to a session server, no `firebase-admin`).
 * `resolveUser` maps the Firebase UID → our internal `uuidv7` id.
 *
 * The ID token lives only ~1h, so when it's expired we re-mint one from the
 * long-lived `__refresh` cookie (Google's Secure Token API) — that's what keeps
 * the session alive for the cookie's full month instead of bouncing the user to
 * sign-in an hour after they close the app. We can't persist the fresh cookie
 * here (Next forbids cookie writes during render); the browser's `AuthBridge`
 * re-sets it on load. Cookie writes only happen in `/api/auth/session`.
 *
 * A suspended account stops here: it never falls through to the refresh
 * token, which would only resolve the same banned account again (and spend a
 * call to Google doing it). And when the refresh is refused because the ban
 * disabled the Firebase login (`USER_DISABLED`), that's suspended too, not
 * signed out — whose session it was is then read from the expired token
 * still in the cookie.
 */
export const getSessionState = cache(async (): Promise<SessionState> => {
  const store = await cookies();

  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    let claims: FirebaseTokenClaims | null = null;
    try {
      claims = await verifyFirebaseIdToken(token);
      // Same verified-email gate as the session route / API — a cookie minted
      // before verification (or with the claim missing) must not grant access.
      if (!hasVerifiedEmail(claims)) return NO_SESSION;
      return { status: "active", user: await resolveUser(claims) };
    } catch (err) {
      if (isAccountSuspended(err)) return suspended(claims);
      // Expired/invalid ID token — fall through to the refresh token below.
    }
  }

  const refresh = store.get(REFRESH_COOKIE)?.value;
  if (refresh) {
    let claims: FirebaseTokenClaims | null = null;
    try {
      const fresh = await refreshFirebaseIdToken(refresh);
      claims = await verifyFirebaseIdToken(fresh.idToken);
      if (!hasVerifiedEmail(claims)) return NO_SESSION;
      return { status: "active", user: await resolveUser(claims) };
    } catch (err) {
      if (isAccountSuspended(err)) return suspended(claims);
      if (err instanceof ApiError && err.code === FIREBASE_USER_DISABLED_CODE) {
        return suspended(token ? await expiredSessionClaims(token) : null);
      }
      return NO_SESSION;
    }
  }

  return NO_SESSION;
});

/** Expected, not an error: the person was banned and is still holding a cookie. */
function suspended(claims: FirebaseTokenClaims | null): SessionState {
  logger.info("A suspended account's web session was refused", { event: "auth.suspended" });
  const account =
    claims && hasVerifiedEmail(claims)
      ? { firebaseUid: claims.sub, email: typeof claims.email === "string" ? claims.email : null }
      : null;
  return { status: "suspended", account };
}

/** The claims of the session cookie's expired (but Google-signed) token, or null. */
async function expiredSessionClaims(token: string): Promise<FirebaseTokenClaims | null> {
  try {
    return await verifyFirebaseIdToken(token, { expiredGraceSeconds: EXPIRED_SESSION_GRACE_SECONDS });
  } catch {
    return null;
  }
}

/**
 * Current user or null — null for a suspended account too. Deduped per request
 * (see `getSessionState`).
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const state = await getSessionState();
  return state.status === "active" ? state.user : null;
});

/**
 * Current user, redirecting when absent: to `/suspended` for a suspended
 * account, otherwise to sign-in. Use in protected routes (and server actions,
 * where the redirect becomes a client navigation).
 */
export async function requireUser(): Promise<SessionUser> {
  const state = await getSessionState();
  if (state.status === "suspended") redirect(SUSPENDED_PATH);
  if (state.status !== "active") redirect("/sign-in");
  return state.user;
}

/** "<name>'s Workspace", from the best identity evidence available. Kept within
 *  `WORKSPACE_NAME_MAX` by trimming the name part (never the suffix), so the
 *  generated default satisfies the same limit the rename form enforces. */
export function defaultWorkspaceName(name?: string | null, email?: string | null): string {
  const display = name?.trim() || email?.split("@")[0]?.trim();
  if (!display) return "My Workspace";
  const suffix = "'s Workspace";
  const room = WORKSPACE_NAME_MAX - suffix.length;
  const trimmed = display.length > room ? display.slice(0, room).trimEnd() : display;
  // A name so short there's no room for a readable prefix falls back cleanly.
  return trimmed ? `${trimmed}${suffix}` : "My Workspace";
}

/**
 * Create default settings + categories + workspace for a user. Idempotent.
 * The settings row is seeded with the geo-detected currency/locale for the
 * current request (`onConflictDoNothing` means detection only ever applies to
 * a first sign-in — an existing user's currency is never silently changed).
 *
 * Every user owns a personal organisation and a default workspace in it
 * ("<name>'s Workspace", named from the `users` row) with an admin membership,
 * a "Main" space and a "Personal" profile.
 * On that first bootstrap, pending email invites are converted into
 * memberships/profile grants — invites only ever exist for emails that had no
 * account when they were invited (known accounts are added directly). On the
 * web the welcome email isn't sent here: it follows the currency step.
 *
 * `fromApi`: the REST API's own seams (`getApiContext`, `getApiUser`,
 * `GET /workspaces`). The mobile app has no currency step, so an account made
 * there isn't owed one, and its welcome email goes out now, in the currency
 * guessed from where it signed up (changeable later in Settings).
 */
export async function ensureBootstrap(userId: string, options: { fromApi?: boolean } = {}) {
  const db = getDb();
  // Theme defaults at the DB level; currency/locale live on the workspace
  // (seeded below with geo-detected defaults). The composer starts as one
  // field, compact — set here rather than as column defaults, so an account
  // created before this keeps the layout it has (`onConflictDoNothing`).
  await db
    .insert(userSettings)
    .values({
      userId,
      inputMode: NEW_USER_INPUT_MODE,
      uiPrefs: sql`${JSON.stringify(options.fromApi ? NEW_API_USER_UI_PREFS : NEW_USER_UI_PREFS)}::jsonb`,
    })
    .onConflictDoNothing();

  const ownWorkspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.ownerId, userId),
    columns: { id: true },
  });
  if (!ownWorkspace) {
    const [identity, defaults] = await Promise.all([
      findUserById(userId),
      detectSettingsDefaults(),
    ]);
    // The default workspace carries the new user's geo-detected currency/locale
    // and is seeded with the default category list (both inside
    // `createWorkspaceWithDefaults`).
    await createWorkspaceWithDefaults(userId, defaultWorkspaceName(identity?.name, identity?.email), {
      currency: defaults.currency,
      locale: defaults.locale,
      // Names the personal organisation this first workspace creates.
      ownerDisplayName: identity?.name?.trim() || identity?.email?.split("@")[0] || null,
      // Parallel first requests all reach this branch; only one may create.
      ifNoneOwned: true,
    });
    if (identity?.email) {
      await acceptPendingInvites(userId, identity.email);
      // Split invitations waiting for this email become in-app invitations,
      // and the sign-up is tagged as invited (growth report).
      await bindSplitInvitesOnSignup(userId, identity.email);
    }
    // On the web the welcome email waits for the person to confirm their
    // currency (`confirmOnboardingCurrency`), so its examples are in the
    // currency they'll actually use. The mobile app has no such step.
    if (options.fromApi) {
      await sendWelcomeEmailOnce(userId, { currency: defaults.currency, locale: defaults.locale });
    }
  }
}

/**
 * A user's settings (currency, locale, theme, input mode…), deduped per request
 * so the layout and page don't each hit the DB. Bootstraps lazily on a cache
 * miss: a brand-new user's first read creates their settings, categories, and
 * default profile, then re-reads; every subsequent read is a single SELECT.
 */
export const getUserSettings = cache(async (userId: string) => {
  const db = getDb();
  let settings = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
  });
  if (!settings) {
    await ensureBootstrap(userId);
    settings = await db.query.userSettings.findFirst({
      where: eq(userSettings.userId, userId),
    });
  }
  return settings!;
});

/** All workspaces the user can open, deduped per request. */
export const getUserWorkspaces = cache(async (userId: string) => {
  await getUserSettings(userId); // lazily bootstraps a brand-new user first
  return listUserWorkspaces(userId);
});

/**
 * The user's current workspace: `last_workspace_id` when still accessible,
 * else their first workspace (bootstrap guarantees at least one — their own).
 *
 * A brand-new account's first requests can race: `ensureBootstrap` writes the
 * settings row *before* it creates the workspace, so a parallel request (a
 * prefetch beside the navigation) finds settings, skips bootstrap and sees no
 * workspace yet. With none listed, bootstrap runs here too — it waits on the
 * per-user creation lock and creates nothing once one exists — and the list is
 * read again, instead of the page reading `.id` off `undefined`.
 */
export const getCurrentWorkspace = cache(async (userId: string): Promise<WorkspaceSummary> => {
  const [settings, list] = await Promise.all([
    getUserSettings(userId),
    getUserWorkspaces(userId),
  ]);
  const current = list.find((w) => w.id === settings.lastWorkspaceId) ?? list[0];
  if (current) return current;
  await ensureBootstrap(userId);
  const fresh = await listUserWorkspaces(userId);
  const workspace = fresh.find((w) => w.id === settings.lastWorkspaceId) ?? fresh[0];
  if (!workspace) throw new Error(`Account ${userId} has no workspace after bootstrap`);
  return workspace;
});

/**
 * Resolve the authenticated user + their settings + current workspace.
 * `getUserSettings` bootstraps a first-time user lazily, so there is no
 * per-request bootstrap cost: the common case (an existing user) is a settings
 * SELECT plus the workspace lookups, all deduped per request via `cache()`.
 */
export async function getAppContext() {
  const user = await requireUser();
  const settings = await getUserSettings(user.id);
  const workspace = await getCurrentWorkspace(user.id);
  return { user, settings, workspace };
}
