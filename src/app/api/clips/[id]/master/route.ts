import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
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
  // DRAFT-CUT: a master is rebuilt from the stills and would lose the DRAFT mark.
  if (clip.draft === 1) return NextResponse.json({ error: "A draft cut can't be mastered. Render the full film first.", code: "draft" }, { status: 409 });
  if (clip.status !== "ready") {
    return NextResponse.json({ error: "Only finished renders can be mastered" }, { status: 400 });
  }
  // The master pass rebuilds the film from its plan and painted stills. A
  // video without them (a clip cut from a recording, or a film whose editing
  // files passed the storage limit) can only fail on the laptop, hours later
  // and without a word — say so now instead.
  const planJson = path.join(process.cwd(), "data", "renders", `plan-${id}`, "plan.json");
  if (!fs.existsSync(planJson)) {
    return NextResponse.json(
      {
        error:
          "This video can't be GPU-mastered: its editing files are not on the server (only script films have them, and they are kept for 30 days).",
      },
      { status: 409 }
    );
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
