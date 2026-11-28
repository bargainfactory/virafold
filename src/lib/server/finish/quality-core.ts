/**
 * Quality check before publishing (build 45) — the measuring half.
 *
 * Everything a render already checks about itself stays inside the render and
 * reaches the customer as one line at most (clips.qa_note); an uploaded video
 * is never checked at all. This file measures the FINISHED FILE — whatever
 * made it — and turns the numbers into a report a creator can act on.
 *
 * Nothing here calls a model: every line is a measurement (ffprobe, ffmpeg's
 * detectors, the letterbox detector of build 44, a word-by-word comparison of
 * caption words against script words). So the check costs nothing to run and
 * every plan may run it. What it cannot do is judge whether the story or the
 * pictures are right; the UI says so.
 *
 * One core: the audio is read once; the picture is decoded once, with three
 * cheap branches hanging off that one decode (black/freeze on small frames,
 * softness on a sample of full-size frames, bars on a sample of thin grey
 * frames). Films over six minutes are read at their keyframes only, so a
 * fifteen-minute film is a couple of minutes of work, not a full decode.
 *
 * Plain TypeScript with node: imports only and erasable syntax (like
 * letterbox.ts): the side-job handler and the unit tests import this very
 * file. The letterbox detector is handed in by the caller for that reason.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

export type Status = "pass" | "warn" | "fail";
export type Group = "picture" | "sound" | "captions" | "notes";
export interface TimeRange {
  from: number;
  to: number;
}
export interface QualityCheck {
  id: string;
  group: Group;
  /** Translation key of the line's name. */
  label: string;
  status: Status;
  /** Translation key of the plain-language sentence; `params` fill its {placeholders}. */
  detail: string;
  params?: Record<string, string | number>;
  /** Where in the film it happens, seconds. */
  times?: TimeRange[];
  /** What to do about it: a translation key, and the finishing tool that helps when there is one. */
  fix?: { key: string; tool?: string };
}
export interface QualityReport {
  v: 1;
  checks: QualityCheck[];
  /** One English line for the notification; the UI builds its own from `verdict` and `counts`. */
  summary: string;
  verdict: "ready" | "look" | "fix";
  counts: { pass: number; warn: number; fail: number };
  /** The file that was measured: a report is stale once the file changes. */
  file: { size: number; mtimeMs: number; duration: number };
  /** How the picture was read: every frame, or keyframes only (times are then approximate to `step` seconds). */
  sampling: { mode: "all" | "keyframes"; step: number; softFrames: number; barFrames: number };
  /** The raw numbers, for support and for the tests. */
  measured: Record<string, unknown>;
  at: string;
}

const K = "finish.quality.";
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

// ───────────────────────────── parsing (pure) ─────────────────────────────

export interface MediaInfo {
  duration: number;
  video: null | {
    width: number;
    height: number;
    /** Nominal and average frame rate; they differ on a variable-rate file. */
    fps: number;
    avgFps: number;
    pixFmt: string;
    sar: string;
    duration: number;
    codec: string;
    rotation: number;
  };
  audio: null | { sampleRate: number; channels: number; duration: number; codec: string };
}

const ratio = (s: unknown): number => {
  const m = /^(\d+(?:\.\d+)?)\s*[/:]\s*(\d+(?:\.\d+)?)$/.exec(String(s ?? ""));
  if (m) return Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const num = (s: unknown): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

/** `ffprobe -show_streams -show_format -of json` → what the checks need. */
export function parseProbe(json: string): MediaInfo {
  let j: { streams?: Record<string, unknown>[]; format?: Record<string, unknown> };
  try {
    j = JSON.parse(json);
  } catch {
    return { duration: 0, video: null, audio: null };
  }
  const streams = j.streams ?? [];
  const fdur = num(j.format?.duration);
  // A cover picture in an audio file is a "video" stream of one frame: not a film's picture.
  const v = streams.find((s) => s.codec_type === "video" && !(s.disposition as Record<string, number> | undefined)?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const rot = (s: Record<string, unknown>) => {
    const side = (s.side_data_list as Record<string, unknown>[] | undefined) ?? [];
    const r = side.find((x) => x.rotation !== undefined)?.rotation;
    return Math.abs(num(r ?? (s.tags as Record<string, unknown> | undefined)?.rotate)) % 360;
  };
  return {
    duration: fdur,
    video: v
      ? {
          width: num(v.width),
          height: num(v.height),
          fps: ratio(v.r_frame_rate),
          avgFps: ratio(v.avg_frame_rate),
          pixFmt: String(v.pix_fmt ?? ""),
          sar: String(v.sample_aspect_ratio ?? "1:1"),
          duration: num(v.duration) || fdur,
          codec: String(v.codec_name ?? ""),
          rotation: rot(v),
        }
      : null,
    audio: a
      ? { sampleRate: num(a.sample_rate), channels: num(a.channels), duration: num(a.duration) || fdur, codec: String(a.codec_name ?? "") }
      : null,
  };
}

/** blackdetect's log lines → ranges. */
export function parseBlackdetect(log: string): TimeRange[] {
  const out: TimeRange[] = [];
  const re = /black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)/g;
  for (let m; (m = re.exec(log)); ) out.push({ from: Math.max(0, Number(m[1])), to: Number(m[2]) });
  return out;
}

/** freezedetect's log lines → ranges; a freeze still running at the end of the film runs to `duration`. */
export function parseFreezedetect(log: string, duration: number): TimeRange[] {
  const out: TimeRange[] = [];
  let open: number | null = null;
  const re = /freeze_(start|end):\s*(-?[\d.]+)/g;
  for (let m; (m = re.exec(log)); ) {
    const t = Math.max(0, Number(m[2]));
    if (m[1] === "start") open = t;
    else if (open !== null) {
      out.push({ from: open, to: t });
      open = null;
    }
  }
  if (open !== null && duration > open) out.push({ from: open, to: duration });
  return out;
}

/** silencedetect's log lines → ranges; silence still running at the end runs to `duration`. */
export function parseSilencedetect(log: string, duration: number): TimeRange[] {
  const out: TimeRange[] = [];
  let open: number | null = null;
  const re = /silence_(start|end):\s*(-?[\d.]+)/g;
  for (let m; (m = re.exec(log)); ) {
    const t = Math.max(0, Number(m[2]));
    if (m[1] === "start") open = t;
    else if (open !== null) {
      out.push({ from: open, to: t });
      open = null;
    }
  }
  if (open !== null && duration > open) out.push({ from: open, to: duration });
  return out;
}

export interface Loudness {
  /** Integrated loudness, LUFS; null when the file is too short or too quiet to measure. */
  i: number | null;
  lra: number | null;
  /** True peak, dBTP. */
  tp: number | null;
}

/** The Summary block ebur128=peak=true prints at the end. */
export function parseEbur128(log: string): Loudness {
  const at = log.lastIndexOf("Summary:");
  const s = at >= 0 ? log.slice(at) : "";
  const pick = (re: RegExp) => {
    const m = re.exec(s);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null; // "-inf" on digital silence
  };
  const i = pick(/\bI:\s*(-?[\d.]+|-?inf|nan)\s*LUFS/i);
  return {
    i: i !== null && i <= -69.9 ? null : i, // -70 is the meter's floor: nothing measured
    lra: pick(/\bLRA:\s*(-?[\d.]+|-?inf|nan)\s*LU\b/i),
    tp: pick(/\bPeak:\s*(-?[\d.]+|-?inf|nan)\s*dBFS/i),
  };
}

/** astats' Overall block: the decoded sample peak (dBFS) and how flat the signal sits at it. */
export function parseAstats(log: string): { peakDb: number | null; flat: number | null } {
  const at = log.lastIndexOf("] Overall");
  const s = at >= 0 ? log.slice(at) : log;
  const pick = (re: RegExp) => {
    const m = re.exec(s);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  return { peakDb: pick(/Peak level dB:\s*(-?[\d.]+|-?inf)/), flat: pick(/Flat factor:\s*(-?[\d.]+)/) };
}

/** `blurdetect,metadata=print` → one reading per sampled frame (a flat frame reads nan and is skipped). */
export function parseBlur(log: string): { t: number; blur: number }[] {
  const out: { t: number; blur: number }[] = [];
  let t: number | null = null;
  for (const line of log.split(/\r?\n/)) {
    const f = /pts_time:\s*(-?[\d.]+)/.exec(line);
    if (f) {
      t = Number(f[1]);
      continue;
    }
    const b = /lavfi\.blur=\s*([-\d.a-z]+)/i.exec(line);
    if (b && t !== null) {
      const v = Number(b[1]);
      if (Number.isFinite(v)) out.push({ t, blur: v });
      t = null;
    }
  }
  return out;
}

/** `ffprobe -show_entries packet=pts_time,flags -of csv=p=0` → the times of the keyframes. */
export function parseKeyframes(csv: string): { keyframes: number[]; packets: number } {
  const keyframes: number[] = [];
  let packets = 0;
  for (const line of csv.split(/\r?\n/)) {
    const [t, flags] = line.split(",");
    if (!flags) continue;
    packets++;
    if (flags.includes("K")) {
      const n = Number(t);
      if (Number.isFinite(n)) keyframes.push(n);
    }
  }
  keyframes.sort((a, b) => a - b);
  return { keyframes, packets };
}

export interface FrameFormat {
  t: number;
  width: number;
  height: number;
  pixFmt: string;
  range: string;
  space: string;
  transfer: string;
  primaries: string;
}

/** `ffprobe -show_entries frame=…  -of json` → the colour format of each sampled frame. */
export function parseFrameFormats(json: string): FrameFormat[] {
  let j: { frames?: Record<string, unknown>[] };
  try {
    j = JSON.parse(json);
  } catch {
    return [];
  }
  const seen = new Set<number>();
  const out: FrameFormat[] = [];
  for (const f of j.frames ?? []) {
    const t = num(f.pts_time ?? f.best_effort_timestamp_time);
    if (seen.has(t)) continue; // two sample points inside one keyframe gap land on the same frame
    seen.add(t);
    out.push({
      t,
      width: num(f.width),
      height: num(f.height),
      pixFmt: String(f.pix_fmt ?? ""),
      range: String(f.color_range ?? "unknown"),
      space: String(f.color_space ?? "unknown"),
      transfer: String(f.color_transfer ?? "unknown"),
      primaries: String(f.color_primaries ?? "unknown"),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ───────────────────────────── sampling (pure) ─────────────────────────────

export interface SamplingPlan {
  mode: "all" | "keyframes";
  /** Seconds between the frames the black/freeze detectors see. */
  step: number;
  /** Frames a second fed to black/freeze in "all" mode. */
  detectFps: number;
  softFrames: number;
  barFrames: number;
  formatPoints: number[];
  /** Shortest black stretch and shortest frozen hold that count, seconds. */
  blackMin: number;
  freezeMin: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/** Films up to this long are decoded whole (about ten seconds of work a film minute on one slow core); longer ones are read at their keyframes. */
export const FULL_DECODE_MAX_S = 1200;
/** A frozen picture is reported only when it holds at least this long (a title card is 3.5–4.5 s). */
export const FREEZE_MIN_S = 5;

/**
 * How much of the picture to read, scaled with the film's length so the work
 * stays bounded: a film up to twenty minutes is decoded whole; a longer one
 * is read at its keyframes, and the report then says how far apart they are
 * (times are approximate to that step). A long file with almost no keyframes
 * is decoded whole after all — nothing is refused.
 */
export function samplingPlan(duration: number, keyframes: number[]): SamplingPlan {
  const D = Math.max(0.1, duration);
  const gaps = keyframes.slice(1).map((t, i) => t - keyframes[i]);
  const gap = median(gaps);
  const sparse = keyframes.length < 8 || keyframes.length < D / 30;
  const mode: SamplingPlan["mode"] = D > FULL_DECODE_MAX_S && !sparse ? "keyframes" : "all";
  const detectFps = 5;
  const step = mode === "all" ? 1 / detectFps : Math.max(0.2, gap);
  const n = clamp(Math.round(D / 15), 6, 40);
  return {
    mode,
    step: r2(step),
    detectFps,
    softFrames: clamp(Math.round(D / 2), 8, 120),
    barFrames: clamp(Math.round(D / 4), 8, 90),
    formatPoints: Array.from({ length: n }, (_, i) => r2((D * (i + 0.5)) / n)),
    // A dip to black between two scenes is a cut, not a hole: under a second never counts.
    blackMin: mode === "all" ? 1 : Math.max(1, r2(step * 1.5)),
    freezeMin: mode === "all" ? FREEZE_MIN_S : Math.max(FREEZE_MIN_S, r2(step * 3)),
  };
}

/** Sampled readings → the stretches where the reading is bad (neighbouring bad samples join up). */
export function stretches(samples: { t: number; bad: boolean }[], step: number, duration: number): TimeRange[] {
  const out: TimeRange[] = [];
  let cur: TimeRange | null = null;
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    if (!s.bad) {
      cur = null;
      continue;
    }
    const from = Math.max(0, s.t - step / 2);
    const to = Math.min(duration || Infinity, s.t + step / 2);
    if (cur) cur.to = to;
    else out.push((cur = { from, to }));
  }
  return out.map((x) => ({ from: r1(x.from), to: r1(x.to) }));
}

const overlap = (a: TimeRange, b: TimeRange) => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
const total = (a: TimeRange[]) => a.reduce((s, x) => s + (x.to - x.from), 0);
const tidy = (a: TimeRange[]) => a.map((x) => ({ from: r1(x.from), to: r1(x.to) }));
const longest = (a: TimeRange[]) => a.reduce((m, x) => Math.max(m, x.to - x.from), 0);

// ───────────────────────────── picture checks (pure) ─────────────────────────────

/** blurdetect readings at or above this are soft (measured: sharp 1080p footage and paintings read 3–8, a 720p picture stretched to 1080p about 12, real blur 15+). */
export const SOFT_BLUR = 11;
export const VERY_SOFT_BLUR = 16;

export function formatChecks(info: MediaInfo): QualityCheck[] {
  const v = info.video;
  if (!v) {
    return [{ id: "picture", group: "picture", label: K + "c.size", status: "fail", detail: K + "d.noPicture", fix: { key: K + "f.reexport" } }];
  }
  const out: QualityCheck[] = [];
  const turned = v.rotation === 90 || v.rotation === 270;
  const sar = ratio(v.sar) || 1;
  const w = turned ? v.height : Math.round(v.width * sar);
  const h = turned ? v.width : v.height;
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const landscape = w >= h;
  const shape = long / Math.max(1, short);
  const wide = Math.abs(shape - 16 / 9) < 0.03;
  const p = { w, h, target: landscape ? "1920×1080" : "1080×1920" };
  if (Math.abs(sar - 1) > 0.01) {
    out.push({ id: "size", group: "picture", label: K + "c.size", status: "warn", detail: K + "d.sizeStretched", params: { w: v.width, h: v.height }, fix: { key: K + "f.reexport" } });
  } else if (!wide) {
    out.push({ id: "size", group: "picture", label: K + "c.size", status: "warn", detail: K + "d.sizeShape", params: p, fix: { key: K + "f.shape" } });
  } else if (short < 1080) {
    out.push({
      id: "size", group: "picture", label: K + "c.size",
      status: short < 700 ? "fail" : "warn",
      detail: K + "d.sizeSmall", params: p,
      fix: { key: K + "f.sharpen", tool: "sharpen" },
    });
  } else {
    out.push({ id: "size", group: "picture", label: K + "c.size", status: "pass", detail: K + "d.sizeOk", params: p });
  }

  const fps = v.avgFps || v.fps;
  const fp = { fps: r2(fps) };
  if (!fps) out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "warn", detail: K + "d.fpsUnknown" });
  else if (fps < 15) out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "fail", detail: K + "d.fpsLow", params: fp, fix: { key: K + "f.reexport" } });
  else if (fps < 23.5) out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "warn", detail: K + "d.fpsLow", params: fp, fix: { key: K + "f.reexport" } });
  else if (fps > 60.5) out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "warn", detail: K + "d.fpsHigh", params: fp, fix: { key: K + "f.reexport" } });
  else if (v.fps && Math.abs(v.fps - fps) / fps > 0.05)
    out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "warn", detail: K + "d.fpsUneven", params: { fps: r2(fps), nominal: r2(v.fps) }, fix: { key: K + "f.reexport" } });
  else out.push({ id: "fps", group: "picture", label: K + "c.fps", status: "pass", detail: K + "d.fpsOk", params: fp });
  return out;
}

export interface BarSample {
  t: number;
  top: number;
  bottom: number;
  height: number;
  letterboxed: boolean;
}

export function barsCheck(samples: BarSample[], step: number, duration: number): QualityCheck {
  const c = { id: "bars", group: "picture" as const, label: K + "c.bars" };
  if (!samples.length) return { ...c, status: "warn", detail: K + "d.unread" };
  const bad = samples.filter((s) => s.letterboxed);
  if (!bad.length) return { ...c, status: "pass", detail: K + "d.barsOk", params: { n: samples.length } };
  const pct = Math.round(median(bad.map((s) => ((s.top + s.bottom) / Math.max(1, s.height)) * 100)));
  const whole = bad.length >= samples.length * 0.9;
  return {
    ...c,
    status: whole || bad.length >= samples.length * 0.25 ? "fail" : "warn",
    detail: whole ? K + "d.barsAll" : K + "d.barsSome",
    params: { n: bad.length, of: samples.length, pct },
    ...(whole ? {} : { times: stretches(samples.map((s) => ({ t: s.t, bad: s.letterboxed })), step, duration) }),
    fix: { key: whole ? K + "f.barsAll" : K + "f.barsSome" },
  };
}

/** Black at the very start or end is a fade; anywhere else it is a hole in the picture. */
export function blackCheck(black: TimeRange[], duration: number): QualityCheck {
  const c = { id: "black", group: "picture" as const, label: K + "c.black" };
  const edge = (x: TimeRange) => x.from < 0.35 || x.to > duration - 0.35;
  const real = black.filter((x) => x.to - x.from >= 0.95 && !(edge(x) && x.to - x.from < 3));
  if (duration > 0 && total(black) >= duration * 0.95) return { ...c, status: "fail", detail: K + "d.blackAll", fix: { key: K + "f.reexport" } };
  if (!real.length) return { ...c, status: "pass", detail: K + "d.blackOk" };
  return {
    ...c,
    status: real.some((x) => !edge(x) && x.to - x.from >= 3) || total(real) > 10 ? "fail" : "warn",
    detail: K + "d.black",
    params: { n: real.length, s: r1(total(real)) },
    times: tidy(real),
    fix: { key: K + "f.black" },
  };
}

/** A frozen picture: long holds only, and never the black stretches (black is reported as black). */
export function freezeCheck(frozen: TimeRange[], black: TimeRange[], duration: number, minHold = FREEZE_MIN_S): QualityCheck {
  const c = { id: "freeze", group: "picture" as const, label: K + "c.freeze" };
  const real = frozen.filter((f) => {
    const len = f.to - f.from;
    if (len < minHold) return false;
    return black.reduce((s, b) => s + overlap(f, b), 0) < len * 0.8;
  });
  if (!real.length) return { ...c, status: "pass", detail: K + "d.freezeOk", params: { s: minHold } };
  const whole = duration > 0 && total(real) >= duration * 0.9;
  return {
    ...c,
    status: "warn",
    detail: whole ? K + "d.freezeAll" : K + "d.freeze",
    params: { n: real.length, s: r1(longest(real)) },
    ...(whole ? {} : { times: tidy(real) }),
    fix: { key: K + "f.freeze" },
  };
}

export function softCheck(blur: { t: number; blur: number }[], step: number, duration: number): QualityCheck {
  const c = { id: "soft", group: "picture" as const, label: K + "c.soft" };
  if (!blur.length) return { ...c, status: "warn", detail: K + "d.unread" };
  // One soft sample between sharp ones is a dissolve or a fast move; a stretch
  // is two soft samples running, or one that is plainly out of focus.
  const sorted = [...blur].sort((a, b) => a.t - b.t);
  const isSoft = (k: number) => k >= 0 && k < sorted.length && sorted[k].blur >= SOFT_BLUR;
  const marked = sorted.map((b, k) => ({ t: b.t, bad: isSoft(k) && (b.blur >= VERY_SOFT_BLUR || isSoft(k - 1) || isSoft(k + 1)) }));
  const soft = marked.filter((x) => x.bad);
  const share = soft.length / blur.length;
  if (!soft.length) return { ...c, status: "pass", detail: K + "d.softOk", params: { n: blur.length } };
  const whole = share >= 0.9;
  return {
    ...c,
    // Softness is a look as often as a fault: it never fails a film on its own.
    status: "warn",
    detail: whole ? K + "d.softAll" : K + "d.soft",
    params: { pct: Math.round(share * 100), n: soft.length, of: blur.length },
    ...(whole ? {} : { times: stretches(marked, step, duration) }),
    fix: { key: K + "f.sharpen", tool: "sharpen" },
  };
}

/** One colour format from the first frame to the last: mixed values make players shift brightness or colour mid-film. */
export function colourCheck(frames: FrameFormat[]): QualityCheck {
  const c = { id: "colour", group: "picture" as const, label: K + "c.colour" };
  if (frames.length < 2) return { ...c, status: frames.length ? "pass" : "warn", detail: frames.length ? K + "d.colourOk" : K + "d.unread", params: { n: frames.length, fmt: frames[0]?.pixFmt ?? "" } };
  const sig = (f: FrameFormat) => `${f.width}x${f.height} ${f.pixFmt} ${f.range}/${f.space}/${f.transfer}/${f.primaries}`;
  const first = sig(frames[0]);
  const kinds = [...new Set(frames.map(sig))];
  if (kinds.length === 1) return { ...c, status: "pass", detail: K + "d.colourOk", params: { n: frames.length, fmt: frames[0].pixFmt } };
  // Which property moves, and where it first changes.
  const names: [keyof FrameFormat, string][] = [["width", "size"], ["height", "size"], ["pixFmt", "pixel format"], ["range", "range"], ["space", "matrix"], ["transfer", "transfer"], ["primaries", "primaries"]];
  const moving = [...new Set(names.filter(([k]) => new Set(frames.map((f) => f[k])).size > 1).map(([, n]) => n))];
  // "unknown" beside a stated value is a missing label, not two encodings: worth a look, not a fault by itself.
  const hard = names.some(([k]) => new Set(frames.map((f) => f[k]).filter((x) => x !== "unknown")).size > 1);
  const changes: TimeRange[] = [];
  for (let i = 1; i < frames.length && changes.length < 12; i++) if (sig(frames[i]) !== sig(frames[i - 1])) changes.push({ from: r1(frames[i - 1].t), to: r1(frames[i].t) });
  return {
    ...c,
    status: hard ? "fail" : "warn",
    detail: K + "d.colourMixed",
    params: { kinds: kinds.length, what: moving.join(", "), first: first, other: kinds.find((k) => k !== first) ?? "" },
    times: changes,
    fix: { key: K + "f.colour" },
  };
}

// ───────────────────────────── sound checks (pure) ─────────────────────────────

export const TARGET_LUFS = -14;
export const TARGET_TP = -1;
/** Within this of the target is on target (our own films are mixed to -16). */
export const LUFS_TOL = 2;
export const TP_TOL = 0.3;
export const SILENCE_MIN_S = 2;

export function soundChecks(
  info: MediaInfo,
  m: { loud: Loudness; stats: { peakDb: number | null; flat: number | null }; silence: TimeRange[] } | null
): QualityCheck[] {
  const g = "sound" as const;
  if (!info.audio || !m) {
    return [{ id: "loudness", group: g, label: K + "c.loudness", status: "fail", detail: K + "d.noSound", fix: { key: K + "f.reexport" } }];
  }
  const out: QualityCheck[] = [];
  const D = info.duration || info.audio.duration;
  const { i, tp } = m.loud;

  if (i === null) {
    out.push({ id: "loudness", group: g, label: K + "c.loudness", status: "fail", detail: K + "d.loudSilent", fix: { key: K + "f.reexport" } });
  } else {
    const d = r1(i) - TARGET_LUFS;
    const p = { lufs: r1(i), target: TARGET_LUFS, by: r1(Math.abs(d)) };
    if (Math.abs(d) <= LUFS_TOL) out.push({ id: "loudness", group: g, label: K + "c.loudness", status: "pass", detail: K + "d.loudOk", params: p });
    else
      out.push({
        id: "loudness", group: g, label: K + "c.loudness",
        status: Math.abs(d) > 5 ? "fail" : "warn",
        detail: d < 0 ? K + "d.loudQuiet" : K + "d.loudLoud",
        params: p,
        fix: { key: d < 0 ? K + "f.quiet" : K + "f.loud" },
      });
  }

  if (tp !== null) {
    const p = { tp: r1(tp), target: TARGET_TP };
    out.push(
      tp <= TARGET_TP + TP_TOL
        ? { id: "peak", group: g, label: K + "c.peak", status: "pass", detail: K + "d.peakOk", params: p }
        : { id: "peak", group: g, label: K + "c.peak", status: "warn", detail: K + "d.peakHigh", params: p, fix: { key: K + "f.loud" } }
    );
  }

  // Clipping: the decoded sound goes over full scale (lossy audio is decoded
  // to floating point, so overs are measurable), or sits flat against it.
  const peak = m.stats.peakDb;
  if (peak !== null) {
    const over = peak > 0.05;
    const flat = peak >= -0.1 && (m.stats.flat ?? 0) > 0;
    out.push(
      over || flat
        ? { id: "clipping", group: g, label: K + "c.clipping", status: "fail", detail: over ? K + "d.clipOver" : K + "d.clipFlat", params: { db: r1(peak) }, fix: { key: K + "f.loud" } }
        : { id: "clipping", group: g, label: K + "c.clipping", status: "pass", detail: K + "d.clipOk", params: { db: r1(peak) } }
    );
  }

  const gaps = m.silence.filter((x) => x.to - x.from >= SILENCE_MIN_S);
  if (i !== null) {
    if (!gaps.length) out.push({ id: "silence", group: g, label: K + "c.silence", status: "pass", detail: K + "d.silenceOk", params: { s: SILENCE_MIN_S } });
    else
      out.push({
        id: "silence", group: g, label: K + "c.silence",
        status: longest(gaps) >= 10 || (D > 0 && total(gaps) > D * 0.2) ? "fail" : "warn",
        detail: K + "d.silence",
        params: { n: gaps.length, s: r1(longest(gaps)) },
        times: tidy(gaps),
        fix: { key: K + "f.silence", tool: "melodies" },
      });
  }

  if (info.video) {
    const d = info.audio.duration - info.video.duration;
    const p = { v: r1(info.video.duration), a: r1(info.audio.duration), by: r1(Math.abs(d)) };
    if (Math.abs(d) <= 0.35) out.push({ id: "length", group: g, label: K + "c.length", status: "pass", detail: K + "d.lengthOk", params: p });
    else
      out.push({
        id: "length", group: g, label: K + "c.length",
        status: Math.abs(d) > 2 ? "fail" : "warn",
        detail: d > 0 ? K + "d.lengthSoundLong" : K + "d.lengthSoundShort",
        params: p,
        fix: { key: K + "f.reexport" },
      });
  }
  return out;
}

// ───────────────────────────── captions (pure) ─────────────────────────────

/** A word as both sides are compared: lower case, letters and digits only. */
export const normWord = (w: string) =>
  w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "");

/** "brand-new" is two words on both sides, however the captions happen to split it. */
const WORD_BREAK = /[\s\p{Pd}]+/u;

/** The spoken words of script lines: [[directions]] and [performance cues] are never heard or captioned. */
export function scriptTokens(lines: string[]): string[] {
  return lines
    .map((s) => s.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^[\]]*\]/g, " "))
    .join(" ")
    .split(WORD_BREAK)
    .filter((t) => normWord(t));
}

export interface CaptionDiff {
  /** What the script says here ("" when the captions add words). */
  script: string;
  /** What the captions say here ("" when the captions drop words). */
  caption: string;
  /** Film time of the caption words around it, seconds; null when unknown. */
  at: number | null;
}
export interface CaptionCompare {
  scriptWords: number;
  captionWords: number;
  /** Script words the captions do not carry, caption words the script does not have. */
  missing: number;
  extra: number;
  diffs: CaptionDiff[];
  /** False when the two are too long to line up word by word (nothing is reported then). */
  compared: boolean;
}

/**
 * Do the captions carry the script's words? A plain longest-common-subsequence
 * line-up of the two word lists; every run where they part is one difference.
 */
export function compareCaptions(script: string[], captions: { w: string; s?: number }[], maxDiffs = 5): CaptionCompare {
  const S = script.filter((t) => normWord(t));
  // One caption entry can hold two words ("two by"): compare word by word.
  const C: { w: string; s: number | null }[] = [];
  for (const c of captions) for (const w of String(c.w ?? "").split(WORD_BREAK)) if (normWord(w)) C.push({ w, s: typeof c.s === "number" ? c.s : null });
  const n = S.length;
  const m = C.length;
  const base = { scriptWords: n, captionWords: m, missing: 0, extra: 0, diffs: [] as CaptionDiff[] };
  if ((n + 1) * (m + 1) > 36_000_000) return { ...base, compared: false };
  const a = S.map(normWord);
  const b = C.map((c) => normWord(c.w));
  const W = m + 1;
  const L = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * W + j] = a[i] === b[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
  }
  const diffs: CaptionDiff[] = [];
  let missing = 0;
  let extra = 0;
  let i = 0;
  let j = 0;
  let run: { s: string[]; c: string[]; at: number | null } | null = null;
  const close = () => {
    if (run) {
      // "lamplighters" against "lamp lighters": the same letters, split differently — not a difference.
      if (run.s.map(normWord).join("") === run.c.map(normWord).join("")) {
        missing -= run.s.length;
        extra -= run.c.length;
      } else diffs.push({ script: run.s.join(" "), caption: run.c.join(" "), at: run.at });
    }
    run = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      close();
      i++;
      j++;
      continue;
    }
    if (!run) run = { s: [], c: [], at: j < m ? C[j].s : m ? C[m - 1].s : null };
    if (j < m && (i >= n || L[i * W + j + 1] >= L[(i + 1) * W + j])) {
      run.c.push(C[j].w);
      extra++;
      j++;
    } else {
      run.s.push(S[i]);
      missing++;
      i++;
    }
  }
  close();
  return { ...base, missing, extra, diffs: diffs.slice(0, maxDiffs), compared: true };
}

export function captionCheck(cmp: CaptionCompare): QualityCheck {
  const c = { id: "captions", group: "captions" as const, label: K + "c.captions" };
  if (!cmp.compared || !cmp.scriptWords) return { ...c, status: "warn", detail: K + "d.captionsUnread" };
  if (!cmp.captionWords) return { ...c, status: "warn", detail: K + "d.captionsNone", params: { words: cmp.scriptWords } };
  const off = cmp.missing + cmp.extra;
  if (!off) return { ...c, status: "pass", detail: K + "d.captionsOk", params: { words: cmp.scriptWords } };
  const first = cmp.diffs
    .map((d) => (d.script && d.caption ? `“${d.script}” → “${d.caption}”` : d.script ? `“${d.script}” → —` : `— → “${d.caption}”`))
    .join("; ")
    .slice(0, 420);
  const times = cmp.diffs.filter((d) => d.at !== null).map((d) => ({ from: r1(d.at as number), to: r1((d.at as number) + 2) }));
  return {
    ...c,
    status: off > Math.max(8, cmp.scriptWords * 0.05) ? "fail" : "warn",
    detail: K + "d.captionsOff",
    params: { missing: cmp.missing, extra: cmp.extra, words: cmp.scriptWords, first },
    ...(times.length ? { times } : {}),
    fix: { key: K + "f.captions" },
  };
}

// ───────────────────────────── the report (pure) ─────────────────────────────

export function buildReport(
  checks: QualityCheck[],
  file: QualityReport["file"],
  sampling: QualityReport["sampling"],
  measured: Record<string, unknown>
): QualityReport {
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const c of checks) counts[c.status]++;
  const verdict = counts.fail ? "fix" : counts.warn ? "look" : "ready";
  const summary =
    verdict === "ready"
      ? `Ready to publish: all ${counts.pass} checks passed.`
      : verdict === "look"
        ? `Ready to publish, with ${counts.warn} thing${counts.warn === 1 ? "" : "s"} worth a look first.`
        : `Worth fixing first: ${counts.fail} problem${counts.fail === 1 ? "" : "s"}${counts.warn ? ` and ${counts.warn} smaller thing${counts.warn === 1 ? "" : "s"}` : ""}.`;
  return { v: 1, checks, summary, verdict, counts, file, sampling, measured, at: new Date().toISOString() };
}

// ───────────────────────────── running it ─────────────────────────────

/**
 * An error whose message was written for the customer. side-jobs.ts shows a
 * failed job's message only when the error carries this mark
 * (side-jobs-core.ts CustomerError does too); this file has no imports, so
 * it marks its own.
 */
export class CustomerError extends Error {
  readonly customerFacing = true;
}

export interface Ran {
  code: number;
  out: Buffer;
  err: string;
  /** True when the program wrote more than it was allowed to and was stopped: `out` is then empty. */
  overflow: boolean;
}

/**
 * The most a measuring program may write to its standard output. Everything
 * it writes is held in this process's memory, and what it writes follows the
 * FILE (frames, packets) — a file made to lie about itself once meant
 * gigabytes here and a dead server. A real film's largest output is the grey
 * strips for the bars check: 90 strips of 128 x 2160 is 25 MB.
 */
export const MAX_CHILD_OUT = 64 * 1024 * 1024;

/**
 * Run ffmpeg/ffprobe below everything else on the box (one core, shared with
 * the web server). Its output is kept up to `maxOut` bytes; past that the
 * program is killed and the run comes back failed (`overflow`), with nothing
 * of the output kept.
 */
export function run(cmd: string, args: string[], opts: { timeoutMs: number; keepErr?: number; maxOut?: number; raw?: boolean }): Promise<Ran> {
  return new Promise((resolve) => {
    let chunks: Buffer[] = [];
    let outLen = 0;
    let overflow = false;
    const maxOut = opts.maxOut ?? MAX_CHILD_OUT;
    const errs: Buffer[] = [];
    let errLen = 0;
    const cap = opts.keepErr ?? 4_000_000;
    let p;
    try {
      const [bin, argv] = process.platform === "win32" || opts.raw ? [cmd, args] : ["nice", ["-n", "15", cmd, ...args]];
      p = spawn(bin, argv, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: Buffer.alloc(0), err: String(e), overflow: false });
      return;
    }
    const killer = setTimeout(() => {
      try { p.kill("SIGKILL"); } catch { /* gone */ }
    }, opts.timeoutMs);
    p.stdout?.on("data", (d: Buffer) => {
      if (overflow) return;
      outLen += d.length;
      if (outLen > maxOut) {
        overflow = true;
        chunks = []; // let go of what was read; none of it will be used
        try { p.kill("SIGKILL"); } catch { /* gone */ }
        return;
      }
      chunks.push(d);
    });
    p.stderr?.on("data", (d: Buffer) => {
      if (errLen < cap) {
        errs.push(d);
        errLen += d.length;
      }
    });
    const done = (code: number, extra = "") => {
      clearTimeout(killer);
      resolve({ code: overflow ? -2 : code, out: overflow ? Buffer.alloc(0) : Buffer.concat(chunks), err: Buffer.concat(errs).toString("utf8") + extra, overflow });
    };
    p.on("error", (e) => done(-1, String(e)));
    p.on("close", (code) => done(code ?? -1));
  });
}

export interface AnalyzeDeps {
  /** letterbox.ts detectLetterbox: bars in a grey picture of `w` × `h` bytes. */
  detectBars: (gray: Uint8Array, w: number, h: number) => { top: number; bottom: number; letterboxed: boolean };
  /** A script film's plan, when its editing files are still on the server. */
  plan?: { beats?: { text?: string }[]; words?: { w: string; s?: number }[]; lead?: number } | null;
  /** clips.qa_note: what the render's own check said. */
  qaNote?: string | null;
  progress?: (p: { done: number; total: number; note: string }) => void;
  /**
   * Arguments that pin how the file is opened (st-media.ts clipInputArgs: as
   * MP4, from the local disk only). The job passes them for every library
   * video — it may be a file a helper uploaded.
   */
  input?: readonly string[];
}

/**
 * The most frames each output of the picture pass may take — set from the
 * sampling plan, so it holds whatever length the file claims for itself.
 *   detect — what black/freeze see: five a second of the claimed length (a
 *            tenth over, for a container that rounds its length down), or one
 *            per keyframe when the film is read at its keyframes
 *   soft, bars — the plan's own counts, plus two for the frame-rate filter's rounding
 */
export function pictureFrameCaps(plan: SamplingPlan, videoDuration: number, keyframeCount: number): { detect: number; soft: number; bars: number } {
  const D = Math.max(0.1, videoDuration);
  return {
    detect: plan.mode === "keyframes" ? Math.max(1, keyframeCount) + 25 : Math.ceil(D * plan.detectFps * 1.1) + 25,
    soft: plan.softFrames + 2,
    bars: plan.barFrames + 2,
  };
}

/** The bars detector reads thin grey pictures at the film's full height, as letterbox.ts samples them. */
const BAR_COLS = 128;

/**
 * Measure a finished video file and report. Throws (with a message for the
 * customer) only when the file cannot be read as a video at all.
 */
export async function analyzeFile(abs: string, deps: AnalyzeDeps): Promise<QualityReport> {
  const UNREADABLE = "This file could not be read as a video. Export it again as an MP4 and upload that.";
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new CustomerError(UNREADABLE);
  }
  const pin = deps.input ?? [];
  const step = (done: number, note: string) => deps.progress?.({ done, total: 4, note });
  step(0, "reading the file");

  const probe = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", ...pin, abs], { timeoutMs: 60_000 });
  const info = parseProbe(probe.out.toString("utf8"));
  if (probe.code !== 0 || (!info.video && !info.audio)) {
    throw new CustomerError(UNREADABLE);
  }
  const D = info.duration || info.video?.duration || info.audio?.duration || 0;
  const checks: QualityCheck[] = [];
  const measured: Record<string, unknown> = { info };
  let plan: SamplingPlan = samplingPlan(D, []);

  // ── picture ──
  checks.push(...formatChecks(info));
  if (info.video) {
    // One line a packet: a two-hour film is a few megabytes. A file with more
    // packets than the cap allows comes back empty-handed (overflow), and is
    // then read like any film with no usable keyframe list.
    const kf = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", ...pin, abs], { timeoutMs: 180_000, keepErr: 4000 });
    const { keyframes } = parseKeyframes(kf.out.toString("utf8"));
    // The picture's own length: a sound track that runs on past it must not move where "the end" is.
    const VD = Math.max(0.1, info.video.duration || D);
    plan = samplingPlan(VD, keyframes);

    const fmt = await run(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-read_intervals", plan.formatPoints.map((t) => `${t}%+#1`).join(","),
       "-show_entries", "frame=pts_time,width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries", "-of", "json", ...pin, abs],
      { timeoutMs: 240_000, keepErr: 4000 }
    );
    const frames = parseFrameFormats(fmt.out.toString("utf8"));
    checks.push(colourCheck(frames));
    measured.colour = [...new Set(frames.map((f) => `${f.width}x${f.height} ${f.pixFmt} ${f.range}/${f.space}`))];

    step(1, "watching the picture");
    const turned = info.video.rotation === 90 || info.video.rotation === 270;
    const BAR_ROWS = Math.max(16, turned ? info.video.width : info.video.height);
    const softFps = (plan.softFrames / VD).toFixed(5);
    const barFps = (plan.barFrames / VD).toFixed(5);
    const head = plan.mode === "all" ? `fps=${plan.detectFps},` : "";
    const graph =
      `[0:v]split=3[d][s][b];` +
      `[d]${head}scale=480:-2:flags=fast_bilinear,blackdetect=d=${plan.blackMin}:pic_th=0.98:pix_th=0.06,freezedetect=n=-60dB:d=${plan.freezeMin}[do];` +
      `[s]fps=${softFps},blurdetect=block_pct=80,metadata=print[so];` +
      `[b]fps=${barFps},scale=${BAR_COLS}:${BAR_ROWS}:flags=area,format=gray[bo]`;
    // How many frames each output may take is fixed HERE, from the plan — not
    // left to follow from the rates above. Those are "frames wanted, divided
    // by the length the file CLAIMS": a two-hour file that claims to last one
    // second asks for eight strips a second, and without a count ffmpeg would
    // deliver 57,600 of them (8 GB) into this process's memory.
    const frameCaps = pictureFrameCaps(plan, VD, keyframes.length);
    const pic = await run(
      "ffmpeg",
      ["-nostdin", "-hide_banner", "-nostats", "-threads", "2", ...(plan.mode === "keyframes" ? ["-skip_frame", "nokey"] : []),
       ...pin, "-i", abs, "-an", "-sn", "-filter_complex", graph,
       "-map", "[do]", "-fps_mode", "passthrough", "-frames:v", String(frameCaps.detect), "-f", "null", "-",
       "-map", "[so]", "-fps_mode", "passthrough", "-frames:v", String(frameCaps.soft), "-f", "null", "-",
       "-map", "[bo]", "-fps_mode", "passthrough", "-frames:v", String(frameCaps.bars), "-f", "rawvideo", "pipe:1"],
      { timeoutMs: 30 * 60_000 }
    );
    if (pic.code !== 0) {
      checks.push({ id: "black", group: "picture", label: K + "c.black", status: "warn", detail: K + "d.unread" });
      // ffmpeg's own words name files and folders on this server: they go to
      // the log, never into the report the customer reads.
      console.error(`[quality] the picture pass failed (${pic.overflow ? "more output than allowed" : `code ${pic.code}`}): ${pic.err.slice(-600)}`);
      measured.pictureUnread = pic.overflow ? "too much output" : "ffmpeg failed";
    } else {
      const black = parseBlackdetect(pic.err);
      const frozen = parseFreezedetect(pic.err, VD);
      const blur = parseBlur(pic.err);
      const size = BAR_COLS * BAR_ROWS;
      const nBars = Math.floor(pic.out.length / size);
      const bars: BarSample[] = [];
      for (let k = 0; k < nBars; k++) {
        const g = new Uint8Array(pic.out.buffer, pic.out.byteOffset + k * size, size);
        const b = deps.detectBars(g, BAR_COLS, BAR_ROWS);
        bars.push({ t: r2(k / Number(barFps)), top: b.top, bottom: b.bottom, height: BAR_ROWS, letterboxed: b.letterboxed });
      }
      // A black frame has no picture to have bars in.
      const lit = bars.filter((s) => !black.some((x) => s.t >= x.from - 0.2 && s.t <= x.to + 0.2));
      checks.push(barsCheck(lit, VD / Math.max(1, plan.barFrames), VD));
      checks.push(blackCheck(black, VD));
      checks.push(freezeCheck(frozen, black, VD, plan.freezeMin));
      checks.push(softCheck(blur, VD / Math.max(1, plan.softFrames), VD));
      measured.black = black;
      measured.frozen = frozen;
      measured.blur = { n: blur.length, median: r2(median(blur.map((b) => b.blur))), max: r2(Math.max(0, ...blur.map((b) => b.blur))) };
      measured.bars = { n: lit.length, letterboxed: lit.filter((s) => s.letterboxed).length };
    }
  }

  // ── sound: one pass ──
  step(2, "listening to the sound");
  if (info.audio) {
    const snd = await run(
      "ffmpeg",
      ["-nostdin", "-hide_banner", "-nostats", "-threads", "2", ...pin, "-i", abs, "-vn", "-sn", "-map", "0:a:0",
       "-af", `silencedetect=n=-50dB:d=${SILENCE_MIN_S},ebur128=peak=true:framelog=verbose,astats=measure_perchannel=none`,
       "-f", "null", "-"],
      { timeoutMs: 15 * 60_000 }
    );
    if (snd.code !== 0) {
      checks.push({ id: "loudness", group: "sound", label: K + "c.loudness", status: "warn", detail: K + "d.unread" });
      console.error(`[quality] the sound pass failed (code ${snd.code}): ${snd.err.slice(-600)}`);
      measured.soundUnread = true;
    } else {
      const m = { loud: parseEbur128(snd.err), stats: parseAstats(snd.err), silence: parseSilencedetect(snd.err, info.audio.duration || D) };
      checks.push(...soundChecks(info, m));
      measured.sound = m;
    }
  } else {
    checks.push(...soundChecks(info, null));
  }

  // ── captions against the script (script films whose plan is still here) ──
  step(3, "comparing captions with the script");
  const p = deps.plan;
  if (p && Array.isArray(p.beats) && Array.isArray(p.words)) {
    const lead = typeof p.lead === "number" ? p.lead : 0;
    const cmp = compareCaptions(
      scriptTokens(p.beats.map((b) => String(b.text ?? ""))),
      p.words.map((w) => ({ w: w.w, s: typeof w.s === "number" ? w.s + lead : undefined }))
    );
    checks.push(captionCheck(cmp));
    measured.captions = { scriptWords: cmp.scriptWords, captionWords: cmp.captionWords, missing: cmp.missing, extra: cmp.extra };
  }

  // ── what the render's own check said ──
  const note = (deps.qaNote ?? "").trim();
  if (note) {
    checks.push({ id: "render-note", group: "notes", label: K + "c.renderNote", status: "warn", detail: K + "d.renderNote", params: { note: note.slice(0, 400) }, fix: { key: K + "f.renderNote" } });
  }

  step(4, "done");
  return buildReport(
    checks,
    { size: st.size, mtimeMs: Math.floor(st.mtimeMs), duration: r2(D) },
    { mode: plan.mode, step: plan.step, softFrames: plan.softFrames, barFrames: plan.barFrames },
    measured
  );
}
