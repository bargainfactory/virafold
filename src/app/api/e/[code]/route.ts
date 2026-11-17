import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  checkEventPin,
  getEventByCode,
  GUEST_COOKIE_TTL_S,
  guestCookieName,
  listPhotos,
  signGuestToken,
} from "@/lib/server/event-db";
import { normCode, pinGate, recordPinFailure, resolveGuestAccess } from "@/lib/server/event-guest";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * GET → the guest index: event title/date and the visible photos. It never
 * carries face descriptors: those come from GET /api/e/<code>/faces, and only
 * after the guest chooses to search. No selfie is ever sent here.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const code = normCode((await params).code);
  const gate = rateLimit(`event-index:${clientIp(req)}:${code}`, 120, 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const access = await resolveGuestAccess(code);
  if (!access.ok) {
    const ev = access.event;
    return NextResponse.json(
      {
        error: access.error,
        event: ev && access.status !== 404 ? { title: ev.title, date: ev.date } : undefined,
      },
      { status: access.status, headers: NO_STORE }
    );
  }
  const { event, owner } = access;
  const photos = listPhotos(event.id, { visibleOnly: true }).map((p) => ({ id: p.id, w: p.width, h: p.height }));
  return NextResponse.json(
    {
      event: {
        title: event.title,
        date: event.date,
        faceSearch: event.faceSearch,
        preview: !event.live,
        owner,
        expiresAt: event.expiresAt,
      },
      photos,
    },
    { headers: NO_STORE }
  );
}

/** POST {pin} → a 12-hour signed guest cookie scoped to this event.
 *  Only wrong PINs count against the limits (see pinGate). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const code = normCode((await params).code);
  const ip = clientIp(req);
  const gate = pinGate(ip, code);
  if (!gate.ok) {
    return NextResponse.json(
      { error: gate.error },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const ev = getEventByCode(code);
  if (!ev || (!ev.live && !ev.expired)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (ev.expired) return NextResponse.json({ error: "closed" }, { status: 410 });
  const body = (await req.json().catch(() => null)) as { pin?: unknown } | null;
  const pin = String(body?.pin ?? "").trim();
  if (!/^\d{4}$/.test(pin) || !checkEventPin(ev, pin)) {
    recordPinFailure(ip, ev.code);
    return NextResponse.json({ error: "That PIN doesn't match. Check with the organiser." }, { status: 403 });
  }
  const store = await cookies();
  store.set(guestCookieName(ev.code), signGuestToken(ev.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: `/api/e/${ev.code}`,
    maxAge: GUEST_COOKIE_TTL_S,
  });
  return NextResponse.json({ ok: true });
}
