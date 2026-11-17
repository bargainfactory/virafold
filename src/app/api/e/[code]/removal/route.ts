import { NextRequest, NextResponse } from "next/server";
import { insertNotification } from "@/lib/server/db";
import { requestRemoval } from "@/lib/server/event-db";
import { normCode, resolveGuestAccess } from "@/lib/server/event-guest";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** POST {photoIds: string[], note?} → "Remove photos of me". Up to 30 photos
 *  per request (100 per event per hour) are hidden at once; any beyond that
 *  are flagged for the organiser's review and stay visible until then. The
 *  organiser is notified either way. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const code = normCode((await params).code);
  const gate = rateLimit(`event-removal:${clientIp(req)}:${code}`, 10, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "Too many requests — please try again later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const access = await resolveGuestAccess(code);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const body = (await req.json().catch(() => null)) as { photoIds?: unknown; note?: unknown } | null;
  const ids = Array.isArray(body?.photoIds)
    ? [...new Set(body.photoIds.filter((x): x is string => typeof x === "string" && /^eph-[0-9a-f-]{36}$/.test(x)))]
    : [];
  if (ids.length === 0 || ids.length > 200) {
    return NextResponse.json({ error: "Choose between 1 and 200 photos" }, { status: 400 });
  }
  const note = String(body?.note ?? "").trim().slice(0, 300) || null;
  const { hiddenIds, flaggedIds } = requestRemoval(access.event.id, ids, note);
  const total = hiddenIds.length + flaggedIds.length;
  if (total > 0 && !access.owner) {
    try {
      insertNotification(access.event.ownerEmail, {
        id: `n-${crypto.randomUUID()}`,
        title: "Photo removal request",
        message:
          `A guest asked for ${total} photo${total === 1 ? "" : "s"} in "${access.event.title}" to be taken down. ` +
          (flaggedIds.length > 0
            ? `${hiddenIds.length} ${hiddenIds.length === 1 ? "is" : "are"} hidden; ${flaggedIds.length} still visible until you review them. `
            : `${hiddenIds.length === 1 ? "It is" : "They are"} hidden until you review the request. `) +
          "Open Event Gallery to delete them or put them back.",
        time: "Just now",
        read: false,
        type: "warning",
      });
    } catch {
      /* the request itself is saved; the notification is best effort */
    }
  }
  return NextResponse.json({ ok: true, hidden: hiddenIds.length, hiddenIds, flagged: flaggedIds.length });
}
