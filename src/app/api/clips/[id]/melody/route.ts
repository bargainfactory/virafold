import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { bestPlanFor, countOpenSideJobs, getClip } from "@/lib/server/db";
import { PAID_ONLY, melodySource, parseMelodyInput } from "@/lib/server/finish/melody";
import { rateLimit } from "@/lib/server/rate-limit";
import { enqueueSideJob, renderIsBusy } from "@/lib/server/side-jobs";

export const dynamic = "force-dynamic";

/**
 * Lay a public-domain tune under one moment of a finished video.
 * Body: { tune, from, to (seconds), level: "soft" | "medium" }.
 * Queues side job `melody`; the result is a NEW video in the library
 * ("<title> (with melody)") — the original is never changed.
 * Paid plans only. No model is called, so the generation kill switch does not apply.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (bestPlanFor(user.email) === "Free") return NextResponse.json({ error: PAID_ONLY, code: "paid_only" }, { status: 403 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "That video no longer exists." }, { status: 404 });

  let body: Record<string, unknown> | null = null;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const input = parseMelodyInput(body);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });

  const src = await melodySource(clip, input);
  if (!src.ok) return NextResponse.json({ error: src.error }, { status: src.status });

  if (countOpenSideJobs(user.email, "melody") > 0) {
    return NextResponse.json(
      { error: "Your last melody is still being added. Start the next one when it is done.", code: "busy" },
      { status: 409 }
    );
  }
  const gate = rateLimit(`melody:${user.email}`, 6, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `That is the limit of 6 melodies an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const job = enqueueSideJob(user.email, "melody", clip.id, { ...input });
  return NextResponse.json({ job, waiting: renderIsBusy() }, { status: 201 });
}
