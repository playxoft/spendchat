import type { NextRequest } from "next/server";
import { requireApiUser } from "@/lib/api-auth";
import { apiOk, handle, readJson } from "@/lib/api-response";
import { setAgeGroup } from "@/lib/ai-age";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/me/age — the person's answer to "Are you 18 or older?"
 * (`{ "adult": true | false }`). The AI endpoints need `adult`: until it's
 * answered they return 403 `ai_age_required`, and 403 `ai_age_restricted` for
 * `false` (Google's Gemini terms bar under-18s — `lib/ai-age.ts`). Ignores
 * `X-Workspace-Id`. Since 7.0.0.
 */
export async function POST(request: NextRequest) {
  return handle(async () => {
    const user = await requireApiUser(request);
    const ageGroup = await setAgeGroup(user.id, await readJson(request));
    return apiOk({ ageGroup });
  });
}
