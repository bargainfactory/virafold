import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getFlags, queueMasterJob } from "@/lib/server/db";
import { planDirFor, renderBeatSegment, spliceBlockers, spliceFilm, type FilmPlan, type FilmBeat } from "@/lib/server/render";
import { rateLimit } from "@/lib/server/rate-limit";
import { FILM_BUSY, NO_SEGMENTS, VIA_MASTER, masterPending, servedFilmIsMaster, withFilmLock } from "@/lib/server/film-edit";

export const dynamic = "force-dynamic";

/**
 * The Cutting Room's manual controls — the parts of traditional editing that
 * survive a voice-locked, regenerate-don't-cut pipeline:
 *   GET  → the film's editing payload (beats, per-beat versions, mix, notes)
 *   POST → one op per call:
 *     mix    — the audio faders (voice/music/ambience gain, duck strength)
 *     fx     — per-beat grade / speed / freeze / manual Ken Burns / fades
 *     note   — the editor's margin note on a beat
 *     revert — switch a beat back to any previous take still on disk
 * Every op re-encodes only what it must and resplices; audio timing is never
 * touched, so captions and lipsync can't drift.
 *
 * Which film is being served decides how a change lands (see film-edit.ts):
 * on the server's own cut it is spliced in at once; on a GPU-mastered film a
 * picture or mix change is saved to the plan and a master pass is queued,
 * because a server splice would replace the mastered film with the standard
 * cut. Look edits (fx) are the exception — the master pass does not carry
 * them, so they are always spliced here and the answer says the film is now
 * the standard cut.
 */

const PLAN_GONE = "This film's editing files are no longer on the server (they are kept for 30 days). Render the film again to edit it.";

function loadPlan(id: string): { dir: string; plan: FilmPlan } | null {
  const dir = planDirFor(id);
  try {
    return { dir, plan: JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8")) as FilmPlan };
  } catch {
    return null;
  }
}

/** Every take of a beat still on disk — the non-destructive history. */
function versionsOf(dir: string, i: number): string[] {
  const names = new Set<string>();
  for (const f of fs.readdirSync(dir)) {
    if (
      f === `beat${i}.png` ||
      f === `beat${i}_fx.png` ||
      f.startsWith(`edit${i}_`) ||
      (f.startsWith(`shot${i}_`) && f.endsWith(".png")) ||
      f === `anim${i}.mp4` ||
      f === `anim${i}_fx.mp4` ||
      f.startsWith(`animup${i}_`)
    ) {
      names.add(f);
    }
  }
  return [...names];
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip?.hasPlan || !clip.outputPath) {
    return NextResponse.json({ error: "No editable plan for this video" }, { status: 404 });
  }
  const loaded = loadPlan(id);
  if (!loaded) return NextResponse.json({ error: PLAN_GONE }, { status: 410 });
  const { dir, plan } = loaded;
  // Animated beats are mp4s the filmstrip's <img> can't show — give every
  // beat a still preview (the source frame when it exists, else one extracted
  // from the video and cached), same contract as the scene-editor bootstrap.
  // One at a time: a fully animated film used to start an ffmpeg per beat at
  // once on a single-core server.
  const { extractBeatPreview } = await import("@/lib/server/render");
  const beats: { b: FilmBeat; preview: string | null }[] = [];
  for (const b of plan.beats) {
    const isImg = b.file.endsWith(".png") || b.file.endsWith(".jpg");
    let preview: string | null = isImg ? b.file : null;
    if (!preview) {
      const still = `beat${b.i}.png`;
      if (fs.existsSync(path.join(dir, still))) preview = still;
      else preview = await extractBeatPreview(dir, b).catch(() => null);
    }
    beats.push({ b, preview });
  }
  return NextResponse.json({
    // The film being served is the GPU master: picture and mix changes go
    // through the master, look edits turn it back into the standard cut.
    mastered: servedFilmIsMaster(user.email, clip),
    // False when the per-scene video files are gone: nothing can be spliced.
    canSplice: spliceBlockers(dir, plan).length === 0,
    wide: plan.wide === true,
    duration: plan.duration,
    lead: plan.lead ?? 0,
    mix: { voice: 1, music: 0.32, amb: 0.14, duck: 6, ...(plan.mix ?? {}) },
    hasMusic: Boolean(plan.music),
    hasAmbience: Boolean(plan.ambience),
    beats: beats.map(({ b, preview }) => ({
      preview,
      i: b.i,
      text: b.text,
      start: b.start,
      dur: b.dur,
      kind: b.kind,
      file: b.file,
      image: b.kind === "image" || b.kind === "arch",
      frame: b.frame === true,
      song: b.song === true,
      who: b.who ?? [],
      fx: b.fx ?? null,
      fadeIn: b.fadeIn === true,
      fadeOut: b.fadeOut === true,
      note: b.note ?? "",
      versions: versionsOf(dir, b.i),
    })),
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!getFlags().generationEnabled) {
    return NextResponse.json({ error: "Editing is temporarily disabled" }, { status: 503 });
  }
  const gate = rateLimit(`cut:${user.email}`, 60, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const done = await withFilmLock(id, () => applyOp(user.email, id, body));
  return done ?? NextResponse.json({ error: FILM_BUSY, code: "busy" }, { status: 409 });
}

async function applyOp(email: string, id: string, body: Record<string, unknown>): Promise<NextResponse> {
  const clip = getClip(email, id);
  if (!clip?.hasPlan || clip.status !== "ready" || !clip.outputPath) {
    return NextResponse.json({ error: "No editable plan for this video" }, { status: 404 });
  }
  const loaded = loadPlan(id);
  if (!loaded) return NextResponse.json({ error: PLAN_GONE }, { status: 410 });
  const { dir, plan } = loaded;
  const outAbs = path.join(process.cwd(), clip.outputPath);

  const op = String(body.op ?? "");
  const planPath = path.join(dir, "plan.json");
  // The plan exactly as it was: if the film cannot be rebuilt with a change,
  // the plan goes back to describing the film that IS on disk.
  const planBefore = fs.readFileSync(planPath, "utf8");
  const save = () => fs.writeFileSync(planPath, JSON.stringify(plan), "utf8");
  const beatOf = (): FilmBeat | null => {
    const i = Number(body.index);
    return plan.beats.find((x) => x.i === i) ?? null;
  };
  const viaMaster = servedFilmIsMaster(email, clip);
  const blocked = () => spliceBlockers(dir, plan).length > 0;
  const noSegments = () => NextResponse.json({ error: NO_SEGMENTS, code: "no_segments" }, { status: 409 });
  /** Finish a picture/mix change on a mastered film: the master rebuilds it. */
  const throughMaster = () =>
    NextResponse.json({ ok: true, viaMaster: true, job: queueMasterJob(email, id), message: VIA_MASTER });

  try {
    if (op === "mix") {
      const num = (v: unknown, dflt: number) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
      if (!viaMaster && blocked()) return noSegments();
      plan.mix = {
        voice: num(body.voice, 1),
        music: num(body.music, 0.32),
        amb: num(body.amb, 0.14),
        duck: num(body.duck, 6),
      };
      save();
      if (viaMaster) return throughMaster();
      await spliceFilm(dir, plan, outAbs); // re-mux only: segments untouched
      return NextResponse.json({ ok: true });
    }
    if (op === "note") {
      const b = beatOf();
      if (!b) return NextResponse.json({ error: "Unknown scene" }, { status: 400 });
      b.note = String(body.note ?? "").slice(0, 300);
      save(); // notes never re-encode anything
      return NextResponse.json({ ok: true });
    }
    if (op === "fx") {
      const b = beatOf();
      if (!b) return NextResponse.json({ error: "Unknown scene" }, { status: 400 });
      // Look edits exist only in the server's cut — the master pass does not
      // carry them — so they always need the per-scene files.
      if (blocked()) return noSegments();
      // ...and a pass that is queued or running would replace the film, look
      // edit and all, the moment it finishes.
      if (masterPending(email, id)) {
        return NextResponse.json(
          {
            error:
              "A GPU master of this film is queued or running, and it would overwrite a look edit made now. Make the look edit once the master has finished.",
            code: "master_pending",
          },
          { status: 409 }
        );
      }
      const fx = (body.fx ?? null) as FilmBeat["fx"] | null;
      if (fx === null) delete b.fx;
      else b.fx = fx;
      b.fadeIn = body.fadeIn === true;
      b.fadeOut = body.fadeOut === true;
      save();
      await renderBeatSegment(dir, plan, b);
      await spliceFilm(dir, plan, outAbs);
      // The film being served was the GPU master and is now the standard cut.
      return NextResponse.json({ ok: true, replacedMaster: viaMaster });
    }
    if (op === "shot") {
      // Director's Chair: re-shoot the scene with a manual shot card — the
      // directive compiles to fixed cinematography words prepended to the
      // beat's stored prompt, and the card's move becomes a guaranteed
      // Ken Burns path. Reproducible direction, not prompt vibes.
      const b = beatOf();
      if (!b) return NextResponse.json({ error: "Unknown scene" }, { status: 400 });
      // Decided before the paid image call: can the result be applied at all?
      if (!viaMaster && blocked()) return noSegments();
      const { shotDirective, shotMoveToKb } = await import("@/lib/server/render");
      const card = (body.shot ?? {}) as import("@/lib/server/render").ShotCard;
      const directive = shotDirective(card);
      const base =
        b.prompt ||
        `Illustration for this narration moment: ${b.text.slice(0, 160)}. No text, no watermark.`;
      const { generateBackground } = await import("@/lib/server/images");
      const img = await generateBackground(`${directive}${base}`);
      if (!img) return NextResponse.json({ error: "No image provider available" }, { status: 503 });
      const name = `shot${b.i}_${Date.now() % 100000}.png`;
      fs.writeFileSync(path.join(dir, name), img);
      b.file = name;
      b.kind = "image";
      b.prompt = `${directive}${base}`;
      b.shot = card as FilmBeat["shot"];
      const kb = shotMoveToKb(card.move);
      if (kb) b.fx = { ...(b.fx ?? {}), kb };
      save();
      if (viaMaster) {
        if (fs.existsSync(path.join(dir, `seg_${b.i}.mp4`))) await renderBeatSegment(dir, plan, b).catch(() => {});
        return throughMaster();
      }
      await renderBeatSegment(dir, plan, b);
      await spliceFilm(dir, plan, outAbs);
      return NextResponse.json({ ok: true });
    }
    if (op === "revert") {
      const b = beatOf();
      if (!b) return NextResponse.json({ error: "Unknown scene" }, { status: 400 });
      const file = String(body.file ?? "");
      // Only takes of THIS beat, by the exact naming the renderer uses — the
      // version list is the contract, nothing else on disk is reachable.
      const legal =
        file === `beat${b.i}.png` ||
        file === `beat${b.i}_fx.png` ||
        /^edit\d+_\d+\.png$/.test(file) && file.startsWith(`edit${b.i}_`) ||
        // Director's Chair re-shoots are listed as takes, so they must be
        // revertible too ("Unknown take" on a take the list itself offered).
        /^shot\d+_\d+\.png$/.test(file) && file.startsWith(`shot${b.i}_`) ||
        file === `anim${b.i}.mp4` ||
        file === `anim${b.i}_fx.mp4` ||
        /^animup\d+_[0-9a-f]+\.mp4$/.test(file) && file.startsWith(`animup${b.i}_`);
      if (!legal || !fs.existsSync(path.join(dir, file))) {
        return NextResponse.json({ error: "Unknown take" }, { status: 400 });
      }
      if (!viaMaster && blocked()) return noSegments();
      b.file = file;
      b.kind = file.endsWith(".mp4") ? "anim" : "image";
      save();
      if (viaMaster) {
        if (fs.existsSync(path.join(dir, `seg_${b.i}.mp4`))) await renderBeatSegment(dir, plan, b).catch(() => {});
        return throughMaster();
      }
      await renderBeatSegment(dir, plan, b);
      await spliceFilm(dir, plan, outAbs);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Unknown op" }, { status: 400 });
  } catch (e) {
    // The change could not be built into the film. Put the plan back, and the
    // scene's own video file with it, so plan, scenes and film agree again.
    try {
      if (fs.readFileSync(planPath, "utf8") !== planBefore) fs.writeFileSync(planPath, planBefore, "utf8");
      const old = JSON.parse(planBefore) as FilmPlan;
      const ob = old.beats.find((x) => x.i === Number(body.index));
      if (ob && fs.existsSync(path.join(dir, `seg_${ob.i}.mp4`))) await renderBeatSegment(dir, old, ob).catch(() => {});
    } catch {
      /* best effort — the error below is what the person sees */
    }
    return NextResponse.json(
      { error: `Edit failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` },
      { status: 500 }
    );
  }
}
