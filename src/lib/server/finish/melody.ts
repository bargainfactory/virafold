/**
 * Public-domain melodies under a chosen moment (build 45) — side job kind `melody`.
 *
 * Input { tune, from, to (seconds), level: "soft" | "medium" } on a READY video
 * of up to 30 minutes. The tune is fitted to the moment, played, given its
 * room, and laid UNDER the film's existing sound inside the moment only
 * (melody-core.ts). The result is a NEW file and a NEW row in the library,
 * titled "<title> (with melody)"; the original file, row and plan folder are
 * only read.
 *
 * Also here: the Play-button previews, rendered once each and kept on disk
 * under data/melodies/.
 */
import fs from "node:fs";
import path from "node:path";
import { bestPlanFor, getClip, insertFinishedCopy, listAllClips, type Clip } from "../db";
import { CustomerError, registerSideJob } from "../side-jobs";
import { clipInputArgs } from "./st-media";
import {
  MAX_FILM_S,
  MAX_WINDOW_S,
  MIN_WINDOW_S,
  isTune,
  mixMelody,
  probeFilm,
  renderPreviewWav,
  tuneInfo,
  type Level,
} from "./melody-core";

const RENDERS = () => path.join(process.cwd(), "data", "renders");
const MELODIES = () => path.join(process.cwd(), "data", "melodies");

export const PAID_ONLY = "Adding a melody is included on paid plans. Upgrade to use it — the quality check and the tune previews stay free.";

export interface MelodyInput {
  tune: string;
  from: number;
  to: number;
  level: Level;
}

/** The request body, checked; words for the person when it is not usable. */
export function parseMelodyInput(b: Record<string, unknown> | null | undefined): MelodyInput | { error: string } {
  const tune = b?.tune;
  if (!isTune(tune)) return { error: "Choose a tune from the list." };
  const from = Number(b?.from);
  const to = Number(b?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) {
    return { error: "Give the moment a start and an end, with the end after the start." };
  }
  if (to - from < MIN_WINDOW_S) return { error: `The moment must be at least ${MIN_WINDOW_S} seconds long — a tune needs room for one phrase.` };
  if (to - from > MAX_WINDOW_S) return { error: `The moment can be at most ${MAX_WINDOW_S / 60} minutes long.` };
  const level = b?.level === "medium" ? "medium" : b?.level === "soft" ? "soft" : null;
  if (!level) return { error: "Choose a level: soft or medium." };
  return { tune, from: Math.round(from * 100) / 100, to: Math.round(to * 100) / 100, level };
}

/** Can a melody go under this video? Asked by the route (to refuse at once, in words) and again by the job. */
export async function melodySource(
  clip: Clip | null,
  input: MelodyInput
): Promise<{ ok: true; abs: string; duration: number; input: string[] } | { ok: false; status: number; error: string }> {
  if (!clip) return { ok: false, status: 404, error: "That video no longer exists." };
  if (clip.status !== "ready" || !clip.outputPath) return { ok: false, status: 400, error: "A melody can only be added to a finished video." };
  const abs = path.join(process.cwd(), clip.outputPath);
  if (!fs.existsSync(abs)) return { ok: false, status: 409, error: "This video's file is no longer on the server. Render or upload it again first." };
  // Opened as MP4 and nothing else, from the local disk (st-media.ts): the
  // video may be a file a helper uploaded.
  const pin = clipInputArgs(abs);
  const film = pin ? await probeFilm(abs, pin) : null;
  if (!pin || !film || !film.hasVideo || !(film.duration > 0)) return { ok: false, status: 409, error: "This video could not be read. Check that it still plays, then try again." };
  if (film.duration > MAX_FILM_S) return { ok: false, status: 400, error: "This video is longer than 30 minutes; a melody can only be added to videos up to 30 minutes." };
  if (input.to > film.duration + 0.25) {
    return { ok: false, status: 400, error: `The moment ends after the video does (the video is ${clock(film.duration)} long).` };
  }
  return { ok: true, abs, duration: film.duration, input: pin };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** "<title> (with melody)", numbered when the customer already has one of that name. */
function copyTitle(email: string, title: string): string {
  const base = `${title.replace(/ \(with melody(?: \d+)?\)$/, "").slice(0, 150)} (with melody`;
  const taken = new Set(listAllClips(email).map((c) => c.title));
  if (!taken.has(`${base})`)) return `${base})`;
  for (let n = 2; n < 100; n++) if (!taken.has(`${base} ${n})`)) return `${base} ${n})`;
  return `${base} ${Date.now()})`;
}

registerSideJob(
  "melody",
  async (job, ctx) => {
    const email = job.userEmail;
    if (bestPlanFor(email) === "Free") throw new CustomerError(PAID_ONLY);
    const input = parseMelodyInput(job.input);
    if ("error" in input) throw new CustomerError(input.error);
    const clip = job.clipId ? getClip(email, job.clipId) : null;
    const src = await melodySource(clip, input);
    if (!src.ok) throw new CustomerError(src.error);
    const film = clip!;
    const info = tuneInfo(input.tune)!;

    const id = `mel-${crypto.randomUUID()}`;
    const workDir = path.join(RENDERS(), `tmp-melody-${job.id}`);
    const part = path.join(workDir, "out.mp4");
    const outAbs = path.join(RENDERS(), `${id}.mp4`);
    fs.mkdirSync(workDir, { recursive: true });
    try {
      const mix = await mixMelody({
        film: src.abs,
        out: part,
        workDir,
        tune: input.tune,
        from: input.from,
        to: Math.min(input.to, src.duration),
        level: input.level,
        input: src.input,
        progress: (done, total, note) => ctx.progress({ done, total, note }),
      });
      // The film may have been deleted while we worked: a copy of a video that is gone helps nobody.
      if (!getClip(email, film.id)) throw new CustomerError("The video was deleted while the melody was being added, so the copy was not kept.");
      fs.renameSync(part, outAbs);
      const title = copyTitle(email, film.title);
      try {
        insertFinishedCopy(email, film, {
          id,
          title,
          reason: `${info.title} laid under ${clock(input.from)}–${clock(input.to)} (${input.level})`,
          outputPath: path.relative(process.cwd(), outAbs),
        });
      } catch (e) {
        fs.rmSync(outAbs, { force: true });
        throw e;
      }
      return {
        clipId: id,
        title,
        tune: input.tune,
        tuneTitle: info.title,
        from: input.from,
        to: input.to,
        level: input.level,
        fit: mix.fit,
        before: mix.before,
        after: mix.after,
        tuneLufs: mix.tuneLufs,
        lowered: mix.lowered,
        summary: `“${title}” is in your library. Your original video is unchanged.`,
      };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  },
  { doneTitle: "Your video with the melody is ready" }
);

// ───────────────────────────── previews ─────────────────────────────

declare global {
  var __virafoldMelodyPreviews: Map<string, Promise<string>> | undefined;
}

/**
 * The Play-button preview of a tune: a short WAV, rendered once (about a
 * second of work, in plain JS — no ffmpeg) and kept under data/melodies/.
 * Two people pressing Play on a new tune at once share the one render.
 */
export function previewFile(tune: string): Promise<string> {
  if (!isTune(tune)) return Promise.reject(new Error("Unknown tune."));
  const file = path.join(MELODIES(), `preview-${tune}-v1.wav`);
  if (fs.existsSync(file)) return Promise.resolve(file);
  const flights = (globalThis.__virafoldMelodyPreviews ??= new Map());
  const running = flights.get(tune);
  if (running) return running;
  const p = (async () => {
    const wav = await renderPreviewWav(tune);
    fs.mkdirSync(MELODIES(), { recursive: true });
    const tmp = `${file}.${process.pid}.part`;
    fs.writeFileSync(tmp, wav);
    fs.renameSync(tmp, file);
    return file;
  })().finally(() => flights.delete(tune));
  flights.set(tune, p);
  return p;
}
