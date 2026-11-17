import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser } from "@/lib/server/auth";
import { getRestoreCredits } from "@/lib/server/db";
import {
  MAX_ALBUMS_PER_USER,
  countArchives,
  createArchive,
  listArchives,
} from "@/lib/server/archive-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** GET → the signed-in user's albums (with photo counts) + credit balance. */
export async function GET() {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({
    credits: getRestoreCredits(user.email),
    albums: listArchives(user.email).map((a) => ({
      id: a.id,
      title: a.title,
      decade: a.decade,
      colorize: a.colorize,
      shared: Boolean(a.shareToken),
      total: a.total,
      certified: a.certified,
      inFlight: a.inFlight,
      coverId: a.coverId,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    })),
  });
}

/** POST {title, decade?, colorize?} → a new, empty album. */
export async function POST(req: NextRequest) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const gate = rateLimit(`archive-create:${user.email}`, 30, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  if (countArchives(user.email) >= MAX_ALBUMS_PER_USER) {
    return NextResponse.json(
      { error: `You have ${MAX_ALBUMS_PER_USER} albums already — delete an empty one to start another` },
      { status: 400 }
    );
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const title = String(body?.title ?? "").trim();
  if (!title) return NextResponse.json({ error: "Give the album a name" }, { status: 400 });
  const album = createArchive(user.email, {
    title,
    decade: body?.decade ? String(body.decade) : null,
    colorize: body?.colorize === true,
  });
  return NextResponse.json({ id: album.id }, { status: 201 });
}
