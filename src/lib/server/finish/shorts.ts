/**
 * Shorts from a finished video (build 45) — side job kind `shorts`.
 *
 * Input { count 1–5, seconds 20–60, layout "fit" | "fill" } on a READY
 * landscape video. Each Short is cut to its own file (data/renders/<id>.mp4,
 * 1080x1920, 30 fps, H.264 yuv420p + AAC) and gets its own row in the library,
 * so it can be previewed, downloaded, scheduled and given a thumbnail like
 * any other video. The film itself and its plan folder are only read.
 *
 * The moments come from shorts-plan.ts: sentence-accurate when the words and
 * their timings are known (a script film's plan.json; the transcript of an
 * uploaded recording that was captioned), otherwise evenly spread and moved
 * onto silences.
 */
import fs from "node:fs";
import path from "node:path";
import { bestPlanFor, getClip, getProjectMedia, insertFinishedClip, listAllClips, type Clip } from "../db";
import { hookBeatOf } from "../opening";
import { CustomerError, registerSideJob } from "../side-jobs";
import { clipInputArgs, probeMedia, runFf, type MediaInfo } from "./st-media";
import {
  SHORTS_LAYOUTS,
  SHORTS_LIMITS,
  parseSilences,
  pickShorts,
  shortsArgs,
  shortsWatermarkAss,
  type PickBeat,
  type PickSilence,
  type PickWord,
  type ShortsLayout,
  type ShortWindow,
} from "./shorts-plan";

const RENDERS = () => path.join(process.cwd(), "data", "renders");
/** One Short is at most 60 s of 1080x1920 encode: ten minutes means something is wrong. */
const CUT_TIMEOUT_MS = 10 * 60 * 1000;

export interface ShortsInput {
  count: number;
  seconds: number;
  layout: ShortsLayout;
}

/** The request body, checked; a message for the person when it is not usable. */
export function parseShortsInput(b: Record<string, unknown> | null | undefined): ShortsInput | { error: string } {
  const count = Number(b?.count);
  const seconds = Number(b?.seconds);
  const layout = String(b?.layout ?? "");
  if (!Number.isInteger(count) || count < SHORTS_LIMITS.minCount || count > SHORTS_LIMITS.maxCount) {
    return { error: `Choose between ${SHORTS_LIMITS.minCount} and ${SHORTS_LIMITS.maxCount} Shorts.` };
  }
  if (!Number.isFinite(seconds) || seconds < SHORTS_LIMITS.minSeconds || seconds > SHORTS_LIMITS.maxSeconds) {
    return { error: `A Short can be ${SHORTS_LIMITS.minSeconds} to ${SHORTS_LIMITS.maxSeconds} seconds long.` };
  }
  if (!(SHORTS_LAYOUTS as readonly string[]).includes(layout)) return { error: "Choose a layout: fit or fill." };
  return { count, seconds: Math.round(seconds), layout: layout as ShortsLayout };
}

/**
 * Is this video one Shorts can be cut from? Used by the route (to refuse at
 * once, in words) and again by the job (the film may have changed since).
 */
export async function shortsSource(
  clip: Clip | null
): Promise<{ ok: true; abs: string; info: MediaInfo; input: string[] } | { ok: false; status: number; error: string }> {
  if (!clip) return { ok: false, status: 404, error: "That video no longer exists." };
  if (clip.status !== "ready" || !clip.outputPath) {
    return { ok: false, status: 400, error: "Shorts can be cut once the video has finished rendering." };
  }
  const abs = path.join(process.cwd(), clip.outputPath);
  if (!fs.existsSync(abs)) return { ok: false, status: 404, error: "The video file is no longer on the server." };
  // A library video is opened as MP4 and nothing else, from the local disk
  // (it may be a file a helper uploaded): every pass below uses `input`.
  const input = clipInputArgs(abs);
  const info = input ? await probeMedia(abs, input) : null;
  if (!input || !info || !info.duration) return { ok: false, status: 422, error: "The video file could not be read. Try again in a minute." };
  if (info.width <= info.height) {
    return { ok: false, status: 422, error: "This video is already vertical. Shorts are cut from landscape (wide) videos." };
  }
  if (info.duration < SHORTS_LIMITS.minSeconds) {
    return { ok: false, status: 422, error: `This video is shorter than ${SHORTS_LIMITS.minSeconds} seconds — there is nothing to cut a Short from.` };
  }
  return { ok: true, abs, info, input };
}

interface PlanLike {
  duration?: number;
  lead?: number;
  tail?: number;
  words?: PickWord[];
  beats?: { i: number; text: string; start: number; dur: number }[];
}

/**
 * What is known about where the words fall, in film seconds. A plan is used
 * only when its timeline is the file's (within 2.5 s): a film re-cut by hand
 * after its plan was written would otherwise be cut mid-word with confidence.
 */
export function timingsFor(
  clip: Clip & { userEmail?: string },
  email: string,
  fileDuration: number
): { words: PickWord[]; beats: PickBeat[]; turn: number | null } | null {
  if (clip.kind === "script") {
    let plan: PlanLike;
    try {
      plan = JSON.parse(fs.readFileSync(path.join(RENDERS(), `plan-${clip.id}`, "plan.json"), "utf8")) as PlanLike;
    } catch {
      return null;
    }
    const lead = Number(plan.lead ?? 0);
    const story = Number(plan.duration ?? 0);
    if (!story || !Array.isArray(plan.words) || !plan.words.length) return null;
    if (Math.abs(lead + story + Number(plan.tail ?? 0) - fileDuration) > 2.5) return null;
    const planBeats = Array.isArray(plan.beats) ? plan.beats : [];
    const hookI = clip.script ? hookBeatOf(clip.script, planBeats) : null;
    return {
      words: plan.words.map((w) => ({ w: String(w.w ?? ""), s: lead + Number(w.s), e: lead + Number(w.e) })),
      beats: planBeats.map((b) => ({ start: lead + b.start, end: lead + b.start + b.dur, hook: b.i === hookI })),
      turn: lead + story * 0.7,
    };
  }
  // A recording that was captioned whole: the file plays on the source's own timeline.
  if (clip.kind === "caption" && clip.projectId) {
    const media = getProjectMedia(email, clip.projectId);
    if (!media?.words?.length) return null;
    if (media.durationSec && Math.abs(media.durationSec - fileDuration) > 2.5) return null;
    return { words: media.words.map((w) => ({ w: w.w, s: w.s, e: w.e })), beats: [], turn: null };
  }
  return null;
}

async function silencesOf(abs: string, duration: number, input: readonly string[]): Promise<PickSilence[]> {
  const r = await runFf(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-v", "info", "-vn", ...input, "-i", abs, "-af", "silencedetect=noise=-35dB:d=0.35", "-threads", "2", "-f", "null", "-"],
    undefined,
    5 * 60 * 1000
  );
  return r.code === 0 ? parseSilences(r.err, duration) : [];
}

/** "<film> — Short N": numbering carries on from the Shorts this film already has. */
function titleBase(email: string, filmTitle: string): { base: string; next: number } {
  const base = `${filmTitle.trim().slice(0, 100)} — Short `;
  let max = 0;
  for (const c of listAllClips(email)) {
    if (!c.title.startsWith(base)) continue;
    const n = Number(/^(\d+)/.exec(c.title.slice(base.length))?.[1] ?? 0);
    if (n > max) max = n;
  }
  return { base, next: max + 1 };
}

registerSideJob(
  "shorts",
  async (job, ctx) => {
    const email = job.userEmail;
    const parsed = parseShortsInput(job.input);
    if ("error" in parsed) throw new CustomerError(parsed.error);
    const clip = job.clipId ? getClip(email, job.clipId) : null;
    const src = await shortsSource(clip);
    if (!src.ok) throw new CustomerError(src.error);
    const film = clip!;

    ctx.progress({ done: 0, total: parsed.count, note: "Choosing the moments" });
    const timed = timingsFor(film, email, src.info.duration);
    const silences = !timed && src.info.hasAudio ? await silencesOf(src.abs, src.info.duration, src.input) : [];
    const windows: ShortWindow[] = pickShorts({
      duration: src.info.duration,
      count: parsed.count,
      seconds: parsed.seconds,
      words: timed?.words,
      beats: timed?.beats,
      turn: timed?.turn,
      silences,
    });
    if (!windows.length) {
      throw new CustomerError("We could not find a stretch of this video long enough for a Short. Try a shorter length.");
    }

    let watermark = false;
    try {
      watermark = bestPlanFor(email) === "Free"; // the clip renderer's rule (render.ts needsWatermark)
    } catch {
      watermark = false;
    }
    const jobDir = path.join(RENDERS(), `tmp-shorts-${job.id}`);
    fs.mkdirSync(jobDir, { recursive: true });
    const { base, next } = titleBase(email, film.title);
    const made: { id: string; title: string; start: number; end: number; seconds: number; snap: string }[] = [];
    let lastErr = "";
    try {
      if (watermark) fs.writeFileSync(path.join(jobDir, "wm.ass"), shortsWatermarkAss(SHORTS_LIMITS.maxSeconds), "utf8");
      for (let k = 0; k < windows.length; k++) {
        const w = windows[k];
        ctx.progress({ done: k, total: windows.length, note: `Cutting Short ${k + 1} of ${windows.length}` });
        const id = `short-${crypto.randomUUID()}`;
        const part = path.join(jobDir, `${id}.mp4`);
        const outAbs = path.join(RENDERS(), `${id}.mp4`);
        const r = await runFf(
          "ffmpeg",
          shortsArgs({ src: src.abs, out: part, start: w.start, end: w.end, layout: parsed.layout, hasAudio: src.info.hasAudio, assFile: watermark ? "wm.ass" : null, input: src.input }),
          jobDir,
          CUT_TIMEOUT_MS
        );
        const got = r.code === 0 && fs.existsSync(part) ? await probeMedia(part) : null;
        if (!got || got.width !== 1080 || got.height !== 1920 || got.duration < 1) {
          lastErr = r.timedOut ? "took too long" : r.err.includes("ENOENT") ? "ffmpeg is not installed" : r.err.slice(-200);
          console.error(`[shorts] ${job.id} short ${k + 1} failed: ${lastErr}`);
          fs.rmSync(part, { force: true });
          continue;
        }
        fs.renameSync(part, outAbs);
        // The library's poster: a frame a second in (frame zero can be mid-cut).
        const thumbAbs = path.join(RENDERS(), `${id}-thumb.jpg`);
        const t = await runFf(
          "ffmpeg",
          ["-y", "-v", "error", "-ss", Math.min(1, got.duration / 2).toFixed(2), "-i", outAbs, "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "3", "-threads", "2", thumbAbs],
          jobDir,
          60_000
        );
        const title = `${base}${next + made.length}`;
        insertFinishedClip(email, {
          id,
          title,
          startSec: w.start,
          endSec: w.end,
          reason: `Cut from "${film.title}" — ${w.why.join(", ")}.`,
          style: film.style || "bold",
          lang: film.lang || "en",
          outputPath: path.relative(process.cwd(), outAbs),
          thumbPath: t.code === 0 && fs.existsSync(thumbAbs) ? path.relative(process.cwd(), thumbAbs) : null,
        });
        made.push({ id, title, start: w.start, end: w.end, seconds: Math.round(got.duration * 10) / 10, snap: w.snap });
      }
    } finally {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
    if (!made.length) throw new CustomerError("The Shorts could not be cut this time. Nothing was changed — please try again.");
    ctx.progress({ done: windows.length, total: windows.length, note: "Done" });
    const n = made.length;
    return {
      clips: made,
      asked: parsed.count,
      layout: parsed.layout,
      // How the cuts were placed: on sentences, on silences, or evenly.
      cutOn: timed ? "words" : made.some((m) => m.snap === "silence") ? "silence" : "even",
      watermark,
      summary:
        `${n} Short${n === 1 ? "" : "s"} from "${film.title}" ${n === 1 ? "is" : "are"} in your Clips, ready to download or schedule.` +
        (windows.length < parsed.count ? ` (You asked for ${parsed.count}; the video had room for ${windows.length}.)` : "") +
        (n < windows.length ? ` ${windows.length - n} could not be cut — you can run it again.` : ""),
    };
  },
  { doneTitle: "Your Shorts are ready" }
);
