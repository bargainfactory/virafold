import { NextRequest, NextResponse } from "next/server";
import { jobForHelper, nextJobFor, workerAuth } from "@/lib/server/finish/sharpen";

export const dynamic = "force-dynamic";

/**
 * A helper asks for work. Signed in ONLY by its helper token; it is handed its
 * own user's oldest waiting sharpen job (now marked running), or nothing.
 * ?resume=<jobId> — "I already have this job's files": the same job back if
 * it is still open, or {gone:true} so the helper can clear its folder.
 */
export async function GET(req: NextRequest) {
  const who = workerAuth(req, "poll", 30);
  if (who instanceof NextResponse) return who;
  const resume = req.nextUrl.searchParams.get("resume");
  const { job, resumeGone } = nextJobFor(who.email, resume && /^[A-Za-z0-9_-]{1,80}$/.test(resume) ? resume : null);
  return NextResponse.json(
    { job: job ? jobForHelper(job) : null, gone: resumeGone },
    { headers: { "Cache-Control": "no-store" } }
  );
}
