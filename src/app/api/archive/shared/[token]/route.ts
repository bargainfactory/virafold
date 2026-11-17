import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getRestorationById } from "@/lib/server/db";
import { restoreDirOf } from "@/lib/server/restore";
import { archiveHasItem, archiveThumb, getArchiveByToken, listArchiveItems } from "@/lib/server/archive-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const CT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", tif: "image/tiff",
};

const PRIVATE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

/**
 * The read-only family link.
 *   GET                                → album JSON (certified photos only)
 *   GET ?img=<restorationId>&v=restored|original[&thumb=1] → that photo's
 *       bytes (or a cached ≤ 480 px JPEG with thumb=1), only if it belongs
 *       to THIS album and passed the likeness check.
 * Revoking the link (share off) clears the token, so both stop at once.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  const gate = rateLimit(`archive-shared:${ip}`, 1500, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds), ...PRIVATE_HEADERS } }
    );
  }

  const { token } = await params;
  const album = getArchiveByToken(token);
  if (!album) return NextResponse.json({ error: "This link is no longer active" }, { status: 404, headers: PRIVATE_HEADERS });

  const img = req.nextUrl.searchParams.get("img");
  if (img) {
    const v = req.nextUrl.searchParams.get("v") === "original" ? "original" : "restored";
    if (!/^rst-[0-9a-f-]{36}$/.test(img) || !archiveHasItem(album.id, img)) {
      return NextResponse.json({ error: "No such image" }, { status: 404, headers: PRIVATE_HEADERS });
    }
    const job = getRestorationById(img);
    // Same owner, a plain restoration, and certified — nothing else is ever shared.
    if (!job || job.userEmail !== album.userEmail || job.kind !== "restore" || job.status !== "ready") {
      return NextResponse.json({ error: "No such image" }, { status: 404, headers: PRIVATE_HEADERS });
    }
    const dir = restoreDirOf(img);
    if (req.nextUrl.searchParams.get("thumb") === "1") {
      // Cached ≤ 480 px JPEG for the grid — the full files are for the lightbox and ZIP.
      const thumb = await archiveThumb(dir, v);
      if (!thumb) return NextResponse.json({ error: "No such image" }, { status: 404, headers: PRIVATE_HEADERS });
      return new NextResponse(new Uint8Array(fs.readFileSync(thumb)), {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=300", ...PRIVATE_HEADERS },
      });
    }
    let file: string | undefined;
    if (v === "restored") {
      file = fs.existsSync(path.join(dir, "restored.png")) ? "restored.png" : undefined;
    } else {
      file = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.startsWith("original.")) : undefined;
    }
    if (!file) return NextResponse.json({ error: "No such image" }, { status: 404, headers: PRIVATE_HEADERS });
    const ext = file.split(".").pop() ?? "png";
    return new NextResponse(new Uint8Array(fs.readFileSync(path.join(dir, file))), {
      headers: {
        "Content-Type": CT[ext] ?? "application/octet-stream",
        "Cache-Control": "private, max-age=300",
        "Content-Disposition": `inline; filename="${v}-${img.slice(4, 16)}.${ext}"`,
        ...PRIVATE_HEADERS,
      },
    });
  }

  const items = listArchiveItems(album.id)
    .filter((i) => i.status === "ready")
    .map((i) => ({
      id: i.restorationId,
      position: i.position,
      who: i.who,
      when: i.when,
      where: i.where,
      story: i.story,
      likeness: i.likeness,
    }));
  return NextResponse.json(
    { title: album.title, decade: album.decade, items },
    { headers: { "Cache-Control": "private, no-store", ...PRIVATE_HEADERS } }
  );
}
