/**
 * Quality check before publishing (build 45) — side job kind `quality`.
 *
 * Measures the FINISHED FILE of any ready video the customer owns (a film we
 * rendered, a clip, an upload that was captioned) and stores a structured
 * report as the job's result. A script film whose editing files are still on
 * the server also gets its captions compared with its script. No model is
 * called anywhere, so the check is free and every plan may run it.
 *
 * The measuring itself is in quality-core.ts; this file only finds the file,
 * hands over the plan (read only — the plan folder is never touched) and
 * registers the job.
 */
import fs from "node:fs";
import path from "node:path";
import { getClip, type Clip } from "../db";
import { detectLetterbox } from "../letterbox";
import { CustomerError, registerSideJob } from "../side-jobs";
import { analyzeFile, type AnalyzeDeps } from "./quality-core";
import { clipInputArgs } from "./st-media";

/** The finished file of a ready video, or the words to tell the customer why there is none. */
export function qualitySource(clip: Clip | null): { ok: true; abs: string } | { ok: false; status: number; error: string } {
  if (!clip) return { ok: false, status: 404, error: "That video no longer exists." };
  if (clip.status !== "ready" || !clip.outputPath) {
    return { ok: false, status: 400, error: "Only a finished video can be checked. Wait until this one is ready." };
  }
  const abs = path.join(process.cwd(), clip.outputPath);
  if (!fs.existsSync(abs)) {
    return { ok: false, status: 409, error: "This video's file is no longer on the server, so there is nothing to check. Render or upload it again." };
  }
  return { ok: true, abs };
}

/** A script film's plan, when its editing files are still here (they are kept for 30 days). */
function planOf(clip: Clip): AnalyzeDeps["plan"] {
  // Captions are compared word by word, which only means something for a
  // language written with spaces; dubs also caption what was heard, not the script.
  if ((clip.lang || "en") !== "en") return null;
  try {
    const p = path.join(process.cwd(), "data", "renders", `plan-${clip.id}`, "plan.json");
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8")) as AnalyzeDeps["plan"];
  } catch {
    return null;
  }
}

registerSideJob(
  "quality",
  async (job, ctx) => {
    const clip = job.clipId ? getClip(job.userEmail, job.clipId) : null;
    const src = qualitySource(clip);
    if (!src.ok) throw new CustomerError(src.error);
    // Opened as MP4 and nothing else, from the local disk (st-media.ts): the
    // video may be a file a helper uploaded.
    const input = clipInputArgs(src.abs);
    if (!input) throw new CustomerError("This video's file could not be read as a video, so there is nothing to check. Render or upload it again.");
    const report = await analyzeFile(src.abs, {
      input,
      detectBars: detectLetterbox,
      plan: planOf(clip!),
      qaNote: clip!.qaNote,
      progress: (p) => ctx.progress(p),
    });
    return { ...report, title: clip!.title } as unknown as Record<string, unknown>;
  },
  { doneTitle: "Your quality report is ready" }
);
