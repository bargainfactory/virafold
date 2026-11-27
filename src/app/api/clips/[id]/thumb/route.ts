import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getGenImage, getSavedPost, setClipRenderMeta } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** The clip's thumbnail (card poster; also what is sent to YouTube with it). */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip?.thumbPath) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const abs = path.join(process.cwd(), clip.thumbPath);
    const st = fs.statSync(abs);
    // The thumbnail can be replaced at any time: always revalidate (a 304 when
    // nothing changed) instead of showing a stale poster for an hour.
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers: Record<string, string> = {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, no-cache",
      ETag: etag,
    };
    if (req.nextUrl.searchParams.get("download") === "1") {
      const name = clip.title.replace(/[^a-zA-Z0-9 _-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "video";
      headers["Content-Disposition"] = `attachment; filename="${name} thumbnail.jpg"`;
    } else if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(new Uint8Array(fs.readFileSync(abs)), { headers });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

function ffmpeg(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("ffmpeg", args, { windowsHide: true, stdio: "ignore" });
    } catch {
      resolve(-1);
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", () => { clearTimeout(timer); resolve(-1); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code ?? -1); });
  });
}

/**
 * Use a generated candidate ({ imageId }, from POST /api/images) as this
 * video's thumbnail: it becomes the card poster and is what goes to YouTube
 * with the video from now on. If the video is already saved PRIVATELY on
 * YouTube, that copy's thumbnail is updated too; a video that is already
 * public is left alone (changing a live video is the owner's call, in
 * YouTube Studio).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let imageId = "";
  try {
    imageId = String(((await req.json()) as Record<string, unknown>)?.imageId ?? "");
  } catch {
    /* validated below */
  }
  const img = /^[0-9a-f]{12}$/.test(imageId) ? getGenImage(user.email, imageId) : null;
  const srcAbs = img ? path.join(process.cwd(), img.path) : "";
  if (!img || !fs.existsSync(srcAbs)) {
    return NextResponse.json({ error: "That thumbnail is no longer available — make a new one" }, { status: 404 });
  }

  const rendersDir = path.join(process.cwd(), "data", "renders");
  const thumbAbs = path.join(rendersDir, `${id}-thumb.jpg`);
  const tmpAbs = path.join(rendersDir, `${id}-thumb.new-${Date.now().toString(36)}.jpg`);
  // Always a 1280x720 JPEG, whatever the candidate was (key art already is;
  // an AI cover is a PNG).
  const code = await ffmpeg([
    "-y", "-i", srcAbs, "-frames:v", "1",
    "-vf", "scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720",
    "-q:v", "2", tmpAbs,
  ]);
  if (code !== 0 || !fs.existsSync(tmpAbs) || fs.statSync(tmpAbs).size < 1000) {
    fs.rmSync(tmpAbs, { force: true });
    return NextResponse.json({ error: "The thumbnail could not be prepared — try again" }, { status: 500 });
  }
  try {
    fs.renameSync(tmpAbs, thumbAbs);
  } catch {
    // Windows refuses to rename over a file that is open; copy instead.
    fs.copyFileSync(tmpAbs, thumbAbs);
    fs.rmSync(tmpAbs, { force: true });
  }
  setClipRenderMeta(user.email, id, { thumbPath: path.relative(process.cwd(), thumbAbs) });
  // A chosen thumbnail is installed for good: the opening repair tool
  // (scripts/server/preroll.mjs) never re-bakes over a film carrying this note.
  try {
    const planDir = path.join(rendersDir, `plan-${id}`);
    if (fs.existsSync(planDir)) {
      fs.writeFileSync(path.join(planDir, "thumb_installed.json"), JSON.stringify({ at: new Date().toISOString(), by: "library", imageId }), "utf8");
    }
  } catch {
    /* without the note preroll still compares file times */
  }

  // Keep the privately saved YouTube copy in step.
  let youtube: string | null = null;
  const saved = getSavedPost(user.email, id, "YouTube");
  if (saved?.externalId) {
    try {
      const { setYouTubeThumbnail } = await import("@/lib/server/connect");
      const r = await setYouTubeThumbnail(user.email, saved.externalId, fs.readFileSync(thumbAbs));
      youtube = r.ok ? "updated" : r.detail;
    } catch {
      youtube = "could not reach YouTube";
    }
  }
  return NextResponse.json({ ok: true, youtube });
}
