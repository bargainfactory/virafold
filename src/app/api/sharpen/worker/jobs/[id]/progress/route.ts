import { NextRequest, NextResponse } from "next/server";
import { updateSideJob } from "@/lib/server/db";
import { heldJob, workerAuth } from "@/lib/server/finish/sharpen";

export const dynamic = "force-dynamic";

/**
 * A helper reports how far it has got: {done, total, note}. Also its sign of
 * life — a job with no word from its helper for six hours goes back to waiting.
 * 410 tells the helper the job was cancelled or finished, so it stops.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = workerAuth(req, "progress", 60);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const job = heldJob(who.email, id);
  if (!job) return NextResponse.json({ error: "This job is no longer open.", code: "gone" }, { status: 410 });
  let b: Record<string, unknown> = {};
  try {
    b = ((await req.json()) as Record<string, unknown>) ?? {};
  } catch {
    /* an empty report still counts as a sign of life */
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
  const total = num(b.total);
  const done = num(b.done);
  updateSideJob(job.id, {
    progress: {
      ...(done !== undefined ? { done: total !== undefined ? Math.min(done, total) : done } : {}),
      ...(total !== undefined ? { total } : {}),
      ...(typeof b.note === "string" ? { note: b.note.slice(0, 120) } : {}),
      at: new Date().toISOString(),
    },
  });
  return NextResponse.json({ ok: true });
}
