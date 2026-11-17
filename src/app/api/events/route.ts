import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser } from "@/lib/server/auth";
import { createEvent, eventForOwner, listEvents } from "@/lib/server/event-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** GET → the signed-in organiser's events. */
export async function GET() {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ events: listEvents(user.email).map((e) => eventForOwner(e, e)) });
}

/** POST {title, date?, pin?, faceSearch, consent} → a new private draft event. */
export async function POST(req: NextRequest) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const gate = rateLimit(`events-create:${user.email}`, 20, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const title = String(body?.title ?? "").trim().slice(0, 120);
  if (!title) return NextResponse.json({ error: "Give your event a name" }, { status: 400 });
  const dateRaw = String(body?.date ?? "").trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
  const pinRaw = String(body?.pin ?? "").trim();
  if (pinRaw && !/^\d{4}$/.test(pinRaw)) {
    return NextResponse.json({ error: "The guest PIN must be exactly 4 digits" }, { status: 400 });
  }
  const faceSearch = body?.faceSearch !== false;
  if (faceSearch && body?.consent !== true) {
    return NextResponse.json(
      { error: "Please confirm guests were told their photos can be found by face" },
      { status: 400 }
    );
  }
  const ev = createEvent(user.email, { title, date, pin: pinRaw || null, faceSearch });
  return NextResponse.json({ event: eventForOwner(ev, { photoCount: 0, openRemovals: 0 }) }, { status: 201 });
}
