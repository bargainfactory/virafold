/**
 * Clip rendering: ffmpeg turns a stored source video + word timestamps into a
 * 1080x1920 vertical clip with burned-in captions (libass).
 *
 * Design constraints:
 * - CPU-bound on a small VPS → a single in-process worker renders one clip at
 *   a time off the DB queue; the scheduler tick re-kicks it after restarts.
 * - The .ass subtitle file sits in a per-job temp dir and ffmpeg runs with
 *   cwd there, so the filtergraph references a bare filename — no path
 *   escaping issues on either Windows (drive colons) or Linux.
 * - No ffmpeg installed (e.g. a fresh dev box) fails the job with a clear
 *   message instead of crashing anything.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  bestPlanFor,
  getProjectMedia,
  insertNotification,
  listQueuedClips,
  updateClip,
  type Clip,
  type TranscriptWord,
} from "./db";
import { estimateWords } from "./clips";
import {
  countFormLines,
  deniedByDirection,
  designGlows,
  designIsWaistUp,
  formFor,
  formRegistryKey,
  isGodName,
  isStagedOnly,
  oneEntryPerFigure,
  parseForms,
  plainCastName,
  ageOfDesign,
  castFromScript,
  referenceBrief,
  sameAge,
  scriptCastLines,
  stagedByDirection,
  withoutFormNotes,
  wordIn,
  type StoryForm,
} from "./story-forms";
import { galleryGet, galleryPut, pictureCueOf, setGalleryLetterboxCheck, stripCue, type PictureCue } from "./picture-cues";
import { isLetterboxed } from "./letterbox";
import type { LipLine } from "./lip-sync";
// DRAFT-CUT (docs/draft-cut.md): every draft switch in this file is marked DRAFT-CUT.
import { draftMarkAss, draftRes, openVoiceBank, promotionLine, voiceKey, VOICE_BANK_DIR } from "./draft-cut";
// The per-language table (lang.ts): everything the renderer knows
// about a film's spoken language is read from it.
import { hasLang, langOf, spreadWords, type LangSpec } from "./lang";
import {
  BLOOM_RE,
  DOLLY_RE,
  EMPTY_PICTURE,
  GRADE_FILTERS,
  TITLE_FRAMES,
  buildColdOpen,
  channelFont,
  channelThumbArgs,
  fitClipTiming,
  heroRanking,
  emptyMotionOf,
  hookBeatOf,
  isEmptyPicture,
  isEndCardBeat,
  isSeriesPlan,
  markSecondFramings,
  openTitle,
  positiveClauses,
  reframeFilter,
  setLetterboxCheck,
  stillHookArgs,
  thumbTextSize,
  thumbWordsOf,
  type ColdOpen,
} from "./opening";

// Painted letterbox bars (build 44, letterbox.ts): no hero of a thumbnail or
// cold open, and no gallery picture, may carry them.
setLetterboxCheck(isLetterboxed);
setGalleryLetterboxCheck(isLetterboxed);

export const CAPTION_STYLES = ["bold", "neon", "clean"] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number];

const RENDERS_DIR = path.join(process.cwd(), "data", "renders");

/**
 * [[...]] inside a script line is a silent stage direction: the painter and
 * the animator read it, the voice never speaks it, and because captions come
 * from the spoken audio's alignment they never show it either.
 */
export function spokenOf(s: string): string {
  return s.replace(/\[\[[^\]]*\]\]/g, " ").replace(/\s{2,}/g, " ").trim();
}
// `Music: NAME.` in a direction starts a section of the composed score
// (music.ts). The painter must never read it, or instruments get painted.
const forPainter = (body: string) =>
  stripCue(body).replace(/\bMusic:\s*[A-Za-z][A-Za-z' -]{1,38}?\s*(?:[.;]|$)/g, " ").replace(/\s{2,}/g, " ").trim();
/** The directions themselves, joined for appending to an art/motion prompt. */
export function directionOf(s: string): string {
  // A picture cue's own word and key (SHOW:, RECALL key, AHEAD key:, KEEP key:)
  // say where the picture comes from; the painter reads only the rest.
  return (s.match(/\[\[([^\]]*)\]\]/g) ?? []).map((m) => forPainter(m.slice(2, -2))).filter(Boolean).join(". ");
}
/** Prompt-side text: directions inlined as plain words, brackets dropped. */
const promptTextOf = (s: string) =>
  s.replace(/\[\[([^\]]*)\]\]/g, (_m, body: string) => ` ${forPainter(body)} `).replace(/\s{2,}/g, " ").trim();

/** Brand watermark as an ASS style + full-length event — libass is proven on
 *  every box we run on, unlike drawtext's fontconfig dependence. Free-plan
 *  renders carry it; any paid plan removes it (the pricing page's promise). */
function withWatermark(ass: string, dims: { w: number; h: number }, duration: number): string {
  const wmSize = Math.max(14, Math.round(dims.h * 0.024));
  const m = Math.max(10, Math.round(dims.h * 0.012));
  const out = ass.replace(
    "\n\n[Events]",
    `\nStyle: WM,DejaVu Sans,${wmSize},&H50FFFFFF,&H50FFFFFF,&H60000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,3,${m},${m},${m},1\n\n[Events]`
  );
  return out + `Dialogue: 1,${fmtAssTime(0)},${fmtAssTime(duration)},WM,,0,0,0,,virafold.ai\n`;
}

/** Renders for Free-plan users carry the watermark. */
function needsWatermark(email: string): boolean {
  try {
    return bestPlanFor(email) === "Free";
  } catch {
    return false;
  }
}

function fmtAssTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${rest}`;
}

function assEscape(text: string): string {
  return text.replace(/[{}\\]/g, "").replace(/\s+/g, " ").trim();
}

export const CAPTION_POSITIONS = ["top", "middle", "bottom"] as const;
export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];

export const CROP_FOCUSES = ["left", "center", "right"] as const;
export type CropFocus = (typeof CROP_FOCUSES)[number];

// &HAABBGGRR — libass color order. DejaVu Sans ships with the server's ffmpeg
// (fontconfig falls back sensibly where it doesn't exist). MarginV/Alignment
// are composed per caption position — talking-head clips want captions off
// the speaker's face. Sizes are authored for a 1080x1920 canvas and scaled
// by PlayRes height for other frames (the caption-only mode keeps the
// source's own dimensions).
const STYLE_BASE: Record<
  CaptionStyle,
  {
    size: number;
    colors: string;
    bold: number;
    outline: number;
    shadow: number;
    bottomMarginV: number;
    wordsPerChunk: number;
    upper: boolean;
  }
> = {
  bold: {
    size: 96,
    colors: "&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000",
    bold: 1,
    outline: 7,
    shadow: 0,
    bottomMarginV: 640,
    wordsPerChunk: 3,
    upper: true,
  },
  neon: {
    size: 88,
    colors: "&H00FFFFFF,&H00FFFFFF,&H00F755A8,&H80000000",
    bold: 1,
    outline: 5,
    shadow: 2,
    bottomMarginV: 640,
    wordsPerChunk: 3,
    upper: false,
  },
  clean: {
    size: 64,
    colors: "&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000",
    bold: 0,
    outline: 3,
    shadow: 0,
    bottomMarginV: 260,
    wordsPerChunk: 4,
    upper: false,
  },
};

export interface PlayRes {
  w: number;
  h: number;
}

function styleLine(style: CaptionStyle, position: CaptionPosition, res: PlayRes): string {
  const base = STYLE_BASE[style] ?? STYLE_BASE.bold;
  const k = res.h / 1920;
  const size = Math.max(18, Math.round(base.size * k));
  const outline = Math.max(1, Math.round(base.outline * k));
  const shadow = Math.round(base.shadow * k);
  const marginLR = Math.round(60 * k);
  // ASS numpad alignment: 8 = top-center, 5 = middle-center, 2 = bottom-center.
  // Portrait "bottom" rides high to clear the Shorts UI; landscape is a
  // cinema frame, so bottom means a true subtitle margin near the edge.
  const wide = res.w > res.h;
  const [align, marginV] =
    position === "top"
      ? [8, Math.round((wide ? 90 : 140) * k)]
      : position === "middle"
        ? [5, 0]
        : [2, wide ? Math.round(64 * (res.h / 1080)) : Math.round(base.bottomMarginV * k)];
  return `Style: Default,DejaVu Sans,${size},${base.colors},${base.bold},0,0,0,100,100,0,0,1,${outline},${shadow},${align},${marginLR},${marginLR},${marginV},1`;
}

/** Build the .ass subtitle document for one clip window. */
export function buildAss(
  words: TranscriptWord[],
  clipStart: number,
  clipEnd: number,
  style: CaptionStyle,
  position: CaptionPosition = "bottom",
  res: PlayRes = { w: 1080, h: 1920 }
): string {
  const cfg = STYLE_BASE[style] ?? STYLE_BASE.bold;
  const inRange = words.filter((w) => w.e > clipStart && w.s < clipEnd);

  // Dialogue speakers each get a caption tint (ASS colors are &HBBGGRR) so
  // kids can track who's talking even on mute; narration stays style-default.
  const SPEAKER_TINTS = ["3CB6F2", "F0D75A", "D26AF0", "A8E07F"];

  const events: string[] = [];
  let chunk: TranscriptWord[] = [];
  const flush = () => {
    if (!chunk.length) return;
    const start = Math.max(0, chunk[0].s - clipStart);
    const end = Math.min(clipEnd - clipStart, chunk[chunk.length - 1].e - clipStart);
    // A word straddling the segment boundary leaves a tail of a frame or two
    // in the next segment — shown, it is a caption that flashes and vanishes.
    if (end - start >= 0.08) {
      if (chunk[0].k) {
        // Sing-along karaoke: song words fill word-by-word as they're sung
        // (ASS \k sweeps SecondaryColour → PrimaryColour), slightly enlarged,
        // gold on white — kids can sing along like a bouncing ball.
        const parts = chunk.map((w, j) => {
          const next = chunk[j + 1];
          const cs = Math.max(1, Math.round(((next ? next.s : w.e) - w.s) * 100));
          let t = assEscape(w.w);
          if (cfg.upper) t = t.toUpperCase();
          return `{\\k${cs}}${t}${j < chunk.length - 1 ? " " : ""}`;
        });
        events.push(
          `Dialogue: 0,${fmtAssTime(start)},${fmtAssTime(end)},Default,,0,0,0,,{\\fscx118\\fscy118}{\\1c&H3CD7F0&}{\\2c&HFFFFFF&}${parts.join("")}`
        );
      } else {
        let text = assEscape(chunk.map((w) => w.w).join(" "));
        if (cfg.upper) text = text.toUpperCase();
        if (text) {
          const sp = chunk[0].sp;
          const tint =
            sp !== undefined ? `{\\1c&H${SPEAKER_TINTS[sp % SPEAKER_TINTS.length]}&}` : "";
          events.push(
            `Dialogue: 0,${fmtAssTime(start)},${fmtAssTime(end)},Default,,0,0,0,,${tint}${text}`
          );
        }
      }
    }
    chunk = [];
  };
  // Landscape features read like cinema subtitles: wider caption lines than
  // the punchy 3-word chunks tuned for vertical Shorts.
  const chunkWords = res.w > res.h ? cfg.wordsPerChunk + 3 : cfg.wordsPerChunk;
  for (const w of inRange) {
    // A speaker change always starts a fresh caption — including the change
    // from a tinted cast voice back to the untinted narrator, which otherwise
    // rides along in the cast member's colour — and song words never share a
    // caption with spoken ones (karaoke chunks).
    if (chunk.length && w.sp !== chunk[chunk.length - 1].sp) flush();
    if (chunk.length && (w.k ? 1 : 0) !== (chunk[chunk.length - 1].k ? 1 : 0)) flush();
    chunk.push(w);
    const dur = chunk[chunk.length - 1].e - chunk[0].s;
    if (chunk.length >= chunkWords || dur >= (res.w > res.h ? 3.2 : 2.2)) flush();
  }
  flush();

  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${res.w}`,
    `PlayResY: ${res.h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    styleLine(style, position, res),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

/**
 * Plain SRT closed captions from word timings (offset = the title-card lead),
 * grouped into ~7-word cues — uploaded to YouTube alongside the published
 * video so the burned-in captions get a real, searchable caption track too.
 */
export function srtFromWords(words: TranscriptWord[], offset = 0): string {
  const fmt = (t: number) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor(ms / 60000) % 60;
    const s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
  };
  const cues: string[] = [];
  let chunk: TranscriptWord[] = [];
  const flush = () => {
    if (!chunk.length) return;
    const text = chunk.map((w) => w.w).join(" ").trim();
    if (text) {
      cues.push(
        `${cues.length + 1}\n${fmt(chunk[0].s + offset)} --> ${fmt(chunk[chunk.length - 1].e + offset)}\n${text}\n`
      );
    }
    chunk = [];
  };
  for (const w of words) {
    if (chunk.length && w.sp !== undefined && w.sp !== chunk[chunk.length - 1].sp) flush();
    chunk.push(w);
    if (chunk.length >= 7 || chunk[chunk.length - 1].e - chunk[0].s >= 3.2) flush();
  }
  flush();
  return cues.join("\n");
}

/** Video frame dimensions via ffprobe; null when unreadable. */
export async function probeDims(absPath: string): Promise<PlayRes | null> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height",
          "-of",
          "csv=p=0",
          absPath,
        ],
        { windowsHide: true }
      );
    } catch {
      resolve(null);
      return;
    }
    child.stdout?.on("data", (d) => (out += String(d)));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      const [w, h] = out.trim().split(",").map((n) => parseInt(n, 10));
      resolve(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null);
    });
  });
}

/**
 * Caption-only render: the source video returned uncut at its own size with
 * captions burned in — the most-searched feature in the space, and for this
 * pipeline just a render mode that skips the crop. Optional watermark for
 * the anonymous free tool.
 */
export async function renderCaptionOnly(
  srcAbs: string,
  words: TranscriptWord[],
  style: CaptionStyle,
  position: CaptionPosition,
  outAbs: string,
  opts: { watermark?: boolean } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const dims = (await probeDims(srcAbs)) ?? { w: 1920, h: 1080 };
  const duration = (await probeDuration(srcAbs)) ?? 0;
  if (!duration) return { ok: false, error: "could not read the video" };

  const jobDir = path.join(RENDERS_DIR, `tmp-cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(jobDir, { recursive: true });
  try {
    let ass = buildAss(words, 0, duration, style, position, dims);
    if (opts.watermark) ass = withWatermark(ass, dims, duration);
    fs.writeFileSync(path.join(jobDir, "subs.ass"), ass, "utf8");
    const vf = "ass=subs.ass";
    const res = await run(
      "ffmpeg",
      [
        "-y",
        "-i",
        srcAbs,
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        outAbs,
      ],
      jobDir
    );
    if (res.code !== 0 || !fs.existsSync(outAbs) || fs.statSync(outAbs).size === 0) {
      return {
        ok: false,
        error: res.err.includes("ENOENT")
          ? "ffmpeg is not installed on this server"
          : `render failed: ${res.err.slice(-200)}`,
      };
    }
    return { ok: true };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

function run(cmd: string, args: string[], cwd?: string): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    let err = "";
    let child;
    try {
      // Renders are CPU-bound; deprioritize them on the shared box so live
      // web requests always win the scheduler.
      const [bin, argv] =
        process.platform === "win32" ? [cmd, args] : ["nice", ["-n", "15", cmd, ...args]];
      child = spawn(bin, argv, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, err: String(e) });
      return;
    }
    child.stderr?.on("data", (d) => {
      err += String(d);
      if (err.length > 8000) err = err.slice(-8000);
    });
    child.on("error", (e) => resolve({ code: -1, err: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? -1, err }));
  });
}

/** Media duration via ffprobe; null when unavailable. */
export async function probeDuration(absPath: string): Promise<number | null> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", absPath],
        { windowsHide: true }
      );
    } catch {
      resolve(null);
      return;
    }
    child.stdout?.on("data", (d) => (out += String(d)));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      const n = parseFloat(out.trim());
      resolve(Number.isFinite(n) && n > 0 ? n : null);
    });
  });
}

/**
 * A video's frame count (packets, read to the end) and frame rate — what the
 * slow-to-fit rule needs: a container's duration can round a short animated
 * clip up past the scene it has to fill. Null when unavailable.
 */
async function probeVideoTiming(absPath: string): Promise<{ frames: number; rate: number } | null> {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(
        "ffprobe",
        ["-v", "error", "-select_streams", "v:0", "-count_packets",
         "-show_entries", "stream=r_frame_rate,nb_read_packets", "-of", "csv=p=0", absPath],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
      );
    } catch {
      resolve(null);
      return;
    }
    child.stdout?.on("data", (d) => (out += String(d)));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      const parts = out.trim().split(/[,\s]+/);
      const r = parts.find((p) => p.includes("/"));
      const n = Number(parts.find((p) => /^\d+$/.test(p)));
      const rate = r ? Number(r.split("/")[0]) / Number(r.split("/")[1]) : NaN;
      resolve(Number.isFinite(rate) && rate > 0 && n > 0 ? { frames: n, rate } : null);
    });
  });
}

/**
 * Exact DECODED length of an audio file, by counting the samples it decodes to.
 * A container's duration over-reports any MP3 that carries encoder-delay
 * metadata — every ElevenLabs line decodes ~40ms shorter than ffprobe says —
 * and the dialogue stitch concatenates decoded audio. A timeline summed from
 * container durations therefore slid one MP3 frame later than the voice per
 * line: picture cuts landed over a second late by the end of an 8-minute film
 * (2.4s on a 13-minute one). Timelines must be summed from this, never from
 * probeDuration.
 */
async function decodedDuration(absPath: string): Promise<number | null> {
  return new Promise((resolve) => {
    let bytes = 0;
    let child: ReturnType<typeof spawn>;
    try {
      // stdin and stderr are discarded, never piped. Nothing here reads them,
      // and a file damaged all the way through makes ffmpeg log an error per
      // frame: an unread stderr pipe fills at 64KB, ffmpeg blocks on the write,
      // "close" never fires — and with renders running one at a time that
      // would stall the whole queue after the TTS money is already spent.
      child = spawn(
        "ffmpeg",
        ["-nostdin", "-v", "error", "-i", absPath, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
      );
    } catch {
      resolve(null);
      return;
    }
    // One line decodes in a fraction of a second. A decode still running after
    // two minutes is stuck: stop it and let the caller fall back to the
    // container duration rather than wait forever.
    const guard = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      resolve(null);
    }, 120_000);
    child.stdout?.on("data", (d: Buffer) => (bytes += d.length));
    child.on("error", () => {
      clearTimeout(guard);
      resolve(null);
    });
    // 8kHz mono s16 = 16000 bytes per second.
    child.on("close", (code) => {
      clearTimeout(guard);
      resolve(code === 0 && bytes > 0 ? bytes / 16000 : null);
    });
  });
}

/**
 * Bolt-style tight cut: the speech runs inside the clip window, silences
 * longer than GAP removed, PAD kept around each run so words never clip.
 * Returns null when there's nothing worth cutting (or no usable words) —
 * the render then proceeds untouched.
 */
// 0.5s keeps natural breath pauses and only removes true dead air — tighter
// values made normal speech feel like it was skipping.
const TIGHT_GAP = 0.5;
const TIGHT_PAD = 0.12;

function tightSegments(
  words: TranscriptWord[],
  start: number,
  end: number
): { a: number; b: number }[] | null {
  const inWin = words
    .filter((w) => w.e > start && w.s < end)
    .sort((x, y) => x.s - y.s);
  if (inWin.length < 3) return null;

  const runs: { a: number; b: number }[] = [];
  let cur = { a: inWin[0].s, b: inWin[0].e };
  for (let i = 1; i < inWin.length; i++) {
    const w = inWin[i];
    if (w.s - cur.b > TIGHT_GAP) {
      runs.push(cur);
      cur = { a: w.s, b: w.e };
    } else {
      cur.b = Math.max(cur.b, w.e);
    }
  }
  runs.push(cur);

  // Pad, clamp to the window, merge any overlaps padding created.
  const padded = runs.map((r) => ({
    a: Math.max(start, r.a - TIGHT_PAD),
    b: Math.min(end, r.b + TIGHT_PAD),
  }));
  const merged: { a: number; b: number }[] = [];
  for (const r of padded) {
    const last = merged[merged.length - 1];
    if (last && r.a <= last.b + 0.01) last.b = Math.max(last.b, r.b);
    else merged.push({ ...r });
  }

  const kept = merged.reduce((s, r) => s + (r.b - r.a), 0);
  const removed = end - start - kept;
  // Below a quarter second the cut isn't worth a re-timed caption track.
  if (removed < 0.25 || kept < 1) return null;
  return merged;
}

/** Absolute time → its position on the tightened timeline (window-relative
 *  removal compressed out). Times inside a removed gap snap to the gap edge. */
function compressTime(t: number, segs: { a: number; b: number }[]): number {
  let out = 0;
  for (const s of segs) {
    if (t <= s.a) return out;
    out += Math.min(t, s.b) - s.a;
    if (t <= s.b) return out;
  }
  return out;
}

/**
 * The clip render recipe — extracted pure so the regression route exercises
 * the EXACT production filter construction (the VFR-stutter bug lived here;
 * a replica test would have passed while the real path failed).
 */
export function buildClipRenderPlan(opts: {
  srcAbs: string;
  outAbs: string;
  startSec: number;
  endSec: number;
  words: TranscriptWord[];
  style: CaptionStyle;
  position: CaptionPosition;
  focus: string;
  tight: boolean;
  watermark: boolean;
}): { args: string[]; ass: string; effDur: number; cut: boolean } {
  // Tight cut (default on): drop dead air >0.5s inside the clip window —
  // the retention tactic from the Mathis Bolt playbook. Captions are
  // re-timed onto the compressed timeline so they stay in sync.
  const segs = opts.tight ? tightSegments(opts.words, opts.startSec, opts.endSec) : null;
  let effWords = opts.words;
  let effDur = Math.max(1, opts.endSec - opts.startSec);
  if (segs) {
    effDur = Math.max(1, segs.reduce((s, r) => s + (r.b - r.a), 0));
    effWords = opts.words
      .filter((w) => w.e > opts.startSec && w.s < opts.endSec)
      .map((w) => ({
        ...w,
        s: opts.startSec + compressTime(w.s, segs),
        e: opts.startSec + Math.max(compressTime(w.e, segs), compressTime(w.s, segs) + 0.05),
      }));
  }

  let ass = buildAss(effWords, opts.startSec, opts.startSec + effDur, opts.style, opts.position);
  if (opts.watermark) {
    ass = withWatermark(ass, { w: 1080, h: 1920 }, effDur);
  }

  // Crop focus: where the subject sits in the source frame — left, center,
  // or right slice of the 9:16 cut (the pragmatic talking-head fix until
  // true face tracking).
  const cropX = opts.focus === "left" ? "0" : opts.focus === "right" ? "iw-ow" : "(iw-ow)/2";
  let vf = `crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':${cropX}:'(ih-oh)/2',scale=1080:1920`;
  const args = ["-y", "-ss", String(opts.startSec), "-i", opts.srcAbs, "-t",
    String(Math.max(1, opts.endSec - opts.startSec))];
  if (segs) {
    // -ss before -i resets timestamps, so select() sees window-relative t.
    // fps=30 FIRST: phone sources are variable-frame-rate, and re-timing
    // with N/FRAME_RATE on VFR makes playback stutter/skip — force CFR,
    // then re-time against the known rate.
    const expr = segs
      .map((r) => `between(t,${(r.a - opts.startSec).toFixed(3)},${(r.b - opts.startSec).toFixed(3)})`)
      .join("+");
    vf += `,fps=30,select='${expr}',setpts=N/(30*TB)`;
    args.push("-af", `aselect='${expr}',asetpts=N/SR/TB`);
  }
  vf += ",ass=subs.ass";
  args.push(
    "-vf", vf,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart",
    opts.outAbs
  );
  return { args, ass, effDur, cut: !!segs };
}

/** The regression route needs the same nice-wrapped ffmpeg runner. */
export async function runFfmpeg(
  args: string[],
  cwd: string
): Promise<{ code: number; err: string }> {
  return run("ffmpeg", args, cwd);
}

async function renderOne(clip: Clip & { userEmail: string }): Promise<void> {
  const media = getProjectMedia(clip.userEmail, clip.projectId);
  if (!media?.storagePath) throw new Error("source video is no longer stored for this project");
  const srcAbs = path.join(process.cwd(), media.storagePath);
  if (!fs.existsSync(srcAbs)) throw new Error("source video file is missing on disk");

  const duration = media.durationSec ?? (await probeDuration(srcAbs));
  const words =
    media.words ??
    (media.transcript && duration ? estimateWords(media.transcript, duration) : []);

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const jobDir = path.join(RENDERS_DIR, `tmp-${clip.id}`);
  fs.mkdirSync(jobDir, { recursive: true });
  const outAbs = path.join(RENDERS_DIR, `${clip.id}.mp4`);

  try {
    const plan = buildClipRenderPlan({
      srcAbs,
      outAbs,
      startSec: clip.startSec,
      endSec: clip.endSec,
      words,
      style: clip.style as CaptionStyle,
      position: clip.position as CaptionPosition,
      focus: clip.focus,
      tight: clip.tight !== 0,
      watermark: needsWatermark(clip.userEmail),
    });
    fs.writeFileSync(path.join(jobDir, "subs.ass"), plan.ass, "utf8");
    const res = await run("ffmpeg", plan.args, jobDir);
    if (res.code !== 0) {
      const missing = res.err.includes("ENOENT");
      throw new Error(
        missing
          ? "ffmpeg is not installed on this server"
          : `ffmpeg exited ${res.code}: ${res.err.slice(-300)}`
      );
    }
    if (!fs.existsSync(outAbs) || fs.statSync(outAbs).size === 0) {
      throw new Error("render produced no output");
    }
    updateClip(clip.userEmail, clip.id, {
      status: "ready",
      outputPath: path.relative(process.cwd(), outAbs),
      error: null,
    });
    insertNotification(clip.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "Clip Ready",
      message: `"${clip.title}" rendered with captions — preview, download, or schedule it from Clip Studio.`,
      time: "Just now",
      read: false,
      type: "success",
    });
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

/**
 * Script video: TTS narration + animated waveform + burned captions over a
 * branded dark canvas — a complete faceless video from typed text, no
 * recording involved. Enters the same queue and delivery path as clips.
 */
// --- Forced alignment ---
//
// The gold standard for caption sync: run speech-to-text on the narration we
// just generated and use its word-level timestamps, so every caption word
// lands on the instant it is spoken. Costs about a cent per render on the
// existing STT chain; estimates remain the fallback when no STT key is up.

async function alignNarration(jobDir: string, voiceFile: string, language?: string | null): Promise<TranscriptWord[] | null> {
  try {
    const { transcribeMedia } = await import("./transcribe");
    const abs = path.join(jobDir, voiceFile);
    let sendAbs = abs;
    let name = voiceFile;
    let mime = voiceFile.endsWith(".wav") ? "audio/wav" : "audio/mpeg";
    // Long WAVs exceed some providers' upload caps — align on a small mp3.
    if (fs.statSync(abs).size > 24 * 1024 * 1024) {
      const small = path.join(jobDir, "align.mp3");
      const tr = await run(
        "ffmpeg",
        ["-y", "-i", abs, "-ac", "1", "-b:a", "64k", "align.mp3"],
        jobDir
      );
      if (tr.code !== 0 || !fs.existsSync(small)) return null;
      sendAbs = small;
      name = "align.mp3";
      mime = "audio/mpeg";
    }
    const res = await transcribeMedia(fs.readFileSync(sendAbs), name, mime, { language });
    if (!res?.words?.length) return null;
    return res.words.map((w) => ({ w: w.w, s: w.s, e: w.e }));
  } catch {
    return null;
  }
}

// --- Segmented film assembly (the scene editor's foundation) ---
//
// Each beat renders as its own small segment (identical codec params), the
// film is assembled by stream-copy concat, and the whole build plan persists
// next to the output. Editing one scene later = rebuild one segment + splice,
// seconds instead of hours. Frame counts are cumulative-exact so 60+ segments
// never drift against the measured audio timeline.

export interface FilmBeat {
  i: number;
  text: string;
  start: number;
  dur: number;
  kind: string;
  file: string;
  /** The exact image prompt used (re-roll fuel); empty for broll/cards/arch. */
  prompt: string;
  /** Storytelling-frame beat (the fireside) — drives the ambience layer. */
  frame?: boolean;
  /** Sung beat (a song run) — its captions render as sing-along karaoke. */
  song?: boolean;
  /** The beat's picture is a lip-synced clip of its speaker (lip-sync.ts). */
  lip?: boolean;
  /** Story-beat speakers (dialogue scripts): who talks in this beat, so the
   *  character casting stays deterministic even when a line never names its
   *  own speaker ("Am I a dog…" is still a Goliath scene). */
  who?: string[];
  /** Cutting Room — manual per-beat effects, applied at segment encode:
   *  grade preset, playback speed (video kinds), freeze-frame emphasis, and
   *  a hand-drawn Ken Burns path for stills (normalized pan/zoom keyframes). */
  fx?: {
    grade?: "warm" | "cool" | "night" | "golden" | "dream" | "memory" | "ahead";
    speed?: number;
    freeze?: boolean;
    kb?: { z0: number; x0: number; y0: number; z1: number; x1: number; y1: number };
  };
  /** Picture cue (picture-cues.ts): this beat's picture plays over a
   *  lamp-room line, was lifted from the gallery, or is kept in it under `key`. */
  cue?: { kind: "show" | "recall" | "ahead" | "keep"; key?: string };
  /** Cutting Room — per-boundary transitions (dip-to-black pairs fadeOut on
   *  one beat with fadeIn on the next) even when the film cuts straight. */
  fadeIn?: boolean;
  fadeOut?: boolean;
  /** Cutting Room — the editor's margin note on this beat. */
  note?: string;
  /** Director's Chair — the manual shot card this beat was re-shot with. */
  shot?: {
    size?: string;
    angle?: string;
    light?: string;
    move?: string;
  };
  /** The premium move this scene was animated with — the cold open's first picks. */
  motion?: "dolly" | "bloom";
  /** Seconds into the scene where its second framing starts (opening.ts,
   *  first five minutes only): a punch-in and pan on the same picture. */
  reframe?: number;
  /** Build 47: the clip gate's checks and verdict for this beat's animated clip. */
  gate?: import("./clip-gate-core").GateRecord;
}

export interface FilmPlan {
  style: string;
  position: string;
  watermark: boolean;
  look: boolean;
  voiceFile: string;
  duration: number;
  words: TranscriptWord[];
  beats: FilmBeat[];
  lang?: string;
  /** Widescreen 16:9 motion picture instead of the 9:16 vertical default. */
  wide?: boolean;
  /** Build 47: the clip gate's cost line — clips looked at, re-rolls, stills, vision calls. */
  gate?: import("./clip-gate-core").GateStats;
  /** "straight" = studio cut grammar: no per-beat fades (cards carry them). */
  cuts?: string;
  /** "v2" = directed camera pass on still beats (eased mood-matched moves). */
  camera?: string;
  /** Mood-mapped score track in the plan dir, mixed under the narration. */
  music?: string;
  /** The score rules `music` was built with (music.ts SCORE_RULES): 44 = it
   *  plays under the answer pauses. Absent: built by build 43 or older, whose
   *  score fell silent over every call-and-response scene (the dubbing tool
   *  reads a source score by the rule that made it). */
  scoreV?: number;
  /** Synthesized ambience/foley track (fireside crackle, wind, waves) in the
   *  plan dir, mixed very low under everything. */
  ambience?: string;
  /** Character entrance motifs (first line of each cast member, voice-time
   *  seconds) — overlaid on the score; persisted so rebuilds keep them. */
  motifs?: { at: number; who: string }[];
  /** Cutting Room — the film's audio mixer, persisted so every resplice
   *  honors the editor's faders (defaults match the studio mix). */
  mix?: { voice?: number; music?: number; amb?: number; duck?: number };
  /** Branded title/end card segments and the timeline they add around the voice. */
  openCard?: string;
  endCard?: string;
  lead?: number;
  tail?: number;
  /** The viral cold-open hook: 3.5-5s of the episode's hero beat before the
   *  title card, with the REPEATABLE line whispered over a riser. A series
   *  film since build 42: 6-10s of its own moving shots with the title over
   *  the last of them, and no title card after it (opening.ts). */
  hook?: string;
  hookAudio?: string;
  hookDur?: number;
  /** What the moving cold open was cut from, so preroll.mjs can re-cut it. */
  coldOpen?: ColdOpen;
  /** The still hook carries the title over its tail (a series film with no
   *  moving shots); there is no title card after it. */
  hookTitled?: boolean;
  /** DRAFT-CUT: a draft cut — 720p canvas, "DRAFT" burned in at every splice. */
  draft?: boolean;
}

/** Output canvas for a plan — vertical Short or widescreen feature. */
function planResOf(plan: FilmPlan): PlayRes {
  // DRAFT-CUT: a draft is 720p whatever the server's setting.
  if (plan.draft === true) return draftRes(plan.wide === true);
  // RENDER_DRAFT_RES=1: the server renders draft-resolution segments (half
  // size, quarter the pixel work) because the laptop GPU master rebuilds full
  // HD from the painted frames anyway — the server mp4 is an interim preview
  // until the master replaces it. Off by default: flip only while the GPU
  // master agent is reliably online, or published files stay SD.
  if (process.env.RENDER_DRAFT_RES === "1") {
    return plan.wide ? { w: 960, h: 540 } : { w: 540, h: 960 };
  }
  return plan.wide ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 };
}

const CINE_LOOK =
  "curves=blue='0/0.06 0.5/0.47 1/0.92':red='0/0.02 0.5/0.53 1/1',eq=contrast=1.06:saturation=1.08,";

// Camera pass v2: still beats get directed moves instead of one flat zoom —
// eased (smoothstep) with a short hold before the move starts, magnitude and
// character chosen by the scene's mood (shared with the score), move TYPE
// matched to the shot in the framing rotation (wides drift laterally,
// close-ups push, reveals rise, three-quarters travel diagonally), zooms
// anchored center (the old default drifted toward the top-left corner),
// a slow Dutch tilt under tension, and a brief jolt on impact beats.
// The word lists are the per-language table's (lang.ts camera); the names
// below are its English lists, kept for the modules that import them.
const EN_CAMERA = langOf("en").camera;

// Camera v3 shot grammar — the award-film moves, chosen from the narration
// itself so scripts direct the camera with plain words (documented in the kit).
export const REACTION_RE = EN_CAMERA.reaction as RegExp;
export const REVEAL_RE = EN_CAMERA.reveal as RegExp;
export const GOD_SEES_RE = EN_CAMERA.godSees as RegExp;
export const TRIUMPH_RE = EN_CAMERA.triumph as RegExp;
export const VULNERABLE_RE = EN_CAMERA.vulnerable as RegExp;
export const CREEP_RE = EN_CAMERA.creep as RegExp;

function cameraV2(b: FilmBeat, frames: number, R: PlayRes, mood: string, L: LangSpec = langOf("en")): string {
  const W = R.w, H = R.h;
  // The 8% oversized canvas exists ONLY for moves that use its margin: the
  // tension tilt, the impact jolt, and the edge-travelling pans (shots 0/4).
  // Centered push/pull/rise moves render at final size — zoompan rescales its
  // input EVERY output frame, so the 16.6% extra pixels were pure overhead.
  const shotPre = b.i % 5;
  const needsMargin =
    shotPre === 0 || shotPre === 4 ||
    (mood === "tension" && (shotPre === 1 || shotPre === 2)) ||
    L.camera.impact.test(b.text);
  const OW = needsMargin ? 2 * Math.round((W * 1.08) / 2) : W;
  const OH = needsMargin ? 2 * Math.round((H * 1.08) / 2) : H;
  const hold = Math.min(15, Math.floor(frames / 4));
  const span = Math.max(1, frames - 1 - hold);
  const P = `min(1,max(0,(on-${hold})/${span}))`;
  const E = `(${P}*${P}*(3-2*${P}))`;
  const mag =
    mood === "tension" || mood === "storm" ? 0.06
      : mood === "sorrow" || mood === "night" ? 0.05
        : mood === "joy" ? 0.16
          : mood === "wonder" ? 0.14
            : mood === "majesty" || mood === "travel" ? 0.12
              : 0.1;
  const out = b.i % 2 === 1; // alternate push and pull across beats
  const zIn = `1+${mag.toFixed(3)}*${E}`;
  const zOut = `${(1 + mag).toFixed(3)}-${mag.toFixed(3)}*${E}`;
  let z = out ? zOut : zIn;
  let x = `iw/2-(iw/zoom/2)`;
  let y = `ih/2-(ih/zoom/2)`;
  const shot = b.i % 5;
  if (shot === 0) {
    // Wide: constant gentle zoom, the landscape slides past laterally.
    z = (1 + mag * 0.7).toFixed(3);
    x = out ? `(iw-iw/zoom)*(1-${E})` : `(iw-iw/zoom)*${E}`;
  } else if (shot === 3) {
    // Reveal: the camera rises through the frame while pushing in.
    z = zIn;
    y = `(ih-ih/zoom)*(1-${E})`;
  } else if (shot === 4) {
    // Three-quarter: diagonal travel from one corner's story to the other's.
    z = (1 + mag).toFixed(3);
    x = out ? `(iw-iw/zoom)*(1-${E})` : `(iw-iw/zoom)*${E}`;
    y = out ? `(ih-ih/zoom)*${E}` : `(ih-ih/zoom)*(1-${E})`;
  }
  const scale2 = `scale=${OW}:${OH}:force_original_aspect_ratio=increase,crop=${OW}:${OH}`;
  const zp = `zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${OW}x${OH}:fps=30`;
  const secs = (frames / 30).toFixed(2);
  const tilt =
    mood === "tension" && (shot === 1 || shot === 2)
      ? `rotate=a='0.045*min(1\\,t/${secs})':ow=${OW}:oh=${OH}:c=black,`
      : "";
  const jolt = L.camera.impact.test(b.text)
    ? `crop=${W}:${H}:x='(iw-${W})/2+if(lt(n,12),9*sin(n*12.9),0)':y='(ih-${H})/2+if(lt(n,12),6*sin(n*17.3),0)'`
    : needsMargin
      ? `crop=${W}:${H}:x='(iw-${W})/2':y='(ih-${H})/2'`
      : ""; // already at final size — no crop pass needed
  return [scale2, zp, tilt.replace(/,$/, ""), jolt].filter(Boolean).join(",");
}

/**
 * Camera v3: the award-shot pass on still beats. Narration words choose the
 * move — a crash zoom lands Pip's punchlines, realizations get the Spielberg
 * push-in, scale lines get the pull-back reveal, held-breath night beats get
 * the imperceptible creep — and anything unmatched falls through to the v2
 * directed move set. plan.camera === "v3" gates it; old plans re-encode
 * exactly as rendered.
 */
function cameraV3(b: FilmBeat, frames: number, R: PlayRes, mood: string, L: LangSpec = langOf("en")): string {
  const W = R.w, H = R.h;
  // All v3 moves are perfectly centered — render at final size (no oversize
  // canvas, no crop pass): zoompan rescales its input every output frame, so
  // the old 1.08x canvas cost 16.6% extra pixels for margin nothing used.
  const scale2 = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  const t = b.text || "";
  const gag = b.frame === true && !b.song && (L.code === "en" ? /[!?]["']?\s*$/ : L.exclaimEnd).test(t.trim()) && t.length < 90;

  if (gag) {
    // Crash zoom: a fast comedic punch-in over 8 frames, then hold the look.
    const zp = `zoompan=z='if(lt(on,8),1+0.16*on/8,1.16)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30`;
    return `${scale2},${zp}`;
  }
  if (L.camera.reaction.test(t)) {
    // Spielberg push-in: slow, committed, onto the realization.
    const hold = Math.min(8, Math.floor(frames / 6));
    const span = Math.max(1, frames - 1 - hold);
    const P = `min(1,max(0,(on-${hold})/${span}))`;
    const E = `(${P}*${P}*(3-2*${P}))`;
    const zp = `zoompan=z='1+0.20*${E}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30`;
    return `${scale2},${zp}`;
  }
  if (L.camera.reveal.test(t)) {
    // Pull-back reveal: tight on the small thing, widening into the scale.
    const span = Math.max(1, frames - 1);
    const P = `min(1,on/${span})`;
    const E = `(${P}*${P}*(3-2*${P}))`;
    const zp = `zoompan=z='1.22-0.22*${E}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30`;
    return `${scale2},${zp}`;
  }
  if ((mood === "night" || mood === "tension" || mood === "storm") && frames > 200 && (L.camera.creep.test(t) || L.camera.vulnerable.test(t))) {
    // The imperceptible creep: so slow a child only feels it.
    const zp = `zoompan=z='1+0.035*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30`;
    return `${scale2},${zp}`;
  }
  return cameraV2(b, frames, R, mood, L);
}

function beatFrames(plan: FilmPlan, b: FilmBeat): number {
  const startF = Math.round(b.start * 30);
  // "Last" by POSITION, not by id: after a scene is deleted the ids keep their
  // gaps, so `b.i === beats.length - 1` named a middle beat as the last one and
  // stretched it to the end of the film (picture then ran far ahead of voice).
  const isLast = plan.beats.length > 0 && plan.beats[plan.beats.length - 1].i === b.i;
  const endF = isLast ? Math.round(plan.duration * 30) : Math.round((b.start + b.dur) * 30);
  return Math.max(15, endF - startF);
}

export async function renderBeatSegment(planDir: string, plan: FilmPlan, b: FilmBeat): Promise<void> {
  const frames = beatFrames(plan, b);
  const dur = frames / 30;
  const R = planResOf(plan);
  let ass = buildAss(
    plan.words,
    b.start,
    b.start + dur,
    plan.style as CaptionStyle,
    plan.position as CaptionPosition,
    R
  );
  if (plan.watermark) ass = withWatermark(ass, R, dur);
  const assName = `seg_${b.i}.ass`;
  fs.writeFileSync(path.join(planDir, assName), ass, "utf8");

  const look = plan.look && b.kind !== "stat" && b.kind !== "chart" && b.kind !== "list" && b.kind !== "quote" ? CINE_LOOK : "";
  // Cutting Room grade presets: an editor's color decision applied at the
  // segment, so it survives every future resplice. (The presets live in
  // opening.ts: the cold open grades its shots the same way.)
  const GRADES = GRADE_FILTERS;
  const grade = b.fx?.grade && GRADES[b.fx.grade] ? `${GRADES[b.fx.grade]},` : "";
  // A long early scene's second framing (opening.ts): a punch-in and pan on
  // the same picture at a pause in the voice. Empty for every other scene.
  const rf = reframeFilter(b, frames, R.w, R.h);
  // Studio cut grammar: straight cuts between scenes (the title and end cards
  // carry the film's fades) — unless the editor set a transition on this
  // boundary (dip-to-black = fadeOut here + fadeIn on the next beat).
  const fadeParts = [
    b.fadeIn ? "fade=t=in:st=0:d=0.35" : null,
    b.fadeOut ? `fade=t=out:st=${Math.max(0.4, dur - 0.3).toFixed(2)}:d=0.3` : null,
  ].filter(Boolean);
  const fades =
    plan.cuts === "straight"
      ? grade + (fadeParts.length ? fadeParts.join(",") : "null")
      : grade + `fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0.4, dur - 0.3).toFixed(2)}:d=0.3`;
  const scale = `scale=${R.w}:${R.h}:force_original_aspect_ratio=increase,crop=${R.w}:${R.h}`;
  // Camera v3 extras that live at the segment level: the storybook iris on
  // the film's final beat, and a whip-slide into each later beat of a song
  // run so the chants feel kinetic.
  const isLast = plan.beats.length > 0 && plan.beats[plan.beats.length - 1].i === b.i;
  const pos = plan.beats.findIndex((x) => x.i === b.i);
  const prevSong = pos > 0 && plan.beats[pos - 1]?.song === true;
  const iris =
    plan.camera === "v3" && isLast && frames > 60
      ? `,vignette=a='min(PI/2,PI/5+(PI/2-PI/5)*max(0,n-${frames - 45})/45)':eval=frame`
      : "";
  let inputs: string[];
  let fc: string;
  if (b.kind === "broll" || b.kind === "anim" || b.kind === "speak") {
    // Cutting Room speed/freeze (video beats): slow-mo stretches the source,
    // freeze plays half the beat then holds the frame for emphasis.
    const speed = b.fx?.speed && b.fx.speed > 0.2 && b.fx.speed <= 3 ? b.fx.speed : 1;
    const speedFx =
      b.fx?.freeze
        ? `trim=end=${(dur / 2).toFixed(2)},tpad=stop_mode=clone:stop_duration=${dur.toFixed(2)},`
        : speed !== 1
          ? `setpts=PTS/${speed},`
          : "";
    inputs = ["-stream_loop", "-1", "-t", ((dur + 0.5) * Math.max(1, speed)).toFixed(2), "-i", b.file];
    // A widescreen film's clip is never looped: the loop replayed a shot's
    // opening mid-scene whenever narration outran the animator's 15 s (the
    // master pass already slowed such clips to fit; the server cut looped
    // them until build 42). Slowed to fit, then the last frame holds.
    let timing = "fps=30,";
    if (plan.wide === true && speed === 1 && !b.fx?.freeze) {
      const vt = await probeVideoTiming(path.join(planDir, b.file));
      const fit = vt ? fitClipTiming(vt.frames, vt.rate, dur) : null;
      inputs = ["-i", b.file];
      timing = `${fit ? fit.timing : "fps=30,"}tpad=stop_mode=clone:stop_duration=${(fit ? fit.hold : dur + 2).toFixed(2)},`;
    }
    if (plan.camera === "v3" && b.song === true && prevSong) {
      // Whip-slide: the clip lands with a fast 6-frame lateral settle.
      const OW = 2 * Math.round((R.w * 1.08) / 2);
      const OH = 2 * Math.round((R.h * 1.08) / 2);
      fc =
        // fps BEFORE scale: a 60fps source would otherwise scale every frame
        // and throw half away.
        `[0:v]${timing}scale=${OW}:${OH}:force_original_aspect_ratio=increase,crop=${OW}:${OH},` +
        `crop=${R.w}:${R.h}:x='if(lt(n,6),(iw-${R.w})*(1-n/6),(iw-${R.w})/2)':y='(ih-${R.h})/2',` +
        `${look}${fades},setsar=1,ass=${assName}${iris}[v]`;
    } else {
      // Speak clips always open on the raw white portrait card for a few
      // frames before the scene forms — a 0.55s fade-in hides it without
      // moving the audio a millisecond (lipsync stays intact).
      const speakFade = b.kind === "speak" ? "fade=t=in:d=0.55," : "";
      // fps BEFORE scale — see whip-slide note above.
      fc = `[0:v]${timing}${scale},${speedFx}${speakFade}${rf}${look}${fades},setsar=1,ass=${assName}${iris}[v]`;
    }
  } else if (b.kind === "image" || b.kind === "arch") {
    inputs = ["-i", b.file];
    if (b.fx?.kb) {
      // Manual Ken Burns: the editor's own pan/zoom path (normalized 0..1
      // positions, zoom 1..1.5) beats any automatic camera when a human has
      // decided where the eye should travel.
      const k = b.fx.kb;
      const z0 = Math.min(1.5, Math.max(1, k.z0));
      const z1 = Math.min(1.5, Math.max(1, k.z1));
      const kb =
        `${scale},zoompan=z='${z0.toFixed(3)}+${(z1 - z0).toFixed(4)}*on/${frames}'` +
        `:x='(iw-iw/zoom)*(${Math.max(0, Math.min(1, k.x0)).toFixed(3)}+${(Math.max(0, Math.min(1, k.x1)) - Math.max(0, Math.min(1, k.x0))).toFixed(4)}*on/${frames})'` +
        `:y='(ih-ih/zoom)*(${Math.max(0, Math.min(1, k.y0)).toFixed(3)}+${(Math.max(0, Math.min(1, k.y1)) - Math.max(0, Math.min(1, k.y0))).toFixed(4)}*on/${frames})'` +
        `:d=${frames}:s=${R.w}x${R.h}:fps=30`;
      fc = `[0:v]${kb},${rf}${look}vignette=PI/5,${fades},setsar=1,ass=${assName}${iris}[v]`;
    } else if (plan.camera === "v3") {
      const { sceneMood } = await import("./music");
      fc = `[0:v]${cameraV3(b, frames, R, sceneMood(b.text, plan.lang), langOf(plan.lang))},${rf}${look}vignette=PI/5,${fades},setsar=1,ass=${assName}${iris}[v]`;
    } else if (plan.camera === "v2") {
      const { sceneMood } = await import("./music");
      fc = `[0:v]${cameraV2(b, frames, R, sceneMood(b.text, plan.lang), langOf(plan.lang))},${rf}${look}vignette=PI/5,${fades},setsar=1,ass=${assName}[v]`;
    } else {
      const zoom =
        b.i % 2 === 0
          ? `zoompan=z='min(zoom+0.0012,1.12)':d=${frames}:s=${R.w}x${R.h}:fps=30`
          : `zoompan=z='if(eq(on,1),1.12,max(zoom-0.0012,1.0))':d=${frames}:s=${R.w}x${R.h}:fps=30`;
      fc = `[0:v]${scale},${zoom},${rf}${look}vignette=PI/5,${fades},setsar=1,ass=${assName}[v]`;
    }
  } else {
    inputs = ["-loop", "1", "-t", (dur + 0.3).toFixed(2), "-framerate", "30", "-i", b.file];
    fc =
      `[0:v]${scale},fps=30,split[sa][sb];[sa]lutyuv=y=val*0.25[dim];` +
      `[sb][dim]overlay=x='min(W,W*t/0.8)':y=0,${fades},setsar=1,ass=${assName}[v]`;
  }
  const res = await run(
    "ffmpeg",
    ["-y", ...inputs, "-filter_complex", fc, "-map", "[v]", "-frames:v", String(frames),
     "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-an",
     `seg_${b.i}.mp4`],
    planDir
  );
  const segAbs = path.join(planDir, `seg_${b.i}.mp4`);
  if (res.code !== 0 || !fs.existsSync(segAbs) || fs.statSync(segAbs).size === 0) {
    throw new Error(`segment ${b.i} failed: ${res.err.slice(-200)}`);
  }
}

// The server's caption face. The override exists for development machines,
// which do not have a /usr/share/fonts.
const FONT = process.env.VF_CAPTION_FONT || "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
// Title cards and thumbnails: the hero title and the series line each take
// their own face when one is installed (data/fonts/title.ttf, brand.ttf) —
// a round, loud display face for the title a child reads first, a quiet
// classical one for the series. Missing files fall back to the caption face.
const faceOr = (name: string): string => {
  const p = path.join(process.cwd(), "data", "fonts", name);
  // drawtext option values end at ':' — a Windows drive path would break one.
  return fs.existsSync(p) && !p.includes(":") ? p : FONT;
};
const titleFont = (): string => faceOr("title.ttf");
const brandFont = (): string => faceOr("brand.ttf");

/**
 * Rendered width in pixels of a one-line drawtext file at `size`, measured
 * with ffmpeg's own rasteriser (the bbox filter) — per-character averages
 * under-count titles rich in wide glyphs. Null when it cannot be measured.
 */
async function measureTextWidth(planDir: string, textfile: string, size: number, font: string = FONT): Promise<number | null> {
  const r = await run(
    "ffmpeg",
    ["-v", "info", "-f", "lavfi", "-i", "color=black:s=9000x400:r=1",
     "-vf", `drawtext=fontfile=${font}:textfile=${textfile}:fontsize=${size}:fontcolor=white:x=20:y=60,bbox`,
     "-frames:v", "1", "-f", "null", "-"],
    planDir
  );
  const m = /x1:(\d+) x2:(\d+)/.exec(r.err);
  return m ? Number(m[2]) - Number(m[1]) + 1 : null;
}

/**
 * Branded title and end cards: indigo night cards with the series name and
 * episode title, encoded with the segments' exact codec params so the
 * stream-copy concat accepts them. Returns the lead/tail they add, or null
 * when card generation fails (the film then plays without cards).
 */
export async function makeFilmCards(
  planDir: string,
  plan: FilmPlan,
  title: string,
  opts: { noSheet?: boolean } = {}
): Promise<{ openCard: string; endCard: string; lead: number; tail: number } | null> {
  try {
    const R = planResOf(plan);
    const em = title.includes(" — ") ? title.indexOf(" — ") : -1;
    let brand = em > 0 ? title.slice(0, em) : "";
    // Series pre-title (director's lock): The Lamp & The Thread episodes
    // carry the original brand as their pre-title line.
    // (lang.ts cards: French « La Lampe et le Fil », « Suis la lumière. »)
    const L = langOf(plan.lang);
    if (/the lamp & the thread/i.test(brand)) brand = L.cards.seriesBrand;
    // Cards drop trailing parentheticals ("(Motion Picture)") — version notes,
    // not title material.
    const main = (em > 0 ? title.slice(em + 3) : title).replace(/\s*\([^)]*\)\s*$/, "").trim() || title;
    fs.writeFileSync(path.join(planDir, "card_main.txt"), main, "utf8");
    fs.writeFileSync(path.join(planDir, "card_brand.txt"), brand || " ", "utf8");
    fs.writeFileSync(path.join(planDir, "card_end.txt"), brand || main, "utf8");
    // The end card's own line: English keeps its inline text; another
    // language's goes through a text file (accents, apostrophes).
    if (L.code !== "en") fs.writeFileSync(path.join(planDir, "card_end_main.txt"), L.cards.end, "utf8");
    const endLine = L.code === "en" ? "text='Follow the light.'" : "textfile=card_end_main.txt";
    // The Register: features told so far, persisted across renders. A wide
    // feature adds its star when its cards are built.
    let stars = 0;
    const registerPath = path.join(RENDERS_DIR, "register.json");
    try {
      stars = (JSON.parse(fs.readFileSync(registerPath, "utf8")) as { stars?: number }).stars ?? 0;
    } catch {
      /* first episode */
    }
    if (plan.wide === true && plan.beats.length > 30) {
      stars += 1;
      try {
        fs.writeFileSync(registerPath, JSON.stringify({ stars }), "utf8");
      } catch {
        /* the register is a bonus */
      }
    }
    fs.writeFileSync(path.join(planDir, "card_stars.txt"), stars > 0 ? "★ ".repeat(Math.min(stars, 24)).trim() : " ", "utf8");
    // drawtext has no wrapping: the size adapts so the longest line stays
    // inside ~88% of the frame width (DejaVu Bold averages ~0.58em per char).
    const big = Math.min(
      Math.round(Math.min(R.w, R.h) * 0.07),
      Math.floor((R.w * 0.88) / Math.max(8, main.length) / 0.58)
    );
    const small = Math.round(big * 0.45);
    const lead = 3.5, tail = 4.5;
    const common = [
      "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30", "-an",
    ];
    // Cast-art open: when the render built a cast sheet, the title card plays
    // over the heroes themselves — blurred and dimmed so the type still reads —
    // like a real feature's one-sheet. Indigo card otherwise. Never for a
    // series episode (build 42): a reference sheet is not a picture from the
    // film, and the 3D S2E01 opened on one with a watermark on it. Its title
    // plays over its own moving shots instead; this card is only the fallback.
    const sheet = !opts.noSheet && fs.existsSync(path.join(planDir, "castsheet.png"));
    // A living opening: the cast art breathes (slow push-in + a warm glow
    // pulse like lamplight catching) while the brand line arrives first and
    // the title blooms in after it — a générique, not a slide.
    const open = await run(
      "ffmpeg",
      ["-y",
       // -framerate 30 is load-bearing: a looped image defaults to 25fps, and
       // zoompan (d=1) emits one 30fps-stamped frame per INPUT frame — so a
       // 3.5s card came out 88 frames (2.93s) while the voice was delayed the
       // full 3.5s. Picture and burned-in captions then ran ahead of the voice
       // for the whole film.
       ...(sheet
         ? ["-loop", "1", "-framerate", "30", "-t", String(lead), "-i", "castsheet.png"]
         : ["-f", "lavfi", "-t", String(lead), "-i", `color=c=0x15112a:s=${R.w}x${R.h}:r=30`]),
       "-vf",
       (sheet
         ? // Supersampled with lanczos: the cast sheet is smaller than the
           // frame, and zoompan on a bilinear upscale pixelates the opening —
           // work at 1.5x and lanczos back down (sharpness holds; 2x cost 4x
           // the pixel work of final size, 1.5x costs 2.25x).
           `scale=${Math.round(R.w * 1.5)}:${Math.round(R.h * 1.5)}:force_original_aspect_ratio=increase:flags=lanczos,crop=${Math.round(R.w * 1.5)}:${Math.round(R.h * 1.5)},boxblur=8,` +
           `zoompan=z='min(1.10,1+0.0011*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${Math.round(R.w * 1.5)}x${Math.round(R.h * 1.5)}:fps=30,` +
           `scale=${R.w}:${R.h}:flags=lanczos,` +
           `eq=brightness='-0.42+0.04*sin(2*PI*t/2.2)':saturation=0.8,`
         : "") +
       `drawtext=fontfile=${brandFont()}:textfile=card_brand.txt:fontsize=${small}:fontcolor=0xf2b63c:borderw=3:bordercolor=black@0.7:x=(w-text_w)/2:y=h*0.30:alpha='min(1,t*2.5)',` +
       `drawtext=fontfile=${titleFont()}:textfile=card_main.txt:fontsize=${big}:fontcolor=0xf3ebdc:borderw=4:bordercolor=black@0.75:x=(w-text_w)/2:y=(h-text_h)/2:alpha='min(1,max(0,(t-0.55)*2))',` +
       `fade=t=in:d=0.4,fade=t=out:st=${(lead - 0.5).toFixed(1)}:d=0.5,setsar=1`,
       "-frames:v", String(Math.round(lead * 30)),
       ...common, "card_open.mp4"],
      planDir
    );
    const end = await run(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-t", String(tail), "-i", `color=c=0x15112a:s=${R.w}x${R.h}:r=30`,
       "-vf",
       `drawtext=fontfile=${titleFont()}:${endLine}:fontsize=${big}:fontcolor=0xf2b63c:x=(w-text_w)/2:y=(h-text_h)/2,` +
       `drawtext=fontfile=${brandFont()}:textfile=card_end.txt:fontsize=${small}:fontcolor=0xf3ebdc:x=(w-text_w)/2:y=h*0.62,` +
       // The Register (series bible): one star per feature told so far — a
       // quiet constellation kids watch grow across the season.
       `drawtext=fontfile=${FONT}:textfile=card_stars.txt:fontsize=${Math.round(small * 0.8)}:fontcolor=0xf2b63c@0.85:x=(w-text_w)/2:y=h*0.74,` +
       `fade=t=in:d=0.5,fade=t=out:st=${(tail - 1).toFixed(1)}:d=1,setsar=1`,
       ...common, "card_end.mp4"],
      planDir
    );
    if (open.code !== 0 || end.code !== 0) return null;
    return { openCard: "card_open.mp4", endCard: "card_end.mp4", lead, tail };
  } catch {
    return null;
  }
}

/**
 * The series cold open (build 42, the first five minutes): 6-10 s cut from
 * the film's OWN most striking moving shots, with the story title over the
 * last of them, instead of one still and a title card — the films that opened
 * on 3.5 s of a single still and then a card over a blurred cast sheet kept
 * viewers for about a sixth of their length. The score plays under it; no
 * voice. The last shot is the hero: the script's `# NOTE — HOOK` picture or
 * the owner's preroll pick (both land in hero.txt), else the thumbnail's
 * hero. Null when the film has fewer than two moving story shots (a 2D still
 * film) — makeHook's still cold open then opens it, titled the same way.
 */
export async function makeColdOpen(
  planDir: string,
  plan: FilmPlan,
  title: string
): Promise<{ hook: string; hookDur: number; coldOpen: ColdOpen } | null> {
  try {
    const R = planResOf(plan);
    await warmBars(planDir, plan, true);
    const heroI = heroRanking(planDir, { ...plan, hook: "hook.mp4" }, true)[0]?.b.i ?? null;
    return await buildColdOpen(planDir, plan, {
      title,
      font: channelFont(planDir) ?? titleFont(),
      run,
      probe: probeDuration,
      W: R.w,
      H: R.h,
      heroI,
    });
  } catch {
    return null;
  }
}

/**
 * The Hook — the viral cold open: before the title card, 3.5-5 seconds of
 * the episode's most dramatic painted still (the ~70% tear-beat hero, same
 * selection as the key art) under a slow push-in, with the episode's
 * REPEATABLE line whispered over a dark riser, hard cut to the title.
 * Returns null (no hook) when the script has no # REPEATABLE header or the
 * hero still is missing — the film then opens on the title card as before.
 * With `opts.title` (a widescreen series film with no moving shots, build 42)
 * the hero is the series' pick (opening.ts heroRanking) and the hook runs
 * 1.8 s longer with the story title over that tail, in place of the card.
 */
export async function makeHook(
  planDir: string,
  plan: FilmPlan,
  script: string,
  opts: { title?: string } = {}
): Promise<{ hook: string; hookAudio: string; hookDur: number; titled?: boolean } | null> {
  try {
    const m = script.match(/^#\s*REPEATABLE\s*—\s*(.+)$/m);
    if (!m) return null;
    const line = langOf(plan.lang).hookLine(m[1]);
    if (!line) return null;
    let hero: { file: string } | undefined;
    if (opts.title) {
      await warmBars(planDir, plan, false);
      const best = heroRanking(planDir, { ...plan, hook: "hook.mp4" }, true)[0];
      hero = best ? { file: best.still } : undefined;
    } else {
      // Never the END CARD: it is a story beat too, and in an episode whose story
      // beats all sit early (S1E19: 0,5,7,9,10) it was the nearest one to 70% —
      // the film and its thumbnail opened on the lamp picture.
      const stills = plan.beats.filter(
        (b) =>
          b.frame !== true &&
          !isEndCardBeat(plan, b) &&
          /\.(png|jpe?g)$/i.test(b.file) &&
          fs.existsSync(path.join(planDir, b.file))
      );
      const target = Math.round((plan.beats.length - 1) * 0.7);
      hero = stills.length ? stills.reduce((a, b) => (Math.abs(b.i - target) < Math.abs(a.i - target) ? b : a)) : undefined;
    }
    if (!hero) return null;
    const R = planResOf(plan);
    // The titled hook's lettering: the story title, one line, as large as fits.
    let title: { font: string; textfile: string; size: number } | undefined;
    if (opts.title) {
      const font = channelFont(planDir) ?? titleFont();
      const t = await openTitle(run, planDir, opts.title, font, R.w, R.h);
      if (t) title = { font, textfile: t.textfile, size: t.size };
    }
    // The whispered hook line — Naomi's voice, expressive model via the tag.
    const { synthesizeSpeech } = await import("./tts");
    const vo = await synthesizeSpeech(`[whispers] ${line}`, plan.lang ?? "en", "eve").catch(() => null);
    let voDur = 0;
    if (vo) {
      fs.writeFileSync(path.join(planDir, "hook_vo.mp3"), vo.bytes);
      voDur = (await probeDuration(path.join(planDir, "hook_vo.mp3"))) ?? 0;
    }
    // Snapped to the 30fps frame grid: the hook's video is an exact number of
    // frames, and plan.lead (the voice's delay) is summed from this value —
    // any difference between the two shifts every caption in the film. A
    // titled hook adds the title's 1.8 s after the whisper, so the two never
    // compete.
    const hookFrames = Math.round(Math.min(5, Math.max(3.5, voDur + 1.4)) * 30) + (title ? TITLE_FRAMES : 0);
    const hookDur = hookFrames / 30;
    // Audio: a dark brown-noise riser swelling under the whisper (VO in at 0.5s).
    const aud = await run(
      "ffmpeg",
      ["-y",
       ...(vo ? ["-i", "hook_vo.mp3"] : []),
       "-f", "lavfi", "-t", hookDur.toFixed(2),
       "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=420",
       "-filter_complex",
       (vo
         ? `[0:a]adelay=500:all=1,apad[v];[1:a]afade=t=in:d=${(hookDur * 0.8).toFixed(2)},volume=0.5[r];[v][r]amix=inputs=2:duration=longest:normalize=0`
         : `[0:a]afade=t=in:d=${(hookDur * 0.8).toFixed(2)},volume=0.5`) +
       `,afade=t=out:st=${(hookDur - 0.3).toFixed(2)}:d=0.3,atrim=0:${hookDur.toFixed(2)}[a]`,
       "-map", "[a]", "-c:a", "aac", "-b:a", "160k", "hook_audio.m4a"],
      planDir
    );
    if (aud.code !== 0) return null;
    // Video: supersampled slow push-in on the hero still, matching the
    // segment encode settings so concat -c copy accepts it. -frames:v pins
    // the exact length the plan's lead assumes (opening.ts stillHookArgs —
    // the same recipe preroll.mjs re-bakes with).
    const vid = await run(
      "ffmpeg",
      stillHookArgs({ still: hero.file, frames: hookFrames, W: R.w, H: R.h, out: "hook.mp4", ...(title ? { title } : {}) }),
      planDir
    );
    if (vid.code !== 0 || !fs.existsSync(path.join(planDir, "hook.mp4"))) return null;
    return { hook: "hook.mp4", hookAudio: "hook_audio.m4a", hookDur, ...(title ? { titled: true } : {}) };
  } catch {
    return null;
  }
}

/**
 * Take painted letterbox bars out of one still, in place (letterbox.ts): an
 * extension of the scene into the bands through the model router (image.edit,
 * the film's shape), else a centre crop that the vision judge says cuts no
 * head, else the still is flagged. Logs what it did; never throws.
 */
export async function mendLetterbox(
  abs: string,
  wide: boolean,
  label: string
): Promise<import("./letterbox").LetterboxResult | null> {
  try {
    const { fixLetterbox } = await import("./letterbox");
    const { editImage, visionJson } = await import("./images");
    const r = await fixLetterbox(abs, {
      edit: (png, prompt) => editImage(png, prompt, { aspectRatio: wide ? "16:9" : "9:16", purpose: "letterbox-extend" }),
      headsCut: async (marked) => {
        const j = await visionJson(
          [marked],
          'This is a picture from a children\'s film. Everything tinted RED — the strips at its left and right edges and any band at its top or bottom — will be cut away. Look at every person and every animal in the picture: does any head or face lie wholly or partly inside the red, so that cutting it away would cut off part of a head or a face? Answer only JSON: {"cut": true} or {"cut": false}.'
        ).catch(() => null);
        return typeof j?.cut === "boolean" ? j.cut : null;
      },
      log: (m) => console.log(`[letterbox] ${label}: ${m}`),
    });
    if (r.status !== "clean") console[r.status === "flagged" ? "warn" : "log"](`[letterbox] ${label}: ${r.note}`);
    return r;
  } catch (e) {
    console.warn(`[letterbox] ${label}: skipped (${String(e instanceof Error ? e.message : e).slice(0, 120)})`);
    return null;
  }
}

/**
 * Look at a film's story stills (and, for a cold open, its moving shots) for
 * painted bars OFF the event loop, a few at a time, so the synchronous hero
 * and cold-open checks in opening.ts only read the answers (build 44).
 */
async function warmBars(planDir: string, plan: FilmPlan, clips: boolean): Promise<void> {
  try {
    const { warmLetterboxCache } = await import("./letterbox");
    const files = plan.beats
      .filter((b) => b.frame !== true)
      .flatMap((b) => [
        path.join(planDir, `beat${b.i}.png`),
        ...(/\.(png|jpe?g)$/i.test(b.file) || (clips && /\.mp4$/i.test(b.file)) ? [path.join(planDir, b.file)] : []),
      ]);
    await warmLetterboxCache(files);
  } catch {
    /* the checks then decode as they go */
  }
}

/** The picture files a film is concatenated from, in order. */
function spliceInputs(plan: FilmPlan): string[] {
  return [
    ...(plan.hook ? [plan.hook] : []),
    ...(plan.openCard ? [plan.openCard] : []),
    ...plan.beats.map((b) => `seg_${b.i}.mp4`),
    ...(plan.endCard ? [plan.endCard] : []),
  ];
}

/**
 * What a re-splice needs that is no longer on disk. Empty = this film can be
 * re-cut on the server. Older films lose their per-scene segment files (they
 * are the bulk of a plan folder), and a splice of those can only fail — the
 * editors ask first and say so plainly instead of running into ffmpeg.
 */
export function spliceBlockers(planDir: string, plan: FilmPlan): string[] {
  return [...spliceInputs(plan), plan.voiceFile].filter((f) => !fs.existsSync(path.join(planDir, f)));
}

/** Put a finished file in place of the live one. On Linux the rename is atomic
 *  and readers keep the old file; Windows refuses while the old file is open,
 *  so that case waits for the reader to let go. */
async function replaceFile(tmpAbs: string, destAbs: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmpAbs, destAbs);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 40 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        fs.rmSync(tmpAbs, { force: true });
        throw e;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

export async function spliceFilm(planDir: string, plan: FilmPlan, outAbs: string): Promise<void> {
  const files = spliceInputs(plan);
  fs.writeFileSync(path.join(planDir, "list.txt"), files.map((f) => `file '${f}'`).join("\n"), "utf8");
  // Single pass: the mux below reads the concat list directly (-f concat as
  // input 0, video stream-copied). The old flow wrote silent.mp4 then read it
  // straight back — two whole-film disk passes per feature on a shared VPS.

  const lead = plan.lead ?? 0;
  const tail = plan.tail ?? 0;
  const total = lead + plan.duration + tail;
  const music = plan.music && fs.existsSync(path.join(planDir, plan.music)) ? plan.music : null;
  const ambience =
    plan.ambience && fs.existsSync(path.join(planDir, plan.ambience)) ? plan.ambience : null;
  // The Cutting Room's faders: persisted per film, clamped to sane ranges so
  // a wild slider can't blow out the mix (loudnorm still guards the output).
  const clamp = (v: number | undefined, lo: number, hi: number, dflt: number) =>
    Math.min(hi, Math.max(lo, typeof v === "number" && Number.isFinite(v) ? v : dflt));
  const mix = {
    voice: clamp(plan.mix?.voice, 0.5, 1.6, 1),
    music: clamp(plan.mix?.music, 0, 0.8, 0.32),
    amb: clamp(plan.mix?.amb, 0, 0.5, 0.14),
    duck: clamp(plan.mix?.duck, 1, 12, 6),
  };

  const args = ["-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-i", plan.voiceFile,
    "-f", "lavfi", "-t", String(total),
    "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=300"];
  let fc: string;
  if (music) {
    // Voice delayed past the title card; the score ducks under it via
    // sidechain compression and carries the cards and the end credits alone.
    // The ambience layer (fireside crackle, wind, waves) sits even lower —
    // felt more than heard, under both the voice and the score.
    args.push("-i", music);
    let ambPart = "";
    const mixIns = ["[voB]", "[bed]", "[md]"];
    // The ambience ducks under the voice too (gentler than the score's duck),
    // so beds breathe between lines instead of hissing under close dialogue.
    const voSplit = ambience ? 3 : 2;
    const voC = ambience ? "[voC]" : "";
    if (ambience) {
      args.push("-i", ambience);
      ambPart = `[4:a]volume=${mix.amb},apad[amA];[amA][voC]sidechaincompress=threshold=0.02:ratio=4:attack=120:release=1000[am];`;
      mixIns.push("[am]");
    }
    // The foley/motif effects track (sfx.ts): one pre-mixed input, sitting
    // between the ambience and the score in level — heard, never loud.
    let sfxPart = "";
    const sfxTrack = fs.existsSync(path.join(planDir, "sfxtrack.mp3")) ? "sfxtrack.mp3" : null;
    if (sfxTrack) {
      args.push("-i", sfxTrack);
      sfxPart = `[${ambience ? 5 : 4}:a]volume=0.35,apad[fx];`;
      mixIns.push("[fx]");
    }
    // The hook's pre-mixed whisper+riser plays from t=0, before the cards.
    let hookPart = "";
    const hookAud = plan.hookAudio && fs.existsSync(path.join(planDir, plan.hookAudio)) ? plan.hookAudio : null;
    if (hookAud) {
      args.push("-i", hookAud);
      hookPart = `[${4 + (ambience ? 1 : 0) + (sfxTrack ? 1 : 0)}:a]apad[hk];`;
      mixIns.push("[hk]");
    }
    fc =
      `[1:a]volume=${mix.voice},adelay=${Math.round(lead * 1000)}:all=1,apad[vo];[vo]asplit=${voSplit}[voA][voB]${voC};` +
      `[3:a]volume=${mix.music},apad[mu];[mu][voA]sidechaincompress=threshold=0.02:ratio=${mix.duck}:attack=80:release=900[md];` +
      `[2:a]volume=0.03[bed];` +
      ambPart +
      sfxPart +
      hookPart +
      `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},` +
      `loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
  } else if (lead > 0 || tail > 0) {
    let ambPart = "";
    let voSplitPart = "";
    const mixIns = [ambience ? "[voB]" : "[vo]", "[bed]"];
    if (ambience) {
      args.push("-i", ambience);
      voSplitPart = `[vo]asplit=2[voB][voC];`;
      ambPart = `[3:a]volume=0.14,apad[amA];[amA][voC]sidechaincompress=threshold=0.02:ratio=4:attack=120:release=1000[am];`;
      mixIns.push("[am]");
    }
    let hookPart = "";
    const hookAud = plan.hookAudio && fs.existsSync(path.join(planDir, plan.hookAudio)) ? plan.hookAudio : null;
    if (hookAud) {
      args.push("-i", hookAud);
      hookPart = `[${3 + (ambience ? 1 : 0)}:a]apad[hk];`;
      mixIns.push("[hk]");
    }
    fc =
      `[1:a]adelay=${Math.round(lead * 1000)}:all=1,apad[vo];` +
      voSplitPart +
      `[2:a]volume=0.05[bed];` +
      ambPart +
      hookPart +
      `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},` +
      `loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
  } else {
    fc = "[2:a]volume=0.05[bed];[1:a][bed]amix=inputs=2:duration=first[mix];[mix]loudnorm=I=-14:TP=-1.5:LRA=11[a]";
  }
  // The mux writes NEXT TO the film and is renamed over it only when it is
  // whole. Writing straight onto the live file truncated it for the length of
  // the mux: a download or a YouTube upload running at that moment got a
  // broken file, and a failed mux left the film destroyed.
  const tmpAbs = `${outAbs}.splice-${process.pid}-${Date.now().toString(36)}.tmp.mp4`;
  // DRAFT-CUT: a draft's picture is encoded once more here with "DRAFT" over
  // the whole film — cards and hook included — so no splice of a draft, now
  // or from the Cutting Room, can come out unmarked. Other films: stream copy.
  const draftMark = plan.draft === true;
  if (draftMark) {
    fs.writeFileSync(path.join(planDir, "draftmark.ass"), draftMarkAss(planResOf(plan), total), "utf8");
    fc += ";[0:v]ass=draftmark.ass[dv]";
  }
  const mux = await run(
    "ffmpeg",
    [...args, "-filter_complex", fc,
     "-map", draftMark ? "[dv]" : "0:v", "-map", "[a]", ...(music || lead || tail ? [] : ["-shortest"]),
     ...(draftMark ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"]), "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmpAbs],
    planDir
  );
  if (mux.code !== 0 || !fs.existsSync(tmpAbs) || fs.statSync(tmpAbs).size === 0) {
    fs.rmSync(tmpAbs, { force: true });
    throw new Error(`splice mux failed: ${mux.err.slice(-200)}`);
  }
  await replaceFile(tmpAbs, outAbs);
  // Sign the cut: "the film on disk is the one THIS server spliced". Only two
  // things ever write a film — this function and the GPU master's upload — so
  // a film whose time or size no longer matches this note was written by the
  // master. That answers "is the served film the master?" from the file
  // itself, whatever the master job's row says and whichever clock wrote it.
  try {
    const st = fs.statSync(outAbs);
    fs.writeFileSync(path.join(planDir, SERVED_NOTE), JSON.stringify({ by: "server", mtimeMs: st.mtimeMs, size: st.size }), "utf8");
  } catch {
    /* without the note the older, time-based rule applies */
  }
}

/** Name of the note spliceFilm leaves in a plan folder (see there). */
export const SERVED_NOTE = "served.json";

/** Where a clip's persisted edit plan lives. */
export function planDirFor(clipId: string): string {
  return path.join(RENDERS_DIR, `plan-${clipId}`);
}

/**
 * Delete one scene from a film: cut its window out of the voice track (length
 * snapped to whole frames, so every later segment's frame count is unchanged
 * and nothing needs re-encoding), shift the remaining beats and word timings,
 * and drop the beat. The caller re-splices afterwards. Returns false when the
 * cut can't be made safely.
 */
export async function deleteFilmBeat(planDir: string, plan: FilmPlan, index: number): Promise<boolean> {
  const pos = plan.beats.findIndex((x) => x.i === index);
  if (pos < 0 || plan.beats.length <= 3) return false;
  const b = plan.beats[pos];
  const isLast = pos === plan.beats.length - 1;
  // Frame-aligned cut keeps all later segments' cumulative frame counts exact.
  const cutLen = isLast ? plan.duration - b.start : Math.round(b.dur * 30) / 30;
  const S = b.start;
  const E = b.start + cutLen;

  // Cut [S, E) out of the voice track, in place.
  const src = plan.voiceFile;
  const tmp = `voice_cut_tmp${src.endsWith(".wav") ? ".wav" : ".mp3"}`;
  const codec = src.endsWith(".wav") ? ["-c:a", "pcm_s16le"] : ["-c:a", "libmp3lame", "-q:a", "2"];
  const fc =
    pos === 0
      ? `[0:a]atrim=${E.toFixed(4)},asetpts=PTS-STARTPTS[a]`
      : isLast
        ? `[0:a]atrim=0:${S.toFixed(4)},asetpts=PTS-STARTPTS[a]`
        : `[0:a]atrim=0:${S.toFixed(4)},asetpts=PTS-STARTPTS[a1];[0:a]atrim=${E.toFixed(4)},asetpts=PTS-STARTPTS[a2];[a1][a2]concat=n=2:v=0:a=1[a]`;
  const res = await run("ffmpeg", ["-y", "-i", src, "-filter_complex", fc, "-map", "[a]", ...codec, tmp], planDir);
  if (res.code !== 0 || !fs.existsSync(path.join(planDir, tmp))) return false;
  fs.renameSync(path.join(planDir, tmp), path.join(planDir, src));

  // Shift the timeline past the cut; drop the beat and its segment.
  plan.words = plan.words
    .filter((w) => (w.s + w.e) / 2 < S || (w.s + w.e) / 2 >= E)
    .map((w) => ((w.s + w.e) / 2 >= E ? { ...w, s: w.s - cutLen, e: w.e - cutLen } : w));
  for (const nb of plan.beats) if (nb.start > b.start) nb.start -= cutLen;
  plan.duration = Math.max(0, plan.duration - cutLen);
  plan.beats.splice(pos, 1);
  fs.rmSync(path.join(planDir, `seg_${b.i}.mp4`), { force: true });
  return true;
}

/**
 * Scene-editor preview for a video beat (anim/broll) with no source still:
 * one frame extracted from the clip, cached as prev<i>.jpg in the plan dir.
 */
export async function extractBeatPreview(planDir: string, b: FilmBeat): Promise<string | null> {
  const name = `prev${b.i}.jpg`;
  const abs = path.join(planDir, name);
  if (fs.existsSync(abs)) return name;
  if (!fs.existsSync(path.join(planDir, b.file))) return null;
  const res = await run(
    "ffmpeg",
    ["-y", "-ss", "0.5", "-i", b.file, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", name],
    planDir
  );
  return res.code === 0 && fs.existsSync(abs) ? name : null;
}

// Camera v3 framing injection for story stills: the narration's own words
// pick the award framing. Priority: the divine overhead beats everything,
// then triumph/vulnerability angles; unmatched beats keep the rotation.
/** Director's Chair: a manual shot card. Every field compiles to fixed
 *  cinematography words — reproducible direction, not prompt vibes. The
 *  narration-trigger system proposes; a card on the beat overrules. */
export interface ShotCard {
  size?: "ecu" | "cu" | "ms" | "ws" | "ews";
  angle?: "eye" | "low" | "high" | "overhead" | "pov";
  light?: "golden" | "noon" | "night" | "dawn" | "firelight" | "storm";
  move?: "static" | "push" | "pull" | "panlr" | "panrl" | "rise";
}

export function shotDirective(s: ShotCard): string {
  const size = {
    ecu: "an extreme close-up",
    cu: "a close-up",
    ms: "a medium shot",
    ws: "a wide shot",
    ews: "an extreme wide establishing shot",
  }[s.size ?? ("" as never)];
  const angle = {
    eye: "at eye level",
    low: "from a dramatic low angle looking up",
    high: "from a high angle looking down",
    overhead: "seen from directly overhead in a bird's-eye view",
    pov: "as a first-person point-of-view shot through the character's own eyes",
  }[s.angle ?? ("" as never)];
  const light = {
    golden: "in warm golden-hour light",
    noon: "in bright clear midday light",
    night: "in deep blue night lit by moonlight",
    dawn: "in pale rose first-dawn light",
    firelight: "lit by flickering warm firelight",
    storm: "under heavy dark storm light",
  }[s.light ?? ("" as never)];
  const parts = [size, angle, light].filter(Boolean);
  return parts.length ? `Composed as ${parts.join(", ")}: ` : "";
}

/** The card's camera move as a guaranteed manual Ken Burns path for stills. */
export function shotMoveToKb(move: ShotCard["move"]):
  | { z0: number; x0: number; y0: number; z1: number; x1: number; y1: number }
  | null {
  switch (move) {
    case "static": return { z0: 1.06, x0: 0.5, y0: 0.5, z1: 1.06, x1: 0.5, y1: 0.5 };
    case "push": return { z0: 1.0, x0: 0.5, y0: 0.5, z1: 1.25, x1: 0.5, y1: 0.5 };
    case "pull": return { z0: 1.25, x0: 0.5, y0: 0.5, z1: 1.0, x1: 0.5, y1: 0.5 };
    case "panlr": return { z0: 1.15, x0: 0.1, y0: 0.5, z1: 1.15, x1: 0.9, y1: 0.5 };
    case "panrl": return { z0: 1.15, x0: 0.9, y0: 0.5, z1: 1.15, x1: 0.1, y1: 0.5 };
    case "rise": return { z0: 1.15, x0: 0.5, y0: 0.85, z1: 1.15, x1: 0.5, y1: 0.15 };
    default: return null;
  }
}

function framePrefixFor(text: string, L: LangSpec = langOf("en")): string {
  if (L.camera.godSees.test(text))
    return "seen from directly overhead in a God's-eye bird's-eye view, the figures small below: ";
  if (L.camera.triumph.test(text))
    return "from a dramatic low angle, the figure standing tall against the sky: ";
  if (L.camera.vulnerable.test(text))
    return "from a high angle looking down, the lone figure small in the lower third of the frame: ";
  if (L.camera.pov.test(text))
    return "a first-person point-of-view shot, seen through the character's own eyes: ";
  return "";
}

// Pause between spoken dialogue lines — reads as a natural beat, not a cut.
const LINE_GAP = 0.3;

async function renderScriptVideo(clip: Clip & { userEmail: string }): Promise<void> {
  if (!clip.script?.trim()) throw new Error("script text is missing");

  const { synthesizeSpeech, stripEmotionTags } = await import("./tts");
  type TtsReport = import("./tts").TtsReport;
  const { getCustomVoiceId, getPersona } = await import("./db");
  const { parseScreenplay, castVoices, isFrameLine } = await import("./dialogue");

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const jobDir = path.join(RENDERS_DIR, `tmp-${clip.id}`);
  fs.mkdirSync(jobDir, { recursive: true });
  const outAbs = path.join(RENDERS_DIR, `${clip.id}.mp4`);
  const defaultVoice = getCustomVoiceId(clip.userEmail);
  // The film's language (lang.ts). A language the table does not hold is
  // rendered as it always was: English rules, the heard words as captions.
  const L = langOf(clip.lang);
  const tabled = hasLang(clip.lang || "en");
  const sttLang = tabled ? L.stt : null;
  // Talking pictures need an engine proven to speak the language (lang.ts lipSync).
  const lipLang = tabled && L.lipSync;
  // DRAFT-CUT (docs/draft-cut.md). `draft`: this film is a draft cut — every
  // paid motion, inspection and re-roll below is skipped and nothing it paints
  // is kept for other films. `voiceBank`: a draft saves each voice line it
  // pays for; a full render queued with promote_from takes unchanged lines
  // from that draft's bank. Both are off (inert) for every other render.
  const draft = clip.draft === 1;
  let promoteDir: string | null = null;
  if (!draft && clip.promoteFrom && /^[\w-]+$/.test(clip.promoteFrom)) {
    const src = (await import("./db")).getClip(clip.userEmail, clip.promoteFrom);
    if (src?.draft === 1) promoteDir = planDirFor(src.id);
    else console.warn(`[draft-cut] ${clip.id}: promote_from ${clip.promoteFrom} is not a draft of this account — rendering without it`);
  }
  const voiceBank = openVoiceBank(
    draft ? path.join(jobDir, VOICE_BANK_DIR) : null,
    promoteDir ? path.join(promoteDir, VOICE_BANK_DIR) : null
  );
  // Live progress heartbeat: a cheap row update per milestone so the studio
  // can show WHERE a long render is, not just that it is "rendering". A
  // feature spends hours in this function — a silent black box reads as a
  // hang, a stage + counter reads as a machine at work.
  let lastProg = 0;
  const prog = (stage: string, done?: number, total?: number): void => {
    const now = Date.now();
    if (done !== undefined && now - lastProg < 4000 && done !== total) return; // throttle mid-loop ticks
    lastProg = now;
    try {
      updateClip(clip.userEmail, clip.id, {
        progress: JSON.stringify({ stage, ...(done !== undefined ? { done, total } : {}), at: now }),
      });
    } catch {
      /* progress is best-effort, never fatal */
    }
  };
  prog("voicing");

  // Multi-voice path: speaker-tagged scripts synthesize per line, each
  // speaker in their own voice, stitched with natural gaps. Caption timing
  // actually improves here — every line's duration is measured, not guessed.
  // The film's look (2D storybook by default; `# LOOK — 3D` in the script).
  {
    const { setFilmLook, parseLook } = await import("./look");
    setFilmLook(parseLook(clip.script));
  }
  const dialogue = parseScreenplay(clip.script);
  let voiceFile = "voice.mp3";
  let duration: number;
  let words: TranscriptWord[];
  let dialogueBeats: { text: string; dur: number; frame?: boolean; speak?: string; song?: boolean; who?: string[]; cue?: PictureCue; lip?: LipLine }[] | null = null;
  // Character entrance motifs (voice-time): each cast member's first line.
  const speakerMotifs: { at: number; who: string }[] = [];

  try {
    if (dialogue) {
      const castProps: {
        name: string;
        voice: string | null;
        charname?: string | null;
        meta?: string | null;
        portrait?: string;
      }[] = [];
      if (clip.props) {
        try {
          const { personaImagePath } = await import("./db");
          for (const pid of JSON.parse(clip.props) as string[]) {
            const p = getPersona(clip.userEmail, pid);
            if (p && (p.ptype === "character" || p.ptype === "presenter")) {
              const img = personaImagePath(p.id);
              castProps.push({
                name: p.name,
                voice: p.voice,
                charname: p.charname,
                meta: p.meta,
                ...(fs.existsSync(img) ? { portrait: img } : {}),
              });
            }
          }
        } catch {
          /* no cast — pool voices still keep speakers distinct */
        }
      }
      const voices = castVoices(dialogue, castProps);
      // Speaking close-ups (premium tier): the longest cast lines become
      // lip-synced close-up beats — the premium model animates the character's
      // portrait speaking the line in their own xAI voice (verified live), and
      // the clip's OWN speech audio becomes that line's voice-track slot, so
      // picture and sound can't drift. Capped at 6 per film for cost.
      const speakSet = new Map<number, { portrait: string; meta: string }>();
      // DRAFT-CUT: no speaking close-ups in a draft (paid video), nor in a
      // render promoted from one (the clip's own speech would replace the
      // draft's line and move the timing); such lines lip-sync below instead.
      if (!voiceBank.active && clip.animate === 3 && lipLang) {
        const { isXaiVoice } = await import("./dialogue");
        // Voice-consistency guard: a character whose lines route to
        // ElevenLabs (elevenVoiceMap) must NOT get xAI-voiced lip-sync
        // close-ups — the voice would switch mid-film. Close-ups stay for
        // characters whose everyday TTS voice IS the xAI voice (xAI still
        // rejects caller-supplied reference audio, re-probed 2026-10-27).
        let elMapped = new Set<string>();
        try {
          const { resolveField } = await import("./integrations");
          elMapped = new Set(Object.keys(JSON.parse(resolveField("voiceover", "elevenVoiceMap") || "{}")));
        } catch {
          /* no map — no exclusions */
        }
        const cands: { i: number; len: number; portrait: string; meta: string }[] = [];
        for (let i = 0; i < dialogue.length; i++) {
          const line = dialogue[i];
          if (!isFrameLine(line)) continue;
          // A line with a picture cue plays over that picture, never a close-up.
          if (pictureCueOf(line.text)) continue;
          const v = voices.get(line.speaker);
          if (!v || !isXaiVoice(v) || elMapped.has(v)) continue;
          // Keep comfortable headroom under the model's 15s cap — a line that
          // needs ~13s got its last sentence truncated once; ≤10s estimated
          // speech plus the +2.5s budget below always fits.
          const est = line.text.length / 15;
          if (est < 4 || est > 10 || line.text.length > 150) continue;
          const sp = line.speaker.toLowerCase();
          const prop = castProps.find((p) => p.charname && p.charname.trim().toLowerCase() === sp);
          if (!prop?.portrait) continue;
          cands.push({ i, len: line.text.length, portrait: prop.portrait, meta: prop.meta ?? "" });
        }
        cands.sort((a, b) => b.len - a.len);
        for (const c of cands.slice(0, 6)) speakSet.set(c.i, { portrait: c.portrait, meta: c.meta });
      }
      const spIndex = new Map<string, number>();
      const segs: {
        file: string;
        dur: number;
        line: (typeof dialogue)[number];
        sp?: number;
        speak?: string;
        song?: boolean;
        gap?: number;
      }[] = [];
      // Casting guard. When ElevenLabs refuses a line for quota, the line
      // comes back in a different-sounding fallback voice — a character's or
      // the narrator's — and so would every ElevenLabs line after it. A film
      // with the wrong voices is worse than a failed render: halt cleanly;
      // the clip can be re-queued after a top-up. Each call carries its own
      // report, so the answer is about that call alone. (A process-wide flag
      // that was never cleared once halted every later render until the
      // server was restarted; one cleared on any ElevenLabs success could be
      // wiped by another request, or by the next line, before it was read.)
      const QUOTA_HALT =
        "ElevenLabs quota exhausted mid-render — halted to protect voice casting. Top up ElevenLabs credits and re-queue this render.";
      for (let i = 0; i < dialogue.length; i++) {
        prog("voicing", i + 1, dialogue.length);
        const line = dialogue[i];
        const v = voices.get(line.speaker);
        const f = `line${i}.mp3`;
        let speakVid: string | undefined;
        const spk = speakSet.get(i);
        if (spk && v) {
          try {
            const { generateSpeakClip } = await import("./video-gen");
            // Landscape films blur-pad the FULL portrait onto a 16:9 canvas —
            // cropping a band used to slice off the shoulders, and the model
            // then animated the truncated anatomy literally (head sitting at
            // torso level). With the whole figure visible, anatomy stays right.
            let srcAbs = spk.portrait;
            if (clip.orient === "landscape") {
              const pad = await run(
                "ffmpeg",
                ["-y", "-i", spk.portrait, "-filter_complex",
                 "[0:v]scale=1920:1080,boxblur=24[bg];[0:v]scale=-2:1080[fg];[bg][fg]overlay=(W-w)/2:0",
                 `speaksrc${i}.png`],
                jobDir
              );
              if (pad.code === 0) srcAbs = path.join(jobDir, `speaksrc${i}.png`);
            }
            const res = await generateSpeakClip({
              email: clip.userEmail,
              startImagePath: srcAbs,
              prompt: `Hand-painted 2D storybook cartoon, intimate close-up by warm lamplight: ${spk.meta || "the character"} looks toward the camera and says, exactly, word for word: "${stripEmotionTags(spokenOf(line.text))}". A well-composed close-up framed from the chest up — head naturally on the shoulders, correct proportions, hands relaxed and OUT OF FRAME below the composition (no hand gestures — the model mangles fingers). Natural mouth movement matching the words, gentle living expression, small head motion. Keep the character design exactly as in the start image; no text on screen.`,
              voiceId: v,
              durationSec: Math.min(15, spokenOf(line.text).length / 15 + 2.5),
            });
            if (res) {
              const vd = `speakvid${i}.mp4`;
              fs.copyFileSync(res.file, path.join(jobDir, vd));
              const ex = await run(
                "ffmpeg",
                ["-y", "-i", vd, "-vn", "-acodec", "libmp3lame", "-q:a", "3", f],
                jobDir
              );
              const ad = ex.code === 0 ? await probeDuration(path.join(jobDir, f)) : null;
              if (ad && ad > 1) speakVid = vd;
            }
          } catch {
            /* any failure — the line falls back to plain TTS below */
          }
        }
        if (!speakVid) {
          const spokenText = spokenOf(line.text).trim();
          if (!spokenText) {
            // Direction-only line (all [[...]], no speech): TTS providers
            // return junk for empty text — xAI answers 200 with a ~1KB body
            // ffmpeg cannot parse, which kills the whole dialogue stitch.
            // A short true silence keeps the line's slot without any TTS.
            const sil = await run(
              "ffmpeg",
              ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "0.6",
               "-c:a", "libmp3lame", "-q:a", "9", f],
              jobDir
            );
            if (sil.code !== 0) throw new Error(`silence synth failed for direction-only line ${i}`);
          } else {
            const report: TtsReport = {};
            // DRAFT-CUT: an unchanged line comes from the promoted draft's bank.
            const vKey = voiceBank.active ? voiceKey(clip.lang || "en", v ?? defaultVoice, spokenText) : "";
            const banked = vKey ? voiceBank.take(vKey) : null;
            const tts = banked
              ? { bytes: banked, provider: "bank" }
              : await synthesizeSpeech(spokenText, clip.lang || "en", v ?? defaultVoice, report);
            // Before the "no provider" check: a refusal for quota is the real
            // reason even when every fallback failed as well.
            if (report.elQuotaRefused) throw new Error(QUOTA_HALT);
            if (!tts) {
              throw new Error(
                "no voiceover provider — connect an ElevenLabs, xAI, or OpenAI key in the Operator Console"
              );
            }
            fs.writeFileSync(path.join(jobDir, f), tts.bytes);
            // Truncation guard: a provider can return a VALID mp3 holding only
            // part of the line (E03's 41-word command came back as 5.3s — God's
            // order cut off mid-sentence). No natural voice beats ~5.5 words/s,
            // so an impossibly short clip means partial audio: re-synthesize
            // once, keep the longer take.
            const wc = spokenText.split(/\s+/).length;
            if (wc >= 8 && !banked) {
              const d0 = await probeDuration(path.join(jobDir, f));
              if (d0 && d0 < wc / 5.5) {
                console.warn(`[tts] line ${i} suspiciously short (${d0.toFixed(1)}s for ${wc} words) — re-synthesizing`);
                // The second take can be the one that runs into the quota: its
                // fallback audio is longer, and would replace the line.
                const retryReport: TtsReport = {};
                const retry = await synthesizeSpeech(spokenText, clip.lang || "en", v ?? defaultVoice, retryReport);
                if (retryReport.elQuotaRefused) throw new Error(QUOTA_HALT);
                if (retry) {
                  const ftmp = `line${i}_retry.mp3`;
                  fs.writeFileSync(path.join(jobDir, ftmp), retry.bytes);
                  const d1 = await probeDuration(path.join(jobDir, ftmp));
                  if (d1 && d1 > d0) fs.copyFileSync(path.join(jobDir, ftmp), path.join(jobDir, f));
                }
              }
            }
            // DRAFT-CUT: bank the take that was kept, raw (before voice effects).
            if (vKey && !banked) {
              voiceBank.keep(
                { key: vKey, line: i, speaker: line.speaker, voice: v ?? defaultVoice ?? null, provider: tts.provider, chars: spokenText.length },
                fs.readFileSync(path.join(jobDir, f))
              );
            }
          }
        }
        // The divine voice: God's lines (VOICE/GOD speakers) get gently
        // deepened with a soft heavenly echo — authority wrapped in warmth.
        // Pitch down ~7% with tempo compensated so timing never drifts.
        if (/^(voice|god|the voice)$/i.test(line.speaker.trim()) && !speakVid) {
          const fx = `line${i}_god.mp3`;
          // Deep masculine and echoing: Brian (deep EL base via the atlas
          // mapping) pitched down a further 15% (tempo compensated so timing
          // never drifts), heavy low-end, long three-tap cathedral echo.
          const r = await run(
            "ffmpeg",
            ["-y", "-i", f, "-af",
             "asetrate=44100*0.85,aresample=44100,atempo=1.1765,bass=g=9:f=100,aecho=0.8:0.75:100|210|360:0.32|0.20|0.12,alimiter=limit=0.95",
             "-c:a", "libmp3lame", "-q:a", "3", fx],
            jobDir
          );
          if (r.code === 0) {
            fs.copyFileSync(path.join(jobDir, fx), path.join(jobDir, f));
            console.log(`[voice] divine effect applied to line ${i}`);
          } else {
            // A silent failure here once shipped a plain God voice — never again.
            console.error(`[voice] DIVINE EFFECT FAILED on line ${i} — God's line ships unprocessed. Investigate ffmpeg filter.`);
          }
        }
        // A parrot's line (speaker THE PARROT, owner 2026-11-28): the stock
        // voice pitched up half an octave, thinned and given a fast rasp, so
        // it squawks. Tempo is compensated, so the line's length is unchanged.
        if (/\bparrots?\b/i.test(line.speaker) && !speakVid) {
          const fx = `line${i}_parrot.mp3`;
          const r = await run(
            "ffmpeg",
            ["-y", "-i", f, "-af",
             "aresample=44100,asetrate=44100*1.5,aresample=44100,atempo=0.6667,highpass=f=500,treble=g=6:f=3000,tremolo=f=32:d=0.55,volume=1.6,alimiter=limit=0.95",
             "-c:a", "libmp3lame", "-q:a", "3", fx],
            jobDir
          );
          if (r.code === 0) {
            fs.copyFileSync(path.join(jobDir, fx), path.join(jobDir, f));
            console.log(`[voice] parrot effect applied to line ${i}`);
          } else {
            console.error(`[voice] PARROT EFFECT FAILED on line ${i} — the line ships in the plain voice.`);
          }
        }
        // The stitch concatenates DECODED audio, so the line's slot is its
        // decoded length — the container duration runs ~40ms long per MP3.
        const d =
          (await decodedDuration(path.join(jobDir, f))) ??
          (await probeDuration(path.join(jobDir, f))) ??
          Math.max(1, spokenOf(line.text).length / 15);
        let sp: number | undefined;
        if (v !== null && v !== undefined) {
          if (!spIndex.has(line.speaker)) spIndex.set(line.speaker, spIndex.size);
          sp = spIndex.get(line.speaker);
        }
        segs.push({ file: f, dur: d, line, sp, ...(speakVid ? { speak: speakVid } : {}) });
      }
      // Song runs: four or more consecutive short cast lines trading back and
      // forth read as sung verses — their captions render as sing-along
      // karaoke, and their words carry the k flag through alignment.
      {
        // Rhymed runs only — quick spoken banter is not a song (story-forms).
        const { songLines } = await import("./story-forms");
        const sung = songLines(
          segs.map((sg) => ({ frame: isFrameLine(sg.line), speaker: sg.line.speaker, text: sg.line.text })),
          L.code === "en" ? undefined : L.lastWord
        );
        sung.forEach((v, k) => { if (v) segs[k].song = true; });
      }
      // Comic and interactive timing: a flat 0.3s gap between every line reads
      // robotic. Call-and-response lines hold 2.5s so kids can actually shout
      // the answer; punchy cast exclamations get a 0.7s beat for the laugh to
      // land. Song lines keep the tight musical gap. A call is a line whose
      // own spoken words ask for the answer (music.ts isPauseLine — the same
      // rule the score uses to find the pause and keep music under it).
      const { isPauseLine } = await import("./music");
      for (const s of segs) {
        s.gap = isPauseLine(s.line.text, L.code)
          ? 2.5
          : !s.song && isFrameLine(s.line) && L.exclaimEnd.test(s.line.text.trim())
            ? 0.7
            : LINE_GAP;
      }
      // Character entrance motifs: the moment each cast member first speaks
      // (Pip's flute hop, Eli's strings, Naomi's harp strum on the score) —
      // computed with the final per-line gaps so timings match the stitch.
      {
        const MOTIF_WHO: Record<string, string> = { PIP: "pip", ELI: "eli", NAOMI: "naomi" };
        const seen = new Set<string>();
        let mt = 0;
        for (const s of segs) {
          const who = MOTIF_WHO[s.line.speaker];
          if (who && !seen.has(who)) {
            seen.add(who);
            speakerMotifs.push({ at: mt, who });
          }
          mt += s.dur + (s.gap ?? LINE_GAP);
        }
      }
      // Stitch: pad each line with its gap, concat, decode to WAV once.
      const inputs = segs.flatMap((s) => ["-i", s.file]);
      const fc =
        segs.map((s, i) => `[${i}:a]apad=pad_dur=${(s.gap ?? LINE_GAP).toFixed(2)}[p${i}]`).join(";") +
        `;${segs.map((_, i) => `[p${i}]`).join("")}concat=n=${segs.length}:v=0:a=1[a]`;
      const cres = await run(
        "ffmpeg",
        ["-y", ...inputs, "-filter_complex", fc, "-map", "[a]", "-c:a", "pcm_s16le", "voice.wav"],
        jobDir
      );
      if (cres.code !== 0) throw new Error(`dialogue stitch failed: ${cres.err.slice(-200)}`);
      voiceFile = "voice.wav";
      duration = (await probeDuration(path.join(jobDir, "voice.wav"))) ?? 0;
      if (!duration) throw new Error("could not read the narration's duration");
      // Word timings + beats from MEASURED line durations. Beats are split
      // along the frame/story boundary: lines spoken by the recurring cast
      // (the storyteller and listeners) cut to a fireside FRAME shot, while
      // narrator and guest-voice lines cut to STORY illustrations — the two
      // worlds never share a scene. Story narration also cuts to a fresh
      // illustration sooner (5s vs 8s), so the tale gets most of the pictures.
      words = [];
      let t = 0;
      const beatsAcc: { text: string; castText?: string; dur: number; frame?: boolean; speak?: string; song?: boolean; who?: string[]; cue?: PictureCue; lip?: LipLine }[] = [];
      // Lip-sync for every speaking character (premium films): a spoken line
      // long enough to read on a face becomes its own beat, and the animation
      // pass makes that beat's painted picture speak the line in time with
      // the character's own reading (lip-sync.ts). Never the narrator, never
      // the voice of God (who is never shown), never a sung line.
      const lipOf = (sg: (typeof segs)[number]): LipLine | undefined => {
        if (clip.animate !== 3 || !lipLang || sg.song || sg.speak) return undefined;
        const who = (sg.line.speaker ?? "").trim();
        if (!who || /^narrator$/i.test(who) || /^(voice|god|the voice)\b/i.test(who)) return undefined;
        const say = stripEmotionTags(spokenOf(sg.line.text)).replace(/\s+/g, " ").trim();
        if (sg.dur < 2 || sg.dur > 12.5 || say.length < 12 || say.length > 170) return undefined;
        const prop = castProps.find((p) => p.charname && p.charname.trim().toLowerCase() === who.toLowerCase());
        // S2E01 on build 34: a speaker whose face is light has no mouth, and
        // the talking clip drew a human face on the angel; and a line spoken
        // over a close-up of the LISTENER made the listener mouth the words.
        // Lip-sync only a speaker with a face, in a picture that shows them.
        // Build 37 test: the angel is a STORY character, not a cast prop, so
        // his description lives in the script's CAST line (and in the
        // direction), and the check on the prop alone let him through.
        const dirHere = directionOf(sg.line.text).toLowerCase();
        const castLine =
          (clip.script ?? "").match(
            new RegExp(`^#\\s*(?:CAST|GROUP)\\s*[—–-]\\s*${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:(.*)$`, "im")
          )?.[1] ?? "";
        // S2E01 on build 38: THE HEAVENLY HOST (a # GROUP, and its direction
        // said "made wholly of glowing … light") was lip-synced.
        const faceOfLight =
          /featureless|faces? (is |are )?(made )?of (pure )?light|head of light|figures? of [a-z, -]{0,30}light|made (wholly |entirely )?of [a-z, -]{0,30}light|face a .{0,24}glow/i;
        if (/\bangels?\b|heavenly host|seraph|cherub/i.test(who) || faceOfLight.test(`${prop?.meta ?? ""} ${castLine} ${dirHere}`))
          return undefined;
        const core = who.toLowerCase().replace(/^the\s+/, "").replace(/s$/, "");
        if (dirHere && !/^hold\b/.test(dirHere) && core && !dirHere.includes(core)) return undefined;
        const tags = [...spokenOf(sg.line.text).matchAll(/\[([a-z][a-z ]{2,24})\]/gi)].map((m) => m[1].toLowerCase());
        return { speaker: who, desc: prop?.meta ?? "", voice: voices.get(sg.line.speaker) ?? null, say, tags, file: sg.file };
      };
      let acc = { text: "", castText: "", dur: 0, frame: false, song: false, who: new Set<string>() };
      const flush = () => {
        if (acc.dur <= 0) return;
        const prev = beatsAcc[beatsAcc.length - 1];
        // Sub-2s slivers would be all fade — merge them into the neighbor,
        // but never into a speaking close-up (its visual is its own clip).
        if (prev && !prev.speak && acc.dur < 2) {
          prev.dur += acc.dur;
          prev.text += ` ${acc.text.trim()}`;
          prev.castText = `${prev.castText ?? ""} ${acc.castText.trim()}`;
          if (acc.who.size) prev.who = [...new Set([...(prev.who ?? []), ...acc.who])];
        } else {
          beatsAcc.push({
            text: acc.text.trim(),
            castText: acc.castText.trim(),
            dur: acc.dur,
            frame: acc.frame,
            ...(acc.song ? { song: true } : {}),
            ...(acc.who.size ? { who: [...acc.who] } : {}),
          });
        }
        acc = { text: "", castText: "", dur: 0, frame: acc.frame, song: acc.song, who: new Set<string>() };
      };
      for (const s of segs) {
        const gap = s.gap ?? LINE_GAP;
        // Estimate from the SPOKEN words only. Counting the silent [[direction]]
        // text here tripled the word count of a shot-by-shot script (S2E01:
        // 6,814 "words" for 2,754 spoken), so the recognition looked too thin
        // to trust (the 50% tests below), script captions were skipped, and
        // the estimate — directions and all — was burned into the film.
        // (Another language's caption words are cut by its own rule: lang.ts.)
        const spokenLine = stripEmotionTags(spokenOf(s.line.text));
        for (const w of L.code === "en" ? estimateWords(spokenLine, s.dur) : spreadWords(L.captionTokens(spokenLine), s.dur)) {
          words.push({
            ...w,
            s: w.s + t,
            e: w.e + t,
            ...(s.sp !== undefined ? { sp: s.sp } : {}),
            ...(s.song ? { k: 1 } : {}),
          });
        }
        t += s.dur + gap;
        // A speaking close-up is always its own beat: one line, one clip.
        if (s.speak) {
          flush();
          beatsAcc.push({ text: s.line.text, dur: s.dur + gap, frame: true, speak: s.speak });
          acc = { text: "", castText: "", dur: 0, frame: true, song: false, who: new Set<string>() };
          continue;
        }
        // A line with a picture cue is exactly one beat with exactly that
        // picture, whoever speaks it. On a lamp-room line this is what puts a
        // Bible illustration on screen while Naomi, Eli and Pip go on talking:
        // the beat is a STORY beat (painted, cast and guarded like one) and
        // only the voice stays in the room.
        const cue = pictureCueOf(s.line.text);
        // HOLD: the line is spoken over the picture already on screen — the
        // previous beat simply lasts longer. (With nothing before it, or
        // after a speaking close-up, it is an ordinary lamp-room line.)
        if (cue?.kind === "hold") {
          flush();
          const prev = beatsAcc[beatsAcc.length - 1];
          if (prev && !prev.speak) {
            prev.dur += s.dur + gap;
            prev.text += ` ${spokenOf(s.line.text)}`;
            continue;
          }
        }
        if (cue && cue.kind !== "hold") {
          flush();
          const guest = !isFrameLine(s.line) && !/^narrator$/i.test(s.line.speaker ?? "");
          const divine = /^(voice|god|the voice)\b/i.test(s.line.speaker ?? "");
          beatsAcc.push({
            text: s.line.text,
            castText: divine ? (s.line.text.match(/\[\[[^\]]*\]\]/g) ?? []).join(" ") : s.line.text,
            dur: s.dur + gap,
            frame: false,
            cue,
            ...(guest ? { who: [s.line.speaker] } : {}),
            // A guest speaking in their own directed picture talks on screen
            // (a RECALL is a remembered still and stays one).
            ...(guest && !divine && cue.kind !== "recall" && lipOf(s) ? { lip: lipOf(s) } : {}),
          });
          acc = { text: "", castText: "", dur: 0, frame: false, song: false, who: new Set<string>() };
          continue;
        }
        const lip = lipOf(s);
        if (lip) {
          flush();
          const fr = isFrameLine(s.line);
          beatsAcc.push({
            text: s.line.text,
            castText: s.line.text,
            dur: s.dur + gap,
            frame: fr,
            ...(fr ? {} : { who: [s.line.speaker] }),
            lip,
          });
          acc = { text: "", castText: "", dur: 0, frame: fr, song: false, who: new Set<string>() };
          continue;
        }
        const frame = isFrameLine(s.line);
        const song = s.song === true;
        // A song starting or ending is a visual boundary too — the sing-along
        // beat gets its own illustration window.
        if (acc.dur > 0 && (frame !== acc.frame || song !== acc.song)) flush();
        // A story line that brings its OWN [[direction]] is its own shot. The
        // 5s rule below used to fold a short directed line into the next one,
        // and the second direction was then never painted — a film written
        // shot by shot still played as one picture every ten seconds. Slivers
        // under 2.5s stay folded in (they would be all fade).
        else if (!frame && acc.dur >= 2.5 && s.line.text.includes("[[")) flush();
        acc.frame = frame;
        acc.song = song;
        // Story-beat speakers feed the deterministic character casting.
        if (!frame && s.line.speaker && !/^narrator$/i.test(s.line.speaker)) acc.who.add(s.line.speaker);
        acc.text += ` ${s.line.text}`;
        // Divine speech never casts the names it QUOTES — but it is still
        // cast FAITHFULLY: "I am the God of Abraham your father" must not
        // paint the patriarchs into Jacob's dream (E11 b13), yet the LISTENER
        // the Voice addresses (named in the line's [[direction]] — "the ray
        // falls on Jacob's sleeping face") keeps his locked design. So for
        // VOICE/GOD lines only the [[direction]] text feeds cast matching;
        // the spoken quote itself never summons anyone into frame.
        if (/^(voice|god|the voice)\b/i.test(s.line.speaker ?? "")) {
          const dirs = (s.line.text.match(/\[\[[^\]]*\]\]/g) ?? []).join(" ");
          if (dirs) acc.castText += ` ${dirs}`;
        } else {
          acc.castText += ` ${s.line.text}`;
        }
        acc.dur += s.dur + gap;
        if (acc.dur >= (frame ? 8 : 5)) flush();
      }
      if (acc.dur > 0) {
        const prev = beatsAcc[beatsAcc.length - 1];
        if (prev && !prev.speak && acc.dur < 3 && prev.frame === acc.frame) {
          prev.dur += acc.dur;
          prev.text += ` ${acc.text.trim()}`;
          if (acc.who.size) prev.who = [...new Set([...(prev.who ?? []), ...acc.who])];
        } else flush();
      }
      dialogueBeats = beatsAcc;
      // Forced alignment: true word timings from the stitched narration,
      // with each word re-assigned its line's speaker for the caption tints.
      const aligned = await alignNarration(jobDir, voiceFile, sttLang);
      // The script is the truth about the WORDS; recognition is only the clock.
      // Recognised text captioned "Bethel" as "APPLE" and "manna" as "MANOR",
      // dropped whole sung lines, and (assigning words to speakers by time
      // window) tinted a line's first words in the previous speaker's colour.
      // So caption the script's own words on the recogniser's timings; the
      // window mapping below remains only as the fallback for a recognition
      // too poor to act as a clock.
      // Every language of the table (lang.ts): each has its own word fold
      // (accents, « », apostrophes) and its own way of cutting a line into
      // caption words. A language the table does not hold keeps the heard
      // words, as before — folded in plain ASCII, a Cyrillic, Arabic or CJK
      // script would be captioned with nothing but its digits and Latin names.
      const scriptCaptions = tabled;
      let scripted: TranscriptWord[] | null = null;
      if (scriptCaptions && aligned && aligned.length >= words.length * 0.5) {
        const { scriptCaptionWords } = await import("./caption-align");
        let lt = 0;
        const capLines = segs.map((seg) => {
          const slot = {
            tokens: L.captionTokens(stripEmotionTags(spokenOf(seg.line.text))),
            s: lt,
            e: lt + seg.dur,
            ...(seg.sp !== undefined ? { sp: seg.sp } : {}),
            ...(seg.song ? { k: 1 } : {}),
          };
          lt += seg.dur + (seg.gap ?? LINE_GAP);
          return slot;
        });
        scripted = scriptCaptionWords(capLines, aligned, L.norm);
        if (!scripted) console.warn("[captions] recognition too far from the script — falling back to heard words");
      }
      if (scripted) {
        words = scripted;
      } else if (aligned && aligned.length >= words.length * 0.5) {
        const windows: { s: number; e: number; sp?: number; k?: number; fix?: string[] }[] = [];
        let wt = 0;
        for (const seg of segs) {
          const gap = seg.gap ?? LINE_GAP;
          // God's lines ship through the divine effect (pitched down, heavy
          // low end, cathedral echo), and STT mis-hears that audio — "You may
          // surely eat of every tree" came back as "You may share this with
          // every tree". Scripture must never be misquoted on screen, so a
          // divine line keeps the SCRIPT's own words and borrows only the
          // timing from alignment.
          const divine = /^(voice|god|the voice)$/i.test(seg.line.speaker.trim());
          const fix = divine
            ? L.captionTokens(stripEmotionTags(spokenOf(seg.line.text)))
            : null;
          windows.push({
            s: wt,
            e: wt + seg.dur + gap,
            sp: seg.sp,
            ...(seg.song ? { k: 1 } : {}),
            ...(fix?.length ? { fix } : {}),
          });
          wt += seg.dur + gap;
        }
        let mapped = aligned.map((w) => {
          const mid = (w.s + w.e) / 2;
          const win = windows.find((x) => mid >= x.s && mid < x.e);
          if (!win) return w;
          return {
            ...w,
            ...(win.sp !== undefined ? { sp: win.sp } : {}),
            ...(win.k ? { k: 1 } : {}),
          };
        });
        const inWindow = (w: TranscriptWord, x: { s: number; e: number }) => {
          const mid = (w.s + w.e) / 2;
          return mid >= x.s && mid < x.e;
        };
        for (const win of windows) {
          if (!win.fix) continue;
          const heard = mapped.filter((w) => inWindow(w, win));
          // Span the scripture evenly across the audio the aligner actually
          // found for this line (falling back to the whole slot if it found
          // none), so the words still land under the voice.
          const s0 = heard.length ? heard[0].s : win.s;
          const e0 = heard.length ? heard[heard.length - 1].e : win.e;
          const per = Math.max(0.12, (e0 - s0) / win.fix.length);
          const scripture: TranscriptWord[] = win.fix.map((t, i) => ({
            w: t,
            s: s0 + i * per,
            e: s0 + (i + 1) * per,
            ...(win.sp !== undefined ? { sp: win.sp } : {}),
          }));
          mapped = mapped.filter((w) => !inWindow(w, win)).concat(scripture);
        }
        mapped.sort((a, b) => a.s - b.s);
        words = mapped;
      }
    } else {
      // DRAFT-CUT: the one narration take, banked and reused like a line.
      const soloKey = voiceBank.active ? voiceKey(clip.lang || "en", defaultVoice, spokenOf(clip.script)) : "";
      const soloBanked = soloKey ? voiceBank.take(soloKey) : null;
      const tts = soloBanked
        ? { bytes: soloBanked, provider: "bank" }
        : await synthesizeSpeech(spokenOf(clip.script), clip.lang || "en", defaultVoice);
      if (tts && soloKey && !soloBanked) {
        voiceBank.keep(
          { key: soloKey, line: -1, speaker: "", voice: defaultVoice ?? null, provider: tts.provider, chars: spokenOf(clip.script).length },
          tts.bytes
        );
      }
      if (!tts) {
        throw new Error(
          "no voiceover provider — connect an ElevenLabs, xAI, or OpenAI key in the Operator Console"
        );
      }
      const voicePath = path.join(jobDir, "voice.mp3");
      fs.writeFileSync(voicePath, tts.bytes);
      duration = (await probeDuration(voicePath)) ?? 0;
      if (!duration) throw new Error("could not read the narration's duration");
      words = estimateWords(clip.script, duration);
      const aligned = await alignNarration(jobDir, "voice.mp3", sttLang);
      if (aligned && aligned.length >= words.length * 0.5) words = aligned;
    }

    // DRAFT-CUT: the bank's index, and what this render paid for or reused.
    if (voiceBank.active) {
      voiceBank.flush();
      const vs = voiceBank.stats();
      console.log(
        `[draft-cut] ${clip.id} ${draft ? "draft" : `promoted from ${clip.promoteFrom}`}: voice lines reused ${vs.reused}, paid ${vs.paid} ${JSON.stringify(vs.providers)}`
      );
    }
    let ass = buildAss(
      words,
      0,
      duration,
      clip.style as CaptionStyle,
      clip.position as CaptionPosition
    );
    if (needsWatermark(clip.userEmail)) {
      ass = withWatermark(ass, { w: 1080, h: 1920 }, duration);
    }
    fs.writeFileSync(path.join(jobDir, "subs.ass"), ass, "utf8");

    // Documentary mode: an art-director pass classifies each beat — data
    // becomes drawn stat cards and bar charts, enumerations become bullet
    // cards, the rest gets styled AI imagery with varied motion. Any failure
    // falls back to the waveform canvas.
    const beats = dialogueBeats ?? splitBeats(clip.script, duration);
    // Motion-picture orientation: landscape features render 1920x1080 through
    // the segmented path (stills, b-roll and animation all pass the same
    // scale/crop, so any source aspect lands correctly on the wide canvas).
    const wide = clip.orient === "landscape";
    const images: string[] = [];
    const kinds: string[] = [];
    // The exact prompt behind each generated beat image — re-roll fuel for the
    // scene editor; empty where the visual wasn't prompt-generated.
    const beatPrompts: string[] = [];
    // QA identity refs: image index -> the registered sheet this beat's solo
    // character was anchored to, so the gate can verify the face matches.
    const qaRefMap = new Map<number, { file: string; name: string }>();
    // Image index -> the characters of that beat who shine by design (a form
    // clothed in a holy glow): the gate must not fail THEIR light as an
    // unstaged figure, and is told who they are so it can still fail another.
    const qaGlow = new Map<number, string[]>();
    // Image indexes where a staged-only figure (the LORD, a vision of
    // Daniel 7) was rightly cast by the direction.
    const qaStaged = new Set<number>();
    // Picture cues (picture-cues.ts), by image index: beats whose picture was
    // lifted from the gallery, and beats painted now that the gallery keeps.
    const galleryHits = new Map<number, PictureCue>();
    const galleryNew = new Map<number, PictureCue>();
    // Image indexes the renderer cast a story character into (build 44: an
    // empty picture is decided from who is in it, opening.ts isEmptyPicture).
    const castedBeats = new Set<number>();
    // Image indexes whose painted bars could not be mended: never filed into
    // the gallery, and the log asks for a human.
    const letterboxFlagged = new Set<number>();
    // Painted letterbox bars (build 44): every still is checked as it is
    // made. A painted one is re-rolled once (`reroll`, the same request), and
    // only if that comes back barred too is it mended (extended, else
    // cropped — mendLetterbox). Returns what happened to the still.
    const guardBars = async (
      file: string,
      idx: number,
      reroll: (() => Promise<Buffer | null>) | null,
      why: string
    ): Promise<string> => {
      try {
        const { letterboxOfAsync } = await import("./letterbox");
        const abs = path.join(jobDir, file);
        const bars = await letterboxOfAsync(abs);
        if (!bars?.letterboxed) return "clean";
        console.warn(`[letterbox] #${idx} (${why}): bars painted in, ${bars.top}px top / ${bars.bottom}px bottom`);
        if (reroll && !draft) { // DRAFT-CUT: painted once — bars are mended, never re-rolled
          const again = await reroll().catch(() => null);
          if (again) {
            const tmp = `${abs}.reroll.png`;
            fs.writeFileSync(tmp, again);
            const b2 = await letterboxOfAsync(tmp);
            if (b2 && !b2.letterboxed) {
              fs.renameSync(tmp, abs);
              console.log(`[letterbox] #${idx}: re-rolled without bars`);
              return "rerolled";
            }
            fs.rmSync(tmp, { force: true });
          }
        }
        const r = await mendLetterbox(abs, wide, `#${idx}`);
        if (!r || r.status === "flagged") letterboxFlagged.add(idx);
        return r?.status ?? "flagged";
      } catch {
        return "unchecked";
      }
    };
    // Stock providers used — credited in the publish description per their
    // API terms (Pixabay asks that the source be shown).
    const brollProviders = new Set<string>();
    // Whether any beat carries AI-generated motion — disclosed in the publish
    // description, same honesty rule as stock credits.
    let animUsed = false;
    const lipBeats = new Set<number>();
    // Build 47: the clip gate's verdict per animated beat (plan.beats[i].gate)
    // and the film's gate cost line (plan.gate).
    const gateRecords = new Map<number, import("./clip-gate-core").GateRecord>();
    let gateSummary: import("./clip-gate-core").GateStats | null = null;
    // Scenes animated with a premium move (dolly zoom, paint-into-being).
    const premiumMotion = new Map<number, "dolly" | "bloom">();
    // The QA gate's one-line verdict, persisted to the clip for the operator.
    let qaSummary = "";
    // Story-cast names, hoisted for the leitmotif layer at splice time.
    let storyCastNames: string[] = [];
    // UGC spokesperson mode: every beat is the SAME presenter frame (persona
    // image), animated with speaking-style motion. No scene planning, no
    // cards, no b-roll — one person talking to camera, captions on top.
    let ugcUsed = false;
    if (clip.vstyle === "ugc" && clip.personaId) {
      try {
        const { personaImagePath } = await import("./db");
        const personaAbs = personaImagePath(clip.personaId);
        if (fs.existsSync(personaAbs) && beats.length >= 1) {
          for (let i = 0; i < beats.length; i++) {
            const name = `beat${i}.png`;
            fs.copyFileSync(personaAbs, path.join(jobDir, name));
            images.push(name);
            kinds.push("image");
            beatPrompts.push("");
          }
          ugcUsed = true;
          if (clip.animate && !draft) { // DRAFT-CUT: no animation
            const { animateStill, ANIM_MODELS, animSecondsLeft } = await import("./video-gen");
            const { getVideoStyle } = await import("./scenes");
            const { bestPlanFor } = await import("./db");
            const motion = getVideoStyle("ugc")!.motionPrompt("");
            let left = animSecondsLeft(bestPlanFor(clip.userEmail), clip.userEmail);
            const jobs: Promise<void>[] = [];
            for (let i = 0; i < beats.length && jobs.length < 8; i++) {
              const want = Math.min(15, Math.max(1, Math.ceil(beats[i].dur)));
              if (want > left) continue;
              left -= want;
              const idx = i;
              jobs.push(
                animateStill({
                  email: clip.userEmail,
                  pngPath: path.join(jobDir, images[idx]),
                  motion,
                  durationSec: beats[idx].dur,
                  model: ANIM_MODELS.lite,
                  resolution: "720p",
                })
                  .then((res) => {
                    if (!res) return;
                    const vname = `anim${idx}.mp4`;
                    fs.copyFileSync(res.file, path.join(jobDir, vname));
                    images[idx] = vname;
                    kinds[idx] = "anim";
                    animUsed = true;
                  })
                  .catch(() => {})
              );
            }
            await Promise.all(jobs);
          }
        }
      } catch {
        images.length = 0;
        kinds.length = 0;
      }
    }
    // A render that must not go on (a script whose declared cast cannot be
    // cast): thrown out of the painting pass instead of falling back to it.
    let fatal: Error | null = null;
    if (images.length === 0 && beats.length >= 3) {
      try {
        const {
          planScenes,
          renderSceneStill,
          imagePromptFor,
          fetchBrollVideo,
          getVideoStyle,
          constrainScenes,
          castSheetFor,
          storyCastFor,
          storyPropsFor,
        } = await import("./scenes");
        const { generateBackground } = await import("./images");
        // Visual style preset (Animation Studio): bakes art direction + motion
        // language per beat; null = the documentary default.
        const styleDef = getVideoStyle(clip.vstyle);
        // Props library: user-supplied characters/products/settings/style refs
        // steer every scene through their vision-derived descriptions.
        let propCast: string | null = null;
        let propExtra = "";
        // Cast portrait files — reference_images for pixel-level character
        // continuity on premium-motion renders (verified live on video-1.5).
        const castRefs: string[] = [];
        // Archival props: the user's own photos, used AS the visuals (Ken
        // Burns treatment, pixels never AI-altered — authenticity is their
        // whole value), woven between generated scenes.
        const archival: string[] = [];
        if (clip.props) {
          try {
            const { getPersona, personaImagePath, persona360Path } = await import("./db");
            const ids = JSON.parse(clip.props) as string[];
            const chars: string[] = [];
            for (const pid of ids.slice(0, 4)) {
              const p = getPersona(clip.userEmail, pid);
              if (!p) continue;
              if (p.ptype === "archival") {
                const f = personaImagePath(p.id);
                if (fs.existsSync(f)) archival.push(f);
                continue;
              }
              if (!p.meta) continue;
              if (p.ptype === "character" || p.ptype === "presenter") {
                chars.push(p.meta);
                // The 360° turnaround sheet beats the single portrait as an
                // identity anchor — multi-view references hold a character's
                // look through animation far better than one angle.
                const sheet = persona360Path(p.id);
                const img = fs.existsSync(sheet) ? sheet : personaImagePath(p.id);
                if (fs.existsSync(img)) castRefs.push(img);
              }
              else if (p.ptype === "product")
                propExtra += ` Feature this exact product prominently in the scene: ${p.meta}.`;
              else if (p.ptype === "setting") propExtra += ` The scene takes place in: ${p.meta}.`;
              else if (p.ptype === "style") propExtra += ` Match this visual style exactly: ${p.meta}.`;
            }
            if (chars.length) propCast = chars.join(" — and a second character: ");
          } catch {
            /* malformed props — render without them */
          }
        }
        // Pixel identity anchor: one cast-sheet image per render. Frame-beat
        // stills are composed by EDITING it (img2img), so the recurring cast's
        // faces match their portraits pixel-to-pixel in every scene instead of
        // being reinvented from a text description each time.
        let castSheetPng: Buffer | null = null;
        if (castRefs.length) {
          try {
            const n = Math.min(4, castRefs.length);
            const inputs = castRefs.slice(0, n).flatMap((p) => ["-i", p]);
            const fcc =
              n > 1
                ? castRefs.slice(0, n).map((_, j) => `[${j}:v]scale=-2:1024[s${j}]`).join(";") +
                  `;${castRefs.slice(0, n).map((_, j) => `[s${j}]`).join("")}hstack=${n}[v]`
                : "[0:v]scale=-2:1024[v]";
            const rc = await run(
              "ffmpeg",
              ["-y", ...inputs, "-filter_complex", fcc, "-map", "[v]", "-frames:v", "1", "castsheet.png"],
              jobDir
            );
            if (rc.code === 0) castSheetPng = fs.readFileSync(path.join(jobDir, "castsheet.png"));
            // A 3D film (look.ts): the lamp-room trio's sheet is re-rendered
            // in 3D ONCE, so every fireside picture copies the same 3D cast
            // instead of each picture restyling the 2D portraits its own way.
            if (castSheetPng && (await import("./look")).filmLook() === "3d") {
              const { editImage } = await import("./images");
              const sheet3d = await editImage(
                castSheetPng,
                "Re-render this exact character line-up as premium 3D computer-animated family feature film character models: the very same characters side by side in the same order and layout — the same faces, ages, skin tones, hair, clothes and colours, and the same small lamb — now fully modelled and rendered in 3D with soft subsurface-scattered skin, finely detailed hair, wool and woven cloth, appealing rounded design and soft studio lighting. Nobody added, nobody removed, nothing about anyone changed. Absolutely no text, letters or labels.",
                { task: "image.sheet", purpose: "sheet-3d:cast" }
              ).catch(() => null);
              if (sheet3d) {
                castSheetPng = sheet3d;
                fs.writeFileSync(path.join(jobDir, "castsheet.png"), sheet3d);
              }
            }
          } catch {
            /* no sheet — frame beats fall back to text-described cast */
          }
        }
        let archIdx = 0;
        let imageBeatNo = 0;
        // Character consistency, OpenArt-style: user-picked cast wins; else a
        // generated cast sheet for styles that want one — but never for a
        // dialogue script with no character props: a narrated special (the
        // Creation film) must not grow an invented recurring character, and
        // its scenes should track the narration alone.
        const cast =
          propCast ??
          (styleDef?.castSheet && !dialogueBeats
            ? await castSheetFor(clip.title, clip.script).catch(() => null)
            : null);
        // Story cast sheet (dialogue scripts with the frame/story split): the
        // tale's own recurring characters, designed once for every story
        // illustration — the frame cast never enters the tale, and the tale's
        // hero keeps one face across the whole film.
        // The cast and prop passes read the default looks only: a character's
        // alternate forms (`# FORM` notes) are applied per beat further down.
        const scriptForCast = withoutFormNotes(clip.script ?? "");
        const llmCast = dialogueBeats
          ? await storyCastFor(clip.title, scriptForCast).catch(() => null)
          : null;
        // Never a film without its cast (build 44): when the LLM pass comes
        // back empty — S1E05's re-render: every provider failed, the cast was
        // silently skipped, no sheet anchored any of 118 pictures — the cast
        // is read from the writer's own # CAST / # GROUP lines, looked up in
        // the registry. The registry, the recall bench and the forms below
        // run either way.
        const castRegistry = dialogueBeats ? (await import("./db")).getStoryCastRegistry(clip.userEmail) : [];
        const declaredCast = dialogueBeats ? scriptCastLines(scriptForCast) : [];
        const storyCast: Awaited<ReturnType<typeof storyCastFor>> = dialogueBeats
          ? llmCast?.length
            ? llmCast
            : castFromScript(scriptForCast, castRegistry, { beats: beats.map((b) => b.text) })
          : null;
        if (dialogueBeats && !llmCast?.length && storyCast?.length) {
          console.warn(`[cast] ${clip.id}: the cast pass returned nothing — cast from the script's # CAST lines instead: ${storyCast.map((c) => c.name).join(", ")}`);
        }
        if (declaredCast.length && !storyCast?.length) {
          fatal = new Error(
            `The script declares ${declaredCast.length} cast (${declaredCast.map((c) => c.name).join(", ")}) in # CAST / # GROUP lines, but none of them could be cast — stopping before any picture is painted, so the film is not made without its characters.`
          );
          throw fatal;
        }
        // 360° profiles for the tale's own characters: one multi-view
        // turnaround per design, generated once and used as the img2img
        // identity anchor for every story beat the character carries alone —
        // the technique AI films use to hold a face across hundreds of shots.
        const story360: (Buffer | null)[] = [];
        // Alternate forms of the tale's characters, each with its own sheet.
        const storyForms: (StoryForm & { sheet: Buffer | null; glows: boolean; waistUp: boolean })[] = [];
        if (storyCast) {
          // The series bible: a character's FIRST appearance registers their
          // design and 360° sheet; every later episode reuses that exact
          // sheet, so Abraham in episode 15 is pixel-for-pixel the Abraham of
          // episode 13. Life stages get separate era entries (age/15 bucket),
          // so boy Isaac and grown Isaac never collide.
          const { upsertStoryCharacter } = await import("./db");
          const regDir = path.join(RENDERS_DIR, "storycast");
          fs.mkdirSync(regDir, { recursive: true });
          // Ages in words count (story-forms.ts ageOfDesign — the same rule the
          // script-cast fallback matches the registry by).
          const ageOf = ageOfDesign;
          const eraOf = (a: number | null) => (a === null ? -1 : Math.round(a / 15));
          const registry = castRegistry;
          const inFilm = new Set<string>();
          for (let c = 0; c < storyCast.length; c++) {
            // A cast pass may decorate a name ("ADAM (the first man)"): the
            // registry, the forms and the beat casting know the plain one.
            // …unless the decorated name is itself a registered character, or
            // the plain one is already taken by an earlier entry ("DAVID (the
            // shepherd boy)" and "DAVID (the king)" must not both become DAVID).
            const plain = plainCastName(storyCast[c].name);
            const asWritten = storyCast[c].name.trim().toUpperCase();
            if (
              plain &&
              plain.toUpperCase() !== asWritten &&
              !registry.some((r) => r.charname === asWritten) &&
              !storyCast.some((o, j) => j < c && o.name.trim().toUpperCase() === plain.toUpperCase())
            ) {
              storyCast[c].name = plain;
            }
            const key = storyCast[c].name.trim().toUpperCase();
            inFilm.add(key);
            const age = ageOf(storyCast[c].design);
            let hit = registry.find((r) => {
              if (r.charname !== key || !r.sheetPath || !fs.existsSync(r.sheetPath)) return false;
              return sameAge(age, ageOf(r.design));
            });
            // God listed under another of His names ("THE LORD GOD") is the
            // registered THE LORD — never a new character to design, draw a
            // turnaround of and register.
            if (!hit && isGodName(key)) {
              hit = registry.find((r) => r.charname === "THE LORD" && !!r.sheetPath && fs.existsSync(r.sheetPath));
            }
            if (hit) {
              // The registered look is authoritative — design and pixels both.
              storyCast[c].design = hit.design;
              const buf = await (await import("./look")).sheetForLook(hit.sheetPath!, "character", {
                name: key,
                design: hit.design,
              });
              story360.push(buf);
              fs.writeFileSync(path.join(jobDir, `story360_${c}.png`), buf);
              continue;
            }
            const sheet = await generateBackground(
              `Character turnaround reference sheet: ${storyCast[c].design} — the exact same character shown in four full-body views side by side on one plain light background: front view, three-quarter view, side profile, and back view, all in the same neutral standing pose, plus one close-up head-and-shoulders detail panel. Hand-painted 2D storybook cartoon style, clean studio reference sheet, consistent flat lighting, absolutely no text, letters or labels.`
            ).catch(() => null);
            story360.push(sheet ?? null);
            if (sheet) {
              fs.writeFileSync(path.join(jobDir, `story360_${c}.png`), sheet);
              const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
              const regPath = path.join(regDir, `${slug}-${eraOf(age)}-${Math.random().toString(36).slice(2, 8)}.png`);
              try {
                // A cast read from the script's # CAST lines when the cast pass
                // failed (build 44) is never registered: its design is the
                // writer's line, unchecked, with no aliases.
                if (llmCast?.length) fs.writeFileSync(regPath, sheet);
                if (!draft && llmCast?.length && (await import("./look")).filmLook() !== "3d") upsertStoryCharacter(clip.userEmail, {
                  charname: key,
                  era: eraOf(age),
                  design: storyCast[c].design,
                  aliases: storyCast[c].aliases,
                  sheetPath: regPath,
                });
              } catch {
                /* registry is a bonus — the render carries on regardless */
              }
            }
          }
          // The recall bench: every OTHER registered character rides along,
          // matched by NAME only (never alias — "the boy" must not summon
          // Isaac into an unrelated tale). A flashback or thought-bubble beat
          // that says "Abraham" paints THE registered Abraham.
          for (const r of registry) {
            if (r.charname.startsWith("PLACE:")) continue; // plates are not people
            if (r.charname.startsWith("FORM:")) continue; // a form rides with its character, below
            // JESUS is never auto-recalled by name-match: His appearances are
            // always explicit, via the locked [[Vignette]]/[[Echo]]/[[Memory]]
            // templates — a narration mention must not place Him in-scene
            // (the series-bible Never rule for OT settings).
            if (r.charname === "JESUS") continue;
            if (inFilm.has(r.charname) || !r.sheetPath || !fs.existsSync(r.sheetPath)) continue;
            inFilm.add(r.charname);
            // A 3D film's bench rides the 3D sheets too: it read the 2D file,
            // so a recalled character came into a 3D picture as a flat drawing.
            // Only a name the script uses can ever be cast, and each first
            // re-rendering is a paid edit (the registry holds over a hundred
            // people), so only those are re-rendered; the rest are never used.
            const named = isGodName(r.charname) || wordIn(clip.script ?? "", r.charname.replace(/^THE\s+/i, ""));
            const buf = named
              ? await (await import("./look")).sheetForLook(r.sheetPath, "character", { name: r.charname, design: r.design })
              : fs.readFileSync(r.sheetPath);
            storyCast.push({ name: r.charname, design: r.design, aliases: [] });
            story360.push(buf);
            fs.writeFileSync(path.join(jobDir, `story360_${storyCast.length - 1}.png`), buf);
          }
          // Alternate FORMS (`# FORM — NAME (KEY): design`): one character,
          // more than one locked look — Adam before and after Eden. A beat
          // uses a form only where its [[direction]] names the form's key;
          // every other beat keeps the look above. A form is registered like
          // a character (its own FORM:NAME:KEY row and sheet), so it is the
          // same picture in every episode. Best-effort: a form that cannot be
          // set up is simply not offered, and the default look stands.
          try {
            const declared = parseForms(clip.script ?? "");
            const formLines = countFormLines(clip.script ?? "");
            if (formLines > declared.length) {
              // A `# FORM` line that does not parse is a look that silently
              // never appears — say so where the operator will see it.
              console.warn(
                `[forms] ${clip.id}: ${formLines} "# FORM" lines, ${declared.length} understood — write "# FORM — NAME (KEY): design" (one per name and key)`
              );
            }
            for (const f of declared) {
              if (!inFilm.has(f.name)) continue; // only characters of this film
              const key = formRegistryKey(f);
              const hit = registry.find((r) => r.charname === key && r.sheetPath && fs.existsSync(r.sheetPath));
              let design = f.design;
              let sheet: Buffer | null = null;
              if (hit) {
                // The registered form is authoritative — design and pixels
                // both, exactly like a registered character: a script cannot
                // drift a locked look. Changing one is done in the registry.
                design = hit.design;
                sheet = await (await import("./look")).sheetForLook(hit.sheetPath!, "character", {
                  name: f.name,
                  design: hit.design,
                });
                if (hit.design.trim() !== f.design.trim()) {
                  console.warn(
                    `[forms] ${clip.id}: ${key} — the script's wording differs from the registered form; the registered one is used`
                  );
                }
              } else {
                // Not the four full-body turnaround: a form may exist exactly
                // because of how it must be framed or dressed. One that is
                // framed at the waist gets portrait panels only — a sheet is
                // reused in every later film and is never inspected.
                sheet = await generateBackground(
                  designIsWaistUp(f.design)
                    ? `Character reference sheet: ${f.design} — the exact same character shown as three WAIST-UP portrait panels side by side on one plain light background (facing front, three-quarter left, three-quarter right), each panel cropped at the waist so that nothing below the waist is in the picture, plus one close-up head-and-shoulders detail panel; NO full-body view. Hand-painted 2D storybook cartoon style, clean studio reference sheet, consistent flat lighting, absolutely no text, letters or labels.`
                    : `Character reference sheet: ${f.design} — the exact same character shown three times side by side on one plain light background (front view, three-quarter view, side profile), every view framed and dressed exactly as this description requires, plus one close-up head-and-shoulders detail panel. Hand-painted 2D storybook cartoon style, clean studio reference sheet, consistent flat lighting, absolutely no text, letters or labels.`
                ).catch(() => null);
                if (sheet) {
                  const slug = `${f.name}-${f.key}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48);
                  const regPath = path.join(regDir, `form-${slug}-${Math.random().toString(36).slice(2, 8)}.png`);
                  try {
                    fs.writeFileSync(regPath, sheet);
                    if (!draft && (await import("./look")).filmLook() !== "3d") upsertStoryCharacter(clip.userEmail, {
                      charname: key,
                      era: -1,
                      design: f.design,
                      aliases: [],
                      sheetPath: regPath,
                    });
                  } catch {
                    /* registry is a bonus — the render carries on regardless */
                  }
                }
              }
              if (sheet) fs.writeFileSync(path.join(jobDir, `form360_${storyForms.length}.png`), sheet);
              storyForms.push({
                ...f,
                design,
                sheet,
                glows: designGlows(design),
                waistUp: designIsWaistUp(design),
              });
            }
          } catch {
            /* forms are best-effort */
          }
          storyCastNames = storyCast.map((c) => c.name);
          console.log(
            `[cast] ${clip.id}: ${storyCast.length} story cast (${llmCast?.length ? "cast pass" : "script # CAST lines"}${storyForms.length ? `, ${storyForms.length} form(s)` : ""}), ${story360.filter(Boolean).length} sheet(s): ${storyCast.map((c, k) => `${c.name}${story360[k] ? "" : " (no sheet)"}`).join(", ") || "none"}`
          );
        }
        // Location plates: `# PLACE — NAME: description` production notes
        // register an establishing shot ONCE (per user, cross-episode, in the
        // same registry under a PLACE: key); cast-less beats that name the
        // place render as img2img edits of the plate — sets stay as
        // consistent as faces.
        const placeDefs: { name: string; desc: string }[] = [];
        const placePlates: (Buffer | null)[] = [];
        // A 3D film anchors a story picture on every reference it has at once
        // — the sheets of the people in it and the plate of its place — in one
        // multi-image edit (the painting loop below). A 2D film keeps its
        // one-reference routes exactly as they were.
        const multiRef = (await import("./look")).filmLook() === "3d";
        if (dialogueBeats && clip.script) {
          for (const m of clip.script.matchAll(/^#\s*PLACE\s*[—-]\s*([^:]{2,40}):\s*(.{10,400})$/gim)) {
            placeDefs.push({ name: m[1].trim(), desc: m[2].trim() });
          }
          if (placeDefs.length) {
            try {
              const { getStoryCastRegistry, upsertStoryCharacter } = await import("./db");
              const regDir = path.join(RENDERS_DIR, "storycast");
              fs.mkdirSync(regDir, { recursive: true });
              const registry = getStoryCastRegistry(clip.userEmail);
              // Up to ten plates per film (was six — a deeper episode visits
              // more places, and an unplated place loses its establishing set).
              for (const p of placeDefs.slice(0, 10)) {
                const key = `PLACE:${p.name.toUpperCase()}`;
                const hit = registry.find((r) => r.charname === key && r.sheetPath && fs.existsSync(r.sheetPath));
                if (hit) {
                  placePlates.push(await (await import("./look")).sheetForLook(hit.sheetPath!, "place"));
                  continue;
                }
                const plate = await generateBackground(
                  `Hand-painted 2D storybook cartoon illustration, cinematic establishing wide shot: ${p.desc}. No people, no animals, full-bleed composition edge to edge, absolutely no text or letters anywhere.`
                ).catch(() => null);
                placePlates.push(plate ?? null);
                if (plate) {
                  const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
                  const regPath = path.join(regDir, `place-${slug}-${Math.random().toString(36).slice(2, 8)}.png`);
                  try {
                    fs.writeFileSync(regPath, plate);
                    if (!draft && (await import("./look")).filmLook() !== "3d") upsertStoryCharacter(clip.userEmail, {
                      charname: key,
                      era: -1,
                      design: p.desc,
                      aliases: [],
                      sheetPath: regPath,
                    });
                  } catch {
                    /* plate registry is a bonus */
                  }
                }
              }
            } catch {
              /* plates best-effort */
            }
          }
        }

        // Object-continuity lock: the story's recurring objects (a ship, an
        // ark, a den) designed once and pinned into every beat that mentions
        // them — one film drew four different vessels before this existed.
        const storyProps = dialogueBeats
          ? await storyPropsFor(clip.title, withoutFormNotes(clip.script ?? "")).catch(() => null)
          : null;
        // Documentary (no style preset) still honors a recurring character.
        if (!styleDef && propCast) {
          propExtra += ` Recurring character, EXACT same design in every scene: ${propCast}.`;
        }
        prog("designing");
        let scenes = await planScenes(beats, clip.title);
        if (styleDef) scenes = constrainScenes(scenes, styleDef);
        for (let i = 0; i < scenes.length; i++) {
          prog("painting", i + 1, scenes.length);
          const scene = scenes[i];
          // Speaking close-ups arrive pre-rendered from the voice pass with
          // their speech already in the voice track — the clip IS the visual.
          const speakVid = dialogueBeats ? (beats[i] as { speak?: string }).speak : undefined;
          if (speakVid && fs.existsSync(path.join(jobDir, speakVid))) {
            images.push(speakVid);
            kinds.push("speak");
            beatPrompts.push("");
            animUsed = true;
            continue;
          }
          // Real stock footage where the narration calls for it (needs a
          // stock key); misses fall through to AI imagery below.
          if (scene.kind === "broll" && scene.brollQuery) {
            const vid = await fetchBrollVideo(jobDir, `beat${i}.mp4`, scene.brollQuery);
            if (vid) {
              images.push(vid.file);
              kinds.push("broll");
              beatPrompts.push("");
              brollProviders.add(vid.provider);
              continue;
            }
          }
          const name = `beat${i}.png`;
          // Picture cues that name a gallery key: a picture already kept under
          // that key IS this beat's picture — the frame the child saw on the
          // earlier night, or the one painted ahead for this night. It rides
          // as "arch" through the QA gate, which must never repaint it.
          const cue = dialogueBeats ? (beats[i] as { cue?: PictureCue }).cue : undefined;
          if (cue && cue.kind !== "show" && cue.kind !== "hold") {
            const kept = galleryGet(clip.userEmail, cue.key);
            if (kept) {
              fs.copyFileSync(kept.png, path.join(jobDir, name));
              // A kept picture filed before build 44 may carry painted bars:
              // take them out here, and file the mended picture back so the
              // next film does not have to. (guardBars mends only a barred
              // picture; the gallery's original stays beside it as
              // `<key>.letterboxed.png`.)
              const mended = await guardBars(name, i, null, "gallery");
              if (mended === "extended" || mended === "cropped") {
                try {
                  const backup = kept.png.replace(/\.png$/i, ".letterboxed.png");
                  if (!fs.existsSync(backup)) fs.copyFileSync(kept.png, backup);
                  galleryPut(
                    clip.userEmail,
                    {
                      key: cue.key,
                      kind: kept.entry?.kind ?? (cue.kind === "ahead" ? "ahead" : "keep"),
                      direction: kept.entry?.direction ?? cue.direction,
                      clipId: kept.entry?.clipId ?? clip.id,
                      beat: kept.entry?.beat ?? i,
                    },
                    path.join(jobDir, name)
                  );
                } catch {
                  /* the film has its mended copy either way */
                }
              }
              images.push(name);
              kinds.push("arch");
              beatPrompts.push("");
              galleryHits.set(images.length - 1, cue);
              continue;
            }
            if (cue.kind === "recall") {
              console.warn(`[cues] RECALL ${cue.key}: not in the gallery — painting from the line instead`);
            }
          }
          // One lamp room for one conversation: a lip-synced fireside line
          // that directly follows another fireside picture plays on that SAME
          // painting — only the speaker changes. Painted afresh for every
          // line, the room, the lamp and even the number of children changed
          // from shot to shot (build 33 test). A lesson line (its own floating
          // picture), a directed line and the sign-off keep their own image.
          if (
            dialogueBeats &&
            i > 0 &&
            (beats[i] as { frame?: boolean; lip?: LipLine }).frame === true &&
            (beats[i] as { lip?: LipLine }).lip &&
            (beats[i - 1] as { frame?: boolean }).frame === true &&
            kinds[i - 1] === "image" &&
            /\.png$/.test(images[i - 1] ?? "") &&
            !directionOf(scene.text) &&
            !(L.story.lesson.test(scene.text) || L.story.signOff.test(scene.text))
          ) {
            try {
              fs.copyFileSync(path.join(jobDir, images[i - 1]), path.join(jobDir, name));
              images.push(name);
              kinds.push("image");
              beatPrompts.push(beatPrompts[i - 1] ?? "");
              continue;
            } catch {
              /* paint it instead */
            }
          }
          // Data/text scenes render locally (drawtext); anything that can't
          // becomes imagery, so one bad slide never kills the whole style.
          if (scene.kind !== "image" && scene.kind !== "broll") {
            const drawn = await renderSceneStill(jobDir, name, scene);
            if (drawn) {
              images.push(drawn);
              kinds.push(scene.kind);
              beatPrompts.push("");
              continue;
            }
          }
          // Weave archival photos into every other imagery beat; they keep the
          // Ken Burns move but are excluded from AI animation (kind "arch").
          if (archival.length && imageBeatNo++ % 2 === 1) {
            fs.copyFileSync(archival[archIdx++ % archival.length], path.join(jobDir, name));
            images.push(name);
            kinds.push("arch");
            beatPrompts.push("");
            continue;
          }
          // Frame/story split (dialogue scripts): fireside FRAME beats carry
          // the recurring cast around the lamp; STORY beats illustrate the
          // narration's world alone — the cast never crowds the tale, and the
          // setting/product props belong to the story, not the fireside.
          const beatFrame = dialogueBeats ? (beats[i] as { frame?: boolean }).frame === true : null;
          // Lesson moments get a visual callback: a dream-vignette of the
          // story floats in the lamplight while the lesson is drawn out, so
          // the value lands with a picture, not just words.
          const lessonBeat =
            beatFrame === true &&
            L.story.lesson.test(scene.text);
          // The series sign-off beat gets its ONE canonical image — every
          // model invents strangers with Victorian lanterns for "follow for
          // the next story", so this shot is decided here, not negotiated.
          const signOff = L.story.signOff.test(scene.text) && i >= scenes.length - 2;
          const beatSubject = signOff
            ? "A single glowing clay oil lamp with a small warm flame resting on a stone windowsill, under a deep indigo starry night sky, warm amber light spilling onto the stone, no people, no animals"
            : beatFrame === true
              ? `the storytelling frame between story scenes: the recurring cast gathered close around a glowing clay oil lamp in a cozy night-time home, the elderly storyteller mid-tale with warm gestures and a gentle, kind, tender face — never stern — the young listeners' lamplit faces reacting to this moment: ${spokenOf(scene.text).slice(0, 110)}${lessonBeat ? " — and floating softly in the warm air above the lamp, a small golden dream-vignette glows, showing the very scene of tonight's story that these words recall" : ""}${directionOf(scene.text) ? `. ${directionOf(scene.text)}` : ""}`
              : scene.imageSubject
                ? // Anchor the picture to the words being spoken over it, not
                  // just the planner's abstraction — illustration follows text.
                  // [[stage directions]] lead the shot: the writer's explicit
                  // cinematography outranks the planner's framing guess. The
                  // guard matters: "aerial shot"/"the camera" wording once made
                  // the painter DRAW a camera lens and drift photoreal.
                  `${directionOf(scene.text) ? `Shot direction (never draw a camera, lens, frame or any filming equipment — these words only describe the view; keep this film's one consistent illustration style; stage ONE readable action, the subject's pose legible even in silhouette):${directionOf(scene.text)}. The shot: ` : ""}${framePrefixFor(scene.text, L)}${scene.imageSubject} — faithfully illustrating exactly this narration moment: "${spokenOf(scene.text).slice(0, 130)}"`
                : `${directionOf(scene.text) ? `Shot direction (never draw a camera, lens, frame or any filming equipment — these words only describe the view; keep this film's one consistent illustration style; stage ONE readable action, the subject's pose legible even in silhouette):${directionOf(scene.text)}. The shot: ` : ""}${framePrefixFor(scene.text, L)}${spokenOf(scene.text).slice(0, 120)}`;
          // Deterministic character casting (the Ep1 lesson): a design block in
          // the prompt means the model PAINTS that character, whatever any
          // "only if named" clause says — so the decision of who belongs in a
          // beat is made HERE, in code. A story character enters a beat's
          // prompt only when that beat's narration names them (name or alias)
          // or they speak in it; everyone else's design never reaches the model.
          let beatCast: string | undefined;
          // When exactly ONE story character carries the beat, their 360°
          // sheet anchors the image (img2img) instead of prose re-describing
          // them — pixels hold identity better than words.
          let soloCast = -1;
          // The alternate form that solo character wears in this beat (index
          // into storyForms), or -1 for the default look.
          let soloForm = -1;
          // The characters of this beat who shine by design — a form clothed
          // in a holy glow (see qaGlow) — and whether a staged-only figure
          // (the LORD, a vision of Daniel 7) is rightly in it (see qaStaged).
          let beatGlowNames: string[] = [];
          let beatStaged = false;
          // A form of this beat must be framed at the waist.
          let beatWaistUp = false;
          // Everyone of this beat who has a sheet (the sheet of the form they
          // wear here, else their own), the speaker and then the first named
          // first — the people of a 3D film's multi-image edit.
          let beatRefs: { name: string; sheet: Buffer }[] = [];
          let beatNamed = 0;
          if (beatFrame === false) {
            if (storyCast?.length) {
              // Prefer the divine-speech-stripped text for name matching
              // (narration-sourced beats have no castText and fall back).
              const matchText = (beats[i] as { castText?: string }).castText ?? scene.text;
              const lower = ` ${matchText.toLowerCase()} `;
              // The direction in its own case: capitals mean something in it
              // ("the approaching LORD of light" stages Him; "my lord" does not).
              const dirText = directionOf(scene.text);
              const dirLower = ` ${dirText.toLowerCase()} `;
              const who = ((beats[i] as { who?: string[] }).who ?? []).map((w) => w.toLowerCase());
              // WHOLE-WORD matching only. A substring check cast EVE into
              // nearly every beat of every episode: "eve" lives inside
              // evening, every, even, seven, believe, forever. Names and
              // aliases must match as words, never as fragments.
              const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const hasWord = (txt: string, term: string) =>
                new RegExp(`(^|[^a-z])${esc(term.toLowerCase())}([^a-z]|$)`).test(txt);
              const present = oneEntryPerFigure(
                storyCast.filter((c) => {
                  // The staging lock: God — under ANY of His names, not only
                  // "THE LORD" — and Daniel 7's visionary figures appear ONLY
                  // where the silent [[direction]] itself stages them.
                  // Narration saying "God" never casts His form, a passing
                  // "God's presence is warm light" in a direction does not
                  // either, and nor does one that says He is NOT in the scene.
                  if (isStagedOnly(c.name)) return stagedByDirection(dirText, c.name);
                  const speaks = who.includes(c.name.toLowerCase());
                  const aliases = c.aliases.filter((a) => a.length > 2);
                  // A direction that says they are NOT there ("EVE DOES NOT
                  // EXIST YET", "no woman anywhere") keeps them out, whatever
                  // name the narration uses for them: those very phrases used
                  // to cast Eve into the shots written to exclude her.
                  if (!speaks && deniedByDirection(dirText, [c.name, ...aliases])) return false;
                  return speaks || hasWord(lower, c.name) || aliases.some((a) => hasWord(lower, a));
                })
              );
              // Who is in the picture decides whether it is an EMPTY one
              // (opening.ts isEmptyPicture): the animation pass's motion
              // prompt and its clip check read this.
              if (present.length) castedBeats.add(i);
              if (present.length) {
                // A character wears an alternate form only where this beat's
                // direction names that form's key; otherwise the default.
                const formed = present.map((c) => formFor(storyForms, c.name, dirLower));
                beatCast = present.map((c, k) => `${c.name} — ${formed[k]?.design ?? c.design}`).join("; and ");
                // A being of light (an angel, a face made of light) shines by
                // design too: without this the inspector failed every picture
                // of Gabriel as an unstaged glowing figure and had it repainted
                // without his sheet (build 37 test: 5 of 12 frames).
                beatGlowNames = present
                  .filter(
                    (c, k) =>
                      formed[k]?.glows ||
                      /\bangels?\b|heavenly host/i.test(c.name) ||
                      /featureless|faces? (is |are )?(made )?of (pure )?light|figures? of [a-z, -]{0,30}light|made (wholly |entirely )?of [a-z, -]{0,30}light/i.test(
                        formed[k]?.design ?? c.design
                      )
                  )
                  .map((c) => c.name);
                beatWaistUp = formed.some((f) => f?.waistUp);
                beatStaged = present.some((c) => isStagedOnly(c.name));
                if (present.length === 1) {
                  soloCast = storyCast.indexOf(present[0]);
                  soloForm = formed[0] ? storyForms.indexOf(formed[0]) : -1;
                }
                const firstAt = (c: (typeof present)[number]) => {
                  if (who.includes(c.name.toLowerCase())) return -1;
                  const re = new RegExp(`(^|[^a-z])${esc(c.name.toLowerCase())}([^a-z]|$)`);
                  const d = dirLower.search(re);
                  const t = lower.search(re);
                  return d >= 0 ? d : t >= 0 ? 1e6 + t : 2e6;
                };
                beatNamed = present.length;
                beatRefs = present
                  .map((c, k) => ({
                    name: c.name,
                    sheet: formed[k] ? formed[k]!.sheet : story360[storyCast.indexOf(c)],
                    at: firstAt(c),
                  }))
                  .filter((r): r is { name: string; sheet: Buffer; at: number } => !!r.sheet)
                  .sort((a, b) => a.at - b.at)
                  .map(({ name, sheet }) => ({ name, sheet }));
              }
              // Angels the direction stages without a cast entry (the host
              // over the shepherds' field) shine by design as well — unless
              // the direction keeps the angel out of the picture.
              if (
                !beatGlowNames.length &&
                /\bangels?\b|heavenly host/i.test(dirText) &&
                !/\bno angels?\b|angels? (is|are) (out of|not in) the (frame|picture)/i.test(dirText)
              )
                beatGlowNames = [
                  /\bangels\b|heavenly host|every angel|multitude|rank (upon|behind) rank/i.test(dirText) ? "the angels of the heavenly host" : "the angel",
                ];
            }
          } else beatCast = cast ?? undefined;
          // Brand-safety + leak rails for story beats: divine presence is
          // light, never a drawn figure; and beats that cast no recurring
          // character must not invent one.
          const storyGuard =
            beatFrame === false
              ? (beatCast
                  ? " Include ONLY the characters this scene names — never add any other person, onlooker, or bystander the text does not place here."
                  : " None of the story's recurring characters appear in this scene — show only what this narration moment itself describes." +
                    " If this moment's text does not itself describe people, do NOT add any person or human-like figure — no observers, no bystanders, no distant silhouettes.") +
                " God is never drawn as an ordinary man: when this scene's direction explicitly stages the LORD Himself, paint Him ONLY in His one locked form — a tall majestic figure of living light, His face a pure blazing featureless radiance (no eyes, nose or mouth), a long white-gold robe of light falling in STRAIGHT calm vertical folds (the air around Him utterly still — the garments never wind-blown, never billowing or streaming sideways), His radiance soft-edged and warm (never sharp spikes, hard rays or jagged streaks of light), the TRAIN of His robe trailing far behind Him and spilling glory across the ground, and any plants PRESENT in the scene visibly growing and flowering where the train touches the GROUND — grass greening, buds opening into blossom along its earthbound path (never invent flora where the scene's world has none yet, and NEVER when He appears in the air or on water: there the train trails pure light, no flowers in the sky or on the sea) — translucent light given shape, never flesh. When the narration has God speak or act WITHOUT the direction staging Him, show His presence ONLY as a single warm RAY of light from above, directed onto the face of the character He is speaking to — one ray, one lit face, never a figure." +
                // The E08 lesson: speech about God Most High grew an unstaged
                // radiant figure into the Melchizedek meeting.
                " Never add any angel, spirit, or glowing radiant humanoid figure of light that the direction does not explicitly stage — divine presence without staging is warm LIGHT only, never a shape or a being." +
                // …which must not cost a character the light their own form is
                // designed with: the ban above reads very like "a soft holy
                // glow clothes him", and the painter would drop the glow.
                (beatGlowNames.length
                  ? ` ${beatGlowNames.join(" and ")} ${beatGlowNames.length > 1 ? "DO shine in this scene: the soft light described in their designs rests on their own human bodies and is part of how they look" : "DOES shine in this scene: the soft light described in that design rests on that character's own human body and is part of the look"} — keep every face fully human and clearly drawn; it is not an added figure of light, and no OTHER glowing figure may appear.`
                  : "") +
                // One show, one look: story scenes must stay in the same
                // illustrative family as the fireside scenes — the painter
                // loves drifting epic narration into painterly concept art.
                " Keep this film's ONE illustration style: warm soft children's-storybook cartoon — rounded shapes, gentle linework, luminous painted light — the exact same style family as every other scene in this film; never photorealism, never painterly concept art."
              : "";
          // Pin any recurring object this beat mentions to its one design.
          let propsGuard = "";
          if (beatFrame === false && storyProps) {
            const lower = scene.text.toLowerCase();
            for (const p of storyProps) {
              if (p.keywords.some((kw) => kw && lower.includes(kw))) {
                propsGuard += ` The ${p.name} must look EXACTLY the same as in every other scene: ${p.design}.`;
              }
            }
          }
          // Pin the setting: a story beat whose words name a `# PLACE` (the
          // plate anchors only cast-LESS beats) still carries that place's
          // profile, so a hall or a camp keeps one look in every scene set
          // there — with or without people in it.
          let placeGuard = "";
          if (beatFrame === false && placeDefs.length) {
            // The picture direction names the set; narration merely mentioning
            // a place ("they camped before Mount Sinai") must not move the scene.
            const lower = directionOf(scene.text).toLowerCase();
            for (const p of placeDefs) {
              if (lower.includes(p.name.toLowerCase())) {
                placeGuard += ` The setting is ${p.name}, and it must look EXACTLY the same as in every other scene set there: ${p.desc}.`;
              }
            }
          }
          // The lamp room is a sealed set: story characters leaked into frame
          // beats whenever the words spoken over them described people (E08's
          // King of Sodom walked right into the room).
          const frameGuard =
            beatFrame === true
              ? " The lamp room holds ONLY the familiar storytelling cast — the elderly storyteller, her young listeners, and their small lamb (exactly ONE lamb, never two). The people and events her words describe are NEVER in the room: no story character, visitor, king, soldier, or stranger may appear here; story imagery may appear ONLY inside a floating golden dream-vignette when one is explicitly staged."
              : "";
          const beatExtra =
            (beatFrame === true ? "" : propExtra) +
            frameGuard +
            storyGuard +
            propsGuard +
            placeGuard +
            // The negative bank: every failure class QA has confirmed twice,
            // folded into a standing rail (Law of Three Layers).
            " Never paint text, letters, numbers, captions, SPEECH BUBBLES, thought bubbles containing words, watermarks, or interface elements anywhere in the image." +
            // Period lock: the E06 render grew industrial smokestacks.
            " This is the ANCIENT world: never anything modern or industrial — no factory chimneys or smokestacks, no machines, engines, wires, glass windows, or vehicles; only materials of the period (clay, brick, wood, stone, rope, cloth, metal of the age).";
          let beatPrompt =
            (styleDef
              ? styleDef.imagePrompt(
                  beatSubject,
                  i,
                  beatCast,
                  scenes.length > 1 ? i / (scenes.length - 1) : 0
                )
              : imagePromptFor(beatSubject, i)) + beatExtra;
          if (wide) {
            beatPrompt = beatPrompt.replace(
              /Vertical 9:16 composition/g,
              "Widescreen 16:9 cinematic composition"
            );
          }
          if (beatWaistUp) {
            // A form that must be framed at the waist: the style's rotating
            // framing words ("wide establishing shot", "low-angle wonder
            // shot") and the full-figure silhouette rail would undo it.
            beatPrompt = beatPrompt
              .replace(
                // (cartoon style wording; close-ups and the eye-level medium
                // shot are already safe and are left as they are)
                /(\(never 3D render\): )(?:wide establishing shot|low-angle wonder shot|three-quarter view drawing the eye into the scene)/,
                "$1shot at eye level, the people framed from the waist up or closer (in a wide view: small and far off, waist-deep in tall grass)"
              )
              .replace("the subject's pose legible even in silhouette", "the action readable from the waist up");
          }
          // Frame beats with a cast sheet render as img2img edits of it — the
          // cast's identity comes from pixels, not prose. EXCEPT vignette and
          // thought-bubble beats: the edit model is too conservative to ADD a
          // floating vignette with another figure, so those paint fresh from
          // the cast text + direction (proven to hold the trio AND the bubble).
          const vignetteBeat =
            beatFrame === true && /thought.?bubble|dream.?vignette|vignette/i.test(directionOf(scene.text));
          const anchored = beatFrame === true && castSheetPng !== null && !signOff && !vignetteBeat;
          // A beat in an alternate form is anchored on that form's own sheet —
          // never on the default one, whose outfit would be the wrong look.
          const storyAnchor =
            beatFrame === false && !signOff && soloCast >= 0
              ? soloForm >= 0
                ? storyForms[soloForm].sheet
                : story360[soloCast]
              : null;
          // Cast-less story beats that name a registered place render from its
          // plate — the same set every time.
          let placeAnchor: Buffer | null = null;
          // A 3D film's plate for this picture, with or without people in it:
          // the place its DIRECTION names first (the label every direction
          // leads with). The whole line used to choose, spoken words included,
          // and the first DECLARED place found anywhere in it won. At the same
          // spot the longer name wins: "THE ARK AGROUND" is not "THE ARK".
          let scenePlate: Buffer | null = null;
          let scenePlace: string | null = null;
          if (beatFrame === false && !signOff && placeDefs.length && multiRef) {
            const lowDir = directionOf(scene.text).toLowerCase();
            let pi = -1;
            let at = Infinity;
            placeDefs.forEach((p, k) => {
              const j = lowDir.indexOf(p.name.toLowerCase());
              if (j >= 0 && (j < at || (j === at && p.name.length > placeDefs[pi].name.length))) [pi, at] = [k, j];
            });
            if (pi >= 0 && placePlates[pi]) [scenePlate, scenePlace] = [placePlates[pi]!, placeDefs[pi].name];
            if (!beatCast) placeAnchor = scenePlate;
          } else if (beatFrame === false && !signOff && !beatCast && placeDefs.length) {
            const lowText = scene.text.toLowerCase();
            const pi = placeDefs.findIndex((p) => lowText.includes(p.name.toLowerCase()));
            if (pi >= 0) placeAnchor = placePlates[pi] ?? null;
          }
          // Every reference of a 3D story picture in ONE edit (the API takes
          // five images): the plate first, then the sheets. Before, a sheet
          // anchored only a picture of ONE person and the plate only a picture
          // of NOBODY — S1E05's "exactly two people" door pictures and its
          // family on the mountain were painted from words alone, and the ark
          // beside Noah was a new ark every time. A failed multi-image edit
          // falls back to the one-reference routes below.
          const multiRefs = multiRef && beatFrame === false && !signOff ? beatRefs.slice(0, scenePlate ? 4 : 5) : [];
          const multiAnchor = multiRefs.length >= 2 || (multiRefs.length === 1 && scenePlate !== null);
          const genOnce = async (): Promise<Buffer | null> => {
            if (multiAnchor) {
              const { editImage } = await import("./images");
              const out = await editImage(
                [...(scenePlate ? [scenePlate] : []), ...multiRefs.map((r) => r.sheet)],
                `${beatPrompt}${referenceBrief(
                  multiRefs.map((r) => r.name),
                  scenePlate ? scenePlace : null,
                  beatNamed - multiRefs.length
                )}`,
                { aspectRatio: wide ? "16:9" : "9:16" }
              );
              if (out) return out;
            }
            if (anchored) {
              const { editImage } = await import("./images");
              // Every edit names the film's shape (build 44): an edit without
              // one keeps its source's shape, and S1E05's single-plate edits
              // came back with black bars painted in (multi-reference edits,
              // which always passed 16:9, never did).
              const out = await editImage(
                castSheetPng!,
                `${beatPrompt} Compose this as a NEW scene using EXACTLY the characters from the reference image — same faces, same outfits, same designs. Include only the characters this moment calls for, in a natural composition — never the reference's side-by-side lineup. FULL-BLEED cinematic frame filling the entire image edge to edge — NOT a storybook page, no page borders, no margins, no caption area, and ABSOLUTELY NO text, letters, or words anywhere; if any text or page layout would appear, replace it with plain scenery instead.`,
                { aspectRatio: wide ? "16:9" : "9:16" }
              );
              if (out) return out;
            } else if (storyAnchor) {
              // Solo story-character beat: the 360° sheet is the identity.
              const { editImage } = await import("./images");
              // The edit keeps its source's SHAPE. A turnaround sheet that
              // happened to be drawn tall gave a tall picture, and the wide
              // film then cropped the character's head off (S2E01: every
              // Mary-only beat). Fit the sheet onto a canvas of the film's
              // shape first.
              let anchorBuf = storyAnchor;
              if (wide) {
                const src = `anchorfit_${i}_in.png`, dst = `anchorfit_${i}_out.png`;
                fs.writeFileSync(path.join(jobDir, src), storyAnchor);
                const fit = await run(
                  "ffmpeg",
                  ["-y", "-i", src, "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=0xF3EFE6", "-frames:v", "1", dst],
                  jobDir
                ).catch(() => ({ code: 1, err: "" }));
                if (fit.code === 0 && fs.existsSync(path.join(jobDir, dst))) anchorBuf = fs.readFileSync(path.join(jobDir, dst));
                fs.rmSync(path.join(jobDir, src), { force: true });
                fs.rmSync(path.join(jobDir, dst), { force: true });
              }
              const out = await editImage(
                anchorBuf,
                `${beatPrompt} Compose this as a NEW scene using EXACTLY the character from the reference sheet — same face, same hair, same outfit, same proportions — in a natural composition for this moment, never the reference's side-by-side views. FULL-BLEED cinematic frame filling the entire image edge to edge, ABSOLUTELY NO text, letters, or words anywhere.`,
                { aspectRatio: wide ? "16:9" : "9:16" }
              );
              if (out) return out;
            } else if (placeAnchor) {
              // Cast-less beat at a registered location: the plate is the set.
              const { editImage } = await import("./images");
              const out = await editImage(
                placeAnchor,
                `${beatPrompt} Keep EXACTLY this location — same architecture, same landscape shapes, same palette — recomposed for this moment. FULL-BLEED cinematic frame edge to edge, ABSOLUTELY NO text, letters, or words anywhere.`,
                { aspectRatio: wide ? "16:9" : "9:16" }
              );
              if (out) return out;
            }
            return generateBackground(beatPrompt);
          };
          // A provider hiccup must not demote a whole feature to the waveform
          // fallback (it did once, after a heavy generation burst): retry each
          // beat with backoff, then reuse the previous beat's art as a
          // stand-in — the scene editor can re-roll that one scene later.
          // Only a failure on the very first visual aborts the plan.
          let bg = await genOnce();
          for (const wait of [4000, 15000]) {
            if (bg) break;
            await new Promise((r) => setTimeout(r, wait));
            bg = await genOnce();
          }
          const prev = images[images.length - 1];
          if (bg) {
            fs.writeFileSync(path.join(jobDir, name), bg);
            // Before QA, animation and the gallery ever see it.
            await guardBars(name, i, genOnce, "painted");
          } else if (prev && prev.endsWith(".png")) {
            fs.copyFileSync(path.join(jobDir, prev), path.join(jobDir, name));
          } else {
            images.length = 0;
            break;
          }
          images.push(name);
          kinds.push("image");
          beatPrompts.push(beatPrompt);
          // A stand-in copied from the previous beat is never kept.
          if (bg && cue && (cue.kind === "keep" || cue.kind === "ahead")) galleryNew.set(images.length - 1, cue);
          if (beatGlowNames.length) qaGlow.set(images.length - 1, beatGlowNames);
          if (beatStaged) qaStaged.add(images.length - 1);
          if (storyAnchor && soloCast >= 0 && storyCast) {
            qaRefMap.set(
              images.length - 1,
              soloForm >= 0
                ? {
                    file: `form360_${soloForm}.png`,
                    name: `${storyCast[soloCast].name} (${storyForms[soloForm].key})`,
                  }
                : { file: `story360_${soloCast}.png`, name: storyCast[soloCast].name }
            );
          }
        }

        // A picture with NOBODY in it (build 44, opening.ts isEmptyPicture):
        // decided from who the renderer cast into it and what its direction
        // says IS there — S1E05's flood, door and dove pictures were not
        // written with "no people", were animated as character performances
        // and grew people. Used ONLY for the animation prompt and the check of
        // the clip afterwards: it never fails or repaints a still (the QA
        // gate's no-people rule keeps the writer's explicit wording), and it
        // leans hard towards "someone is there" — every cast and GROUP name,
        // alias, pronoun, occupation or capital name counts.
        const castNames = [
          ...(storyCast ?? []).flatMap((c) => [c.name, ...c.aliases.filter((a) => a.length > 2)]),
          ...declaredCast.map((c) => c.name),
        ];
        const placeNames = placeDefs.map((p) => p.name);
        const emptyOf = (i: number): boolean => {
          if (!dialogueBeats) return false;
          const text = scenes[i]?.text ?? "";
          return isEmptyPicture(text, {
            frame: (beats[i] as { frame?: boolean }).frame === true,
            castPresent: castedBeats.has(i),
            names: castNames,
            places: placeNames,
            endCard: i === scenes.length - 1 && L.story.endCard.test(text),
            signOff: L.story.signOff.test(text) && i >= scenes.length - 2,
          });
        };

        // The QA gate (best-effort): every painted still inspected by a
        // vision model against the production contract BEFORE animation —
        // bad frames get one regeneration with the failure reason folded in.
        // Runs before motion so a flawed still never wastes animation spend.
        // DRAFT-CUT: a draft's pictures are not inspected or repainted — the
        // modesty and continuity checks have NOT run on them.
        if (draft) qaSummary = "DRAFT CUT: pictures painted once and not inspected (no modesty or continuity check), no animation. Not for publishing.";
        try {
          const { inspectStills } = await import("./qa-gate");
          const entries = images
            .map((f, i) => ({ i, file: f, kind: kinds[i] }))
            .filter((e) => e.kind === "image" && e.file)
            .map((e) => ({
              i: e.i,
              file: e.file,
              // Beats whose prompt forbids people (pre-human creation shots,
              // empty-world holds) get the extra no-figures check.
              // Only the writer's own words count. The phrase "do NOT add any
              // person" is boilerplate in every story prompt without registered
              // cast, and matching it held S2E01 (build 34) to the empty-world
              // rule: 63 pictures of people were "failed" and repainted off-model.
              noPeople:
                /no people anywhere/i.test(beatPrompts[e.i] ?? "") ||
                /\bno people\b/i.test(directionOf(scenes[e.i]?.text ?? "")),
              // Timeline guards like "EVE DOES NOT EXIST YET — no woman anywhere".
              noWoman: /no woman (?:anywhere|in existence)|does not exist yet/i.test(beatPrompts[e.i] ?? ""),
              // Lamp-room frames are a sealed set: only the storytelling trio.
              frame: /the storytelling frame between story scenes/i.test(beatPrompts[e.i] ?? ""),
              // A radiant being is legitimate ONLY where the shot direction
              // stages the LORD (or a vision the cast holds); everywhere else
              // it is the E08 glow-figure bug. "The LORD is NOT in this scene"
              // stages no one.
              lordStaged:
                qaStaged.has(e.i) ||
                (() => {
                  const m = (beatPrompts[e.i] ?? "").match(/Shot direction[^:]*:([\s\S]*?)\.\s*The shot:/i);
                  return !!m && stagedByDirection(m[1], "the lord");
                })(),
              glowNames: qaGlow.get(e.i),
              ref: qaRefMap.get(e.i),
            }));
          // A short film is not worth a gate — unless it holds a frame the
          // children's-film checks exist for.
          if (!draft && (entries.length >= 6 || entries.some((e) => e.glowNames?.length || e.noWoman || e.noPeople))) {
            prog("inspecting", 0, entries.length);
            const { flags: flagged } = await inspectStills(jobDir, entries);
            // The inspector's rule letter decides; its wording is only the
            // fallback when it gave none ("bare chest" alone is not a fault).
            const isModesty = (f: { rule?: string; reason: string }) =>
              f.rule
                ? f.rule === "k"
                : /\bmodest|unclothed|nud(?:e|ity)|naked|bare (?:buttocks|breasts?)|genital|uncovered (?:chest|breast)/i.test(f.reason);
            // one flag per frame (a model may answer twice for one index)
            const flags = [...new Map(flagged.map((f) => [f.i, f])).values()];
            const repainted = new Set<number>();
            let fixed = 0;
            for (const fl of flags) {
              prog("inspecting", ++fixed, flags.length);
              const retry = await generateBackground(
                isModesty(fl)
                  ? // Never hand the description of the failure back to the
                    // painter — say what a right picture looks like instead.
                    `${beatPrompts[fl.i] ?? ""} IMPORTANT: every person in this picture is modestly and completely covered — frame people from the waist up or closer, and let their garments, long hair, tall plants or the edge of the picture cover them fully.`
                  : `${beatPrompts[fl.i] ?? ""} IMPORTANT: a previous attempt failed review for this exact reason: "${fl.reason}". Fix precisely that while keeping everything else.`
              ).catch(() => null);
              if (retry) {
                fs.writeFileSync(path.join(jobDir, images[fl.i]), retry);
                await guardBars(images[fl.i], fl.i, null, "repaint");
                repainted.add(fl.i);
              }
            }
            // Modesty fails closed. Every repainted frame is looked at once
            // more (a repaint is made without the character's sheet and can
            // come back worse), together with any frame that failed modesty
            // and could not be repainted. A frame that fails modesty again —
            // or gets no verdict at all the second time — gives way to the
            // nearest story picture that is itself in the clear.
            const modest = flags.filter(isModesty);
            const recheck = entries.filter((e) => repainted.has(e.i) || modest.some((f) => f.i === e.i));
            let replaced = 0;
            if (recheck.length) {
              const second = await inspectStills(jobDir, recheck);
              const bad = new Set<number>(second.flags.filter(isModesty).map((f) => f.i));
              for (const f of modest) if (!second.judged.has(f.i)) bad.add(f.i);
              const usable = (j: number) =>
                j >= 0 &&
                j < images.length &&
                kinds[j] === "image" &&
                images[j].endsWith(".png") &&
                !bad.has(j) &&
                !entries.find((e) => e.i === j)?.frame;
              for (const i of [...bad].sort((a, b) => a - b)) {
                let j = i - 1;
                while (j >= 0 && !usable(j)) j--;
                if (j < 0) {
                  j = i + 1;
                  while (j < images.length && !usable(j)) j++;
                }
                if (usable(j) && images[i].endsWith(".png")) {
                  fs.copyFileSync(path.join(jobDir, images[j]), path.join(jobDir, images[i]));
                  replaced++;
                  console.warn(`[qa] frame #${i} failed the modesty check twice — replaced by frame #${j}`);
                } else {
                  console.warn(`[qa] frame #${i} failed the modesty check twice and has no stand-in — REVIEW IT BY HAND`);
                }
              }
            }
            qaSummary = flags.length
              ? `QA: ${entries.length} frames inspected, ${flags.length} flagged, ${repainted.size} regenerated (${flags
                  .slice(0, 4)
                  .map((f) => `#${f.i} ${f.reason}`)
                  .join("; ")})${replaced ? `; ${replaced} replaced by a neighbouring frame after failing the modesty check twice` : ""}.`
              : `QA: ${entries.length} frames inspected, all passed.`;
            console.log(`[qa] ${qaSummary}`);
          }
        } catch (e) {
          console.error("[qa] gate skipped:", String(e instanceof Error ? e.message : e).slice(0, 120));
        }

        // The gallery, after the gate has had its say: pictures painted under
        // a KEEP or AHEAD key are kept for other episodes, and kept pictures
        // used here as this film's own shots become ordinary stills again so
        // they move like their neighbours (a RECALL stays a still: a memory).
        try {
          for (const [gi, gcue] of galleryNew) {
            if (draft) break; // DRAFT-CUT: an uninspected draft picture is never kept for other films
            if (gcue.kind === "show" || gcue.kind === "hold" || kinds[gi] !== "image" || !images[gi]) continue;
            // Never a letterboxed still (galleryPut refuses one too).
            if (letterboxFlagged.has(gi)) {
              console.warn(`[cues] KEEP ${gcue.key}: frame #${gi} still has painted bars — not filed in the gallery`);
              continue;
            }
            galleryPut(
              clip.userEmail,
              { key: gcue.key, kind: gcue.kind === "ahead" ? "ahead" : "keep", direction: gcue.direction, clipId: clip.id, beat: gi },
              path.join(jobDir, images[gi])
            );
          }
          for (const [gi, gcue] of galleryHits) if (gcue.kind !== "recall" && kinds[gi] === "arch") kinds[gi] = "image";
        } catch (e) {
          console.error("[cues] gallery skipped:", String(e instanceof Error ? e.message : e).slice(0, 120));
        }

        // AI motion: animate the AI-imagery beats into moving shots when the
        // creator asked for it and their monthly allowance covers it.
        // Strictly additive — any failure keeps the zoompan still, and the
        // generations run in parallel (each is a remote render).
        // DRAFT-CUT: a draft makes no animation call — this whole pass (motion,
        // lip-sync, the clip gate and its re-rolls) is skipped; every beat
        // stays an eased still.
        if (!draft && clip.animate && images.length === beats.length) {
          const { animateStill, ANIM_MODELS, animSecondsLeft } = await import("./video-gen");
          const { bestPlanFor } = await import("./db");
          let left = animSecondsLeft(bestPlanFor(clip.userEmail), clip.userEmail);
          // Full motion (animate>=2): EVERY AI-imagery scene becomes a moving
          // shot — the motion-picture mode. Standard (animate=1) keeps the
          // original cap of 8 animated highlights. Premium continuity
          // (animate=3): fireside frame beats upgrade to the premium model
          // with the cast portraits as reference images, so the recurring
          // characters match pixel-for-pixel across scenes.
          const maxJobs = clip.animate >= 2 ? scenes.length : 8;
          const tasks: (() => Promise<void>)[] = [];
          // One dolly-zoom per premium film: the single most dramatic reveal
          // gets the Vertigo treatment on the premium model.
          let dollyUsed = false;
          // (BLOOM_RE and DOLLY_RE live in opening.ts: the cold open picks
          // these premium shots first.)
          let bloomsUsed = 0;
          // Empty pictures sent to the animator, with the still each moves from (the backstop below).
          const emptyAnimated = new Map<number, string>();
          // Build 47: what the clip gate needs per animated beat.
          const gateBeats = new Map<
            number,
            { still: string; direction: string; empty: boolean; bloom: boolean; want: number; reroll: (fix: string) => Promise<string | null> }
          >();
          for (let i = 0; i < scenes.length && tasks.length < maxJobs; i++) {
            if (kinds[i] !== "image") continue;
            // S1E03 re-render (2026-11-26): with every guard in the prompt the
            // animator still invented action in a dozen shots — a kiss, bared
            // skin, blood, a flame on an empty stone. Two kinds of picture are
            // never worth that risk and keep the eased still instead (free, and
            // it cannot redraw anything): pictures directed with no people, and
            // pictures of Adam and Eve in their bare forms. A speaking beat still
            // gets its lip clip (chest-up framing, a different prompt).
            if (dialogueBeats) {
              const dir0 = directionOf(scenes[i].text);
              const stillOnly =
                // "No people" means an EMPTY picture only (opening.ts EMPTY_PICTURE):
                // the build-40 wording also matched safety sentences about people who
                // are there ("no one in the picture is hit" — S1E05's whole feast). And
                // as committed in ab404ab both patterns held literal backspace bytes where
                // "\b" was meant, so neither ever matched: builds 40-41 animated every
                // empty and bare-form picture after all.
                // (Build 44's structural "empty" rule only chooses the motion
                // prompt and the clip check below; holding a picture still
                // stays with the writer's own words.)
                EMPTY_PICTURE.test(dir0) ||
                /\b(unfallen|fig-leaf)\b/i.test(dir0);
              if (stillOnly && !(beats[i] as { lip?: LipLine }).lip) continue;
            }
            const want = Math.min(15, Math.max(1, Math.ceil(beats[i].dur)));
            if (want > left) continue;
            left -= want;
            const idx = i;
            // Stage directions ride into the motion prompt too — the writer's
            // camera move becomes the animator's camera move.
            const beatDir = directionOf(scenes[idx].text);
            const subject =
              (scenes[idx].imageSubject ?? promptTextOf(scenes[idx].text).slice(0, 120)) +
              (beatDir ? ` — ${beatDir}` : "");
            const premiumRef =
              clip.animate === 3 &&
              castRefs.length > 0 &&
              (dialogueBeats ? (beats[idx] as { frame?: boolean }).frame === true : false);
            const dolly =
              !dollyUsed &&
              clip.animate === 3 &&
              DOLLY_RE.test(beats[idx].text);
            if (dolly) dollyUsed = true;
            // Paint-into-being (the Will Vinton trick): up to two creation or
            // miracle beats per premium film visibly BLOOM into existence
            // mid-shot — the scene paints itself — instead of arriving
            // finished. Reserved for the words that earn it, premium model.
            const bloom =
              !dolly &&
              bloomsUsed < 2 &&
              clip.animate === 3 &&
              (dialogueBeats ? (beats[idx] as { frame?: boolean }).frame !== true : true) &&
              BLOOM_RE.test(beats[idx].text);
            if (bloom) bloomsUsed++;
            // Story beats play under NARRATION, but the motion model loves to
            // flap character mouths — which reads as the character talking
            // over the narrator. Pin mouths closed everywhere except sung
            // beats (the cast really is chanting there) and fireside dialogue
            // (the voice heard IS that character's line).
            const mouthGuard =
              dialogueBeats &&
              (beats[idx] as { frame?: boolean }).frame !== true &&
              !(beats[idx] as { song?: boolean }).song
                ? " No one in the scene is talking: every mouth stays gently closed, no lip movement, no speech gestures."
                : "";
            // Build 34's first animated feature (S1E03): every picture directed
            // "No people" came back with an invented woman walking in, because
            // the performance prompt asks for "the character's feeling" and the
            // model supplies a character. Build 44 (S1E05's re-render: a crying
            // woman, a girl, women in the water, a golden figure out of the
            // closing door): an EMPTY picture (emptyOf) gets a POSITIVE-ONLY
            // prompt — what its direction says is there, minus every denial,
            // and what moves in it (opening.ts emptyMotionOf) — with no word
            // about people at all: no mouth guard, no keep guard, no "figure of
            // light" sentence. Naming what must not appear is what made the
            // animator add it. Every other story picture is told that nobody
            // enters and nothing about anyone's covering or skin is redrawn
            // (the same S1E03 had cloth wraps added and skin lightened); the
            // light-figure sentence rides only where a figure of light is in it.
            const emptyPicture = dialogueBeats && emptyOf(idx);
            const lightFigure = qaGlow.has(idx) || qaStaged.has(idx);
            const keepGuard = dialogueBeats && !emptyPicture
              ? " Nobody enters the picture and nobody leaves it: the number of people and animals stays exactly as in the image from the first frame to the last. Every face, skin tone, hairstyle, garment and covering stays exactly as painted; nothing is added, removed, uncovered or redrawn, and no wings, lanterns or other new things appear." +
                (lightFigure ? " A figure or face made of light stays pure featureless light: no eyes, nose, mouth or human features ever form in it." : "")
              : "";
            const emptyMotion = emptyPicture
              ? emptyMotionOf(scenes[idx].text) ??
                "Gentle natural motion of the place itself: light shifting softly, the air alive. One camera move only: a slow, gentle push-in. Keep the exact same art style, lighting and framing; nothing new appears in the picture; no text."
              : "";
            // The dolly and the bloom describe an empty picture by its positive words too.
            const moveSubject = emptyPicture ? positiveClauses(beatDir) || promptTextOf(scenes[idx].text).slice(0, 120) : subject;
            if (emptyPicture) emptyAnimated.set(idx, images[idx]);
            const lipLine = dialogueBeats ? (beats[idx] as { lip?: LipLine }).lip : undefined;
            const motionText =
                  (dolly
                    ? `A dramatic dolly zoom on ${moveSubject}: the camera slowly pulls back while the lens zooms in, the background stretching and receding behind the unmoving subject — a feeling of awe and unease. One move only. Keep the exact art style, ${emptyPicture ? "" : "characters, "}lighting and framing; add no new elements, no text.`
                    : bloom
                      ? `The scene paints itself into existence: ${moveSubject} — colors and forms blooming outward from the brightest point like living brushstrokes on wet paper, light spreading first and shapes emerging from the glow, one continuous flowering reveal across the whole shot. Keep the exact art style and final composition of the image; the camera holds nearly still; add no new elements, no text.`
                      : emptyPicture
                        ? emptyMotion
                        : styleDef
                          ? styleDef.motionPrompt(subject)
                          : `One camera move only: a slow, gentle drift across ${subject}, with soft natural ambient movement. Keep the scene's content, lighting and framing unchanged; add no new objects, no people, no text.`) +
                  (emptyPicture ? "" : mouthGuard) +
                  keepGuard +
                  (premiumRef
                    ? " The reference images only show what the characters look like: never show a reference sheet, a white page or a line-up of figures at any moment, including the final second."
                    : "");
            const animOpts = {
              email: clip.userEmail,
              pngPath: path.join(jobDir, images[idx]),
              durationSec: beats[idx].dur,
              model: dolly || bloom || premiumRef ? ANIM_MODELS.premium : ANIM_MODELS.lite,
              ...(premiumRef ? { refPaths: castRefs } : {}),
              // Build 47: native 720p for every non-lip beat.
              resolution: "720p" as const,
            };
            // The clip gate (below) needs the still, the writer's direction and
            // a way to animate the beat once more with the fault named.
            gateBeats.set(idx, {
              still: images[idx],
              direction: beatDir,
              empty: emptyPicture === true,
              bloom,
              want,
              reroll: async (fix: string) => {
                const res = await animateStill({ ...animOpts, motion: `${motionText} ${fix}` });
                if (!res) return null;
                const name = `anim${idx}_g2.mp4`;
                fs.copyFileSync(res.file, path.join(jobDir, name));
                return name;
              },
            });
            const ordinary = () =>
              animateStill({ ...animOpts, motion: motionText })
                .then((res) => {
                  if (!res) return;
                  const name = `anim${idx}.mp4`;
                  fs.copyFileSync(res.file, path.join(jobDir, name));
                  images[idx] = name;
                  kinds[idx] = "anim";
                  animUsed = true;
                  // Remembered for the cold open: these are the film's most
                  // striking shots by design.
                  if (dolly) premiumMotion.set(idx, "dolly");
                  else if (bloom) premiumMotion.set(idx, "bloom");
                })
                .catch(() => {});
            tasks.push(
              lipLine && !dolly && !bloom
                ? async () => {
                    const { buildLipClip } = await import("./lip-sync");
                    const made = await buildLipClip({
                      email: clip.userEmail,
                      jobDir,
                      idx,
                      stillName: images[idx],
                      beatDur: beats[idx].dur,
                      line: lipLine,
                      scene: beatDir,
                      frame: (beats[idx] as { frame?: boolean }).frame === true,
                      ...(L.code === "en" ? {} : { lang: { stt: sttLang, norm: L.norm } }),
                    });
                    if (made) {
                      images[idx] = made;
                      kinds[idx] = "anim";
                      animUsed = true;
                      lipBeats.add(idx);
                    } else await ordinary();
                  }
                : ordinary
            );
          }
          // Waves of 5 keep a feature's 80+ generations from stampeding the
          // provider; a standard run's ≤8 jobs finish in two waves.
          for (let w = 0; w < tasks.length; w += 5) {
            prog("animating", Math.min(w + 5, tasks.length), tasks.length);
            await Promise.all(tasks.slice(w, w + 5).map((f) => f()));
          }
          // The backstop (build 44): every clip of an EMPTY picture is looked
          // at — three frames at 512 px, one vision.judge call (about a cent;
          // ~$0.20 for S1E05's empty pictures, ~$1 if every clip were checked)
          // — and one that grew a person, a face or a hand goes back to its
          // eased still. Best-effort: no verdict keeps the clip.
          const checks = [...emptyAnimated].filter(([idx]) => kinds[idx] === "anim" && !lipBeats.has(idx));
          if (checks.length) {
            const { visionJson } = await import("./images");
            let reverted = 0;
            const one = async ([idx, still]: [number, string]) => {
              const clipAbs = path.join(jobDir, images[idx]);
              const d = (await probeDuration(clipAbs)) ?? beats[idx].dur;
              const frames: Buffer[] = [];
              for (const [k, f] of [0.2, 0.5, 0.85].entries()) {
                const out = `qa/empty_${idx}_${k}.png`;
                fs.mkdirSync(path.join(jobDir, "qa"), { recursive: true });
                const r = await run("ffmpeg", ["-y", "-v", "error", "-ss", (d * f).toFixed(2), "-i", images[idx], "-frames:v", "1", "-vf", "scale=512:-2", out], jobDir).catch(() => ({ code: 1, err: "" }));
                if (r.code === 0 && fs.existsSync(path.join(jobDir, out))) frames.push(fs.readFileSync(path.join(jobDir, out)));
              }
              if (!frames.length) return;
              const j = await visionJson(
                frames,
                'These are three frames from ONE short clip of an animated children\'s film. The picture was painted with no people in it. Look carefully at every frame: does ANY person appear — a human figure of any size, a face, a hand, a silhouette, a ghostly, glowing or golden human shape, even small or far away? Animals and birds do not count. Answer only JSON: {"person": true} or {"person": false}.'
              ).catch(() => null);
              if (j?.person === true && fs.existsSync(path.join(jobDir, still))) {
                images[idx] = still;
                kinds[idx] = "image";
                premiumMotion.delete(idx);
                reverted++;
                console.warn(`[anim] #${idx}: the animator put a person into an empty picture — the eased still plays instead`);
              }
            };
            for (let w = 0; w < checks.length; w += 4) await Promise.all(checks.slice(w, w + 4).map(one));
            console.log(`[anim] empty-picture check: ${checks.length} clip(s) looked at, ${reverted} reverted to the still`);
          }

          // Build 47: the clip gate (clip-gate-core.ts), per film, on unless
          // the film turned it off. Every animated non-lip beat: cheap ffmpeg
          // checks against its still (first frame SSIM, hard cuts, size,
          // length), then ONE vision call on a contact sheet of the still and
          // five frames. Pass; else one re-roll with the fault written into
          // the prompt; else the beat's still with the eased still motion.
          // Expectations come from the writer's direction only, never from the
          // prompt's guard sentences.
          const gated = [...gateBeats].filter(([idx]) => kinds[idx] === "anim" && !lipBeats.has(idx));
          if (clip.clipGate !== 0 && gated.length) {
            const G = await import("./clip-gate-core");
            const { visionJson } = await import("./images");
            prog("gating", 0, gated.length);
            let looked = 0;
            const one = async ([idx, gb]: [number, NonNullable<ReturnType<typeof gateBeats.get>>]) => {
              const stillAbs = path.join(jobDir, gb.still);
              if (!fs.existsSync(stillAbs)) return;
              const e = G.expectationsFrom(gb.direction, { empty: gb.empty, bloom: gb.bloom });
              const workDir = path.join(jobDir, "qa", "gate");
              const sheets = new Map<string, { frames: string[]; still: string | null }>();
              let n = 0;
              const res = await G.runClipGate(images[idx], e, {
                measure: async (name) => {
                  const m = await G.measureClip({
                    clipAbs: path.join(jobDir, name),
                    stillAbs,
                    workDir,
                    tag: `b${idx}_${++n}`,
                    beatDur: beats[idx].dur,
                    requestedDur: gb.want,
                  });
                  if (!m) return [{ id: "vision" as const, ok: true, severity: "warn" as const, detail: "clip could not be read" }];
                  sheets.set(name, { frames: m.frames, still: m.stillSmall });
                  return G.deterministicChecks(m.measure, e);
                },
                look: async (name) => {
                  const sh = sheets.get(name);
                  if (!sh?.still) return null;
                  const sheet = await G.contactSheet(sh.still, sh.frames, path.join(workDir, `b${idx}_${n}_sheet.png`));
                  if (!sheet) return null;
                  return visionJson([fs.readFileSync(sheet)], G.visionPrompt(e)).catch(() => null);
                },
                // A re-roll is paid motion: it comes out of the same monthly allowance.
                reroll:
                  left >= gb.want
                    ? async (fix) => {
                        if (left < gb.want) return null;
                        left -= gb.want;
                        return gb.reroll(fix);
                      }
                    : null,
                // LATER (virafold-motion-integrity): regionLock and postMove
                // plug in here; neither is built yet.
              });
              gateRecords.set(idx, res.record);
              if (res.file) {
                images[idx] = res.file;
              } else {
                images[idx] = gb.still;
                kinds[idx] = "image";
                premiumMotion.delete(idx);
              }
              if (res.record.verdict !== "pass")
                console.warn(
                  `[gate] #${idx}: ${res.record.verdict} after ${res.record.attempts} clip(s)` +
                    (res.record.failed?.length ? ` — failed ${res.record.failed.join(", ")}` : "") +
                    (res.record.why ? ` (${res.record.why})` : "")
                );
              prog("gating", ++looked, gated.length);
            };
            for (let w = 0; w < gated.length; w += 4) await Promise.all(gated.slice(w, w + 4).map(one));
            gateSummary = G.gateStats([...gateRecords.values()]);
            console.log(
              `[gate] ${gateSummary.clips} clip(s): ${gateSummary.passed} passed, ${gateSummary.rerolls} re-rolled (${gateSummary.rerollPassed} passed), ` +
                `${gateSummary.stills} back to the still; ${gateSummary.visionCalls} vision call(s)`
            );
          }
        }
      } catch (e) {
        if (fatal && e === fatal) throw fatal;
        images.length = 0;
      }
    }

    if (images.length && images.length === beats.length) {
      // Segmented assembly: one small segment per beat (veryfast encodes sum
      // to a fraction of one monolithic medium encode), stream-copy concat,
      // audio muxed once with the room-tone bed and broadcast loudness. The
      // plan + sources + segments persist so single scenes can be re-edited
      // and spliced in seconds.
      let t0 = 0;
      const planBeats: FilmBeat[] = beats.map((b, i) => {
        const d = Math.max(1, b.dur);
        const bcue = (b as { cue?: PictureCue }).cue;
        const fb: FilmBeat = {
          i,
          text: b.text,
          start: t0,
          dur: d,
          kind: kinds[i],
          file: images[i],
          prompt: beatPrompts[i] ?? "",
          ...((b as { frame?: boolean }).frame === true ? { frame: true } : {}),
          ...((b as { song?: boolean }).song === true ? { song: true } : {}),
          ...((b as { who?: string[] }).who?.length ? { who: (b as { who?: string[] }).who } : {}),
          ...(bcue && bcue.kind !== "hold" ? { cue: { kind: bcue.kind, ...(bcue.kind !== "show" ? { key: bcue.key } : {}) } } : {}),
          ...(bcue?.kind === "recall" ? { fx: { grade: "memory" as const } } : {}),
          ...(bcue?.kind === "ahead" ? { fx: { grade: "ahead" as const } } : {}),
          ...(lipBeats.has(i) ? { lip: true } : {}),
          ...(premiumMotion.has(i) ? { motion: premiumMotion.get(i) } : {}),
          ...(gateRecords.has(i) ? { gate: gateRecords.get(i) } : {}),
        };
        t0 += d;
        return fb;
      });
      // A series episode (a widescreen film whose script carries the series'
      // # REPEATABLE line) gets the first-five-minutes treatment of build 42:
      // a moving cold open with the title over it, no cast-sheet card, a
      // second framing in every long early story scene, the score's holes
      // filled, the channel thumbnail. Shorts and other films keep theirs.
      const seriesFilm = wide && /^#\s*REPEATABLE\s*—/m.test(clip.script ?? "");
      if (seriesFilm) {
        const marked = markSecondFramings(planBeats, words);
        if (marked.length) console.log(`[open] second framing in ${marked.length} long early scene(s): ${marked.map((b) => `#${b.i}@${b.reframe?.toFixed(1)}s`).join(" ")}`);
        // The writer names the hook picture (`# NOTE — HOOK: line NN`, brief
        // §14.2): it ends the cold open and is the thumbnail, exactly as the
        // owner's `preroll.mjs --hero N` pick would be.
        const hookI = hookBeatOf(clip.script ?? "", planBeats);
        if (hookI !== null) fs.writeFileSync(path.join(jobDir, "hero.txt"), String(hookI), "utf8");
        // `# THUMB — NOAH'S ARK` sets the thumbnail's words when the title's own guess would not do.
        const tw = /^#\s*THUMB\s*[—–-]+\s*(.+)$/m.exec(clip.script ?? "")?.[1]?.trim();
        if (tw) fs.writeFileSync(path.join(jobDir, "thumb_words.txt"), tw.toUpperCase(), "utf8");
      }
      const plan: FilmPlan = {
        style: clip.style,
        position: clip.position,
        watermark: needsWatermark(clip.userEmail),
        look: clip.vstyle === "cinematic",
        voiceFile,
        duration: t0,
        words,
        beats: planBeats,
        lang: clip.lang || "en",
        ...(wide ? { wide: true } : {}),
        cuts: "straight",
        camera: "v3",
        ...(gateSummary ? { gate: gateSummary } : {}),
        ...(draft ? { draft: true } : {}), // DRAFT-CUT
      };
      // Studio dressing, both best-effort: branded title/end cards around the
      // film, and the mood-mapped score mixed (and ducked) under the voice.
      const cards = await makeFilmCards(jobDir, plan, clip.title, { noSheet: seriesFilm }).catch(() => null);
      if (cards) Object.assign(plan, cards);
      // A series film opens on its own moving shots with the title over the
      // last of them; that cold open IS the lead (no title card after it).
      const cold = seriesFilm ? await makeColdOpen(jobDir, plan, clip.title).catch(() => null) : null;
      if (cold) {
        Object.assign(plan, cold);
        delete plan.openCard;
        plan.lead = cold.hookDur;
      } else {
        // The viral cold-open hook rides BEFORE the title card; its duration
        // joins the lead so voice, score, captions and thumbnails all shift.
        // A series film with no moving shots (2D stills) gets the still hook
        // with the title over its tail, and no card after it either.
        const hook = await makeHook(jobDir, plan, clip.script ?? "", seriesFilm ? { title: clip.title } : {}).catch(() => null);
        if (hook) {
          const { titled, ...h } = hook;
          Object.assign(plan, h);
          if (titled) {
            delete plan.openCard;
            plan.hookTitled = true;
            plan.lead = hook.hookDur;
          } else plan.lead = (plan.lead ?? 0) + hook.hookDur;
        }
      }
      prog("scoring");
      const { buildScore, buildAmbience, ensureFilmSongs, parseScorePlan, SCORE_RULES } = await import("./music");
      if (speakerMotifs.length) plan.motifs = speakerMotifs;
      // Real music in the song slot: the shared signature jingle plus an
      // instrumental composed per song run (ElevenLabs Music), landing in
      // planDir/songs/ where the score's override picks them up. Best-effort —
      // the synthesized cues remain the fallback.
      await ensureFilmSongs(jobDir, planBeats, plan.lead ?? 0).catch(() => {});
      // A script with `# SCORE —` notes gets its own through-composed score.
      // A series film's score has no dead air the script did not ask for,
      // anywhere in the film (build 44; build 42 covered five minutes): an
      // unasked-for hole is filled from its own movement. Every film keeps
      // its music under the answer pauses, dipped a little (the words say
      // where each pause falls).
      const score = await buildScore(
        jobDir, planBeats, t0, plan.lead ?? 0, plan.tail ?? 0, plan.motifs, parseScorePlan(clip.script ?? ""),
        { fillHoles: seriesFilm, words, lang: L.code }
      ).catch(() => null);
      if (score) {
        plan.music = score;
        plan.scoreV = SCORE_RULES;
      }
      // SFX/ambience layer: synthesized soundscapes (fireside crackle under
      // the frame, wind on journeys, waves at sea) windowed over the film.
      const amb = await buildAmbience(jobDir, planBeats, t0, plan.lead ?? 0, plan.tail ?? 0, L.code).catch(() => null);
      if (amb) plan.ambience = amb;
      // The foley/motif effects track (sfx.ts): per-beat sound effects + the
      // series' 4-note shadow motif, pre-mixed into one input for the splicer.
      try {
        const { ensureFilmSfx } = await import("./sfx");
        await ensureFilmSfx(
          jobDir,
          planBeats,
          plan.lead ?? 0,
          (plan.lead ?? 0) + t0 + (plan.tail ?? 0),
          storyCastNames,
          L.code
        );
      } catch (e) {
        console.error("[sfx] skipped:", String(e instanceof Error ? e.message : e).slice(0, 120));
      }
      // Act-level color unification: [[Palette: ...]] markers grade their act.
      // A palette direction sets the grade for its beat AND every following
      // beat until the next marker, unless a beat already chose its own —
      // models drift warm/cool shot to shot; the act grade snaps them to one
      // look so the film feels graded, not assembled.
      {
        const PALETTE_GRADE: [RegExp, NonNullable<FilmBeat["fx"]>["grade"]][] = [
          [/indigo|silver|moonlit|midnight/i, "night"],
          [/honey|sunset|golden|amber/i, "golden"],
          [/grey-blue|pale|bleached|cold|drained/i, "cool"],
          [/spring|pastel|warm|torch/i, "warm"],
        ];
        let act: NonNullable<FilmBeat["fx"]>["grade"] | null = null;
        for (const b of planBeats) {
          const dir = directionOf(b.text);
          const m = dir.match(/palette:\s*([^.\]]{3,60})/i);
          if (m) {
            act = null;
            for (const [re, g] of PALETTE_GRADE) if (re.test(m[1])) { act = g; break; }
          }
          if (act && !b.fx?.grade && (b as { frame?: boolean }).frame !== true) {
            b.fx = { ...(b.fx ?? {}), grade: act };
          }
        }
      }
      for (const b of planBeats) {
        prog("splicing", b.i + 1, planBeats.length);
        await renderBeatSegment(jobDir, plan, b);
      }
      prog("splicing", planBeats.length, planBeats.length);
      await spliceFilm(jobDir, plan, outAbs);
      fs.writeFileSync(path.join(jobDir, "plan.json"), JSON.stringify(plan), "utf8");
      // DRAFT-CUT: a promoted render says whether it landed on its draft's timing.
      if (promoteDir) {
        let draftPlan: { duration?: number; beats?: unknown[] } | null = null;
        try {
          draftPlan = JSON.parse(fs.readFileSync(path.join(promoteDir, "plan.json"), "utf8"));
        } catch {
          /* reported as not found */
        }
        console.log(`[draft-cut] ${clip.id} promoted from ${clip.promoteFrom}: ${promotionLine(draftPlan, { duration: plan.duration, beats: plan.beats.length }, voiceBank.stats())}`);
      }
      // Closed-caption sidecar: the real word timings (shifted past the title
      // card) as SRT — the scheduler uploads it to YouTube after publishing.
      try {
        fs.writeFileSync(
          path.join(jobDir, "captions.srt"),
          srtFromWords(words, plan.lead ?? 0),
          "utf8"
        );
      } catch {
        /* captions sidecar is a bonus */
      }
      // Persist the working dir as the clip's edit plan (replacing any older one).
      const planDir = planDirFor(clip.id);
      fs.rmSync(planDir, { recursive: true, force: true });
      fs.renameSync(jobDir, planDir);
      const { setClipRenderMeta } = await import("./db");
      setClipRenderMeta(clip.userEmail, clip.id, { hasPlan: true });
      // Study notes (pedagogy layer): scripture references + the historical,
      // geographical and cultural facts the script itself teaches, compiled
      // into the clip's description text — it rides into YouTube on publish.
      // Facts only from the script; best-effort, never blocks the render.
      try {
        const { llmComplete } = await import("./generate");
        const res = await llmComplete(
          "From this children's Bible screenplay, extract study notes for a YouTube description. Return JSON: scripture = the passage(s) the script retells or quotes (e.g. 'Luke 10:25-37'); facts = 2 to 4 one-sentence historical, geographical, cultural or religious-context facts THAT THE SCRIPT ITSELF STATES (e.g. what a denarius was worth, why Samaritans and Jews were estranged, the geography of a road). Never invent facts the script doesn't contain." + L.notes.writeIn,
          clip.script.slice(0, 7000),
          {
            type: "object",
            properties: {
              scripture: { type: "string" },
              facts: { type: "array", items: { type: "string" } },
            },
            required: ["scripture", "facts"],
            additionalProperties: false,
          },
          { tier: "standard", maxTokens: 400, context: "study-notes" }
        );
        if (res?.text) {
          const n = JSON.parse(res.text) as { scripture: string; facts: string[] };
          if (n.scripture) {
            const notes = [
              `${L.notes.scripture} ${n.scripture}`,
              ...n.facts.slice(0, 4).map((f) => `• ${f}`),
            ].join("\n");
            // Mutate in memory: the final updateClip composes reason from
            // clip.reason + disclosures, so the notes ride along in order.
            clip.reason = clip.reason?.trim() ? `${clip.reason.trim()}\n\n${notes}` : notes;
          }
        }
      } catch {
        /* study notes are a bonus — never fail a finished film over them */
      }
      // YouTube chapters, computed from the plan's real timeline and appended
      // to the description — YouTube parses "M:SS Title" lines into a chapter
      // bar, which doubles as a parent's map of the episode.
      try {
        const lead = plan.lead ?? 0;
        const fmt = (s: number) =>
          `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
        // The labels and the memory-verse line are the film's language (lang.ts chapters).
        const CH = L.chapters;
        const marks: { t: number; label: string }[] = [{ t: 0, label: CH.opening }];
        if (lead > 0) marks.push({ t: lead, label: CH.lamplight });
        const firstStory = planBeats.find((b) => b.frame !== true);
        if (firstStory) marks.push({ t: lead + firstStory.start, label: CH.story });
        let inSong = false;
        let verseDone = false;
        for (const b of planBeats) {
          if (b.song && !inSong) marks.push({ t: lead + b.start, label: CH.song });
          inSong = b.song === true;
          if (!verseDone && L.story.verse.test(b.text)) {
            marks.push({ t: lead + b.start, label: CH.verse });
            verseDone = true;
          }
        }
        marks.push({ t: lead + t0, label: CH.goodnight });
        marks.sort((a, b) => a.t - b.t);
        // YouTube needs chapters at least 10s apart — spacing measured against
        // the last KEPT mark, so one crowded label never knocks out the rest.
        const kept: typeof marks = [];
        for (const m of marks) {
          if (!kept.length || m.t - kept[kept.length - 1].t >= 10) kept.push(m);
        }
        if (kept.length >= 3) {
          const block = `${CH.header}\n${kept.map((m) => `${fmt(m.t)} ${m.label}`).join("\n")}`;
          clip.reason = clip.reason?.trim() ? `${clip.reason.trim()}\n\n${block}` : block;
        }
      } catch {
        /* chapters are a bonus too */
      }
    } else {
      // DRAFT-CUT: the no-pictures fallback of a draft is marked and 720p too.
      if (draft) fs.writeFileSync(path.join(jobDir, "draftmark.ass"), draftMarkAss(draftRes(false), duration), "utf8");
      const args = [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x140a24:s=1080x1920:r=30",
        "-i",
        voiceFile,
        "-filter_complex",
        "[1:a]showwaves=s=1080x220:mode=cline:rate=30:colors=0xa855f7|0x3b82f6[w];[0:v][w]overlay=0:1520[bg];[bg]ass=subs.ass" + (draft ? ",scale=720:1280,ass=draftmark.ass" : "") + "[v]",
        "-map",
        "[v]",
        "-map",
        "1:a",
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        outAbs,
      ];
      const res = await run("ffmpeg", args, jobDir);
      if (res.code !== 0) {
        throw new Error(
          res.err.includes("ENOENT")
            ? "ffmpeg is not installed on this server"
            : `ffmpeg exited ${res.code}: ${res.err.slice(-300)}`
        );
      }
    }
    if (!fs.existsSync(outAbs) || fs.statSync(outAbs).size === 0) {
      throw new Error("render produced no output");
    }
    // Study notes for the publish description (dialogue features): a short
    // summary, the scripture references, and the facts the script actually
    // teaches — compiled once here so every upload carries them without
    // anyone writing descriptions by hand. Best-effort: a quiet LLM failure
    // costs only the notes, never the render.
    let studyNotes = "";
    if (dialogueBeats && clip.script && !clip.reason?.trim()) {
      try {
        const { llmComplete } = await import("./generate");
        const r = await llmComplete(
          "From this children's Bible-story screenplay, write the YouTube description's study notes: first a warm two-sentence summary; then a line starting 'Scripture:' naming the book and chapter(s) the story retells plus the memory verse reference; then 'In this episode you'll learn:' with 3-5 short bullet facts the script actually teaches (geography, customs, word meanings — only things the script really says). Plain text, hyphen bullets, no markdown headers, no hashtags, under 140 words. Return JSON {notes}." + (L.code === "en" ? "" : L.notes.writeIn + " Translate the two labels as well."),
          clip.script.slice(0, 6000),
          { type: "object", properties: { notes: { type: "string" } }, required: ["notes"], additionalProperties: false },
          { tier: "standard", maxTokens: 400, context: "study-notes" }
        );
        if (r?.text) {
          const j = JSON.parse(r.text) as { notes?: string };
          if (j.notes && j.notes.trim().length > 40) studyNotes = j.notes.trim().slice(0, 1500);
        }
      } catch {
        /* the description just goes without notes */
      }
    }
    const disclosures = [
      brollProviders.size ? L.notes.stock([...brollProviders].join(", ")) : "",
      ugcUsed ? L.notes.presenter : "",
      !ugcUsed && animUsed ? L.notes.motion : "",
    ]
      .filter(Boolean)
      .join(" ");
    // Publish kit: a ready-to-paste YouTube title + description (study notes,
    // chapters, disclosures) saved beside the film — upload-day copy done.
    try {
      fs.writeFileSync(
        path.join(jobDir, "youtube.txt"),
        [clip.title, "", [`${clip.reason ?? ""}`.trim(), studyNotes, disclosures].filter(Boolean).join("\n\n")].join("\n"),
        "utf8"
      );
    } catch {
      /* the kit is a bonus */
    }
    updateClip(clip.userEmail, clip.id, {
      status: "ready",
      outputPath: path.relative(process.cwd(), outAbs),
      error: null,
      progress: null,
      ...(qaSummary ? { qaNote: qaSummary } : {}),
      // Study notes + source credit + AI-motion disclosure ride the reason
      // field into the publish description — Pixabay's API terms ask that the
      // footage source be shown, and generated motion is disclosed as a
      // matter of honesty.
      ...(brollProviders.size || animUsed || ugcUsed || clip.reason?.trim() || studyNotes
        ? {
            reason: [`${clip.reason ?? ""}`.trim(), studyNotes, disclosures]
              .filter(Boolean)
              .join("\n\n"),
          }
        : {}),
    });
    // Build 47: what happens after the film is finished — the film's own
    // upscaling choice, else the account's (default: keep 720p). "My
    // computer's graphics card" queues a sharpen job for the helper here.
    // Best-effort: never fails a finished render.
    if (!draft) try { // DRAFT-CUT: a draft is never upscaled
      const { upscaleAfterFinish } = await import("./finish/upscale");
      console.log(`[finish] ${clip.id} ${await upscaleAfterFinish(clip.userEmail, clip.id)}`);
    } catch (e) {
      console.error("[finish] upscale step skipped:", String(e instanceof Error ? e.message : e).slice(0, 160));
    }
    insertNotification(clip.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: draft ? "Draft Cut Ready" : "Script Video Ready",
      message: `"${clip.title}" is narrated${dialogue ? ` (${new Set(dialogue.map((l) => l.speaker)).size} voices)` : ""}, captioned, and rendered — preview, download, or schedule it from the Clips tab.`,
      time: "Just now",
      read: false,
      type: "success",
    });
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

/** Soundscape beds synthesized from ffmpeg's noise source — the same audio
 *  family real sleep channels use. Deterministic, license-free, key-free. */
export const AMBIENT_SOUNDSCAPES = [
  "ocean",
  "brown-noise",
  "rain",
  "wind",
  "thunder",
  "waterfall",
  "binaural",
  "purr",
] as const;

/** Freesound search phrases for the scapes that exist as real recordings.
 *  Synthetic-by-nature scapes (noise colors, binaural, purr) are absent. */
const AMBIENT_REAL_QUERIES: Record<string, string> = {
  ocean: "ocean waves shore loop",
  rain: "steady rain ambience loop",
  thunder: "rain distant thunder ambience",
  waterfall: "waterfall ambience",
  wind: "wind trees ambience",
};

const SOUNDSCAPE_BASE: Record<string, string> = {
    // NB tremolo's minimum frequency is 0.1 Hz — slower "wave" cycles are
    // rejected with a range error (verified on the prod ffmpeg).
    // Water texture: droplet "plinks" come from VELVET noise (sparse random
    // impulses; density is per-sample, so ~0.0001 ≈ a few events/sec) rung
    // through a resonant bandpass and splashed with aecho. Verified sparse on
    // prod (≈29 dB mean-to-peak gap). Ocean adds a foam-hiss layer swelling
    // with the waves.
    ocean:
      "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=600,tremolo=f=0.1:d=0.8,volume=0.55[o];anoisesrc=colour=white:sample_rate=44100,highpass=f=2500,tremolo=f=0.1:d=0.7,volume=0.05[f];[o][f]amix=inputs=2:duration=longest,volume=1.3",
    "brown-noise": "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=500,volume=0.5",
    // v2: crisper, more realistic — quiet wash, tick-sharp high droplets,
    // sparse lower plips with one short bounce (echo smeared the old drops).
    // Every 5 minutes a soft distant thunder roll swells and decays over
    // ~12s (first roll near 4:48 so the opening stays gentle); the roll is
    // part of the continuous graph, so there is never an audible seam.
    rain: "anoisesrc=colour=pink:sample_rate=44100,highpass=f=400,lowpass=f=5500,volume=0.16[r];anoisesrc=colour=velvet:sample_rate=44100:seed=23:density=0.0005,highpass=f=2800,lowpass=f=9500,volume=4.2[t];anoisesrc=colour=velvet:sample_rate=44100:seed=47:density=0.00012,bandpass=f=1300:width_type=q:w=2.2,aecho=0.5:0.25:22:0.22,volume=5.5[p];anoisesrc=colour=brown:sample_rate=44100:seed=5,lowpass=f=140,tremolo=f=0.17:d=0.6,volume='if(lt(mod(t+12,300),12),2.4*exp(-0.45*mod(t+12,300)),0)':eval=frame[th];[r][t][p][th]amix=inputs=4:duration=longest,volume=1.3",
    wind: "anoisesrc=colour=pink:sample_rate=44100,lowpass=f=900,tremolo=f=0.1:d=0.55,volume=0.4",
    // The four below are original synthesis INSPIRED BY the categories
    // myNoise.net users love most (their audio is proprietary — these share
    // a recipe idea, not a sample). Thunder = steady rain over irregular far
    // rumbles (two incommensurate tremolos beat against each other so the
    // envelope never audibly repeats, and no sharp claps — the design note
    // behind every good sleep-thunder scape).
    thunder:
      "anoisesrc=colour=pink:sample_rate=44100,highpass=f=300,lowpass=f=7000,volume=0.22[rn];anoisesrc=colour=brown:sample_rate=44100:seed=7,lowpass=f=110,tremolo=f=0.1:d=0.9,tremolo=f=0.13:d=0.75,volume=0.5[th];[rn][th]amix=inputs=2:duration=longest,volume=1.4",
    waterfall:
      "anoisesrc=colour=white:sample_rate=44100,highpass=f=120,lowpass=f=7500,volume=0.17[w];anoisesrc=colour=brown:sample_rate=44100,lowpass=f=400,volume=0.3[b];anoisesrc=colour=velvet:sample_rate=44100:seed=42:density=0.00008,bandpass=f=1600:width_type=q:w=8,aecho=0.7:0.5:70|130:0.4|0.25,volume=8[d];[w][b][d]amix=inputs=3:duration=longest,volume=1.6",
    // 200 Hz carrier, 206 Hz in the other ear → 6 Hz theta beat, over a
    // faint brown bed so headphones-off playback isn't a bare test tone.
    binaural:
      "sine=frequency=200:sample_rate=44100[L];sine=frequency=206:sample_rate=44100[R];[L][R]join=inputs=2:channel_layout=stereo,volume=0.22[t];anoisesrc=colour=brown:sample_rate=44100,lowpass=f=350,volume=0.12,aformat=channel_layouts=stereo[n];[t][n]amix=inputs=2:duration=longest",
    // ~2.3 Hz amplitude bursts on band-limited low noise ≈ a resting purr,
    // with a slow second modulation as the breathing cycle.
    purr: "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=160,highpass=f=25,tremolo=f=2.3:d=0.85,tremolo=f=0.12:d=0.5,volume=0.6",
  };
function soundscapeGraph(kind: string, durationSec: number): string {
  const g = SOUNDSCAPE_BASE[kind] ?? SOUNDSCAPE_BASE.ocean;
  // Gentle entry and exit — nothing in a sleep video should startle.
  return `${g},afade=t=in:st=0:d=4,afade=t=out:st=${Math.max(0, durationSec - 6).toFixed(1)}:d=6`;
}

/**
 * Ambient loop: a single AI still with a glacial palindromic drift (zoom out
 * lands exactly where the zoom in began, so loop joins are seamless), encoded
 * once as a short base segment and stream-copy concatenated to the target
 * length — an hour of video for ~2 minutes of encoding — over a synthesized
 * soundscape. No captions, no cuts, no grain: the anti-documentary.
 */
async function renderAmbientLoop(clip: Clip & { userEmail: string }): Promise<void> {
  let cfg: { theme?: string; minutes?: number; soundscape?: string } = {};
  try {
    cfg = JSON.parse(clip.script ?? "{}");
  } catch {
    /* fall through to defaults */
  }
  const theme = String(cfg.theme ?? clip.title).slice(0, 140);
  const minutes = Math.max(5, Math.min(60, Math.round(Number(cfg.minutes) || 30)));
  const soundscape = String(cfg.soundscape ?? "ocean");

  const { generateBackground } = await import("./images");
  const bg = await generateBackground(
    `Soft-focus ambient night scene: ${theme}. Deep calm palette of midnight blue and muted violet, gentle gradients, dreamlike haze, very low contrast, serene and still, no people, absolutely no text or letters or words, no watermark. Wide cinematic 16:9 composition.`
  );
  if (!bg) {
    throw new Error("no image provider available — connect an image key in the Operator Console");
  }

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const jobDir = path.join(RENDERS_DIR, `tmp-${clip.id}`);
  fs.mkdirSync(jobDir, { recursive: true });
  const outAbs = path.join(RENDERS_DIR, `${clip.id}.mp4`);

  try {
    fs.writeFileSync(path.join(jobDir, "bg.png"), bg);

    // Pre-soften once (blur per output frame would be wasted work).
    let r = await run(
      "ffmpeg",
      [
        "-y", "-i", "bg.png",
        "-vf",
        "scale=4800:2700:force_original_aspect_ratio=increase,crop=4800:2700,gblur=sigma=2.2,eq=saturation=0.82:brightness=-0.03",
        "-frames:v", "1", "prep.png",
      ],
      jobDir
    );
    if (r.code !== 0) throw new Error(`ambient prep failed: ${r.err.slice(-200)}`);

    // Base segment: 150 s palindromic drift at 24 fps, video-only.
    const BASE_SEC = 150;
    const FPS = 24;
    const F = BASE_SEC * FPS;
    const half = F / 2;
    const AMP = 0.055;
    const z = `if(lte(on,${half}),1+${AMP}*on/${half},1+${AMP}*(${F}-on)/${half})`;
    const drift = `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${F}:s=1920x1080:fps=${FPS},setsar=1`;
    // Rain scenes get visible falling rain: temporal noise stretched into
    // vertical streaks, softened and screen-blended — torrential-on-the-
    // window-glass energy, and identical in every loop pass so the seam at
    // the palindrome boundary stays invisible.
    const rainy =
      soundscape === "rain" || soundscape === "thunder" || /\brain|storm|monsoon|torrential\b/i.test(theme);
    r = await run(
      "ffmpeg",
      rainy
        ? [
            "-y", "-loop", "1", "-i", "prep.png",
            "-f", "lavfi", "-i", `nullsrc=s=1920x120:r=${FPS},noise=alls=85:allf=t+u,format=gray,eq=contrast=5.5:brightness=-0.52`,
            "-filter_complex",
            `[0:v]${drift}[dr];[1:v]scale=1920:1080,gblur=sigma=0.7[rt];[dr][rt]blend=all_mode=screen:all_opacity=0.3[v]`,
            "-map", "[v]",
            "-frames:v", String(F),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "25",
            "-pix_fmt", "yuv420p", "-an",
            "base.mp4",
          ]
        : [
            "-y", "-loop", "1", "-i", "prep.png",
            "-vf", drift,
            "-frames:v", String(F),
            "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "27",
            "-pix_fmt", "yuv420p", "-an",
            "base.mp4",
          ],
      jobDir
    );
    if (r.code !== 0) throw new Error(`ambient base render failed: ${r.err.slice(-200)}`);

    // Loop by stream copy — length costs storage, not CPU.
    const loops = Math.max(1, Math.ceil((minutes * 60) / BASE_SEC));
    const totalSec = loops * BASE_SEC;
    fs.writeFileSync(path.join(jobDir, "list.txt"), Array(loops).fill("file 'base.mp4'").join("\n"));
    r = await run(
      "ffmpeg",
      ["-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "long.mp4"],
      jobDir
    );
    if (r.code !== 0) throw new Error(`ambient concat failed: ${r.err.slice(-200)}`);

    // Audio bed. Preferred: a REAL CC0 field recording (Freesound), looped
    // for the runtime and layered over a quiet synth bed — the synth layer
    // masks the loop seams and fills the spectrum. Fallback: synth only,
    // continuous for the whole runtime.
    let bed: string | null = null;
    // Our own recorded loops (ElevenLabs SFX, data/music/el_*.wav) beat a
    // Freesound fetch: curated, always available, already loop-trimmed.
    const elBedName = { rain: "el_rain.wav", wind: "el_wind.wav", ocean: "el_waves.wav", thunder: "el_storm.wav" }[
      soundscape as string
    ];
    if (elBedName) {
      const elBed = path.join(process.cwd(), "data", "music", elBedName);
      if (fs.existsSync(elBed) && fs.statSync(elBed).size > 100_000) bed = elBed;
    }
    const realQuery = AMBIENT_REAL_QUERIES[soundscape];
    if (!bed && realQuery) {
      const { fetchFieldRecording } = await import("./scenes");
      bed = await fetchFieldRecording(jobDir, "bed.mp3", realQuery);
    }
    if (bed) {
      const fades = `afade=t=in:st=0:d=4,afade=t=out:st=${Math.max(0, totalSec - 6).toFixed(1)}:d=6`;
      r = await run(
        "ffmpeg",
        [
          "-y", "-i", "long.mp4",
          "-stream_loop", "-1", "-t", String(totalSec), "-i", bed,
          "-f", "lavfi", "-t", String(totalSec), "-i",
          SOUNDSCAPE_BASE[soundscape] ?? SOUNDSCAPE_BASE.ocean,
          "-filter_complex",
          `[1:a]volume=0.85[real];[2:a]volume=0.3[synth];[real][synth]amix=inputs=2:duration=first,${fades}[a]`,
          "-map", "0:v", "-map", "[a]",
          "-c:v", "copy", "-c:a", "aac", "-b:a", "160k",
          "-shortest", "-movflags", "+faststart",
          outAbs,
        ],
        jobDir
      );
      // A bad recording must never fail the render — retry synth-only.
      if (r.code !== 0) bed = null;
    }
    if (!bed) {
      r = await run(
        "ffmpeg",
        [
          "-y", "-i", "long.mp4",
          "-f", "lavfi", "-t", String(totalSec), "-i", soundscapeGraph(soundscape, totalSec),
          "-map", "0:v", "-map", "1:a",
          "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
          "-shortest", "-movflags", "+faststart",
          outAbs,
        ],
        jobDir
      );
    }
    if (r.code !== 0) throw new Error(`ambient mux failed: ${r.err.slice(-200)}`);
    if (!fs.existsSync(outAbs) || fs.statSync(outAbs).size === 0) {
      throw new Error("render produced no output");
    }

    updateClip(clip.userEmail, clip.id, {
      status: "ready",
      outputPath: path.relative(process.cwd(), outAbs),
      error: null,
    });
    insertNotification(clip.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "Ambient Video Ready",
      message: `"${clip.title}" is rendered — ${Math.round(totalSec / 60)} minutes of seamless ${soundscape} ambience, ready to preview or download from the Clips tab.`,
      time: "Just now",
      read: false,
      type: "success",
    });
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

/** In-app caption-only job: the whole source video, captioned, uncut. */
async function renderCaptionFull(clip: Clip & { userEmail: string }): Promise<void> {
  const media = getProjectMedia(clip.userEmail, clip.projectId);
  if (!media?.storagePath) throw new Error("source video is no longer stored for this project");
  const srcAbs = path.join(process.cwd(), media.storagePath);
  if (!fs.existsSync(srcAbs)) throw new Error("source video file is missing on disk");

  const duration = media.durationSec ?? (await probeDuration(srcAbs));
  const words =
    media.words ??
    (media.transcript && duration ? estimateWords(media.transcript, duration) : []);
  if (!words.length) {
    throw new Error("no transcript for captions — connect a transcription key and re-upload");
  }

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const outAbs = path.join(RENDERS_DIR, `${clip.id}.mp4`);
  const r = await renderCaptionOnly(
    srcAbs,
    words,
    clip.style as CaptionStyle,
    clip.position as CaptionPosition,
    outAbs,
    { watermark: needsWatermark(clip.userEmail) }
  );
  if (!r.ok) throw new Error(r.error);

  updateClip(clip.userEmail, clip.id, {
    status: "ready",
    outputPath: path.relative(process.cwd(), outAbs),
    error: null,
  });
  insertNotification(clip.userEmail, {
    id: `n-${crypto.randomUUID()}`,
    title: "Captioned Video Ready",
    message: `"${clip.title}" is captioned end-to-end — download or schedule it from the Clips tab.`,
    time: "Just now",
    read: false,
    type: "success",
  });
}

/** Split a script into visual beats, durations proportional to text length. */
function splitBeats(script: string, duration: number): { text: string; dur: number }[] {
  const sents = script
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const n = Math.max(3, Math.min(8, Math.round(duration / 7)));
  if (sents.length < n) return [];
  const perBeat = Math.ceil(sents.length / n);
  const beats: { text: string; dur: number }[] = [];
  for (let i = 0; i < sents.length; i += perBeat) {
    beats.push({ text: sents.slice(i, i + perBeat).join(" "), dur: 0 });
  }
  const totalChars = beats.reduce((a, b) => a + b.text.length, 0) || 1;
  let allocated = 0;
  beats.forEach((b, i) => {
    b.dur =
      i === beats.length - 1
        ? Math.max(1, duration - allocated)
        : Math.max(2, (b.text.length / totalChars) * duration);
    allocated += b.dur;
  });
  return beats;
}

declare global {
  // One render at a time, surviving dev-mode module reloads.
  var __virafoldRenderBusy: boolean | undefined;
  // Last low-disk admin alert, so the guard warns at most every 6 hours.
  var __virafoldDiskAlertAt: number | undefined;
}

/**
 * Episode key art: every episode gets its OWN thumbnail, never a lamp-room
 * frame that looks like every other episode's. The hero still is that
 * episode's story beat nearest the ~70% mark (the series' tear-beat zone —
 * its strongest image by design), composed to YouTube's 1280x720 with the
 * series brand line and the episode title. Type is drawn at 2x and brought
 * down with lanczos, same trick as the title card, so it stays razor sharp.
 * Returns false when there is no plan or no story still — the frame-grab
 * default then stands.
 */
export async function makeEpisodeThumb(clip: Clip & { userEmail: string }): Promise<boolean> {
  const { getClip, setClipRenderMeta } = await import("./db");
  const fresh = getClip(clip.userEmail, clip.id);
  if (!fresh || fresh.status !== "ready") return false;
  const thumbAbs = path.join(RENDERS_DIR, `${clip.id}-thumb.jpg`);
  if (!(await composeEpisodeThumb(clip.id, fresh.title || "", thumbAbs))) return false;
  setClipRenderMeta(clip.userEmail, clip.id, { thumbPath: path.relative(process.cwd(), thumbAbs) });
  // Bake evidence for preroll.mjs: a thumbnail written later than this note
  // was installed by someone (the owner's S2E01 "JESUS IS BORN!"), and a
  // re-run of the repair tool must never paint over it.
  try {
    fs.writeFileSync(path.join(planDirFor(clip.id), "thumb_baked.txt"), new Date().toISOString(), "utf8");
  } catch {
    /* the guard falls back to the older bake notes */
  }
  return true;
}

/**
 * Compose a film's key art into `outAbs` (a .jpg) without touching its row —
 * the render uses it for the film's own thumbnail, the library's Thumbnail
 * button for candidates the person can look at before deciding.
 * `pick` walks the candidate hero stills: 0 is the one nearest the 70% mark,
 * 1 the next nearest, and so on, wrapping around — "try another".
 * Null when the film has no plan or no story still.
 */
export async function composeEpisodeThumb(
  clipId: string,
  title: string,
  outAbs: string,
  pick = 0
): Promise<{ hero: number; candidates: number } | null> {
  const planDir = planDirFor(clipId);
  let plan: FilmPlan;
  try {
    plan = JSON.parse(fs.readFileSync(path.join(planDir, "plan.json"), "utf8")) as FilmPlan;
  } catch {
    return null;
  }
  // A series episode wears the channel's one thumbnail style (look book,
  // 2026-11-27): its hero still — the writer's HOOK picture or the owner's
  // pick when there is one, and for an animated film the still its clip moves
  // from (S2E01 had no other "still" and fell back to a frame grab of the
  // lamp room) — under 2-3 words in Anton red, the name first.
  if (isSeriesPlan(plan)) {
    await warmBars(planDir, plan, false);
    const ranked = heroRanking(planDir, plan, true);
    if (!ranked.length) return null;
    const hero = ranked[((Math.floor(pick) % ranked.length) + ranked.length) % ranked.length];
    let words = "";
    try {
      words = fs.readFileSync(path.join(planDir, "thumb_words.txt"), "utf8").trim();
    } catch {
      /* no override: the title's own words */
    }
    fs.writeFileSync(path.join(planDir, "thumb_line.txt"), words || thumbWordsOf(title), "utf8");
    const font = channelFont(planDir) ?? titleFont();
    const size = await thumbTextSize(run, planDir, "thumb_line.txt", font);
    const res = await run("ffmpeg", channelThumbArgs({ still: hero.still, out: outAbs, font, textfile: "thumb_line.txt", size }), planDir);
    if (res.code !== 0 || !fs.existsSync(outAbs)) return null;
    return { hero: hero.b.i, candidates: ranked.length };
  }
  // Hero still: story beats only (the fireside frame looks identical across
  // the whole series), painted stills only (video beats have no clean frame
  // on disk). Nearest the 70% emotional turn wins.
  const stills = plan.beats.filter(
    (b) =>
      b.frame !== true &&
      !isEndCardBeat(plan, b) &&
      /\.(png|jpe?g)$/i.test(b.file) &&
      fs.existsSync(path.join(planDir, b.file))
  );
  if (!stills.length) return null;
  const target = Math.round((plan.beats.length - 1) * 0.7);
  // Nearest the target first; ties keep story order (so pick 0 is exactly the
  // still the render has always chosen).
  const ranked = stills
    .map((b, order) => ({ b, order }))
    .sort((x, y) => Math.abs(x.b.i - target) - Math.abs(y.b.i - target) || x.order - y.order)
    .map((x) => x.b);
  const hero = ranked[((Math.floor(pick) % ranked.length) + ranked.length) % ranked.length];
  // "The Lamp & The Thread — S1E01: Let There Be" → brand, episode code, title.
  const full = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const em = full.includes(" — ") ? full.indexOf(" — ") : -1;
  let brand = em > 0 ? full.slice(0, em).trim() : "";
  if (/the lamp & the thread/i.test(brand)) brand = langOf(plan.lang).cards.seriesBrand;
  let main = (em > 0 ? full.slice(em + 3) : full).trim();
  let ep = "";
  const m = main.match(/^(S\d+\s*E\d+)\s*[:.—-]\s*(.+)$/i);
  if (m) {
    ep = m[1].replace(/\s+/g, "").toUpperCase();
    main = m[2].trim();
  }
  const MAIN = main.toUpperCase();
  // drawtext has no wrapping: size the headline so the longest line stays
  // inside the frame. All numbers are 2x — the canvas is supersampled
  // 2560x1440. The 0.68em average is only a first guess: a title rich in wide
  // glyphs (M, W, O, D, G) runs past it — "REHOBOAM AND THE TORN KINGDOM"
  // shipped with its last letter cut off — so the real rendered width is
  // measured and the size capped to keep the same 96px margin on both sides.
  const guess = Math.min(170, Math.floor((2560 - 2 * 96) / Math.max(6, MAIN.length) / 0.68));
  const brandLine = [brand ? brand.toUpperCase() : null, ep || null].filter(Boolean).join("  ·  ");
  fs.writeFileSync(path.join(planDir, "thumb_main.txt"), MAIN || full.toUpperCase(), "utf8");
  fs.writeFileSync(path.join(planDir, "thumb_brand.txt"), brandLine || " ", "utf8");
  const w200 = await measureTextWidth(planDir, "thumb_main.txt", 200, titleFont());
  const big = w200 ? Math.min(guess, Math.floor(((2560 - 2 * 96 - 16) * 200) / w200)) : guess;
  // Band layout, top to bottom: 44 pad, 54 brand line, 36 gap, headline, 56 pad.
  const band = 190 + big;
  const thumbAbs = outAbs;
  const res = await run(
    "ffmpeg",
    ["-y", "-i", hero.file, "-frames:v", "1",
     "-vf",
     `scale=2560:1440:force_original_aspect_ratio=increase:flags=lanczos,crop=2560:1440,` +
     // A quiet indigo band grounds the type without hiding the art.
     `drawbox=y=ih-${band}:h=${band}:color=0x15112a@0.52:t=fill,` +
     `drawtext=fontfile=${brandFont()}:textfile=thumb_brand.txt:fontsize=54:fontcolor=0xf2b63c:borderw=4:bordercolor=black@0.7:x=96:y=h-${band - 44},` +
     `drawtext=fontfile=${titleFont()}:textfile=thumb_main.txt:fontsize=${big}:fontcolor=0xffd75a:borderw=8:bordercolor=black@0.75:x=96:y=h-${band - 134},` +
     `scale=1280:720:flags=lanczos`,
     "-q:v", "2", thumbAbs],
    planDir
  );
  if (res.code !== 0 || !fs.existsSync(thumbAbs)) return null;
  return { hero: hero.i, candidates: ranked.length };
}

/**
 * Default thumbnail: the video's own first full picture, grabbed ~1.5s in
 * (frame zero is mid-fade). Shown as the card poster and set on YouTube at
 * publish unless the creator picked a Lab/A-B thumbnail.
 */
export async function extractThumb(clip: Clip & { userEmail: string }): Promise<void> {
  const { getClip, setClipRenderMeta } = await import("./db");
  const fresh = getClip(clip.userEmail, clip.id);
  if (!fresh?.outputPath || fresh.status !== "ready") return;
  const abs = path.join(process.cwd(), fresh.outputPath);
  const dur = await probeDuration(abs);
  if (!dur) return;
  // Skip past the title card so the default thumb is the film's first scene.
  let lead = 0;
  try {
    const p = JSON.parse(fs.readFileSync(path.join(planDirFor(clip.id), "plan.json"), "utf8")) as FilmPlan;
    lead = p.lead ?? 0;
  } catch {
    /* no plan — monolith render */
  }
  const t = Math.min(lead + 1.5, dur / 2);
  const thumbAbs = path.join(RENDERS_DIR, `${clip.id}-thumb.jpg`);
  const res = await run(
    "ffmpeg",
    ["-y", "-ss", t.toFixed(2), "-i", abs, "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "3", thumbAbs],
    RENDERS_DIR
  );
  if (res.code === 0 && fs.existsSync(thumbAbs)) {
    setClipRenderMeta(clip.userEmail, clip.id, { thumbPath: path.relative(process.cwd(), thumbAbs) });
  }
}

const QA_RUBRIC = [
  "You are QA-checking frames sampled from an AI-generated vertical video.",
  "Look ONLY for real defects: garbled or nonsensical text, mangled faces, hands, or anatomy, blank or corrupted frames, severe rendering artifacts.",
  "Stylistic quirks, soft focus, film grain, and bold colors are NOT defects.",
  'Return JSON: {"ok": true|false, "issues": ["<specific defect and which frame>"]} — ok must be true unless a clear defect exists.',
].join("\n");

/**
 * Vision QA gate: sample three frames from a finished render and have the
 * vision model look for genuine defects. Failures flag the clip (Review
 * Inbox + notification) — they never unpublish or delete anything, because
 * the model is a reviewer here, not a judge.
 */
async function qaRender(clip: Clip & { userEmail: string }): Promise<void> {
  const { getClip, setClipQa } = await import("./db");
  const fresh = getClip(clip.userEmail, clip.id);
  if (!fresh || fresh.status !== "ready" || !fresh.outputPath) return;
  const abs = path.join(process.cwd(), fresh.outputPath);
  const dur = await probeDuration(abs);
  if (!dur) return;
  const qaDir = path.join(RENDERS_DIR, `tmp-qa-${clip.id}`);
  fs.mkdirSync(qaDir, { recursive: true });
  try {
    const frames: Buffer[] = [];
    for (const frac of [0.2, 0.5, 0.8]) {
      const f = path.join(qaDir, `f${frac}.png`);
      const res = await run(
        "ffmpeg",
        ["-y", "-ss", (dur * frac).toFixed(2), "-i", abs, "-frames:v", "1", "-vf", "scale=540:-2", f],
        qaDir
      );
      if (res.code === 0 && fs.existsSync(f)) frames.push(fs.readFileSync(f));
    }
    if (frames.length < 2) return;
    const { visionJson } = await import("./images");
    const verdict = await visionJson(frames, QA_RUBRIC);
    if (!verdict || verdict.ok !== false) return; // pass, or no verdict — never flag on silence
    const issues = Array.isArray(verdict.issues)
      ? verdict.issues.map(String).join("; ").slice(0, 300)
      : "possible visual defect";
    if (!issues) return;
    setClipQa(clip.userEmail, clip.id, issues);
    insertNotification(clip.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "Render Quality Check",
      message: `"${clip.title}" rendered, but the automatic quality check flagged: ${issues}. Preview it in Clips — re-render if it looks off, or ignore the flag if it looks fine.`,
      time: "Just now",
      read: false,
      type: "warning",
    });
  } catch {
    /* QA is best-effort — never block the queue */
  } finally {
    fs.rmSync(qaDir, { recursive: true, force: true });
  }
}

/** Drain the render queue sequentially. Safe to call from anywhere, any time —
 *  returns immediately if a render is already in flight. */
export function kickRenderWorker(): void {
  if (globalThis.__virafoldRenderBusy) return;
  globalThis.__virafoldRenderBusy = true;
  (async () => {
    try {
      for (;;) {
        // Cheap check first: an empty queue costs one SELECT and we're out —
        // the statfs disk guard below only runs when there is actual work.
        if (!listQueuedClips()[0]) break;
        // Disk guard: a render onto a full disk produces a truncated mp4 that
        // ffmpeg may not even flag. Leave the queue intact (jobs retry next
        // tick once space returns) and alert admins instead of failing jobs.
        try {
          const { freeDiskBytes } = await import("./ops-digest");
          const free = freeDiskBytes(RENDERS_DIR);
          if (free !== null && free < 1024 ** 3) {
            const now = Date.now();
            if (now - (globalThis.__virafoldDiskAlertAt ?? 0) > 6 * 3600_000) {
              globalThis.__virafoldDiskAlertAt = now;
              for (const admin of (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)) {
                insertNotification(admin, {
                  id: `n-${crypto.randomUUID()}`,
                  title: "Renders paused — disk almost full",
                  message: `Under 1 GB free on the render volume. Queued renders are held (not failed) and will resume automatically once space is freed.`,
                  time: "Just now",
                  read: false,
                  type: "warning",
                });
              }
            }
            break;
          }
        } catch {
          /* guard is best-effort — never block rendering on it */
        }
        const next = listQueuedClips()[0];
        if (!next) break;
        updateClip(next.userEmail, next.id, { status: "rendering" });
        try {
          if (next.kind === "script") await renderScriptVideo(next);
          else if (next.kind === "caption") await renderCaptionFull(next);
          else if (next.kind === "ambient") await renderAmbientLoop(next);
          else await renderOne(next);
          // Every finished render gets a thumbnail: script films get their
          // own composed key art (hero still + episode title); everything
          // else — and any film the composer declines — gets the
          // first-picture default.
          const keyed =
            next.kind === "script" ? await makeEpisodeThumb(next).catch(() => false) : false;
          if (!keyed) await extractThumb(next).catch(() => {});
          // Production-grade gate: every finished short render gets a vision
          // QA pass (ambient loops skip it — hour-long static drift).
          // DRAFT-CUT: no vision call on a draft.
          if (next.kind !== "ambient" && next.draft !== 1) await qaRender(next).catch(() => {});
        } catch (e) {
          const msg = String(e instanceof Error ? e.message : e);
          // ffmpeg killed by a service restart (deploys) exits 255/137 — that
          // is not the clip's fault. Requeue once instead of failing it.
          if (/exited (255|137)/.test(msg) && !next.error?.includes("[restart-retry]")) {
            updateClip(next.userEmail, next.id, {
              status: "queued",
              error: "[restart-retry]",
            });
            continue;
          }
          updateClip(next.userEmail, next.id, {
            status: "failed",
            error: msg.slice(0, 300),
            progress: null,
          });
          insertNotification(next.userEmail, {
            id: `n-${crypto.randomUUID()}`,
            title: "Clip Render Failed",
            message: `"${next.title}" could not be rendered: ${String(
              e instanceof Error ? e.message : e
            ).slice(0, 160)}`,
            time: "Just now",
            read: false,
            type: "warning",
          });
        }
      }
    } finally {
      globalThis.__virafoldRenderBusy = false;
    }
  })();
}
