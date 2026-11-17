import { NextRequest, NextResponse } from "next/server";
import { listPhotos } from "@/lib/server/event-db";
import { normCode, resolveGuestAccess } from "@/lib/server/event-guest";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };

/**
 * GET → the gallery's face signatures (int8-quantized, {s, q} per face) for
 * matching on the guest's phone. Served only when:
 *  - face search is on for the event,
 *  - the event is live, or the signed-in organiser is previewing it,
 *  - the guest holds access (the PIN cookie when the event has a PIN),
 *  - and the request carries `x-face-notice: accepted`, which the guest page
 *    sends only after the guest has read the notice and chosen to search.
 * The main index (GET /api/e/<code>) never includes them.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const code = normCode((await params).code);
  const gate = rateLimit(`event-faces:${clientIp(req)}:${code}`, 30, 10 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds), ...NO_STORE } }
    );
  }
  if (req.headers.get("x-face-notice") !== "accepted") {
    return NextResponse.json({ error: "notice_required" }, { status: 403, headers: NO_STORE });
  }
  const access = await resolveGuestAccess(code);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers: NO_STORE });
  if (!access.event.faceSearch) {
    return NextResponse.json({ error: "face_search_off" }, { status: 404, headers: NO_STORE });
  }
  const photos = listPhotos(access.event.id, { visibleOnly: true, withFaces: true })
    .filter((p) => p.faces && p.faces.length > 0)
    .map((p) => ({ id: p.id, f: p.faces! }));
  return NextResponse.json({ photos }, { headers: NO_STORE });
}
