import { NextRequest, NextResponse } from "next/server";
import { updateSideJob } from "@/lib/server/db";
import { dropSharpenUpload, heldJob, workerAuth } from "@/lib/server/finish/sharpen";

export const dynamic = "force-dynamic";

/**
 * A helper gives a job up: {message} is shown to the customer as the reason,
 * so the helper writes it for them (what happened and what to do next).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = workerAuth(req, "fail", 20);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const job = heldJob(who.email, id);
  if (!job) return NextResponse.json({ error: "This job is no longer open.", code: "gone" }, { status: 410 });
  let message = "";
  try {
    message = String(((await req.json()) as Record<string, unknown>)?.message ?? "");
  } catch {
    /* no reason given */
  }
  // Plain text only, one paragraph: it is shown on a page.
  message = message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 500);
  updateSideJob(job.id, {
    status: "failed",
    error: message || "The helper on your computer could not finish this video. Look at its window for the reason.",
  });
  // Whatever it had half-uploaded goes with the job.
  dropSharpenUpload(job.id);
  return NextResponse.json({ ok: true });
}
