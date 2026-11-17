/**
 * Browser-only face analysis for the passport photo tool.
 *
 * Everything here runs on the customer's device with the self-hosted
 * MediaPipe models: face landmarks (with blendshapes) for geometry and the
 * expression checks, and the selfie segmenter for the person mask that lets
 * the server place a plain background behind them. Import this module only
 * with dynamic import() from a client component.
 */

import type { FaceLandmarker, FaceLandmarkerResult, ImageSegmenter, NormalizedLandmark } from "@mediapipe/tasks-vision";
import { computeCrop, cropIssueText, frameFor, type CropResult, type FaceGeometry, type PassportSpec } from "./passport-specs";

const WASM = "/models/mediapipe/wasm";
const FACE_MODEL = "/models/mediapipe/face_landmarker.task";
const SEG_MODEL = "/models/mediapipe/selfie_segmenter.tflite";

export const MAX_SIDE = 2400;

type Vision = typeof import("@mediapipe/tasks-vision");
let visionP: Promise<{ vision: Vision; fileset: Awaited<ReturnType<Vision["FilesetResolver"]["forVisionTasks"]>> }> | null = null;

function loadVision() {
  if (!visionP) {
    visionP = (async () => {
      const vision = await import("@mediapipe/tasks-vision");
      const fileset = await vision.FilesetResolver.forVisionTasks(WASM);
      return { vision, fileset };
    })();
    visionP.catch(() => {
      visionP = null;
    });
  }
  return visionP;
}

async function makeLandmarker(mode: "IMAGE" | "VIDEO"): Promise<FaceLandmarker> {
  const { vision, fileset } = await loadVision();
  const opts = (delegate: "GPU" | "CPU") => ({
    baseOptions: { modelAssetPath: FACE_MODEL, delegate },
    runningMode: mode,
    numFaces: 3,
    outputFaceBlendshapes: true,
  });
  try {
    return await vision.FaceLandmarker.createFromOptions(fileset, opts("GPU"));
  } catch {
    return await vision.FaceLandmarker.createFromOptions(fileset, opts("CPU"));
  }
}

let imageLm: Promise<FaceLandmarker> | null = null;
let videoLm: Promise<FaceLandmarker> | null = null;
let segmenter: Promise<ImageSegmenter> | null = null;

function getImageLandmarker() {
  if (!imageLm) {
    imageLm = makeLandmarker("IMAGE");
    imageLm.catch(() => (imageLm = null));
  }
  return imageLm;
}

export function getLiveLandmarker() {
  if (!videoLm) {
    videoLm = makeLandmarker("VIDEO");
    videoLm.catch(() => (videoLm = null));
  }
  return videoLm;
}

function getSegmenter() {
  if (!segmenter) {
    segmenter = (async () => {
      const { vision, fileset } = await loadVision();
      const opts = (delegate: "GPU" | "CPU") => ({
        baseOptions: { modelAssetPath: SEG_MODEL, delegate },
        runningMode: "IMAGE" as const,
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });
      try {
        return await vision.ImageSegmenter.createFromOptions(fileset, opts("GPU"));
      } catch {
        return await vision.ImageSegmenter.createFromOptions(fileset, opts("CPU"));
      }
    })();
    segmenter.catch(() => (segmenter = null));
  }
  return segmenter;
}

/** Warm the models up while the customer is still choosing a document. */
export function preloadModels(): void {
  void getImageLandmarker().catch(() => {});
  void getSegmenter().catch(() => {});
}

// ---- Image loading ----------------------------------------------------------

/** Decodes a file (EXIF orientation applied) into a canvas no larger than MAX_SIDE. */
export async function loadImageFile(file: File | Blob): Promise<HTMLCanvasElement> {
  let bmp: ImageBitmap | HTMLImageElement;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Older Safari: fall back to an <img> decode.
    const url = URL.createObjectURL(file);
    try {
      bmp = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("decode"));
        img.src = url;
      });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  const w0 = "naturalWidth" in bmp ? bmp.naturalWidth : bmp.width;
  const h0 = "naturalHeight" in bmp ? bmp.naturalHeight : bmp.height;
  return drawScaled(bmp, w0, h0);
}

export function drawScaled(src: CanvasImageSource, w0: number, h0: number): HTMLCanvasElement {
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * s));
  const h = Math.max(1, Math.round(h0 * s));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

export function canvasToBlob(c: HTMLCanvasElement, type: "image/jpeg" | "image/png", q?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), type, q)
  );
}

// ---- Analysis ---------------------------------------------------------------

export interface Analysis {
  width: number;
  height: number;
  faceCount: number;
  geometry: FaceGeometry | null;
  /** Landmark bounding box of the face, source px. */
  faceBox: { x: number; y: number; w: number; h: number } | null;
  rollDeg: number;
  /** -1 (turned to one side) .. 0 (straight) .. 1 (turned to the other). */
  yaw: number;
  blink: number;
  jawOpen: number;
  smile: number;
  light: { left: number; right: number; mean: number };
  sharpness: number;
  background: { mean: number; spread: number };
  /** Feathered person mask at source resolution (white = person). */
  mask: HTMLCanvasElement | null;
}

const P = (lm: NormalizedLandmark[], i: number, w: number, h: number) => ({ x: lm[i].x * w, y: lm[i].y * h });

function blend(res: FaceLandmarkerResult, name: string): number {
  const cats = res.faceBlendshapes?.[0]?.categories ?? [];
  return cats.find((c) => c.categoryName === name)?.score ?? 0;
}

function lumaOf(d: Uint8ClampedArray, i: number) {
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
}

function regionLuma(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): number {
  const xi = Math.max(0, Math.floor(x));
  const yi = Math.max(0, Math.floor(y));
  const wi = Math.max(1, Math.floor(Math.min(w, ctx.canvas.width - xi)));
  const hi = Math.max(1, Math.floor(Math.min(h, ctx.canvas.height - yi)));
  const d = ctx.getImageData(xi, yi, wi, hi).data;
  let sum = 0;
  let n = 0;
  const step = Math.max(1, Math.floor((wi * hi) / 4000)) * 4;
  for (let i = 0; i < d.length; i += step) {
    sum += lumaOf(d, i);
    n++;
  }
  return n ? sum / n : 0;
}

/** Variance of the Laplacian over the face, normalised to a 200 px wide face. */
function sharpnessOf(src: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }): number {
  const W = 200;
  const H = Math.max(1, Math.round((box.h / box.w) * W));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const g = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) g[i] = lumaOf(d, i * 4);
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W];
      sum += v;
      sum2 += v * v;
      n++;
    }
  if (!n) return 0;
  const m = sum / n;
  return sum2 / n - m * m;
}

/** Person confidence (0-1) at source resolution, feathered, as a canvas. */
async function personMask(src: HTMLCanvasElement, nose: { x: number; y: number }): Promise<HTMLCanvasElement | null> {
  let seg: ImageSegmenter;
  try {
    seg = await getSegmenter();
  } catch {
    return null;
  }
  const res = seg.segment(src);
  const masks = res.confidenceMasks ?? [];
  if (!masks.length) return null;
  const m = masks[masks.length === 1 ? 0 : masks.length - 1];
  const mw = m.width;
  const mh = m.height;
  const f = m.getAsFloat32Array();
  // Which way round is it? The nose must be "person".
  const ni = Math.min(mh - 1, Math.max(0, Math.round((nose.y / src.height) * mh))) * mw + Math.min(mw - 1, Math.max(0, Math.round((nose.x / src.width) * mw)));
  const invert = masks.length > 1 ? false : f[ni] < 0.5;
  const small = document.createElement("canvas");
  small.width = mw;
  small.height = mh;
  const sctx = small.getContext("2d")!;
  const img = sctx.createImageData(mw, mh);
  for (let i = 0; i < mw * mh; i++) {
    let v = invert ? 1 - f[i] : f[i];
    // Soft threshold: removes the faint halo, keeps hair edges soft.
    v = Math.min(1, Math.max(0, (v - 0.3) / 0.4));
    v = v * v * (3 - 2 * v);
    const b = Math.round(v * 255);
    img.data[i * 4] = b;
    img.data[i * 4 + 1] = b;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);
  for (const mm of masks) mm.close();

  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const octx = out.getContext("2d")!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  const feather = Math.max(1.5, Math.max(src.width, src.height) / 700);
  if ("filter" in octx) octx.filter = `blur(${feather.toFixed(1)}px)`;
  octx.drawImage(small, 0, 0, src.width, src.height);
  if ("filter" in octx) octx.filter = "none";
  return out;
}

/** The topmost "person" row in the head column above the forehead, or null. */
function maskTop(mask: HTMLCanvasElement, cx: number, halfW: number, fromY: number): number | null {
  const ctx = mask.getContext("2d", { willReadFrequently: true })!;
  const x0 = Math.max(0, Math.round(cx - halfW));
  const w = Math.max(1, Math.min(mask.width - x0, Math.round(halfW * 2)));
  const h = Math.max(1, Math.round(fromY));
  if (h < 2) return null;
  const d = ctx.getImageData(x0, 0, w, h).data;
  const tops: number[] = [];
  const cols = 9;
  for (let k = 0; k < cols; k++) {
    const x = Math.min(w - 1, Math.round((k + 0.5) * (w / cols)));
    let y = h - 1;
    while (y > 0 && d[(y * w + x) * 4] >= 128) y--;
    tops.push(y);
  }
  tops.sort((a, b) => a - b);
  return tops[Math.floor(tops.length / 2)];
}

export async function analyzePhoto(src: HTMLCanvasElement): Promise<Analysis> {
  const W = src.width;
  const H = src.height;
  const lmk = await getImageLandmarker();
  const res = lmk.detect(src);
  const faces = res.faceLandmarks ?? [];
  const ctx = src.getContext("2d", { willReadFrequently: true })!;

  const base: Analysis = {
    width: W,
    height: H,
    faceCount: faces.length,
    geometry: null,
    faceBox: null,
    rollDeg: 0,
    yaw: 0,
    blink: 0,
    jawOpen: 0,
    smile: 0,
    light: { left: 0, right: 0, mean: 0 },
    sharpness: 0,
    background: { mean: 255, spread: 0 },
    mask: null,
  };
  if (faces.length !== 1) return base;

  const lm = faces[0];
  const pt = (i: number) => P(lm, i, W, H);
  const hasIris = lm.length >= 478;
  const eyeA = hasIris ? pt(468) : { x: (pt(33).x + pt(133).x) / 2, y: (pt(33).y + pt(133).y) / 2 };
  const eyeB = hasIris ? pt(473) : { x: (pt(362).x + pt(263).x) / 2, y: (pt(362).y + pt(263).y) / 2 };
  const eyeMid = { x: (eyeA.x + eyeB.x) / 2, y: (eyeA.y + eyeB.y) / 2 };
  const forehead = pt(10);
  const chin = pt(152);
  const left = pt(234);
  const right = pt(454);
  const nose = pt(1);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of lm) {
    minX = Math.min(minX, p.x * W);
    maxX = Math.max(maxX, p.x * W);
    minY = Math.min(minY, p.y * H);
    maxY = Math.max(maxY, p.y * H);
  }
  const faceBox = {
    x: Math.max(0, Math.round(minX)),
    y: Math.max(0, Math.round(minY)),
    w: Math.max(16, Math.round(Math.min(W, maxX) - Math.max(0, minX))),
    h: Math.max(16, Math.round(Math.min(H, maxY) - Math.max(0, minY))),
  };
  faceBox.w = Math.min(faceBox.w, W - faceBox.x);
  faceBox.h = Math.min(faceBox.h, H - faceBox.y);

  const rollDeg = (Math.atan2(eyeB.y - eyeA.y, eyeB.x - eyeA.x) * 180) / Math.PI;
  const roll = Math.abs(rollDeg) > 90 ? rollDeg - Math.sign(rollDeg) * 180 : rollDeg;
  const span = right.x - left.x || 1;
  const yaw = ((nose.x - left.x) / span - 0.5) * 2;

  const mask = await personMask(src, nose);

  // Crown: forehead top extended upward by half the eye-to-forehead distance,
  // then refined with the top edge of the person mask in the head column.
  const d = Math.max(1, eyeMid.y - forehead.y);
  const model = forehead.y - 0.5 * d;
  let crownY = model;
  if (mask) {
    const top = maskTop(mask, (left.x + right.x) / 2, span * 0.12, forehead.y);
    if (top !== null) {
      if (top >= forehead.y - 1.1 * d && top <= forehead.y - 0.2 * d) crownY = top;
      else if (top < forehead.y - 1.1 * d) crownY = forehead.y - 1.1 * d; // tall hair or a covering
    }
  }

  const geometry: FaceGeometry = {
    crownY,
    chinY: chin.y,
    eyeY: eyeMid.y,
    centerX: (left.x + right.x) / 2,
    hairlineY: forehead.y,
  };

  const cheekTop = eyeMid.y;
  const cheekH = Math.max(4, chin.y - eyeMid.y);
  const cx = geometry.centerX;
  const lL = regionLuma(ctx, left.x + span * 0.08, cheekTop, cx - left.x - span * 0.12, cheekH * 0.7);
  const lR = regionLuma(ctx, cx + span * 0.04, cheekTop, right.x - cx - span * 0.12, cheekH * 0.7);
  const lMean = regionLuma(ctx, faceBox.x, faceBox.y, faceBox.w, faceBox.h);

  // Background: what's left once the person is masked out (sampled grid).
  let bgMean = 255;
  let bgSpread = 0;
  if (mask) {
    const mctx = mask.getContext("2d", { willReadFrequently: true })!;
    const md = mctx.getImageData(0, 0, W, H).data;
    const sd = ctx.getImageData(0, 0, W, H).data;
    let s = 0, s2 = 0, n = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 6000)));
    for (let y = 0; y < H; y += step)
      for (let x = 0; x < W; x += step) {
        const i = (y * W + x) * 4;
        if (md[i] < 30) {
          const v = lumaOf(sd, i);
          s += v;
          s2 += v * v;
          n++;
        }
      }
    if (n > 50) {
      bgMean = s / n;
      bgSpread = Math.sqrt(Math.max(0, s2 / n - bgMean * bgMean));
    }
  }

  return {
    ...base,
    geometry,
    faceBox,
    rollDeg: roll,
    yaw,
    blink: Math.max(blend(res, "eyeBlinkLeft"), blend(res, "eyeBlinkRight")),
    jawOpen: blend(res, "jawOpen"),
    smile: Math.max(blend(res, "mouthSmileLeft"), blend(res, "mouthSmileRight")),
    light: { left: lL, right: lR, mean: lMean },
    sharpness: sharpnessOf(src, faceBox),
    background: { mean: bgMean, spread: bgSpread },
    mask,
  };
}

/** Moves the crown estimate by a fraction of the head height (customer fine-tuning). */
export function nudgedGeometry(g: FaceGeometry, nudge: number): FaceGeometry {
  const head = g.chinY - g.crownY;
  return { ...g, crownY: g.crownY - nudge * head };
}

// ---- Checks -----------------------------------------------------------------

export type CheckStatus = "pass" | "warn" | "fail";

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  /** What to do about it, in plain words. Empty when it passed. */
  fix: string;
  /** A failing critical check blocks making the photo. */
  critical?: boolean;
}

export interface Crops {
  digital: CropResult | null;
  print: CropResult | null;
}

export function cropsFor(a: Analysis, spec: PassportSpec, nudge: number): Crops {
  if (!a.geometry) return { digital: null, print: null };
  const g = nudgedGeometry(a.geometry, nudge);
  const df = frameFor(spec, "digital");
  const pf = frameFor(spec, "print");
  return {
    digital: df ? computeCrop(g, df, a.width, a.height) : null,
    print: pf ? computeCrop(g, pf, a.width, a.height) : null,
  };
}

export function buildChecks(a: Analysis, spec: PassportSpec, crops: Crops, background: "replace" | "keep"): Check[] {
  const out: Check[] = [];
  if (a.faceCount === 0) {
    out.push({ id: "face", label: "One face, clearly visible", status: "fail", critical: true, fix: "We couldn't find a face. Use a photo where you face the camera in good light." });
    return out;
  }
  if (a.faceCount > 1) {
    out.push({ id: "face", label: "Only you in the photo", status: "fail", critical: true, fix: "We found more than one face. Use a photo with only you in it." });
    return out;
  }
  out.push({ id: "face", label: "Only you in the photo", status: "pass", fix: "" });

  const c = crops.digital;
  const issues = [...new Set([...(c?.issues ?? []), ...(crops.print?.issues ?? [])])];
  const framingOk = Boolean(c?.fits) && (!crops.print || crops.print.fits);
  out.push({
    id: "framing",
    label: "Head size and position",
    status: framingOk ? (issues.includes("too-close") ? "warn" : "pass") : "fail",
    critical: !framingOk,
    fix: framingOk && !issues.includes("too-close") ? "" : cropIssueText(issues.find((i) => i !== "head-size" && i !== "eye-line") ?? issues[0] ?? "too-close"),
  });

  const roll = Math.abs(a.rollDeg);
  out.push({
    id: "level",
    label: "Head level, not tilted",
    status: roll <= 5 ? "pass" : roll <= 8 ? "warn" : "fail",
    fix: roll <= 5 ? "" : `Your head is tilted about ${Math.round(roll)}°. Keep your head level, with both eyes at the same height.`,
  });

  const yaw = Math.abs(a.yaw);
  out.push({
    id: "facing",
    label: "Facing the camera",
    status: yaw <= 0.12 ? "pass" : yaw <= 0.2 ? "warn" : "fail",
    fix: yaw <= 0.12 ? "" : "Your face is turned a little. Look straight into the lens with your nose pointing at the camera.",
  });

  out.push({
    id: "eyes",
    label: "Both eyes open",
    status: a.blink < 0.45 ? "pass" : a.blink < 0.6 ? "warn" : "fail",
    fix: a.blink < 0.45 ? "" : "Your eyes look closed or half closed. Open them naturally and look at the lens.",
  });

  const mouthOpen = a.jawOpen > 0.25;
  const smiling = a.smile > 0.55;
  const exprOk = !mouthOpen && (spec.smileOk || !smiling);
  out.push({
    id: "expression",
    label: spec.smileOk ? "Mouth closed, natural expression" : "Neutral expression, mouth closed",
    status: exprOk ? "pass" : mouthOpen ? "fail" : "warn",
    fix: exprOk ? "" : mouthOpen ? "Your mouth is open. Close it and relax your face." : "This office wants a neutral face. Relax your mouth; no smile.",
  });

  const diff = Math.abs(a.light.left - a.light.right) / Math.max(1, Math.max(a.light.left, a.light.right));
  out.push({
    id: "light",
    label: "Even light on your face",
    status: diff <= 0.15 ? "pass" : diff <= 0.28 ? "warn" : "fail",
    fix: diff <= 0.15 ? "" : "One side of your face is in shadow. Face a window or lamp straight on, or turn so the light falls evenly.",
  });

  const m = a.light.mean;
  out.push({
    id: "exposure",
    label: "Not too dark or too bright",
    status: m >= 45 && m <= 225 ? "pass" : "warn",
    fix: m < 45 ? "The photo is quite dark. Find more light; daylight from a window works best." : m > 225 ? "The photo is washed out. Move away from direct sun or a bright flash." : "",
  });

  out.push({
    id: "sharp",
    label: "Sharp, in focus",
    status: a.sharpness >= 18 ? "pass" : "warn",
    fix: a.sharpness >= 18 ? "" : "The photo looks a little soft. Hold the camera steady (or use the timer) and wipe the lens.",
  });

  if (c && a.geometry) {
    const df = frameFor(spec, "digital")!;
    const headPxSrc = a.geometry.chinY - a.geometry.crownY;
    const need = c.headFrac * df.heightPx;
    const ratio = headPxSrc / Math.max(1, need);
    out.push({
      id: "resolution",
      label: "Enough detail for this size",
      status: ratio >= 0.85 ? "pass" : ratio >= 0.45 ? "warn" : "fail",
      critical: ratio < 0.45,
      fix: ratio >= 0.85 ? "" : "Your face is small in this photo, so the result will be soft. Move closer or use the phone's main camera.",
    });
  }

  if (background === "keep" || !a.mask) {
    const plain = a.background.spread <= 22 && a.background.mean >= 165;
    out.push({
      id: "background",
      label: "Plain, light background",
      status: plain ? "pass" : "warn",
      fix: plain
        ? ""
        : spec.editPolicy === "no-edits"
          ? "Your background isn't plain and light. Stand in front of a plain light wall."
          : "Your background isn't plain and light. Stand in front of a plain wall, or choose \"Plain background\" above.",
    });
  }
  return out;
}

// ---- Live camera hints ------------------------------------------------------

export interface LiveHint {
  text: string;
  good: boolean;
  /** Face box in normalised video coordinates (unmirrored). */
  box: { x: number; y: number; w: number; h: number } | null;
}

export function liveHint(res: FaceLandmarkerResult, spec: PassportSpec, light: { left: number; right: number; mean: number } | null): LiveHint {
  const faces = res.faceLandmarks ?? [];
  if (faces.length === 0) return { text: "Face the camera so we can see you.", good: false, box: null };
  if (faces.length > 1) return { text: "Only one person in the frame, please.", good: false, box: null };
  const lm = faces[0];
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const p of lm) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const box = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  const hint = (text: string) => ({ text, good: false, box });

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  if (box.h < 0.24) return hint("Come a little closer.");
  if (box.h > 0.55 || minY < 0.12) return hint("Move back a little and leave room above your head.");
  if (Math.abs(cx - 0.5) > 0.1 || Math.abs(cy - 0.47) > 0.12) return hint("Move your face into the oval.");

  const eA = lm[33], eB = lm[263];
  const roll = Math.abs((Math.atan2(eB.y - eA.y, eB.x - eA.x) * 180) / Math.PI);
  if ((roll > 90 ? 180 - roll : roll) > 5) return hint("Keep your head level.");
  const span = lm[454].x - lm[234].x || 1;
  if (Math.abs(((lm[1].x - lm[234].x) / span - 0.5) * 2) > 0.14) return hint("Look straight at the camera.");

  const cats = res.faceBlendshapes?.[0]?.categories ?? [];
  const score = (n: string) => cats.find((c) => c.categoryName === n)?.score ?? 0;
  if (Math.max(score("eyeBlinkLeft"), score("eyeBlinkRight")) > 0.5) return hint("Open your eyes fully.");
  if (score("jawOpen") > 0.25) return hint("Close your mouth.");
  if (!spec.smileOk && Math.max(score("mouthSmileLeft"), score("mouthSmileRight")) > 0.55) return hint("Relax into a neutral expression.");

  if (light) {
    if (light.mean < 45) return hint("It's a bit dark. Find more light.");
    const diff = Math.abs(light.left - light.right) / Math.max(1, Math.max(light.left, light.right));
    if (diff > 0.22) return hint("Light is uneven. Face the window or lamp straight on.");
  }
  return { text: "Looks good. Hold still and take the photo.", good: true, box };
}

/** Left/right face luma from a video frame, for the live light hint. */
export function liveLight(video: HTMLVideoElement, box: { x: number; y: number; w: number; h: number }, scratch: HTMLCanvasElement) {
  const W = 96;
  const H = 96;
  scratch.width = W;
  scratch.height = H;
  const ctx = scratch.getContext("2d", { willReadFrequently: true })!;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  ctx.drawImage(video, box.x * vw, (box.y + box.h * 0.35) * vh, box.w * vw, box.h * 0.55 * vh, 0, 0, W, H);
  const left = regionLuma(ctx, 8, 0, W / 2 - 12, H);
  const right = regionLuma(ctx, W / 2 + 4, 0, W / 2 - 12, H);
  return { left, right, mean: (left + right) / 2 };
}
