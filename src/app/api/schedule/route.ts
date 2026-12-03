import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { listScheduledPosts, createScheduledPost, getClip, getPlatformAccount } from "@/lib/server/db";
import { parseSchedTime } from "@/lib/server/sched-time";

export const dynamic = "force-dynamic";

const PLATFORMS = new Set([
  "TikTok",
  "YouTube",
  "LinkedIn",
  "X",
]);

/** The platforms a rendered video can actually be delivered to. */
const VIDEO_PLATFORMS: Record<string, string> = { YouTube: "youtube", TikTok: "tiktok" };

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ posts: listScheduledPosts(user.email) });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const assetId = String(b?.assetId ?? "");
  const assetName = String(b?.assetName ?? "Untitled asset");
  const platform = String(b?.platform ?? "");
  // Rendered clips schedule as video uploads instead of text posts.
  const clipId = b?.clipId ? String(b.clipId) : null;

  if (!assetId && !clipId)
    return NextResponse.json({ error: "Missing asset" }, { status: 400 });
  if (!PLATFORMS.has(platform))
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  // A time that cannot be read sat "scheduled" forever; a time in the past
  // was published on the very next tick, i.e. immediately.
  const when = parseSchedTime(b?.scheduledAt);
  if (!when.ok) return NextResponse.json({ error: when.error }, { status: 400 });

  if (clipId) {
    // A video post only means something if the video exists and the platform
    // can receive it. Without these checks the scheduler later had nothing to
    // deliver and still reported the post as published.
    const clip = getClip(user.email, clipId);
    if (!clip) return NextResponse.json({ error: "That video no longer exists" }, { status: 404 });
    // DRAFT-CUT: a draft cut is never scheduled or published.
    if (clip.draft === 1) return NextResponse.json({ error: "This is a draft cut — it is for review only and can't be published. Render the full film first.", code: "draft" }, { status: 409 });
    const key = VIDEO_PLATFORMS[platform];
    if (!key) {
      return NextResponse.json(
        { error: `Videos can be scheduled to YouTube or TikTok — not to ${platform}` },
        { status: 400 }
      );
    }
    if (!getPlatformAccount(user.email, key)) {
      return NextResponse.json(
        {
          error: `Your ${platform} account is not connected, so nothing could be delivered. Connect it under Settings → Connected accounts, then schedule again.`,
          code: "not_connected",
        },
        { status: 409 }
      );
    }
  }

  const post = createScheduledPost(user.email, {
    id: `sch-${crypto.randomUUID()}`,
    assetId: assetId || `clip:${clipId}`,
    assetName,
    platform,
    scheduledAt: when.value,
    status: "scheduled",
    clipId,
  });
  return NextResponse.json({ post }, { status: 201 });
}
