import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { countOpenSideJobs, getClip } from "@/lib/server/db";
import { parseShortsInput, shortsSource } from "@/lib/server/finish/shorts";
import { rateLimit } from "@/lib/server/rate-limit";
import { enqueueSideJob, renderIsBusy } from "@/lib/server/side-jobs";

export const dynamic = "force-dynamic";

/**
 * Cut vertical Shorts from a finished landscape video.
 * Body: { count: 1–5, seconds: 20–60, layout: "fit" | "fill" }.
 * Queues side job `shorts`; each Short lands in the library as its own video.
 * Every plan may use it (Free-plan Shorts carry the same mark as Free clips).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "That video no longer exists." }, { status: 404 });

  let body: Record<string, unknown> | null = null;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const input = parseShortsInput(body);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });

  const src = await shortsSource(clip);
  if (!src.ok) return NextResponse.json({ error: src.error }, { status: src.status });

  if (countOpenSideJobs(user.email, "shorts") > 0) {
    return NextResponse.json(
      { error: "Your last set of Shorts is still being made. Start the next one when it is done.", code: "busy" },
      { status: 409 }
    );
  }
  const gate = rateLimit(`shorts:${user.email}`, 6, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `That is the limit of 6 sets of Shorts an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  const job = enqueueSideJob(user.email, "shorts", clip.id, { ...input });
  return NextResponse.json({ job, waiting: renderIsBusy() }, { status: 201 });
}
