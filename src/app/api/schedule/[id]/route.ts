import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import {
  getAsset,
  getScheduledPost,
  setScheduledExternalId,
  setScheduledStatus,
  listScheduledPosts,
  updateScheduledPost,
} from "@/lib/server/db";
import { isConfigured } from "@/lib/server/integrations";
import { deliverPost } from "@/lib/server/connect";

export const dynamic = "force-dynamic";

const PLATFORMS = new Set(["TikTok", "YouTube", "LinkedIn", "X"]);

/** Reschedule a pending post: change its platform and/or publish time. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;

  const updates: { platform?: string; scheduledAt?: string } = {};
  if (b.platform !== undefined) {
    const platform = String(b.platform);
    if (!PLATFORMS.has(platform))
      return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
    updates.platform = platform;
  }
  if (b.scheduledAt !== undefined) {
    const scheduledAt = String(b.scheduledAt);
    if (!scheduledAt || Number.isNaN(new Date(scheduledAt).getTime()))
      return NextResponse.json({ error: "Invalid schedule time" }, { status: 400 });
    updates.scheduledAt = scheduledAt;
  }
  if (updates.platform === undefined && updates.scheduledAt === undefined) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const post = updateScheduledPost(user.email, id, updates);
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ post, posts: listScheduledPosts(user.email) });
}

/** Publish now (or cancel via ?action=cancel). Real delivery to the platform
 *  requires a connected publishing app + the user's platform account; when
 *  publishing isn't connected this marks the post published in demo mode. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const action = req.nextUrl.searchParams.get("action");
  const status = action === "cancel" ? "canceled" : "published";

  // Real delivery on publish when the creator has connected this platform.
  let delivery: { ok: boolean; detail: string; externalId?: string } | null = null;
  if (status === "published") {
    const pending = getScheduledPost(user.email, id);
    // Clip posts with a YouTube cloud-save publish by privacy flip — instant,
    // no re-upload (this was also the only real publish-now path for videos;
    // text delivery below never covered clips).
    if (pending?.clipId && pending.platform === "YouTube") {
      const { getSavedPost, consumeSavedPost } = await import("@/lib/server/db");
      const saved = getSavedPost(user.email, pending.clipId, "YouTube");
      if (saved?.externalId) {
        const { setYouTubeVideoPrivacy } = await import("@/lib/server/connect");
        delivery = await setYouTubeVideoPrivacy(user.email, saved.externalId, "public");
        if (delivery.ok) {
          consumeSavedPost(user.email, pending.clipId, "YouTube");
          setScheduledExternalId(user.email, id, saved.externalId);
        }
      }
    }
    const asset = pending && !delivery ? getAsset(user.email, pending.assetId) : null;
    if (pending && asset?.content) {
      delivery = await deliverPost(user.email, pending.platform, asset.content);
      // Platform-side id → the metrics poller reads performance back later.
      if (delivery?.externalId) {
        setScheduledExternalId(user.email, id, delivery.externalId);
      }
    }
  }

  const post = setScheduledStatus(user.email, id, status);
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    post,
    connected: isConfigured("publishing"),
    delivery,
    posts: listScheduledPosts(user.email),
  });
}
