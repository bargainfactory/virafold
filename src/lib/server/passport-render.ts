/**
 * Passport & visa photo rendering with ffmpeg.
 *
 * Input (already validated by the route): source.jpg, mask.png (same size,
 * person = white), the crop rectangles and the spec. Output in the order dir:
 *
 *   digital.jpg  the office's pixel size, re-encoded to meet its KB limits
 *   sheet.jpg    4 x 6 in at 300 dpi, as many copies as fit, with cut lines
 *   preview.jpg  at most 480 px wide with a tiled "PREVIEW · virafold.ai" mark
 *
 * What we change: crop, resize, the background behind the person (only when
 * the customer chose it and the office allows edits), and a gentle exposure
 * fix for a clearly under- or over-exposed face (skipped when the customer
 * keeps their background on a document that forbids alteration). We never reshape, smooth or
 * retouch the face, and we never move skin tone toward a template.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { CropRect, PassportSpec } from "@/lib/photo/passport-specs";
import { digitalSize, sheetLayout } from "@/lib/photo/passport-specs";

/** The first bold sans font found on the box; without one the mark falls back to stripes. */
const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
];
let fontCache: string | null | undefined;
function watermarkFont(): string | null {
  if (fontCache === undefined) fontCache = FONT_CANDIDATES.find((f) => fs.existsSync(f)) ?? null;
  return fontCache;
}

/** A render failure the customer can act on; `message` is shown as is. */
export class PassportRenderError extends Error {}

/** Thrown when too many renders are already waiting; the route answers 503. */
export class PassportBusyError extends Error {}

// ffmpeg is CPU-heavy: at most 2 renders at once, at most 6 waiting.
const MAX_ACTIVE = 2;
const MAX_WAITING = 6;
let active = 0;
const waiters: (() => void)[] = [];

async function acquireSlot(): Promise<void> {
  if (active < MAX_ACTIVE) {
    active++;
    return;
  }
  if (waiters.length >= MAX_WAITING) throw new PassportBusyError("busy");
  // The releasing render hands its slot straight to us, so `active` is unchanged.
  await new Promise<void>((resolve) => waiters.push(resolve));
}

function releaseSlot(): void {
  const next = waiters.shift();
  if (next) next();
  else active = Math.max(0, active - 1);
}

function run(
  cmd: string,
  args: string[],
  opts: { timeout?: number; binary?: boolean } = {}
): Promise<{ ok: boolean; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: opts.timeout ?? 60_000, encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? "")), stderr: String(stderr ?? "") })
    );
  });
}

/** Header-only probe: width and height, or null. */
export async function probeDims(file: string): Promise<{ w: number; h: number } | null> {
  const r = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], {
    timeout: 15_000,
  });
  if (!r.ok) return null;
  const [w, h] = r.stdout.toString("utf8").trim().split(",").map(Number);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

/** Mean luma (0-255) of a region, by area-averaging it down to one pixel. */
async function meanLuma(file: string, r: CropRect): Promise<number | null> {
  const res = await run(
    "ffmpeg",
    ["-v", "error", "-i", file, "-vf", `crop=${r.w}:${r.h}:${r.x}:${r.y},scale=1:1:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"],
    { timeout: 20_000 }
  );
  if (!res.ok || res.stdout.length < 1) return null;
  return res.stdout[0];
}

/**
 * A gamma that nudges a clearly badly exposed face halfway back toward a
 * normal level. Faces between 70 and 210 are left alone: darker and lighter
 * skin are not exposure problems.
 */
function exposureGamma(luma: number): number {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const m = clamp(luma, 8, 250) / 255;
  if (luma < 70) {
    const target = (luma + (110 - luma) * 0.5) / 255;
    return clamp(Math.log(m) / Math.log(target), 1, 1.3);
  }
  if (luma > 210) {
    const target = (luma - (luma - 190) * 0.5) / 255;
    return clamp(Math.log(m) / Math.log(target), 0.8, 1);
  }
  return 1;
}

/** Writes "units = dpi, density = dpi" into the JFIF header so prints come out at the right size. */
function setJpegDpi(buf: Buffer, dpi: number): Buffer {
  if (buf.length > 18 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff && buf[3] === 0xe0 && buf.toString("ascii", 6, 11) === "JFIF\0") {
    const out = Buffer.from(buf);
    out[13] = 1;
    out.writeUInt16BE(dpi, 14);
    out.writeUInt16BE(dpi, 16);
    return out;
  }
  return buf;
}

/** Pads a JPEG with a comment segment (valid, invisible) to reach a minimum size. */
function padJpeg(buf: Buffer, minBytes: number): Buffer {
  if (buf.length >= minBytes) return buf;
  // Keep the JFIF APP0 segment first, as the format requires.
  let at = 2;
  if (buf[2] === 0xff && buf[3] === 0xe0 && buf.length > 6) at = 4 + buf.readUInt16BE(4);
  const parts: Buffer[] = [buf.subarray(0, at)];
  let need = minBytes - buf.length;
  while (need > 0) {
    const payload = Math.min(65_533, Math.max(1, need - 4));
    const seg = Buffer.alloc(4 + payload, 0x20);
    seg[0] = 0xff;
    seg[1] = 0xfe;
    seg.writeUInt16BE(payload + 2, 2);
    parts.push(seg);
    need -= seg.length;
  }
  parts.push(buf.subarray(at));
  return Buffer.concat(parts);
}

async function encodeJpeg(src: string, out: string, q: number): Promise<Buffer | null> {
  // 4:2:0 is what every upload portal expects; 4:4:4 only as a fallback.
  for (const pix of ["yuvj420p", "yuvj444p"]) {
    const r = await run("ffmpeg", ["-y", "-v", "error", "-i", src, "-frames:v", "1", "-qmin", "1", "-q:v", String(q), "-pix_fmt", pix, out]);
    if (r.ok && fs.existsSync(out)) return fs.readFileSync(out);
  }
  return null;
}

/** Best mjpeg quality (scale 1..31, lower is better) that fits under maxB; null when even 31 is too big. */
async function bestQualityUnder(src: string, out: string, maxB: number): Promise<{ buf: Buffer; q: number } | null | "error"> {
  const first = await encodeJpeg(src, out, 2);
  if (!first) return "error";
  if (first.length <= maxB) return { buf: first, q: 2 };
  const worst = await encodeJpeg(src, out, 31);
  if (!worst) return "error";
  if (worst.length > maxB) return null;
  let found = { buf: worst, q: 31 };
  let lo = 3;
  let hi = 30;
  while (lo <= hi) {
    const q = Math.floor((lo + hi) / 2);
    const b = await encodeJpeg(src, out, q);
    if (!b) return "error";
    if (b.length <= maxB) {
      found = { buf: b, q };
      hi = q - 1;
    } else lo = q + 1;
  }
  return found;
}

/**
 * The digital file within the office's KB limits. Quality is lowered first;
 * if even the lowest quality is too big, the image is scaled down in steps,
 * never below the office's minimum pixel size. Throws PassportRenderError
 * when it still can't fit, so the order fails before anyone pays.
 */
async function encodeWithinLimits(
  src: string,
  out: string,
  limits: {
    widthPx: number;
    heightPx: number;
    minWidthPx: number;
    minHeightPx: number;
    minKb?: number;
    maxKb?: number;
    dpi: number | null;
  }
): Promise<{ buf: Buffer; quality: number; widthPx: number; heightPx: number }> {
  const maxB = limits.maxKb ? limits.maxKb * 1024 : Infinity;
  const generic = "We couldn't make your photo from that picture. Try another one.";
  let w = limits.widthPx;
  let h = limits.heightPx;
  let input = src;
  const scaled = path.join(path.dirname(out), "digital-scaled.png");
  let result: { buf: Buffer; q: number } | null = null;
  try {
    for (let step = 1; step <= 10; step++) {
      const r = await bestQualityUnder(input, out, maxB);
      if (r === "error") throw new PassportRenderError(generic);
      if (r) {
        result = r;
        break;
      }
      // Too big even at the lowest quality: shrink by 10% of the full size per
      // step, but never below the office's minimum.
      const minW = Math.max(limits.minWidthPx, Math.ceil((limits.minHeightPx * limits.widthPx) / limits.heightPx));
      const nw = Math.max(minW, Math.round(limits.widthPx * (1 - 0.1 * step)));
      const nh = Math.round((nw * limits.heightPx) / limits.widthPx);
      if (nw >= w || nh < limits.minHeightPx) break;
      const s = await run("ffmpeg", ["-y", "-v", "error", "-i", src, "-vf", `scale=${nw}:${nh}:flags=lanczos,setsar=1`, "-frames:v", "1", scaled]);
      if (!s.ok || !fs.existsSync(scaled)) throw new PassportRenderError(generic);
      input = scaled;
      w = nw;
      h = nh;
    }
  } finally {
    fs.rmSync(scaled, { force: true });
  }
  if (!result) {
    throw new PassportRenderError(
      `We couldn't fit this photo under the office's ${limits.maxKb} KB file limit without making it smaller than the office allows. ` +
        "Try again against a plainer wall, in softer light. You haven't been charged."
    );
  }
  let best = result.buf;
  const dpi = limits.dpi ? Math.round((limits.dpi * w) / limits.widthPx) : null;
  if (dpi) best = setJpegDpi(best, dpi);
  if (limits.minKb && best.length < limits.minKb * 1024) {
    best = padJpeg(best, limits.minKb * 1024 + 512);
  }
  // mjpeg q 2 is about JPEG quality 95; report a familiar 0-100 figure.
  return { buf: best, quality: Math.max(10, Math.round(100 - (result.q - 1) * 3)), widthPx: w, heightPx: h };
}

function hex(c: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? `0x${c.slice(1).toUpperCase()}` : "0xFFFFFF";
}

/** The person-on-background composite (or the untouched photo), split to the two crops. */
async function renderMasters(
  dir: string,
  spec: PassportSpec,
  src: { w: number; h: number },
  crop: CropRect,
  printCrop: CropRect | null,
  background: "replace" | "keep",
  gamma: number
): Promise<boolean> {
  const out = digitalSize(spec);
  const layout = sheetLayout(spec);
  const eq = gamma !== 1 ? `eq=gamma=${gamma.toFixed(3)},` : "";
  const parts: string[] = [];
  let comp: string;
  if (background === "replace") {
    parts.push(`[0:v]${eq}format=rgba[p]`);
    parts.push(`[1:v]format=gray,scale=${src.w}:${src.h}[m]`);
    parts.push(`[p][m]alphamerge[fg]`);
    parts.push(`color=c=${hex(spec.backgroundHex)}:s=${src.w}x${src.h}:d=1,format=rgba[bg]`);
    parts.push(`[bg][fg]overlay=0:0:format=auto:shortest=1,format=rgb24[comp]`);
    comp = "[comp]";
  } else {
    parts.push(`[0:v]${eq}format=rgb24[comp]`);
    comp = "[comp]";
  }
  const c = (r: CropRect) => `crop=${r.w}:${r.h}:${r.x}:${r.y}`;
  const maps: string[] = [];
  if (layout && printCrop) {
    parts.push(`${comp}split=2[a][b]`);
    parts.push(`[a]${c(crop)},scale=${out.widthPx}:${out.heightPx}:flags=lanczos,setsar=1[d]`);
    parts.push(`[b]${c(printCrop)},scale=${layout.tileW}:${layout.tileH}:flags=lanczos,setsar=1[pr]`);
    maps.push("-map", "[d]", "-frames:v", "1", path.join(dir, "master.png"));
    maps.push("-map", "[pr]", "-frames:v", "1", path.join(dir, "print.png"));
  } else {
    parts.push(`${comp}${c(crop)},scale=${out.widthPx}:${out.heightPx}:flags=lanczos,setsar=1[d]`);
    maps.push("-map", "[d]", "-frames:v", "1", path.join(dir, "master.png"));
  }
  const inputs = ["-i", path.join(dir, "source.jpg")];
  if (background === "replace") inputs.push("-i", path.join(dir, "mask.png"));
  const r = await run("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", parts.join(";"), ...maps], { timeout: 90_000 });
  return r.ok && fs.existsSync(path.join(dir, "master.png")) && (!printCrop || !layout || fs.existsSync(path.join(dir, "print.png")));
}

async function renderSheet(dir: string, spec: PassportSpec): Promise<{ copies: number; widthPx: number; heightPx: number } | null> {
  const L = sheetLayout(spec);
  if (!L || L.cols < 1 || L.rows < 1) return null;
  const n = L.cols * L.rows;
  const gapX = Math.floor((L.sheetW - L.cols * L.tileW) / (L.cols + 1));
  const gapY = Math.floor((L.sheetH - L.rows * L.tileH) / (L.rows + 1));
  const pos: { x: number; y: number }[] = [];
  for (let r = 0; r < L.rows; r++)
    for (let col = 0; col < L.cols; col++) pos.push({ x: gapX + col * (L.tileW + gapX), y: gapY + r * (L.tileH + gapY) });

  const f: string[] = [];
  f.push(`color=c=white:s=${L.sheetW}x${L.sheetH}:d=1,format=rgb24[s0]`);
  f.push(`[0:v]split=${n}${pos.map((_, i) => `[t${i}]`).join("")}`);
  pos.forEach((p, i) => f.push(`[s${i}][t${i}]overlay=${p.x}:${p.y}:shortest=1[s${i + 1}]`));
  // Thin grey cut lines around every copy.
  const boxes = pos
    .map((p) => `drawbox=x=${p.x - 1}:y=${p.y - 1}:w=${L.tileW + 2}:h=${L.tileH + 2}:color=0xB0B0B0:t=1`)
    .join(",");
  f.push(`[s${n}]${boxes}[out]`);
  const tmp = path.join(dir, "sheet.png");
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", path.join(dir, "print.png"), "-filter_complex", f.join(";"), "-map", "[out]", "-frames:v", "1", tmp], {
    timeout: 90_000,
  });
  if (!r.ok || !fs.existsSync(tmp)) return null;
  const buf = await encodeJpeg(tmp, path.join(dir, "sheet.jpg"), 2);
  fs.rmSync(tmp, { force: true });
  if (!buf) return null;
  fs.writeFileSync(path.join(dir, "sheet.jpg"), setJpegDpi(buf, 300));
  return { copies: n, widthPx: L.sheetW, heightPx: L.sheetH };
}

async function renderPreview(dir: string, spec: PassportSpec): Promise<boolean> {
  const out = digitalSize(spec);
  const pw = Math.min(480, out.widthPx);
  const ph = Math.max(2, Math.round((out.heightPx * pw) / out.widthPx / 2) * 2);
  const S = Math.ceil(Math.hypot(pw, ph)) + 40;
  const fs0 = Math.max(13, Math.round(pw / 17));
  const step = Math.round(fs0 * 2.6);

  // A white-on-black mask of the mark, rotated, then used to blend a grey
  // layer over the photo at partial strength (readable on white and on skin).
  const marks: string[] = [];
  const font = watermarkFont();
  for (let y = 0, i = 0; y < S; y += step, i++) {
    if (font) {
      const text = "PREVIEW · virafold.ai     PREVIEW · virafold.ai     PREVIEW · virafold.ai     PREVIEW · virafold.ai";
      marks.push(`drawtext=fontfile=${font}:text='${text}':fontsize=${fs0}:fontcolor=white:x=${-(i % 2) * fs0 * 5}:y=${y}`);
    } else {
      marks.push(`drawbox=x=0:y=${y}:w=${S}:h=${Math.max(3, Math.round(fs0 / 3))}:color=white:t=fill`);
    }
  }
  const f = [
    `[0:v]scale=${pw}:${ph}:flags=lanczos,setsar=1,format=gbrp[base]`,
    `color=c=0x6E6E6E:s=${pw}x${ph}:d=1,format=gbrp[ink]`,
    `color=c=black:s=${S}x${S}:d=1,format=rgb24,${marks.join(",")},rotate=a=-PI/6:c=black,crop=${pw}:${ph},lutrgb=r=val*0.5:g=val*0.5:b=val*0.5,format=gbrp[m]`,
    `[base][ink][m]maskedmerge,format=rgb24[out]`,
  ];
  const tmp = path.join(dir, "preview.png");
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", path.join(dir, "master.png"), "-filter_complex", f.join(";"), "-map", "[out]", "-frames:v", "1", tmp], {
    timeout: 60_000,
  });
  if (!r.ok || !fs.existsSync(tmp)) return false;
  const buf = await encodeJpeg(tmp, path.join(dir, "preview.jpg"), 5);
  fs.rmSync(tmp, { force: true });
  return Boolean(buf);
}

export interface RenderResult {
  digital: { widthPx: number; heightPx: number; bytes: number; quality: number };
  sheet: { copies: number; widthPx: number; heightPx: number } | null;
  exposure: { faceLuma: number; gamma: number } | null;
}

interface RenderOpts {
  dir: string;
  spec: PassportSpec;
  src: { w: number; h: number };
  crop: CropRect;
  printCrop: CropRect | null;
  face: CropRect | null;
  background: "replace" | "keep";
}

/**
 * Renders every file for an order. Returns null if a step fails for no reason
 * the customer can fix; throws PassportRenderError with a message they can act
 * on, or PassportBusyError when too many renders are already queued.
 *
 * `background: "keep"` skips the mask merge entirely. For documents whose
 * rules forbid alteration (`preferKeepBackground`), "keep" also skips the
 * brightness fix, so the photo is only cropped and sized.
 */
export async function renderPassportOrder(opts: RenderOpts): Promise<RenderResult | null> {
  await acquireSlot();
  try {
    return await renderUnlocked(opts);
  } finally {
    releaseSlot();
  }
}

async function renderUnlocked(opts: RenderOpts): Promise<RenderResult | null> {
  const { dir, spec, src, crop, printCrop, face } = opts;
  const background = spec.editPolicy === "no-edits" ? "keep" : opts.background;
  const cropOnly = background === "keep" && Boolean(spec.preferKeepBackground);

  let exposure: RenderResult["exposure"] = null;
  let gamma = 1;
  if (face && spec.editPolicy !== "no-edits" && !cropOnly) {
    const l = await meanLuma(path.join(dir, "source.jpg"), face);
    if (l !== null) {
      gamma = exposureGamma(l);
      exposure = { faceLuma: l, gamma: Math.round(gamma * 1000) / 1000 };
    }
  }

  if (!(await renderMasters(dir, spec, src, crop, printCrop, background, gamma))) return null;

  const size = digitalSize(spec);
  const enc = await encodeWithinLimits(path.join(dir, "master.png"), path.join(dir, "digital.jpg"), {
    widthPx: size.widthPx,
    heightPx: size.heightPx,
    minWidthPx: Math.min(size.widthPx, spec.digital?.minWidthPx ?? size.widthPx),
    minHeightPx: Math.min(size.heightPx, spec.digital?.minHeightPx ?? size.heightPx),
    minKb: spec.digital?.minKb,
    maxKb: spec.digital?.maxKb,
    dpi: size.dpi,
  });
  fs.writeFileSync(path.join(dir, "digital.jpg"), enc.buf);
  const bytes = fs.statSync(path.join(dir, "digital.jpg")).size;

  const sheet = spec.print && printCrop ? await renderSheet(dir, spec) : null;
  if (spec.print && printCrop && !sheet) return null;

  if (!(await renderPreview(dir, spec))) return null;

  // Keep only what we serve: the masters go now (the route always removes the upload and mask).
  for (const f of ["master.png", "print.png"]) fs.rmSync(path.join(dir, f), { force: true });

  return { digital: { widthPx: enc.widthPx, heightPx: enc.heightPx, bytes, quality: enc.quality }, sheet, exposure };
}
