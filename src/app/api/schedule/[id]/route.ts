import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import {
  claimPostForDelivery,
  getAsset,
  getScheduledPost,
  setScheduledStatus,
  settlePublishingPost,
  listScheduledPosts,
  updateScheduledPost,
} from "@/lib/server/db";
import { isConfigured } from "@/lib/server/integrations";
import { deliverPost } from "@/lib/server/connect";
import { parseSchedTime } from "@/lib/server/sched-time";

export const dynamic = "force-dynamic";

const PLATFORMS = new Set(["TikTok", "YouTube", "LinkedIn", "X"]);

/** Why a post that is not waiting any more cannot be acted on. */
function notWaiting(status: string, verb: "changed" | "cancelled" | "published"): string {
  if (status === "publishing") return `This post is being published right now, so it can no longer be ${verb}.`;
  if (status === "published") return `This post has already been published, so it can't be ${verb}.`;
  if (status === "draft" && verb === "changed") return "This post is still a draft — approve it first, then change its time.";
  return `This post is no longer waiting to go out, so it can't be ${verb}. Schedule it again instead.`;
}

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

  const existing = getScheduledPost(user.email, id);
  if (!existing) return NextResponse.json({ error: "That post no longer exists" }, { status: 404 });
  if (existing.status !== "scheduled") {
    // It already went out (or was cancelled) — saying "updated" here was a lie.
    return NextResponse.json(
      { error: notWaiting(existing.status, "changed"), code: "not_pending", status: existing.status },
      { status: 409 }
    );
  }

  const updates: { platform?: string; scheduledAt?: string } = {};
  if (b.platform !== undefined) {
    const platform = String(b.platform);
    if (!PLATFORMS.has(platform))
      return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
    if (existing.clipId && platform !== "YouTube" && platform !== "TikTok") {
      return NextResponse.json(
        { error: `Videos can be scheduled to YouTube or TikTok — not to ${platform}` },
        { status: 400 }
      );
    }
    updates.platform = platform;
  }
  if (b.scheduledAt !== undefined) {
    const when = parseSchedTime(b.scheduledAt);
    if (!when.ok) return NextResponse.json({ error: when.error }, { status: 400 });
    updates.scheduledAt = when.value;
  }
  if (updates.platform === undefined && updates.scheduledAt === undefined) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const post = updateScheduledPost(user.email, id, updates);
  if (!post) {
    // Went out between the check above and the write.
    return NextResponse.json(
      { error: "This post just went out, so its time can no longer be changed.", code: "not_pending" },
      { status: 409 }
    );
  }
  return NextResponse.json({ post, posts: listScheduledPosts(user.email) });
}

/** Publish now (or cancel via ?action=cancel). Real delivery to the platform
 *  requires a connected publishing app + the user's platform account; when
 *  publishing isn't connected a TEXT post is marked published in demo mode.
 *  A VIDEO post is never marked published here: it is moved to "now" and the
 *  scheduler delivers it within a minute, with the honest outcome. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const action = req.nextUrl.searchParams.get("action");
  const status = action === "cancel" ? "canceled" : "published";
  // Only a post that is still waiting (or a draft) can be cancelled or sent
  // now. A card or a Schedule tab that has been open for a while may be
  // showing a post that has since gone out: cancelling THAT turned a
  // published video into "canceled", and "publish now" delivered it twice.
  const current = getScheduledPost(user.email, id);
  if (!current) return NextResponse.json({ error: "That post no longer exists" }, { status: 404 });
  if (current.status !== "scheduled" && current.status !== "draft") {
    return NextResponse.json(
      {
        error: notWaiting(current.status, action === "cancel" ? "cancelled" : "published"),
        code: "not_pending",
        status: current.status,
        posts: listScheduledPosts(user.email),
      },
      { status: 409 }
    );
  }

  // Real delivery on publish when the creator has connected this platform.
  let delivery: { ok: boolean; detail: string; externalId?: string } | null = null;
  if (status === "published") {
    const pending = getScheduledPost(user.email, id);
    if (pending?.clipId) {
      if (pending.status !== "scheduled") {
        return NextResponse.json({ error: "This post is no longer waiting to go out" }, { status: 409 });
      }
      // The scheduler owns video delivery (upload, thumbnail, captions, the
      // saved-copy shortcut, and above all an honest result). "Publish now"
      // used to mark video posts published without delivering anything.
      const post = updateScheduledPost(user.email, id, { scheduledAt: new Date().toISOString() });
      if (!post) return NextResponse.json({ error: "This post is no longer waiting to go out" }, { status: 409 });
      return NextResponse.json({
        post,
        queued: true,
        connected: isConfigured("publishing"),
        delivery: null,
        posts: listScheduledPosts(user.email),
      });
    }
    // Take the post before delivering it: the scheduler may reach the same
    // post this very minute, and both would send it.
    if (!claimPostForDelivery(id)) {
      return NextResponse.json(
        { error: "This post is being published right now.", code: "not_pending", posts: listScheduledPosts(user.email) },
        { status: 409 }
      );
    }
    const asset = pending ? getAsset(user.email, pending.assetId) : null;
    try {
      if (pending && asset?.content) {
        delivery = await deliverPost(user.email, pending.platform, asset.content);
      }
    } finally {
      // Platform-side id → the metrics poller reads performance back later.
      settlePublishingPost(id, { status: "published", externalId: delivery?.externalId });
    }
    const sent = getScheduledPost(user.email, id);
    if (!sent) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({
      post: sent,
      connected: isConfigured("publishing"),
      delivery,
      posts: listScheduledPosts(user.email),
    });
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
