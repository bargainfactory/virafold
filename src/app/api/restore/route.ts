import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import {
  addRestoreCredits,
  consumeRestoreCredit,
  getRestoreCredits,
  insertRestoration,
  listRestorations,
} from "@/lib/server/db";
import { kickRestoreWorker, normalizeOriginal, restoreDirOf } from "@/lib/server/restore";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const MAX_UPLOAD = 15 * 1024 * 1024;

/** The content decides, not the client's declared MIME type: magic-byte sniff
 *  so only real image containers ever reach ffmpeg's demuxer auto-detection
 *  (an .m3u8 playlist renamed image/png is the classic local-file-read trick). */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) return "tif";
  return null;
}

/** GET → the signed-in user's restorations + credit balance. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({
    credits: getRestoreCredits(user.email),
    restorations: listRestorations(user.email).map((r) => ({
      id: r.id,
      status: r.status,
      kind: r.kind,
      colorize: r.colorize,
      likeness: r.likeness,
      error: r.error,
      createdAt: r.createdAt,
      completedAt: r.completedAt,
    })),
  });
}

/** POST multipart {photo, colorize?, note?} → queue one faithful restoration.
 *  Costs one restore credit, refunded automatically if the fidelity gate
 *  rejects the result. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const gate = rateLimit(`restore:${user.email}`, 20, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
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
  const colorize = String(form.get("colorize") ?? "") === "1";
  const kind = String(form.get("kind") ?? "") === "headshot" ? ("headshot" as const) : ("restore" as const);
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || undefined;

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
    addRestoreCredits(user.email, 1);
    return NextResponse.json({ error: "Upload failed — try again" }, { status: 500 });
  }

  insertRestoration(user.email, id, { colorize, note, kind });
  kickRestoreWorker();
  return NextResponse.json({ id, credits: getRestoreCredits(user.email) }, { status: 201 });
}
