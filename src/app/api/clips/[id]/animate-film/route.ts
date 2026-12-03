import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getFlags, insertNotification, bestPlanFor, queueMasterJob } from "@/lib/server/db";
import { planDirFor, renderBeatSegment, spliceBlockers, spliceFilm, type FilmPlan, type FilmBeat } from "@/lib/server/render";
import { NO_SEGMENTS, servedFilmIsMaster, withFilmLock, filmIsBeingEdited } from "@/lib/server/film-edit";
import { animateStill, ANIM_MODELS, animSecondsLeft } from "@/lib/server/video-gen";
import { getVideoStyle } from "@/lib/server/scenes";
import { rateLimit } from "@/lib/server/rate-limit";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";

/**
 * Storyboard-first rendering, part two: a film rendered as stills (AI motion
 * off — the cheap reviewable draft) upgrades to full motion IN PLACE. Every
 * still beat is animated from its approved art, its segment re-encoded with
 * the same captions and camera plan, and the film re-spliced — audio, music
 * and timing untouched. Review for cents, animate once it's right.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!getFlags().generationEnabled) {
    return NextResponse.json({ error: "Generation is temporarily disabled" }, { status: 503 });
  }
  const gate = rateLimit(`animfilm:${user.email}`, 3, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip?.hasPlan || clip.status !== "ready" || !clip.outputPath) {
    return NextResponse.json({ error: "No editable plan for this video" }, { status: 404 });
  }
  // DRAFT-CUT: a draft cut is never animated.
  if (clip.draft === 1) return NextResponse.json({ error: "A draft cut can't be animated. Render the full film first.", code: "draft" }, { status: 409 });
  const dir = planDirFor(id);
  let plan: FilmPlan;
  try {
    plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8")) as FilmPlan;
  } catch {
    return NextResponse.json({ error: "Plan unreadable" }, { status: 500 });
  }

  let body: { premium?: boolean } = {};
  try {
    body = (await req.json()) as { premium?: boolean };
  } catch {
    /* defaults */
  }
  const model = body.premium ? ANIM_MODELS.premium : ANIM_MODELS.lite;

  // Still beats with usable source art become moving shots.
  // Archival photos stay authentic — never AI-animated.
  const targets = plan.beats.filter(
    (b) => b.kind === "image" && fs.existsSync(path.join(dir, b.file)) && b.file.endsWith(".png")
  );
  if (targets.length === 0) {
    return NextResponse.json({ error: "This film has no still scenes to animate" }, { status: 400 });
  }
  // A GPU-mastered film is animated THROUGH the master (the plan is updated
  // and a pass queued), like every other picture change: splicing it here
  // would swap the mastered film for the standard cut. Any other film is
  // spliced on the server, which needs every scene's video file — checked
  // before any paid generation.
  const wasMaster = servedFilmIsMaster(user.email, clip);
  if (!wasMaster && spliceBlockers(dir, plan).length > 0) {
    return NextResponse.json({ error: NO_SEGMENTS, code: "no_segments" }, { status: 409 });
  }
  if (filmIsBeingEdited(id)) {
    return NextResponse.json(
      { error: "This film is already being changed — wait for that to finish, then try again." },
      { status: 409 }
    );
  }
  const wanted = targets.reduce((s, b) => s + Math.min(15, Math.max(1, Math.ceil(b.dur))), 0);
  const left = animSecondsLeft(bestPlanFor(user.email), user.email);
  if (wanted > left) {
    return NextResponse.json(
      { error: `Not enough AI-motion allowance: this film needs ~${wanted}s, ${Math.max(0, Math.floor(left))}s left this month` },
      { status: 402 }
    );
  }

  const styleDef = getVideoStyle(clip.vstyle);
  const email = user.email;

  // The film stays "ready" while this runs. It used to be flipped to
  // "rendering" for the duration — and a server restart in that window made
  // the start-up recovery re-queue the film for a complete, paid re-render
  // that threw away every edit. The film lock is what keeps other editors out.
  void withFilmLock(id, async () => {
    let done = 0;
    // The plan as it is NOW that this job owns the film. (It was read above
    // only to see whether there is anything to animate; another edit may have
    // been saved since.)
    let plan: FilmPlan;
    try {
      plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8")) as FilmPlan;
    } catch {
      return;
    }
    const targets = plan.beats.filter(
      (b) => b.kind === "image" && fs.existsSync(path.join(dir, b.file)) && b.file.endsWith(".png")
    );
    try {
      // Waves of 4 keep a feature's generations from stampeding the provider.
      for (let w = 0; w < targets.length; w += 4) {
        await Promise.all(
          targets.slice(w, w + 4).map(async (b: FilmBeat) => {
            try {
              const subject = b.text.slice(0, 120);
              // Mouths stay closed under narration — a flapping mouth reads
              // as the character talking over the narrator.
              const mouthGuard =
                b.frame !== true && !b.song
                  ? " No one in the scene is talking: every mouth stays gently closed, no lip movement."
                  : "";
              const res = await animateStill({
                email,
                pngPath: path.join(dir, b.file),
                motion:
                  (styleDef
                    ? styleDef.motionPrompt(subject)
                    : `One camera move only: a slow, gentle drift across ${subject}, with soft natural ambient movement. Keep the scene's content, lighting and framing unchanged; add no new objects, no people, no text.`) +
                  mouthGuard,
                durationSec: b.dur,
                model,
                // Build 47: every non-lip beat is animated at 720p.
                resolution: "720p",
              });
              if (!res) return;
              const vname = `animup${b.i}_${crypto.randomBytes(3).toString("hex")}.mp4`;
              fs.copyFileSync(res.file, path.join(dir, vname));
              const still = { file: b.file, kind: b.kind };
              b.file = vname;
              b.kind = "anim";
              if (wasMaster) {
                // The master builds the scene itself; the server's own copy of
                // it is only kept in step where it still has one.
                if (fs.existsSync(path.join(dir, `seg_${b.i}.mp4`))) await renderBeatSegment(dir, plan, b).catch(() => {});
                done++;
                return;
              }
              try {
                await renderBeatSegment(dir, plan, b);
                done++;
              } catch {
                // This scene stays a still — in the plan too, so the plan keeps
                // describing the scene files that are really on disk.
                b.file = still.file;
                b.kind = still.kind;
                await renderBeatSegment(dir, plan, b).catch(() => {});
              }
            } catch {
              /* this beat stays a still — the film remains whole */
            }
          })
        );
      }
      if (done > 0) {
        // The scene files on disk are animated from here on: the plan says so
        // BEFORE the splice, which can still fail (the film then simply stays
        // the previous cut until the next successful edit).
        fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan), "utf8");
        // A mastered film stays a mastered film: the laptop rebuilds it with
        // the new motion, and the mastered file is served until it has.
        if (wasMaster) queueMasterJob(email, id);
        else await spliceFilm(dir, plan, path.join(process.cwd(), clip.outputPath!));
      }
      insertNotification(email, {
        id: `n-${crypto.randomUUID()}`,
        title: "Film Animated",
        message:
          done > 0
            ? wasMaster
              ? `"${clip.title}": ${done} of ${targets.length} scenes animated from your approved storyboard. The film is GPU-mastered, so the motion appears after the next master pass (queued).`
              : `"${clip.title}" is now full motion — ${done} of ${targets.length} scenes animated from your approved storyboard.`
            : `"${clip.title}": no scenes could be animated right now — the film is unchanged. Try again in a few minutes.`,
        time: "Just now",
        read: false,
        type: done > 0 ? "success" : "warning",
      });
    } catch (e) {
      insertNotification(email, {
        id: `n-${crypto.randomUUID()}`,
        title: "Animate Film Failed",
        message: `"${clip.title}": ${String(e instanceof Error ? e.message : e).slice(0, 140)} — the existing film is untouched.`,
        time: "Just now",
        read: false,
        type: "warning",
      });
    }
  });

  return NextResponse.json({ ok: true, animating: targets.length, estimatedSeconds: wanted });
}
