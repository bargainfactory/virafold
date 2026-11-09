import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getMasterJob, queueMasterJob } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/**
 * The GPU master queue. The master pass needs the studio laptop's GPU, so an
 * operator working from a phone or another computer can't run it directly —
 * instead POST queues the clip here, and the laptop's master-agent
 * (tools/master-agent.mjs) picks the job up whenever that machine is online.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (clip.status !== "ready") {
    return NextResponse.json({ error: "Only finished renders can be mastered" }, { status: 400 });
  }
  return NextResponse.json({ job: queueMasterJob(user.email, id) });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!getClip(user.email, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ job: getMasterJob(user.email, id) });
}
