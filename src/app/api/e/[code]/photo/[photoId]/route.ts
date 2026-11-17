import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getPhoto, photoFileOf } from "@/lib/server/event-db";
import { normCode, resolveGuestAccess } from "@/lib/server/event-guest";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const WINDOW_MS = 10 * 60 * 1000;
const THUMB_LIMIT = 10_000;
const FULL_LIMIT = 1_500;

/** GET ?size=thumb|full[&dl=1] → one photo. Guests see visible photos only;
 *  the organiser can also see hidden ones (to review removal requests).
 *  Limits are per device + event: thumbnails are cheap and a 1,000-photo
 *  gallery scrolls through many, full-size views and downloads less so. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ code: string; photoId: string }> }
) {
  const p = await params;
  const code = normCode(p.code);
  const photoId = p.photoId;
  const size = req.nextUrl.searchParams.get("size") === "full" ? "full" : "thumb";
  const ip = clientIp(req);
  const gate =
    size === "thumb"
      ? rateLimit(`event-photo-thumb:${ip}:${code}`, THUMB_LIMIT, WINDOW_MS)
      : rateLimit(`event-photo-full:${ip}:${code}`, FULL_LIMIT, WINDOW_MS);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const access = await resolveGuestAccess(code);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const photo = getPhoto(access.event.id, photoId);
  if (!photo || (photo.hidden && !access.owner)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  let file: string;
  try {
    file = photoFileOf(access.event.id, photo.id, size);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!fs.existsSync(file)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const dl = req.nextUrl.searchParams.get("dl") === "1";
  const base = (photo.name ?? photo.id).replace(/\.[a-z0-9]+$/i, "").replace(/[^\w.\- ]/g, "_").slice(0, 80) || "photo";
  return new NextResponse(new Uint8Array(await fs.promises.readFile(file)), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=3600",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Disposition": `${dl ? "attachment" : "inline"}; filename="${base}.jpg"`,
    },
  });
}
