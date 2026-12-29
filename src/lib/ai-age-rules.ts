/**
 * The AI age rule's plain values, shared by the server check (`ai-age.ts`),
 * the app's age dialog and the policy pages, so they can't disagree.
 */

/** The age the AI features need — Google's Gemini terms bar under-18s. */
export const AI_MIN_AGE = 18;

/** What a person said: 18 or older, or not. Null where it's stored = not asked yet. */
export type AgeGroup = "adult" | "minor";

/** The two error codes an AI call answers with when the age rule stops it. */
export const AI_AGE_CODES = ["ai_age_required", "ai_age_restricted"] as const;

export function isAiAgeCode(code: string | undefined): code is (typeof AI_AGE_CODES)[number] {
  return code === "ai_age_required" || code === "ai_age_restricted";
}
