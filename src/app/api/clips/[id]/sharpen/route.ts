import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { bestPlanFor, getClip, getDb, insertSideJob, listSideJobs, updateSideJob } from "@/lib/server/db";
import { rateLimit } from "@/lib/server/rate-limit";
import { dropSharpenUpload, probeVideo } from "@/lib/server/finish/sharpen";
import {
  SHARPEN_KIND,
  SHARPEN_MAX_BYTES,
  SHARPEN_MAX_OPEN,
  sharpenRefusal,
  sourceProblem,
  type SharpenRefusal,
} from "@/lib/server/finish/sharpen-core";

export const dynamic = "force-dynamic";

/** A refusal from sharpenRefusal, in words. */
function refuse(r: SharpenRefusal): NextResponse {
  if (r.code === "open") {
    return NextResponse.json(
      { error: "This video is already waiting to be sharpened. Leave the helper running on your computer and it will be done.", code: "open", job: { id: r.jobId } },
      { status: 409 }
    );
  }
  if (r.code === "copy") {
    return NextResponse.json(
      {
        error:
          'This video is already a sharpened copy. Sharpening it again cannot add detail — it only makes another large file. To do it anyway, tick "Sharpen even if the helper finds this video is already sharp" and start it again.',
        code: "copy",
      },
      { status: 409 }
    );
  }
  return NextResponse.json(
    {
      error: `You already have ${SHARPEN_MAX_OPEN} videos waiting to be sharpened, which is the most at one time. Start this one when one of them is done, or cancel one.`,
      code: "too_many",
    },
    { status: 409 }
  );
}

/**
 * Ask for a video to be sharpened on the customer's own computer. This only
 * puts a job in line: the server never runs it (no handler is registered for
 * the kind). The customer's helper program takes it from /api/sharpen/worker.
 * Body: {force?: true} — sharpen even when the helper finds the footage is
 * already sharp, and even when the video is itself a sharpened copy.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (clip.status !== "ready" || !clip.outputPath) {
    return NextResponse.json({ error: "Only a finished video can be sharpened." }, { status: 400 });
  }
  if (bestPlanFor(user.email) === "Free") {
    return NextResponse.json({ error: "Sharpening is included on paid plans." }, { status: 403 });
  }
  let force = false;
  try {
    force = ((await req.json()) as Record<string, unknown>)?.force === true;
  } catch {
    /* no body: the usual request */
  }
  // The cheap refusals first — said at once, before any work is done.
  const early = sharpenRefusal(getDb(), user.email, id, force);
  if (early) return refuse(early);

  // Reading the file starts a program (ffprobe) on the one core. That is
  // limited BEFORE it is started, by its own allowance, so the hour's
  // allowance of jobs (below) is still only spent on jobs really made.
  const tries = rateLimit(`sharpen-probe:${user.email}`, 20, 10 * 60 * 1000);
  if (!tries.ok) {
    return NextResponse.json(
      { error: `That is a lot of tries in a few minutes. Wait ${Math.max(1, Math.ceil(tries.retryAfterSeconds / 60))} minutes and try again.`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(tries.retryAfterSeconds) } }
    );
  }

  const abs = path.join(process.cwd(), clip.outputPath);
  let bytes = 0;
  try {
    bytes = fs.statSync(abs).size;
  } catch {
    return NextResponse.json({ error: "This video's file is no longer on the server, so it cannot be sharpened." }, { status: 409 });
  }
  const facts = await probeVideo(abs);
  if (!facts) {
    return NextResponse.json({ error: "This video could not be read just now. Try again in a minute." }, { status: 503 });
  }
  const problem = sourceProblem(facts);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (bytes > SHARPEN_MAX_BYTES) {
    return NextResponse.json({ error: "This video is larger than 4 GB, which is more than a sharpened copy may be." }, { status: 400 });
  }

  // From here to the insert NOTHING is awaited. Two requests that arrived
  // together both got past the first look above while the file was being
  // read; the second look and the insert happen in one go, so only one of
  // them can make the job.
  const late = sharpenRefusal(getDb(), user.email, id, force);
  if (late) return refuse(late);
  // Counted last, once a job is really about to be made.
  const gate = rateLimit(`sharpen:${user.email}`, 6, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const job = insertSideJob(user.email, SHARPEN_KIND, id, {
    title: clip.title,
    bytes,
    durationSec: facts.durationSec,
    width: facts.width,
    height: facts.height,
    force,
  });
  return NextResponse.json({ job }, { status: 201 });
}

/**
 * Cancel this video's waiting or running sharpen job. A helper that is in the
 * middle of it is told the job is gone the next time it reports in, and stops.
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const open = listSideJobs(user.email, { kind: SHARPEN_KIND, clipId: id }, 50).filter(
    (j) => j.status === "queued" || j.status === "running"
  );
  for (const j of open) {
    updateSideJob(j.id, { status: "failed", error: "You cancelled this one." });
    // Whatever its helper had half-uploaded goes with it.
    dropSharpenUpload(j.id);
  }
  return NextResponse.json({ cancelled: open.length });
}
