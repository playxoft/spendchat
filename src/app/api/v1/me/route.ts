import type { NextRequest } from "next/server";
import { getApiContext } from "@/lib/api-auth";
import { apiOk, handle } from "@/lib/api-response";
import { serializeSettings, serializeWorkspace } from "@/lib/api-serializers";
import { getAgeGroup } from "@/lib/ai-age";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/me — the authenticated user, their settings, and the current
 * workspace (with its currency + number format).
 */
export async function GET(request: NextRequest) {
  return handle(async () => {
    const { user, settings, workspace } = await getApiContext(request);
    // 7.0.0: whether they said they're 18+ (null = not asked) — the AI endpoints need "adult".
    const ageGroup = await getAgeGroup(user.id);
    return apiOk({
      user: { id: user.id, email: user.email, name: user.name, ageGroup },
      settings: serializeSettings(settings),
      workspace: serializeWorkspace(workspace),
    });
  });
}
