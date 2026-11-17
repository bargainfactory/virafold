import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser } from "@/lib/server/auth";
import { getArchive, removeArchiveItem } from "@/lib/server/archive-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; rid: string }> };

/**
 * DELETE → takes one photo out of this album (owner only). It only unlinks
 * it: the restoration, its files and its record stay in the owner's Restore
 * history.
 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const gate = rateLimit(`archive-edit:${user.email}`, 600, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const { id, rid } = await params;
  const album = getArchive(user.email, id);
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!/^rst-[0-9a-f-]{36}$/.test(rid) || !removeArchiveItem(album.id, rid)) {
    return NextResponse.json({ error: "That photo isn't in this album" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
