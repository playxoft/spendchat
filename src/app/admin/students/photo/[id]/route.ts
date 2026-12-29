import { getCurrentUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { getBestPlanForUser } from "@/lib/entitlements";
import { rateLimitedResponse } from "@/lib/rate-limit";
import { describeError, logger } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { readStudentPhoto } from "@/services/student-applications";

export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

/**
 * GET /admin/students/photo/<applicationId> — a student's ID photo, decrypted
 * on the server, for a signed-in site admin only (404 to anyone else, like
 * every admin route). The stored object is ciphertext with no URL of its own;
 * this is the only way to see it, and only while the application holds it
 * (it's deleted when the application is decided or expires). Never cached.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return withRequestContext("web", async () => {
    const user = await getCurrentUser();
    if (!user || !isAdminEmail(user.email)) return notFound();
    // A cookie-session route outside the two seams counts itself (AGENTS.md, C8).
    const limited = await rateLimitedResponse(user.id, "read", () => getBestPlanForUser(user.id));
    if (limited) return limited;
    const { id } = await params;
    try {
      const photo = await readStudentPhoto(user, id);
      if (!photo) return notFound();
      return new Response(photo.bytes, {
        headers: {
          "Content-Type": photo.type,
          "Cache-Control": "private, no-store",
          "Content-Disposition": "inline",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
        },
      });
    } catch (err) {
      logger.error(`Opening a student ID photo failed: ${describeError(err)}`, {
        event: "student.photo_read_failed",
        error: err instanceof Error ? err : String(err),
      });
      return new Response("Couldn't open the photo", { status: 502, headers: { "Cache-Control": "no-store" } });
    }
  });
}
