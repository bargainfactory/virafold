import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getRealSessionUser } from "@/lib/server/auth";
import { addRestoreCredits, getRestorationById, getRestoreCredits } from "@/lib/server/db";
import { restoreDirOf } from "@/lib/server/restore";
import {
  MAX_ALBUM_PHOTOS,
  archiveHasItem,
  archiveThumb,
  deleteArchive,
  deleteRestorationsFor,
  getArchive,
  listArchiveItems,
  reorderItems,
  setArchiveShare,
  updateArchive,
  updateCaptions,
  type CaptionPatch,
} from "@/lib/server/archive-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET → the album, every photo with its restoration status, and credits.
 * GET ?img=<restorationId>&v=restored|original&thumb=1 → a cached ≤ 480 px
 *     JPEG of that photo, for tiles, covers and the grid (owner only, and
 *     only for photos in THIS album; "restored" only once it is certified).
 *     Full-size files are still served by /api/restore/<id>.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const album = getArchive(user.email, id);
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const img = req.nextUrl.searchParams.get("img");
  if (img) {
    const v = req.nextUrl.searchParams.get("v") === "original" ? "original" : "restored";
    if (req.nextUrl.searchParams.get("thumb") !== "1") {
      return NextResponse.json({ error: "Use /api/restore/<id> for full-size files" }, { status: 400 });
    }
    if (!/^rst-[0-9a-f-]{36}$/.test(img) || !archiveHasItem(album.id, img)) {
      return NextResponse.json({ error: "No such image" }, { status: 404 });
    }
    const job = getRestorationById(img);
    if (!job || job.userEmail !== album.userEmail || (v === "restored" && job.status !== "ready")) {
      return NextResponse.json({ error: "No such image" }, { status: 404 });
    }
    const thumb = await archiveThumb(restoreDirOf(img), v);
    if (!thumb) return NextResponse.json({ error: "No such image" }, { status: 404 });
    return new NextResponse(new Uint8Array(fs.readFileSync(thumb)), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=300",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  return NextResponse.json({
    credits: getRestoreCredits(user.email),
    maxPhotos: MAX_ALBUM_PHOTOS,
    album: {
      id: album.id,
      title: album.title,
      decade: album.decade,
      colorize: album.colorize,
      shareToken: album.shareToken,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
    },
    items: listArchiveItems(album.id).map((i) => ({
      id: i.restorationId,
      position: i.position,
      fileName: i.fileName,
      who: i.who,
      when: i.when,
      where: i.where,
      story: i.story,
      status: i.status,
      colorize: i.colorize,
      likeness: i.likeness,
      error: i.error,
    })),
  });
}

/**
 * PATCH any of:
 *   {title?, decade?, colorize?}           album settings
 *   {captions: [{id, who?, when?, where?, story?}]}
 *   {order: [restorationId, ...]}
 *   {share: true|false}                    private family link on / revoked
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const gate = rateLimit(`archive-edit:${user.email}`, 600, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const { id } = await params;
  const album = getArchive(user.email, id);
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  updateArchive(user.email, id, {
    title: typeof body.title === "string" ? body.title : undefined,
    decade: typeof body.decade === "string" || body.decade === null ? (body.decade as string | null) : undefined,
    colorize: typeof body.colorize === "boolean" ? body.colorize : undefined,
  });

  if (Array.isArray(body.captions)) {
    const patches: CaptionPatch[] = [];
    for (const c of body.captions.slice(0, MAX_ALBUM_PHOTOS)) {
      if (!c || typeof c !== "object") continue;
      const o = c as Record<string, unknown>;
      if (typeof o.id !== "string") continue;
      const str = (v: unknown) => (typeof v === "string" ? v : undefined);
      patches.push({ id: o.id, who: str(o.who), when: str(o.when), where: str(o.where), story: str(o.story) });
    }
    updateCaptions(id, patches);
  }

  if (Array.isArray(body.order)) {
    reorderItems(id, body.order.filter((x): x is string => typeof x === "string").slice(0, MAX_ALBUM_PHOTOS));
  }

  let shareToken = getArchive(user.email, id)?.shareToken ?? null;
  if (typeof body.share === "boolean") shareToken = setArchiveShare(user.email, id, body.share);

  return NextResponse.json({ ok: true, shareToken });
}

/**
 * DELETE            → removes the album, its captions and order. The photos
 *                     stay in the owner's account.
 * DELETE ?photos=1  → also deletes the photos themselves: each restoration's
 *                     row and its folder (restored file, original scan,
 *                     record). Photos still waiting in the queue get their
 *                     credit back; one being restored at this very moment is
 *                     left in the account (reported as `kept`).
 */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const album = getArchive(user.email, id);
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let removed = 0;
  let kept = 0;
  if (req.nextUrl.searchParams.get("photos") === "1") {
    const ids = listArchiveItems(album.id).map((i) => i.restorationId);
    const res = deleteRestorationsFor(user.email, ids);
    for (const rid of res.deleted) {
      try {
        fs.rmSync(restoreDirOf(rid), { recursive: true, force: true });
      } catch { /* row is gone; a stray folder is swept by maintenance */ }
    }
    if (res.refundable) addRestoreCredits(user.email, res.refundable);
    removed = res.deleted.length;
    kept = res.busy;
  }

  if (!deleteArchive(user.email, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, photosDeleted: removed, kept, credits: getRestoreCredits(user.email) });
}
