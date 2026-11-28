import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { bestPlanFor, getClip, getFlags, insertSideJob, listSideJobs } from "@/lib/server/db";
import { DUB_DRAFT_KIND, kickDubDrafts } from "@/lib/server/finish/dub";
import { animSecondsLeft } from "@/lib/server/video-gen";
import { DUB_LANGS } from "@/lib/dub-script";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Dub drafts: the translation of a script film, made first and on its own so
 * the customer can read and correct it before a full render is spent on it.
 *
 * GET  — what the Dub tool needs to tell the truth before anything is spent:
 *        whether this film can be dubbed, whether it is animated and how much
 *        animation allowance is left, and this film's translations so far
 *        (without their text — /api/side-jobs/<id> has one draft in full).
 * POST {language} — queue a translation (job kind `dub-draft`). Same gates as
 *        the dub itself; nothing is rendered.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const plan = bestPlanFor(user.email);
  const left = clip.animate ? animSecondsLeft(plan, user.email) : null;
  return NextResponse.json({
    film: {
      id: clip.id,
      title: clip.title,
      lang: clip.lang,
      dubbable: clip.kind === "script" && clip.status === "ready" && Boolean(clip.script),
      animated: clip.animate > 0,
    },
    paid: plan !== "Free",
    // null = the film is not animated, so the allowance does not come into it.
    animSecondsLeft: left === null ? null : Number.isFinite(left) ? Math.floor(left) : "unlimited",
    drafts: listSideJobs(user.email, { kind: DUB_DRAFT_KIND, clipId: id }, 20).map((j) => ({
      id: j.id,
      language: String(j.input.language ?? ""),
      status: j.status,
      progress: j.progress,
      error: j.error,
      createdAt: j.createdAt,
    })),
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!getFlags().generationEnabled) {
    return NextResponse.json({ error: "Generation is temporarily disabled" }, { status: 503 });
  }
  if (bestPlanFor(user.email) === "Free") {
    return NextResponse.json(
      { error: "Dubbing is included on paid plans — each dub is a full narration and render run." },
      { status: 403 }
    );
  }
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip || clip.kind !== "script" || clip.status !== "ready" || !clip.script) {
    return NextResponse.json({ error: "Only ready script videos can be dubbed" }, { status: 400 });
  }
  let lang = "";
  try {
    lang = String(((await req.json()) as Record<string, unknown>)?.language ?? "");
  } catch {
    /* fall through to validation */
  }
  if (!DUB_LANGS[lang]) return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  if (lang === clip.lang) {
    return NextResponse.json({ error: "The video is already in that language" }, { status: 400 });
  }

  // One translation of a film into a language at a time: a second press while
  // the first is still working hands back the first.
  const open = listSideJobs(user.email, { kind: DUB_DRAFT_KIND, clipId: id }, 50).find(
    (j) => (j.status === "queued" || j.status === "running") && j.input.language === lang
  );
  if (open) {
    void kickDubDrafts().catch(() => {});
    return NextResponse.json({ job: { id: open.id, status: open.status }, existing: true });
  }
  const gate = rateLimit(`dub-draft:${user.email}`, 12, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const job = insertSideJob(user.email, DUB_DRAFT_KIND, id, { language: lang, title: clip.title });
  // Off the request path; the job is on disk, so a restart only delays it.
  setTimeout(() => void kickDubDrafts().catch(() => {}), 50);
  return NextResponse.json({ job: { id: job.id, status: job.status } }, { status: 201 });
}
