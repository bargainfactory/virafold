import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { getSessionUser } from "@/lib/server/auth";
import {
  cancelPendingClipPosts,
  consumeSavedPost,
  createScheduledPost,
  getClip,
  getSavedPost,
  hasPublishingPost,
  setScheduledExternalId,
  setScheduledStatus,
} from "@/lib/server/db";
import { beginUpload, deliverVideo, endUpload, setYouTubeVideoPrivacy } from "@/lib/server/connect";
import { filmIsBeingEdited } from "@/lib/server/film-edit";

export const dynamic = "force-dynamic";

/**
 * Cloud-save to YouTube, independent of publishing.
 *
 * POST                — upload the finished clip to the connected YouTube
 *                       channel as PRIVATE: it sits safely in YouTube Studio,
 *                       visible only to the owner, unpublished. Idempotent:
 *                       an existing save is returned, never re-uploaded, and
 *                       a second request while the upload is still running is
 *                       refused instead of starting a second upload.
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
  // DRAFT-CUT: a draft cut is never saved to or published on YouTube.
  if (clip.draft === 1) return NextResponse.json({ error: "This is a draft cut — it is for review only and can't be published. Render the full film first.", code: "draft" }, { status: 409 });
  const action = (await req.json().catch(() => ({})))?.action as string | undefined;
  const saved = getSavedPost(user.email, id, "YouTube");

  // Publishing a saved copy switches a video that is ALREADY on YouTube: it
  // needs no file here, so it works even after the film's own file has passed
  // its storage limit (it used to be refused as "not a finished render").
  if (action === "publish") {
    if (!saved?.externalId) {
      return NextResponse.json({ error: "No YouTube save to publish — save it first" }, { status: 400 });
    }
    // The scheduler may be publishing this very film this minute.
    if (!beginUpload(user.email, id)) {
      return NextResponse.json(
        { error: "This video is being published right now — give it a minute, then reload the page.", code: "uploading" },
        { status: 409 }
      );
    }
    let flip: Awaited<ReturnType<typeof setYouTubeVideoPrivacy>>;
    try {
      flip = await setYouTubeVideoPrivacy(user.email, saved.externalId, "public");
    } finally {
      endUpload(user.email, id);
    }
    if (!flip.ok) {
      if (flip.code === "not_found") {
        // Deleted in YouTube Studio: the save no longer points at anything.
        // Retire it so the card offers "Save to YouTube" again instead of a
        // Publish button that can never work.
        consumeSavedPost(user.email, id, "YouTube");
        return NextResponse.json(
          {
            error:
              "That video is no longer on YouTube — it was probably deleted in YouTube Studio. The saved copy has been cleared here; save it to YouTube again to publish it.",
            code: "save_gone",
          },
          { status: 410 }
        );
      }
      return NextResponse.json({ error: flip.detail, code: flip.code ?? "failed" }, { status: 502 });
    }
    // The save row becomes the published record (metrics key on external_id).
    setScheduledStatus(user.email, saved.id, "published");
    // It is live now: a post still waiting to publish the same video to
    // YouTube would upload it a second time.
    const canceled = cancelPendingClipPosts(user.email, id, "YouTube");
    return NextResponse.json({
      post: { ...saved, status: "published" },
      detail: flip.detail,
      canceledScheduled: canceled,
    });
  }

  if (saved?.externalId) {
    return NextResponse.json({ post: saved, detail: "already saved" });
  }
  if (clip.status !== "ready" || !clip.outputPath) {
    return NextResponse.json({ error: "Only finished renders can be saved" }, { status: 400 });
  }

  if (filmIsBeingEdited(id)) {
    return NextResponse.json(
      { error: "This film is being changed right now — save it to YouTube once that has finished." },
      { status: 409 }
    );
  }
  // One upload per film at a time. A second click, a second tab or a reload
  // during the (minutes-long) upload used to send the film to YouTube twice.
  // The same goes for a scheduled post of this film that is going out right
  // now (it holds no upload claim while it sets the thumbnail and captions).
  if (hasPublishingPost(user.email, id) || !beginUpload(user.email, id)) {
    return NextResponse.json(
      {
        error:
          "This video is already uploading to YouTube — give it a few minutes, then reload the page. It will show as Saved.",
        code: "uploading",
      },
      { status: 409 }
    );
  }
  try {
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
      return NextResponse.json(
        {
          error: "Your YouTube account is not connected — connect it under Settings → Connected accounts.",
          code: "not_connected",
        },
        { status: 400 }
      );
    }
    if (!result.ok || !result.externalId) {
      return NextResponse.json({ error: result.detail, code: "failed" }, { status: 502 });
    }
    // Record the save FIRST: the video is on YouTube from here on, and nothing
    // below may leave the card offering to upload it again.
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

    // Attach the thumbnail and caption track at save time, so a later publish
    // flip ships a fully-dressed video with zero extra work. Both are extras:
    // their outcome is reported, never allowed to fail the save.
    const extras: string[] = [];
    if (clip.thumbPath) {
      try {
        const { setYouTubeThumbnail } = await import("@/lib/server/connect");
        const img = fs.readFileSync(path.join(process.cwd(), clip.thumbPath));
        const r = await setYouTubeThumbnail(user.email, result.externalId, img);
        if (!r.ok) extras.push(`Thumbnail not set: ${r.detail}.`);
      } catch {
        extras.push("Thumbnail not set.");
      }
    }
    try {
      const srtPath = path.join(process.cwd(), "data", "renders", `plan-${id}`, "captions.srt");
      if (fs.existsSync(srtPath)) {
        const { uploadYouTubeCaption } = await import("@/lib/server/connect");
        const r = await uploadYouTubeCaption(
          user.email,
          result.externalId,
          fs.readFileSync(srtPath),
          clip.lang || "en"
        );
        if (!r.ok) extras.push(`Captions not attached: ${r.detail}.`);
      }
    } catch {
      extras.push("Captions not attached.");
    }

    return NextResponse.json({
      post: { ...post, externalId: result.externalId },
      detail: result.detail,
      notes: extras,
    });
  } finally {
    endUpload(user.email, id);
  }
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
