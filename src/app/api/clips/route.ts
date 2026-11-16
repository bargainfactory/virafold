import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { listProjectsWithMedia, listStudioClips, renderQueueEta } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** Clip Studio bootstrap: which projects have a stored source video, plus
 *  every clip (suggested, rendering, ready) the creator has — each with its
 *  GPU-master state and whether its edit plan is still on disk — and a rough
 *  queue-position/ETA map for their pending renders (did-it-break anxiety
 *  is a support ticket; a number is not). */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({
    projects: listProjectsWithMedia(user.email),
    // The screenplay is not needed by the library and is 10-20 KB a film.
    clips: listStudioClips(user.email).map((c) => ({ ...c, script: c.script ? "1" : null })),
    eta: renderQueueEta(user.email),
  });
}
