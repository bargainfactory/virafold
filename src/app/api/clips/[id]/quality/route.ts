import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/server/auth";
import { countOpenSideJobs, getClip, listSideJobs } from "@/lib/server/db";
import { qualitySource } from "@/lib/server/finish/quality";
import { rateLimit } from "@/lib/server/rate-limit";
import { enqueueSideJob, renderIsBusy } from "@/lib/server/side-jobs";

export const dynamic = "force-dynamic";

/**
 * Quality check before publishing: measure the finished file of a ready video
 * and report (side job `quality`). Nothing in it calls a model, so it is free
 * and open to every plan; the limits below only keep one account from tying
 * up the single core.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  const src = qualitySource(clip);
  if (!src.ok) return NextResponse.json({ error: src.error }, { status: src.status });

  if (countOpenSideJobs(user.email, "quality") > 0) {
    return NextResponse.json(
      { error: "A quality check of yours is still running. Start the next one when it is done.", code: "busy" },
      { status: 409 }
    );
  }
  const gate = rateLimit(`quality:${user.email}`, 10, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `That is the limit of 10 quality checks an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const job = enqueueSideJob(user.email, "quality", clip!.id, {});
  return NextResponse.json({ job, waiting: renderIsBusy() }, { status: 201 });
}

/**
 * The latest check of this video (running, failed or done), and whether the
 * file has changed since a finished report was made (`stale`).
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const job = listSideJobs(user.email, { kind: "quality", clipId: id }, 1)[0] ?? null;
  let stale = false;
  const measured = (job?.result as { file?: { size?: number; mtimeMs?: number } } | null)?.file;
  if (job?.status === "done" && measured) {
    const src = qualitySource(clip);
    try {
      const st = src.ok ? fs.statSync(src.abs) : null;
      stale = !st || st.size !== measured.size || Math.floor(st.mtimeMs) !== measured.mtimeMs;
    } catch {
      stale = true;
    }
  }
  return NextResponse.json({ job, stale, waiting: renderIsBusy() });
}
