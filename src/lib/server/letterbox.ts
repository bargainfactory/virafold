/**
 * Painted letterbox bars (build 44).
 *
 * The painter sometimes answers "cinematic" with black bars painted INTO the
 * picture, top and bottom: 17 stills of S1E05's re-render (9 of the render
 * before it) came back with 87–89 px bands on 1280×720 — the thumbnail's hero
 * among them — and KEEP keys then filed them into the gallery, so later films
 * would have inherited the bars. This file finds a letterbox and takes it out:
 *
 *  1. detect: near-black, near-uniform rows running in from the top or the
 *     bottom edge, at least 3% of the height, ending on a sharp edge (a dark
 *     night picture darkens gradually, or has stars and texture in its dark);
 *  2. extend: one image edit asks for more of the same scene in the bands,
 *     changing nothing else — kept only when the bars are gone AND the picture
 *     between them is still the picture it was;
 *  3. else crop: the picture between the bars, centre-cropped back to the
 *     frame's shape and scaled up — unless the crop would cut a head (the
 *     caller's judge), when a bar-free extension is kept after all, or the
 *     still is flagged for a human.
 *
 * Callers never file a letterboxed still into the gallery (picture-cues.ts),
 * and the hero of the thumbnail and the cold open is never one (opening.ts).
 *
 * Plain TypeScript with node: imports only and erasable syntax, like
 * opening.ts: the server tools and the unit tests import this very file.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Bars found in a picture, in pixel rows of the picture as stored. */
export interface Bars {
  top: number;
  bottom: number;
  width: number;
  height: number;
  letterboxed: boolean;
}

export interface DetectOpts {
  /** A bar row's mean luma (0–255) is at most this. */
  maxMean?: number;
  /** …its spread across the row at most this (a painted bar is flat). */
  maxStd?: number;
  /** …and no sample brighter than this (stars, embers, a lamp flame). */
  maxPeak?: number;
  /** Shortest band that counts, in rows (default 3% of the height). */
  minBar?: number;
  /** A band on one side only (or a mismatched pair) counts only this dark (default 3). */
  soloMaxMean?: number;
}

/** The picture detectors sample: `cols` columns wide, full height. */
export const SAMPLE_COLS = 128;

/**
 * Pure: bars in a grayscale picture (`w` × `h` bytes, row-major). A band is
 * the run of bar rows from an edge; it counts only when it is between 3% and
 * 30% of the height and the picture comes back within four rows of its inner
 * edge (mean up by 12 or real texture). Night scenes fade into their dark;
 * painted bars stop.
 */
export function detectLetterbox(gray: Uint8Array, w: number, h: number, o: DetectOpts = {}): Bars {
  const maxMean = o.maxMean ?? 18;
  const maxStd = o.maxStd ?? 5;
  const maxPeak = o.maxPeak ?? 40;
  const minBar = o.minBar ?? Math.max(8, Math.round(h * 0.03));
  const maxBar = Math.round(h * 0.3);
  const stat = (y: number) => {
    let s = 0;
    let s2 = 0;
    let peak = 0;
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x];
      s += v;
      s2 += v * v;
      if (v > peak) peak = v;
    }
    const mean = s / w;
    return { mean, std: Math.sqrt(Math.max(0, s2 / w - mean * mean)), peak };
  };
  const band = (rowAt: (k: number) => number): { n: number; mean: number } => {
    let n = 0;
    let sum = 0;
    while (n < maxBar) {
      const st = stat(rowAt(n));
      if (st.mean > maxMean || st.std > maxStd || st.peak > maxPeak) break;
      sum += st.mean;
      n++;
    }
    if (n < minBar || n >= maxBar) return { n: 0, mean: 0 };
    const barMean = sum / n;
    for (let k = n; k < Math.min(h, n + 4); k++) {
      const st = stat(rowAt(k));
      if (st.mean - barMean >= 12 || st.std >= 12) return { n, mean: barMean };
    }
    return { n: 0, mean: 0 };
  };
  const t = band((k) => k);
  const b = band((k) => h - 1 - k);
  // A pair of bands of (nearly) the same height is a letterbox. A band on one
  // side only must be painted black — every real one measured 0.0–0.2; a
  // night sky over a head (sv-0f1c5074 beat 0) sat at 8.6 and is a picture.
  const matched = t.n > 0 && b.n > 0 && Math.abs(t.n - b.n) <= 0.15 * Math.max(t.n, b.n);
  const solo = o.soloMaxMean ?? 3;
  const top = matched || t.mean <= solo ? t.n : 0;
  const bottom = matched || b.mean <= solo ? b.n : 0;
  return { top, bottom, width: w, height: h, letterboxed: top > 0 || bottom > 0 };
}

/** Width and height of a picture or a video's picture. */
export function mediaSize(abs: string): { w: number; h: number; dur: number } | null {
  try {
    const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "csv=p=0", abs], {
      encoding: "utf8",
      timeout: 20_000,
      windowsHide: true,
    });
    const [w, h, dur] = out.trim().split(/[,\s]+/).map(Number);
    return w > 0 && h > 0 ? { w, h, dur: Number.isFinite(dur) ? dur : 0 } : null;
  } catch {
    return null;
  }
}

/** A clip is judged by its MIDDLE frame unless told otherwise: its first second may still be painting itself in (a bloom shot). */
const isVideo = (abs: string) => /\.(mp4|mov|webm|mkv|m4v)$/i.test(abs);
const frameAt = (abs: string, at: number | undefined, dur: number) => (at !== undefined ? at : isVideo(abs) && dur > 0.5 ? dur / 2 : undefined);

function grayArgs(abs: string, at?: number): string[] {
  return [
    "-nostdin", "-v", "error",
    ...(at !== undefined ? ["-ss", at.toFixed(3)] : []),
    "-i", abs, "-frames:v", "1",
    "-vf", `scale=${SAMPLE_COLS}:ih:flags=area,format=gray`, "-f", "rawvideo", "-",
  ];
}

/** Bars of a sampled picture, in rows of the full-height picture. */
function barsOf(gray: Buffer, size: { w: number; h: number }): Bars | null {
  const h = Math.floor(gray.length / SAMPLE_COLS);
  if (h < 16) return null;
  const b = detectLetterbox(new Uint8Array(gray.buffer, gray.byteOffset, SAMPLE_COLS * h), SAMPLE_COLS, h);
  return { ...b, width: size.w, height: size.h };
}

// One answer per file version: the still pipeline asks first (async), the
// thumbnail and cold-open passes then read the answer for free.
const cache = new Map<string, Bars | null>();
const keyOf = (abs: string, at?: number) => {
  try {
    const st = fs.statSync(abs);
    return `${path.resolve(abs)}|${st.size}|${st.mtimeMs}|${at ?? ""}`;
  } catch {
    return null;
  }
};

/** Bars of a picture (or of a video's frame at `at` s). Null when it cannot be read. Synchronous. */
export function letterboxOf(abs: string, at?: number): Bars | null {
  const key = keyOf(abs, at);
  if (!key) return null;
  if (cache.has(key)) return cache.get(key)!;
  let bars: Bars | null = null;
  try {
    const size = mediaSize(abs);
    if (size) {
      const gray = execFileSync("ffmpeg", grayArgs(abs, frameAt(abs, at, size.dur)), { maxBuffer: 1 << 26, timeout: 30_000, windowsHide: true });
      bars = barsOf(gray, size);
    }
  } catch {
    bars = null;
  }
  cache.set(key, bars);
  return bars;
}

/** True only for a picture that IS letterboxed (an unreadable one is not). */
export function isLetterboxed(abs: string, at?: number): boolean {
  return letterboxOf(abs, at)?.letterboxed === true;
}

function runFf(args: string[], cwd?: string): Promise<{ code: number; out: Buffer; err: string }> {
  return runCmd("ffmpeg", args, cwd);
}

function runCmd(cmd: string, args: string[], cwd?: string): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let err = "";
    let p;
    try {
      p = spawn(cmd, args, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: Buffer.alloc(0), err: String(e) });
      return;
    }
    const killer = setTimeout(() => {
      try { p.kill("SIGKILL"); } catch { /* gone */ }
    }, 60_000);
    p.stdout?.on("data", (d: Buffer) => chunks.push(d));
    p.stderr?.on("data", (d) => {
      err += String(d);
      if (err.length > 4000) err = err.slice(-4000);
    });
    p.on("error", (e) => { clearTimeout(killer); resolve({ code: -1, out: Buffer.alloc(0), err: String(e) }); });
    p.on("close", (code) => { clearTimeout(killer); resolve({ code: code ?? -1, out: Buffer.concat(chunks), err }); });
  });
}

/** The async letterboxOf for the render pipeline (fills the same cache). */
export async function letterboxOfAsync(abs: string, at?: number): Promise<Bars | null> {
  const key = keyOf(abs, at);
  if (!key) return null;
  if (cache.has(key)) return cache.get(key)!;
  // Probe and decode both off the event loop (the web process serves while this runs).
  const p = await runCmd("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "csv=p=0", abs]);
  const [w, h, dur] = p.out.toString("utf8").trim().split(/[,\s]+/).map(Number);
  if (p.code !== 0 || !(w > 0 && h > 0)) return null;
  const size = { w, h, dur: Number.isFinite(dur) ? dur : 0 };
  const r = await runFf(grayArgs(abs, frameAt(abs, at, size.dur)));
  const bars = r.code === 0 ? barsOf(r.out, size) : null;
  cache.set(key, bars);
  return bars;
}

/** Warm the cache for these files off the event loop, a few at a time: the synchronous checks after it are then free. */
export async function warmLetterboxCache(files: readonly string[], width = 4): Promise<void> {
  const list = [...new Set(files)].filter((f) => fs.existsSync(f));
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, list.length) }, async () => {
      for (;;) {
        const k = next++;
        if (k >= list.length) return;
        await letterboxOfAsync(list[k]).catch(() => null);
      }
    })
  );
}

/** Mean absolute luma difference (0–255) of two equal-size pictures over rows [y0, y1). */
async function contentDiff(a: string, b: string, y0: number, y1: number, H: number): Promise<number | null> {
  const ga = await runFf(grayArgs(a));
  const gb = await runFf(grayArgs(b));
  if (ga.code !== 0 || gb.code !== 0 || ga.out.length !== gb.out.length) return null;
  const rows = Math.floor(ga.out.length / SAMPLE_COLS);
  const r0 = Math.max(0, Math.floor((y0 / H) * rows));
  const r1 = Math.min(rows, Math.ceil((y1 / H) * rows));
  if (r1 - r0 < 4) return null;
  let s = 0;
  for (let i = r0 * SAMPLE_COLS; i < r1 * SAMPLE_COLS; i++) s += Math.abs(ga.out[i] - gb.out[i]);
  return s / ((r1 - r0) * SAMPLE_COLS);
}

/** The one instruction the extension edit gets (for the bands this picture has). */
export function extendPrompt(bars: { top: number; bottom: number }): string {
  const where = bars.top && bars.bottom ? "above and below" : bars.top ? "at the top" : "at the bottom";
  const bands = bars.top && bars.bottom ? "the black bands" : "the black band";
  return (
    `Extend the picture into ${bands} ${where} with more of the same scene, changing nothing else: ` +
    `fill only ${bands}, continuing the scene seamlessly; everything between them stays exactly where it is, at the same size, ` +
    "with the same details — nothing zoomed, moved, redrawn or added. " +
    "The finished picture fills the whole frame edge to edge: no black bands, borders or bars anywhere."
  );
}
/** The S1E05 wording (two bands). */
export const EXTEND_PROMPT = extendPrompt({ top: 1, bottom: 1 });

/**
 * How far the picture between the bars may move in an extension (mean luma
 * difference, 0–255). A true extension leaves it nearly untouched; the edit
 * model also answers by re-drawing the whole scene a size smaller (S1E05 test:
 * 21.7–39.6, one with a stray plank added under the ramp) — that is not
 * "changing nothing else", and the crop is used instead.
 */
export const EXTEND_MAX_DIFF = 12;

export interface CropBox { x: number; y: number; w: number; h: number; W: number; H: number }

/** The centre crop that removes the bars: the picture between them (2 px off each soft edge), at the frame's shape. */
export function cropBoxFor(bars: Bars): CropBox {
  const W = bars.width;
  const H = bars.height;
  const y = bars.top ? bars.top + 2 : 0;
  const h = Math.max(2, H - y - (bars.bottom ? bars.bottom + 2 : 0));
  const w = Math.min(W, Math.round((h * W) / H / 2) * 2);
  return { x: Math.round((W - w) / 2), y, w, h: h - (h % 2), W, H };
}

export interface LetterboxDeps {
  /** One image edit (model router task image.edit); null on any failure. */
  edit?: (png: Buffer, prompt: string) => Promise<Buffer | null>;
  /** Would this crop cut a head? Given the picture with the strips to be cut
   *  tinted red. true / false, or null for no verdict. */
  headsCut?: (marked: Buffer, box: CropBox) => Promise<boolean | null>;
  log?: (msg: string) => void;
}

export type LetterboxStatus = "clean" | "extended" | "cropped" | "flagged" | "unreadable";

export interface LetterboxResult {
  status: LetterboxStatus;
  bars: Bars | null;
  note: string;
  /** Mean luma difference of the extension over the original picture. */
  diff?: number | null;
  /** Where the letterboxed original was kept. */
  original?: string;
}

/**
 * Take the bars out of one still, in place (the letterboxed original is kept
 * beside it as `<name>.letterboxed.png`). Never throws.
 */
export async function fixLetterbox(abs: string, deps: LetterboxDeps = {}): Promise<LetterboxResult> {
  const log = deps.log ?? (() => {});
  const bars = await letterboxOfAsync(abs).catch(() => null);
  if (!bars) return { status: "unreadable", bars: null, note: "could not read the picture" };
  if (!bars.letterboxed) return { status: "clean", bars, note: "no bars" };
  const { width: W, height: H } = bars;
  const dir = path.dirname(abs);
  const stem = path.basename(abs).replace(/\.[a-z0-9]+$/i, "");
  const original = path.join(dir, `${stem}.letterboxed.png`);
  const tmp = (tag: string) => path.join(dir, `${stem}.lb-${tag}.png`);
  const what = `bars ${bars.top}px top / ${bars.bottom}px bottom on ${W}x${H}`;
  try {
    if (!fs.existsSync(original)) fs.copyFileSync(abs, original);
  } catch { /* the fix still runs */ }
  // An extension that was not used is kept beside the still for the editor (`<name>.extension.png`).
  const cleanup = () => {
    try {
      if (fs.existsSync(tmp("ext"))) fs.renameSync(tmp("ext"), path.join(dir, `${stem}.extension.png`));
    } catch { /* best-effort */ }
    for (const t of ["ext", "crop", "mark"]) fs.rmSync(tmp(t), { force: true });
  };

  // 1. Extend the scene into the bands.
  let extOk = false;
  let extBarFree = false;
  let diff: number | null = null;
  if (deps.edit) {
    const out = await deps.edit(fs.readFileSync(original), extendPrompt(bars)).catch(() => null);
    if (out) {
      fs.writeFileSync(tmp("ext") + ".src", out);
      const norm = await runFf(["-y", "-v", "error", "-i", tmp("ext") + ".src",
        "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1`, "-frames:v", "1", tmp("ext")]);
      fs.rmSync(tmp("ext") + ".src", { force: true });
      if (norm.code === 0 && fs.existsSync(tmp("ext"))) {
        const eb = await letterboxOfAsync(tmp("ext"));
        extBarFree = !!eb && !eb.letterboxed;
        diff = await contentDiff(original, tmp("ext"), bars.top + 4, H - bars.bottom - 4, H);
        extOk = extBarFree && diff !== null && diff <= EXTEND_MAX_DIFF;
        log(`extension: ${extBarFree ? "bars gone" : eb ? `bars left (${eb.top}/${eb.bottom}px)` : "unreadable"}, picture moved ${diff === null ? "?" : diff.toFixed(1)}/255`);
      }
    } else log("extension: the edit failed");
  }
  if (extOk) {
    fs.renameSync(tmp("ext"), abs);
    cleanup();
    return { status: "extended", bars, note: `${what}: extended into the bands (picture moved ${diff!.toFixed(1)}/255)`, diff, original };
  }

  // 2. Centre crop + scale — unless it cuts a head.
  const box = cropBoxFor(bars);
  const crop = await runFf(["-y", "-v", "error", "-i", original,
    "-vf", `crop=${box.w}:${box.h}:${box.x}:${box.y},scale=${W}:${H}:flags=lanczos,setsar=1`, "-frames:v", "1", tmp("crop")]);
  const cropBarFree = crop.code === 0 && fs.existsSync(tmp("crop")) && (await letterboxOfAsync(tmp("crop")))?.letterboxed === false;
  let cut: boolean | null = null;
  if (cropBarFree && deps.headsCut) {
    const mark = await runFf(["-y", "-v", "error", "-i", original,
      // Everything the crop removes is tinted: the side strips AND the top and bottom (bars plus their soft edge).
      // (drawbox reads a width or height of 0 as "the whole picture": every strip drawn is at least 1 px)
      "-vf", [
        "null",
        ...(box.x > 0 ? [`drawbox=x=0:y=0:w=${box.x}:h=${H}:color=red@0.55:t=fill`] : []),
        ...(W - box.x - box.w > 0 ? [`drawbox=x=${box.x + box.w}:y=0:w=${W - box.x - box.w}:h=${H}:color=red@0.55:t=fill`] : []),
        ...(box.y > 0 ? [`drawbox=x=0:y=0:w=${W}:h=${box.y}:color=red@0.55:t=fill`] : []),
        ...(box.y + box.h < H ? [`drawbox=x=0:y=${box.y + box.h}:w=${W}:h=${H - box.y - box.h}:color=red@0.55:t=fill`] : []),
      ].join(","),
      "-frames:v", "1", tmp("mark")]);
    cut = mark.code === 0 ? await deps.headsCut(fs.readFileSync(tmp("mark")), box).catch(() => null) : null;
    log(`crop ${box.w}x${box.h}+${box.x}+${box.y}: ${cut === null ? "no verdict on heads" : cut ? "would cut a head" : "cuts no head"}`);
  }
  if (cropBarFree && cut !== true) {
    fs.copyFileSync(tmp("crop"), abs);
    cleanup();
    const why = extBarFree ? `the extension changed the picture (${diff?.toFixed(1)}/255)` : deps.edit ? "the extension did not remove the bars" : "no edit available";
    return { status: "cropped", bars, note: `${what}: centre-cropped to ${box.w}x${box.h} and scaled (${why}${cut === null ? "; heads not checked" : ""})`, diff, original };
  }
  if (extBarFree) {
    // The crop would cut a head: the bar-free extension, though it moved the picture more than wished.
    fs.renameSync(tmp("ext"), abs);
    cleanup();
    return { status: "extended", bars, note: `${what}: extended (picture moved ${diff?.toFixed(1)}/255; a crop would cut a head)`, diff, original };
  }
  cleanup();
  return { status: "flagged", bars, note: `${what}: NOT FIXED (${cropBarFree ? "a crop would cut a head" : "the crop failed"}${deps.edit ? ", the extension failed" : ""}) — REVIEW BY HAND`, diff, original };
}
