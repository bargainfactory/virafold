import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { getSessionUser } from "@/lib/server/auth";
import {
  createScheduledPost,
  getClip,
  getSavedPost,
  setScheduledExternalId,
  setScheduledStatus,
} from "@/lib/server/db";
import { deliverVideo, setYouTubeVideoPrivacy } from "@/lib/server/connect";

export const dynamic = "force-dynamic";

/**
 * Cloud-save to YouTube, independent of publishing.
 *
 * POST                — upload the finished clip to the connected YouTube
 *                       channel as PRIVATE: it sits safely in YouTube Studio,
 *                       visible only to the owner, unpublished. Idempotent:
 *                       an existing save is returned, never re-uploaded.
 * POST {action:"publish"} — flip the saved video public right now (one
 *                       metadata call — no re-upload) and record it as a
 *                       published post so metrics pick it up.
 * GET                 — the clip's current save, if any.
 *
 * The scheduler knows about saves too: a scheduled YouTube post whose clip
 * has one publishes by flipping that save public at the due minute.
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
  if (clip.status !== "ready" || !clip.outputPath) {
    return NextResponse.json({ error: "Only finished renders can be saved" }, { status: 400 });
  }
  const action = (await req.json().catch(() => ({})))?.action as string | undefined;
  const saved = getSavedPost(user.email, id, "YouTube");

  if (action === "publish") {
    if (!saved?.externalId) {
      return NextResponse.json({ error: "No YouTube save to publish — save it first" }, { status: 400 });
    }
    const flip = await setYouTubeVideoPrivacy(user.email, saved.externalId, "public");
    if (!flip.ok) return NextResponse.json({ error: flip.detail }, { status: 502 });
    // The save row becomes the published record (metrics key on external_id).
    setScheduledStatus(user.email, saved.id, "published");
    return NextResponse.json({ post: { ...saved, status: "published" }, detail: flip.detail });
  }

  if (saved?.externalId) {
    return NextResponse.json({ post: saved, detail: "already saved" });
  }

  // Fresh private upload. Same Shorts demotion as the scheduler: #Shorts only
  // under YouTube's 3-minute line.
  const abs = path.join(process.cwd(), clip.outputPath);
  let isShort = clip.kind !== "ambient";
  if (isShort) {
    const { probeDuration } = await import("@/lib/server/render");
    const dur = await probeDuration(abs).catch(() => null);
    if (dur && dur > 178) isShort = false;
  }
  const result = await deliverVideo(
    user.email,
    "YouTube",
    abs,
    clip.title,
    clip.reason,
    isShort,
    "private"
  );
  if (!result) {
    return NextResponse.json({ error: "Connect a YouTube account in Settings first" }, { status: 400 });
  }
  if (!result.ok || !result.externalId) {
    return NextResponse.json({ error: result.detail }, { status: 502 });
  }
  // Attach the thumbnail and caption track at save time, so a later publish
  // flip ships a fully-dressed video with zero extra work.
  if (clip.thumbPath) {
    try {
      const { setYouTubeThumbnail } = await import("@/lib/server/connect");
      const img = fs.readFileSync(path.join(process.cwd(), clip.thumbPath));
      await setYouTubeThumbnail(user.email, result.externalId, img);
    } catch {
      /* best-effort — unverified channels can't set thumbnails */
    }
  }
  try {
    const srtPath = path.join(
      process.cwd(),
      "data",
      "renders",
      `plan-${id}`,
      "captions.srt"
    );
    if (fs.existsSync(srtPath)) {
      const { uploadYouTubeCaption } = await import("@/lib/server/connect");
      await uploadYouTubeCaption(user.email, result.externalId, fs.readFileSync(srtPath));
    }
  } catch {
    /* best-effort */
  }

  const post = createScheduledPost(user.email, {
    id: `sch-${crypto.randomUUID()}`,
    assetId: `clip:${id}`,
    assetName: clip.title,
    platform: "YouTube",
    scheduledAt: new Date().toISOString(),
    status: "saved",
    clipId: id,
  });
  setScheduledExternalId(user.email, post.id, result.externalId);
  return NextResponse.json({
    post: { ...post, externalId: result.externalId },
    detail: result.detail,
  });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!getClip(user.email, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ post: getSavedPost(user.email, id, "YouTube") });
}
