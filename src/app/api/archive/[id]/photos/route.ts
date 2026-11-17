import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getRealSessionUser } from "@/lib/server/auth";
import {
  addRestoreCredits,
  consumeRestoreCredit,
  getRestoreCredits,
  insertRestoration,
} from "@/lib/server/db";
import { kickRestoreWorker, normalizeOriginal, restoreDirOf } from "@/lib/server/restore";
import {
  MAX_ALBUM_PHOTOS,
  addArchiveItem,
  countArchiveItems,
  getArchive,
  removeArchiveItem,
} from "@/lib/server/archive-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const MAX_UPLOAD = 15 * 1024 * 1024;
/** One photo plus the small text fields. */
const MAX_BODY = MAX_UPLOAD + 64 * 1024;

/** Magic-byte sniff (same rule as /api/restore): the content decides, never
 *  the declared MIME type, so only real image containers reach ffmpeg. */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) return "tif";
  return null;
}

/**
 * POST multipart {photo, colorize?, fileName?, when?} → queue one faithful
 * restoration and add it to the end of this album. One restore credit, with
 * exactly the refund rules of /api/restore (the worker refunds rejections
 * and failures). 402 {error:"no_credits"} when the balance is empty.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Albums upload in bulk (up to 200 at a time), so the cap is wider than the
  // single-photo route's — credits are the real meter.
  const gate = rateLimit(`archive-photo:${user.email}`, 300, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  const { id: archiveId } = await params;
  const album = getArchive(user.email, archiveId);
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (countArchiveItems(archiveId) >= MAX_ALBUM_PHOTOS) {
    return NextResponse.json({ error: "album_full" }, { status: 400 });
  }

  // Refuse oversized (or unsized) bodies before buffering anything.
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_BODY) {
    return NextResponse.json({ error: "Photos up to 15MB — try a smaller scan" }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
  }
  const photo = form.get("photo");
  if (!(photo instanceof File)) {
    return NextResponse.json({ error: "Attach the photo to restore" }, { status: 400 });
  }
  if (photo.size > MAX_UPLOAD) {
    return NextResponse.json({ error: "Photos up to 15MB — try a smaller scan" }, { status: 400 });
  }
  const bytes = Buffer.from(await photo.arrayBuffer());
  const ext = sniffImage(bytes);
  if (!ext) {
    return NextResponse.json({ error: "Use a JPG, PNG, WebP or TIFF scan" }, { status: 400 });
  }
  const colorizeField = String(form.get("colorize") ?? "");
  const colorize = colorizeField ? colorizeField === "1" : album.colorize;
  const fileName = String(form.get("fileName") ?? (photo.name || "")).slice(0, 200);
  const when = String(form.get("when") ?? "").trim().slice(0, 80);
  // Context for the restorer only — never instructions to change anyone.
  const context = [album.decade ? `family photo from the ${album.decade}` : "", when ? `taken ${when}` : ""]
    .filter(Boolean)
    .join(", ");
  const note = context.slice(0, 300) || undefined;

  if (!consumeRestoreCredit(user.email)) {
    return NextResponse.json({ error: "no_credits" }, { status: 402 });
  }

  const id = `rst-${crypto.randomUUID()}`;
  const dir = restoreDirOf(id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // The archival original: stored byte-for-byte as uploaded, never touched.
    fs.writeFileSync(path.join(dir, `original.${ext}`), bytes);
    if (!(await normalizeOriginal(dir))) {
      fs.rmSync(dir, { recursive: true, force: true });
      addRestoreCredits(user.email, 1);
      return NextResponse.json({ error: "That image could not be read — try a JPG or PNG export" }, { status: 400 });
    }
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    addRestoreCredits(user.email, 1);
    return NextResponse.json({ error: "Upload failed — try again" }, { status: 500 });
  }

  // Link first, then queue: a full album must never leave a charged orphan.
  if (!addArchiveItem(archiveId, id, { fileName, when })) {
    fs.rmSync(dir, { recursive: true, force: true });
    addRestoreCredits(user.email, 1);
    return NextResponse.json({ error: "album_full" }, { status: 400 });
  }
  try {
    insertRestoration(user.email, id, { colorize, note, kind: "restore" });
  } catch {
    // Never leave a charged, linked photo with no restoration behind it.
    removeArchiveItem(archiveId, id);
    fs.rmSync(dir, { recursive: true, force: true });
    addRestoreCredits(user.email, 1);
    return NextResponse.json({ error: "Upload failed — try again" }, { status: 500 });
  }
  kickRestoreWorker();
  return NextResponse.json({ id, credits: getRestoreCredits(user.email) }, { status: 201 });
}
