import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getRealSessionUser } from "@/lib/server/auth";
import { addRestoreCredits, consumeRestoreCredit, getRestoreCredits } from "@/lib/server/db";
import {
  countInFlightPhotoVideos,
  insertPhotoVideo,
  listPhotoVideos,
} from "@/lib/server/photo-video-db";
import {
  kickPhotoVideoWorker,
  normalizeStill,
  photoVideoDirOf,
  stillIsMonochrome,
} from "@/lib/server/photo-video";
import { presetByKey } from "@/lib/photo-video-presets";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const MAX_UPLOAD = 15 * 1024 * 1024;
/** One photo plus the small text fields. */
const MAX_BODY = MAX_UPLOAD + 64 * 1024;
const MAX_IN_FLIGHT = 3;

/** Magic-byte sniff: only real image containers ever reach ffmpeg. */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) return "tif";
  return null;
}

/** GET → the signed-in user's videos + credit balance. */
export async function GET() {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  kickPhotoVideoWorker(); // picks up anything left waiting after a restart
  return NextResponse.json({
    credits: getRestoreCredits(user.email),
    jobs: listPhotoVideos(user.email).map((j) => ({
      id: j.id,
      status: j.status,
      kind: j.kind,
      preset: j.preset,
      durationSec: j.durationSec,
      likeness: j.likeness,
      error: j.error,
      createdAt: j.createdAt,
      completedAt: j.completedAt,
    })),
  });
}

/** POST multipart {photo, kind, preset, duration, restoreFirst?, note?, consent}
 *  → queue one video. Costs one credit, returned if it can't be certified. */
export async function POST(req: NextRequest) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const gate = rateLimit(`photo-video:${user.email}`, 12, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "You've started a lot of videos this hour — please try again a little later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  // Refuse oversized (or unsized) bodies before buffering anything.
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_BODY) {
    return NextResponse.json({ error: "Photos up to 15 MB, please — try a smaller copy" }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
  }

  if (String(form.get("consent") ?? "") !== "1") {
    return NextResponse.json(
      { error: "Please confirm you have the right to use this photo first." },
      { status: 400 }
    );
  }
  const kind = String(form.get("kind") ?? "") === "new" ? ("new" as const) : ("old" as const);
  const preset = presetByKey(String(form.get("preset") ?? ""));
  if (!preset || preset.kind !== kind) {
    return NextResponse.json({ error: "Choose one of the motion styles" }, { status: 400 });
  }
  const durationSec = Number(form.get("duration")) === 10 ? 10 : 6;
  const restoreFirst = kind === "old" && String(form.get("restoreFirst") ?? "") === "1";
  const note =
    String(form.get("note") ?? "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[<>{}]/g, "")
      .trim()
      .slice(0, 200) || undefined;

  const photo = form.get("photo");
  if (!(photo instanceof File)) {
    return NextResponse.json({ error: "Attach the photo first" }, { status: 400 });
  }
  if (photo.size > MAX_UPLOAD) {
    return NextResponse.json({ error: "Photos up to 15 MB, please — try a smaller copy" }, { status: 400 });
  }
  const bytes = Buffer.from(await photo.arrayBuffer());
  const ext = sniffImage(bytes);
  if (!ext) {
    return NextResponse.json({ error: "Please use a JPG, PNG, WebP or TIFF image" }, { status: 400 });
  }

  if (countInFlightPhotoVideos(user.email) >= MAX_IN_FLIGHT) {
    return NextResponse.json(
      { error: `You already have ${MAX_IN_FLIGHT} videos in progress — add more once one finishes.` },
      { status: 429 }
    );
  }

  const id = `pv-${crypto.randomUUID()}`;
  const dir = photoVideoDirOf(id);
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `original.${ext}`), bytes);
    if (!(await normalizeStill(dir))) {
      cleanup();
      return NextResponse.json(
        { error: "We couldn't read that image, or it's very small. Try a JPG or PNG at least 200 px on each side." },
        { status: 400 }
      );
    }
    if (preset.monochromeOnly && !(await stillIsMonochrome(path.join(dir, "still.png")))) {
      cleanup();
      return NextResponse.json(
        { error: "Colour bloom is for black-and-white or sepia photos. This one already has colour — try Gentle life or Slow memory." },
        { status: 400 }
      );
    }
  } catch {
    cleanup();
    return NextResponse.json({ error: "Upload failed — please try again" }, { status: 500 });
  }

  // Charge only once the upload is known to be usable.
  if (!consumeRestoreCredit(user.email)) {
    cleanup();
    return NextResponse.json({ error: "no_credits" }, { status: 402 });
  }
  try {
    insertPhotoVideo(user.email, id, { kind, preset: preset.key, durationSec, restoreFirst, note });
  } catch {
    addRestoreCredits(user.email, 1);
    cleanup();
    return NextResponse.json({ error: "Upload failed — please try again" }, { status: 500 });
  }
  kickPhotoVideoWorker();
  return NextResponse.json({ id, credits: getRestoreCredits(user.email) }, { status: 201 });
}
