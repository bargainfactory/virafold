import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { listSideJobs } from "@/lib/server/db";
import { clampLimit } from "@/lib/server/side-jobs-core";

export const dynamic = "force-dynamic";

/** The signed-in user's finishing jobs, newest first. ?kind=&clipId=&limit= */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const jobs = listSideJobs(
    user.email,
    { kind: q.get("kind") || undefined, clipId: q.get("clipId") || undefined },
    clampLimit(q.get("limit") ?? undefined) // a whole number from 1 to 200: "2.5" used to reach SQLite as it was
  );
  return NextResponse.json({ jobs });
}
