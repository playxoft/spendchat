import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError } from "@/lib/errors";
import { parseOrThrow } from "@/lib/api-response";
import { AI_MIN_AGE, type AgeGroup } from "@/lib/ai-age-rules";

/**
 * AI features are for adults only. Google's terms for Gemini — Vertex AI
 * (Google Cloud Service Specific Terms §20(d) "Age Restrictions") and the
 * Gemini API ("Age Requirements") — bar using it in a service likely to be
 * accessed by people under 18. SpendChat itself is open from 13 with a
 * parent's OK, so the AI features (AI entry, voice, SpendChat AI) check the
 * person's own answer to "Are you 18 or older?" before anything is charged or
 * sent to a model. Enforced in `chargeUnderLocks` (every charged AI call, web
 * and API) and in `askQuestion` (whose sample answers aren't charged).
 *
 * Self-declared: asked the first time someone uses AI (the app's age dialog,
 * or `POST /api/v1/me/age`), changeable in Settings → Account.
 */

export async function getAgeGroup(userId: string): Promise<AgeGroup | null> {
  const [row] = await getDb().select({ ageGroup: users.ageGroup }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.ageGroup ?? null;
}

/** 403 `ai_age_required` (not answered yet) or `ai_age_restricted` (under 18); passes for adults. */
export async function assertAiAge(userId: string): Promise<void> {
  const group = await getAgeGroup(userId);
  if (group === "adult") return;
  if (group === "minor") {
    throw new ApiError(403, "ai_age_restricted", `AI features are for people ${AI_MIN_AGE} and older.`);
  }
  throw new ApiError(
    403,
    "ai_age_required",
    `AI features are for people ${AI_MIN_AGE} and older. Confirm your age to use them.`,
  );
}

export const ageAnswerSchema = z.object({ adult: z.boolean() });

/** Record the person's answer to "Are you 18 or older?". */
export async function setAgeGroup(userId: string, input: unknown): Promise<AgeGroup> {
  const { adult } = parseOrThrow(ageAnswerSchema, input);
  const ageGroup: AgeGroup = adult ? "adult" : "minor";
  await getDb().update(users).set({ ageGroup, ageGroupAt: new Date(), updatedAt: new Date() }).where(eq(users.id, userId));
  return ageGroup;
}
