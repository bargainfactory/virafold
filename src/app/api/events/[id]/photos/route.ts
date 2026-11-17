import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getRealSessionUser } from "@/lib/server/auth";
import {
  countPhotos,
  eventDirOf,
  getOwnedEvent,
  insertPhoto,
  isFaceSearchOn,
  photoFileOf,
  sanitizeFaces,
  type QFace,
} from "@/lib/server/event-db";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const MAX_FULL = 12 * 1024 * 1024;
const MAX_THUMB = 1024 * 1024;
const MAX_FACES_JSON = 64 * 1024;
const MAX_EDGE = 4096;
/** Every part's cap plus 64 KB for multipart framing and the name field. */
const MAX_BODY = MAX_FULL + MAX_THUMB + MAX_FACES_JSON + 64 * 1024;

/** The organiser's browser re-encodes every photo to JPEG (which also strips
 *  EXIF/GPS), so only JPEG is accepted — checked by magic bytes, not MIME. */
function isJpeg(b: Buffer): boolean {
  return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

/** Reads the real pixel size from the JPEG's SOF marker. */
function jpegSize(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** POST multipart {photo, thumb, faces?, name?} → one photo added to the event.
 *  25 photos while the gallery is a private preview, 1,000 once published. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const ev = getOwnedEvent(user.email, id);
  if (!ev) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (ev.expired) return NextResponse.json({ error: "This gallery has closed" }, { status: 410 });

  const gate = rateLimit(`event-photos:${user.email}`, 3000, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  if (countPhotos(id) >= ev.photoLimit) {
    return NextResponse.json({ error: "limit", limit: ev.photoLimit, paid: ev.paid }, { status: 402 });
  }

  const len = Number(req.headers.get("content-length") ?? "");
  if (!req.headers.get("content-length") || !Number.isFinite(len) || len <= 0 || len > MAX_BODY) {
    return NextResponse.json({ error: "That photo is too large" }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
  }
  const photo = form.get("photo");
  const thumb = form.get("thumb");
  if (!(photo instanceof File) || !(thumb instanceof File)) {
    return NextResponse.json({ error: "Attach the photo and its thumbnail" }, { status: 400 });
  }
  if (photo.size > MAX_FULL || thumb.size > MAX_THUMB) {
    return NextResponse.json({ error: "That photo is too large" }, { status: 400 });
  }
  const full = Buffer.from(await photo.arrayBuffer());
  const small = Buffer.from(await thumb.arrayBuffer());
  if (!isJpeg(full) || !isJpeg(small)) {
    return NextResponse.json({ error: "Photos must be JPEG" }, { status: 400 });
  }
  const size = jpegSize(full);
  if (!size || size.width < 1 || size.height < 1 || size.width > MAX_EDGE || size.height > MAX_EDGE) {
    return NextResponse.json({ error: "That image could not be read" }, { status: 400 });
  }

  let faces: QFace[] | null = null;
  const facesRaw = form.get("faces");
  if (ev.faceSearch && typeof facesRaw === "string" && facesRaw.length > 0) {
    if (facesRaw.length > MAX_FACES_JSON) return NextResponse.json({ error: "Invalid face data" }, { status: 400 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(facesRaw);
    } catch {
      return NextResponse.json({ error: "Invalid face data" }, { status: 400 });
    }
    faces = sanitizeFaces(parsed);
    if (!faces) return NextResponse.json({ error: "Invalid face data" }, { status: 400 });
  }
  const name = String(form.get("name") ?? "").replace(/[^\w.\- ()]/g, "").slice(0, 120) || null;

  // Re-check the quota right before the synchronous write + insert, so
  // parallel uploads can't slip past it while their bodies were streaming.
  if (countPhotos(id) >= ev.photoLimit) {
    return NextResponse.json({ error: "limit", limit: ev.photoLimit, paid: ev.paid }, { status: 402 });
  }
  // Face search may have been switched off while this body was streaming:
  // drop the faces (insertPhoto re-checks inside its statement as well).
  if (faces && !isFaceSearchOn(id)) faces = null;
  const photoId = `eph-${crypto.randomUUID()}`;
  let scanned = false;
  try {
    fs.mkdirSync(eventDirOf(id), { recursive: true });
    fs.writeFileSync(photoFileOf(id, photoId, "full"), full);
    fs.writeFileSync(photoFileOf(id, photoId, "thumb"), small);
    scanned = insertPhoto(id, { id: photoId, name, width: size.width, height: size.height, bytes: full.length, faces });
  } catch {
    for (const s of ["full", "thumb"] as const) {
      try { fs.rmSync(photoFileOf(id, photoId, s), { force: true }); } catch { /* ignore */ }
    }
    return NextResponse.json({ error: "Upload failed — try again" }, { status: 500 });
  }
  return NextResponse.json(
    { photo: { id: photoId, name, width: size.width, height: size.height, scanned, faceCount: scanned ? (faces?.length ?? 0) : 0 } },
    { status: 201 }
  );
}
