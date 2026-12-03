import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getFlags, queueMasterJob } from "@/lib/server/db";
import {
  deleteFilmBeat,
  extractThumb,
  planDirFor,
  renderBeatSegment,
  spliceBlockers,
  spliceFilm,
  type FilmPlan,
} from "@/lib/server/render";
import { editImage, generateBackground } from "@/lib/server/images";
import { rateLimit } from "@/lib/server/rate-limit";
import { FILM_BUSY, NO_SEGMENTS, VIA_MASTER, servedFilmIsMaster, withFilmLock } from "@/lib/server/film-edit";

export const dynamic = "force-dynamic";

/**
 * Scene editor: change ONE scene's visual — by prompt (image-to-image edit of
 * the current still), by re-roll (regenerate from the stored prompt), or by
 * uploading a replacement — or delete the scene.
 *
 * How the change reaches the film depends on which film is being served:
 *
 *  - the server's own cut  → rebuild just that segment and splice the film
 *    back together (seconds-and-cents; audio and timing untouched);
 *  - the GPU master        → update the plan and queue a master pass. A
 *    server splice here would quietly replace the mastered film with the
 *    standard cut, so the change travels through the master instead.
 *
 * One change at a time per film (see film-edit.ts).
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
  const gate = rateLimit(`editbeat:${user.email}`, 20, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  const { id } = await params;

  // Parse the request before taking the film: JSON (prompt / reroll / delete)
  // or multipart (upload).
  let index = -1;
  let mode = "";
  let instruction = "";
  let uploadBytes: Buffer | null = null;
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    index = Number(form.get("index"));
    mode = "upload";
    const file = form.get("file");
    if (!(file instanceof File) || !file.type.startsWith("image/") || file.size > 8 * 1024 * 1024) {
      return NextResponse.json({ error: "Attach an image up to 8MB" }, { status: 400 });
    }
    uploadBytes = Buffer.from(await file.arrayBuffer());
  } else {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    index = Number(body?.index);
    mode = String(body?.mode ?? "");
    instruction = String(body?.instruction ?? "").trim().slice(0, 300);
  }
  if (!["prompt", "reroll", "upload", "delete"].includes(mode)) {
    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  }
  if (mode === "prompt" && instruction.length < 3) {
    return NextResponse.json({ error: "Say what to change about the scene" }, { status: 400 });
  }

  const done = await withFilmLock(id, async () => {
    const clip = getClip(user.email, id);
    if (!clip?.hasPlan || clip.status !== "ready" || !clip.outputPath) {
      return NextResponse.json({ error: "No editable plan for this video" }, { status: 404 });
    }
    const dir = planDirFor(id);
    let plan: FilmPlan;
    try {
      plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8")) as FilmPlan;
    } catch {
      return NextResponse.json(
        {
          error:
            "This film's editing files are no longer on the server (they are kept for 30 days). Render the film again to edit it.",
        },
        { status: 410 }
      );
    }
    const b = plan.beats.find((x) => x.i === index);
    if (!b || !Number.isInteger(index)) {
      return NextResponse.json({ error: "Unknown scene" }, { status: 400 });
    }
    const outAbs = path.join(process.cwd(), clip.outputPath);
    const viaMaster = servedFilmIsMaster(user.email, clip);
    // Find out BEFORE any paid image call whether the result can be applied.
    if (!viaMaster && spliceBlockers(dir, plan).length > 0) {
      return NextResponse.json({ error: NO_SEGMENTS, code: "no_segments" }, { status: 409 });
    }
    const savePlan = () => fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan), "utf8");

    // Delete: cut the scene's audio window out of the voice track (frame-snapped,
    // so no other segment re-encodes), drop the beat, rebuild the film. The
    // narration spoken in that scene is removed with it.
    if (mode === "delete") {
      if (plan.beats.length <= 3) {
        return NextResponse.json({ error: "A film needs at least 3 scenes" }, { status: 400 });
      }
      const ok = await deleteFilmBeat(dir, plan, index);
      if (!ok) return NextResponse.json({ error: "Could not delete this scene" }, { status: 500 });
      // The voice track is already cut: from here the plan MUST be saved, or
      // the film's timeline and its audio no longer describe the same film.
      try {
        // The film just got shorter — rebuild the score so its closing theme
        // still lands on the ending instead of being trimmed mid-phrase.
        if (plan.music) {
          const { buildScore, SCORE_RULES } = await import("@/lib/server/music");
          // A series film stays free of music holes (the whole film, build
          // 44), and every film keeps music under its answer pauses.
          const fillHoles = plan.wide === true && !!plan.hook;
          const score = await buildScore(dir, plan.beats, plan.duration, plan.lead ?? 0, plan.tail ?? 0, plan.motifs, undefined, { fillHoles, words: plan.words, lang: plan.lang }).catch(() => null);
          if (score) {
            plan.music = score;
            plan.scoreV = SCORE_RULES;
          }
        }
        // Same for the ambience layer — its windows are baked to beat timings.
        if (plan.ambience) {
          const { buildAmbience } = await import("@/lib/server/music");
          const amb = await buildAmbience(dir, plan.beats, plan.duration, plan.lead ?? 0, plan.tail ?? 0, plan.lang).catch(() => null);
          if (amb) plan.ambience = amb;
          else delete plan.ambience;
        }
      } finally {
        savePlan();
      }
      if (viaMaster) {
        const job = queueMasterJob(user.email, id);
        return NextResponse.json({ ok: true, deleted: index, viaMaster: true, job, message: VIA_MASTER });
      }
      try {
        await spliceFilm(dir, plan, outAbs);
      } catch (e) {
        return NextResponse.json(
          {
            error: `The scene was removed from the plan, but rebuilding the film failed (${String(e instanceof Error ? e.message : e).slice(0, 140)}). The film on screen is still the previous cut — try any small edit again to rebuild it.`,
          },
          { status: 500 }
        );
      }
      return NextResponse.json({ ok: true, deleted: index });
    }

    // Produce the new still.
    const basePrompt =
      b.prompt ||
      `Illustration for this narration moment: ${b.text.slice(0, 160)}. Vertical 9:16 composition, no text, no watermark.`;
    let img: Buffer | null = null;
    if (mode === "upload") {
      img = uploadBytes;
    } else if (mode === "reroll") {
      img = await generateBackground(basePrompt);
    } else {
      // Conversational editing: an LLM first translates the user's casual
      // request ("lose the second lamb, warmer light") into one precise
      // img2img instruction, with the scene's narration as context. The raw
      // text remains the fallback, so the editor never blocks on the LLM.
      let refined = instruction;
      try {
        const { llmComplete } = await import("@/lib/server/generate");
        const r = await llmComplete(
          "You translate a casual edit request into ONE precise image-editing instruction (max 50 words) for an image-to-image model. Keep the user's intent exactly. Name concrete visual changes only — add/remove/recolor/relight/reframe specific things. Never add text to the image. Return JSON {instruction}.",
          `Scene narration: ${b.text.slice(0, 200)}\nUser request: ${instruction}`,
          {
            type: "object",
            properties: { instruction: { type: "string" } },
            required: ["instruction"],
            additionalProperties: false,
          },
          { tier: "standard", maxTokens: 150 }
        );
        if (r?.text) {
          const j = JSON.parse(r.text) as { instruction?: string };
          if (j.instruction && j.instruction.trim().length >= 3) refined = j.instruction.trim().slice(0, 300);
        }
      } catch {
        /* raw instruction works fine */
      }
      // Image-to-image on the beat's reference: the still itself, or — for an
      // animated beat — the source still its motion was generated from.
      const srcAbs = path.join(dir, b.file);
      const refAbs = b.file.endsWith(".png") && fs.existsSync(srcAbs)
        ? srcAbs
        : fs.existsSync(path.join(dir, `beat${index}.png`))
          ? path.join(dir, `beat${index}.png`)
          : null;
      if (refAbs) {
        img = await editImage(
          fs.readFileSync(refAbs),
          `${refined}. Keep the overall art style, palette, and composition of the image the same. No text, no watermark.`,
          // The film's shape, always (build 44: an edit without one can come
          // back with black bars painted in).
          { aspectRatio: plan.wide ? "16:9" : "9:16" }
        );
      }
      if (!img) img = await generateBackground(`${basePrompt} ${refined}.`);
      instruction = refined;
    }
    if (!img) {
      return NextResponse.json(
        { error: "The picture could not be made just now — the image service did not answer. Try again in a minute." },
        { status: 503 }
      );
    }

    // Swap the beat's visual.
    const newName = `edit${index}_${Date.now() % 100000}.png`;
    fs.writeFileSync(path.join(dir, newName), img);
    // Painted bars never reach the film (build 44): extended, else cropped.
    {
      const { mendLetterbox } = await import("@/lib/server/render");
      await mendLetterbox(path.join(dir, newName), plan.wide === true, `edit #${index}`).catch(() => null);
    }
    const before = { file: b.file, kind: b.kind, prompt: b.prompt };
    b.file = newName;
    b.kind = "image"; // edited visuals render as stills with the Ken Burns move
    if (mode === "prompt") b.prompt = `${basePrompt} ${instruction}.`;

    if (viaMaster) {
      savePlan();
      // Keep the server's own copy of this scene in step where it still has
      // one, so a later server-side cut does not bring the old picture back.
      if (fs.existsSync(path.join(dir, `seg_${b.i}.mp4`))) {
        await renderBeatSegment(dir, plan, b).catch(() => {});
      }
      const job = queueMasterJob(user.email, id);
      return NextResponse.json({ ok: true, beat: { i: b.i, file: b.file }, viaMaster: true, job, message: VIA_MASTER });
    }

    try {
      await renderBeatSegment(dir, plan, b);
      await spliceFilm(dir, plan, outAbs);
    } catch (e) {
      // Nothing was saved: put the scene back as it was so the plan on disk
      // still describes the film on disk.
      Object.assign(b, before);
      await renderBeatSegment(dir, plan, b).catch(() => {});
      return NextResponse.json(
        { error: `The film could not be rebuilt with the new scene (${String(e instanceof Error ? e.message : e).slice(0, 140)}). Nothing was changed.` },
        { status: 500 }
      );
    }
    savePlan();
    // The film's own thumbnail is its key art, not a frame grab: only films
    // that never had composed key art fall back to the first-frame default.
    if (index === 0 && !clip.thumbPath) await extractThumb({ ...clip, userEmail: user.email }).catch(() => {});
    return NextResponse.json({ ok: true, beat: { i: b.i, file: b.file } });
  });

  return done ?? NextResponse.json({ error: FILM_BUSY, code: "busy" }, { status: 409 });
}
