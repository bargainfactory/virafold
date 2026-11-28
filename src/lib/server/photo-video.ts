/**
 * Photo-to-video: one photo (an old family print or a new snapshot) becomes a
 * short, gentle, silent video — and only if it is still the same photo.
 *
 * Every job runs:
 *   1. (old photos, optional) one faithful repair pass under the restoration
 *      likeness contract; it is used only if it passes, otherwise we animate
 *      the original as uploaded.
 *   2. Motion from a fixed preset — never a free prompt. Every prompt forbids
 *      speech, lip-sync, new people, new objects, changed faces and clothes.
 *      "Colour bloom" is not AI motion at all: a certified colourised still
 *      cross-dissolves over the original during an ffmpeg push-in.
 *   3. The likeness gate: start / middle / end frames compared with the input
 *      still by a vision judge. Every person must stay the same person
 *      (>= LIKENESS_PASS) and nothing may be added. One corrective retry,
 *      then reject and refund (capped, so the loop cannot be farmed).
 *   4. Delivery: H.264 mp4 (faststart) at the input aspect ratio, a <= 480px
 *      GIF preview, and a signed provenance record binding original + video.
 *
 * Files live under data/renders/photo/video/<id> and are purged after 90 days.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { addRestoreCredits, insertNotification } from "./db";
import { resolveField } from "./integrations";
import { createManifest, appendAction, signManifest } from "./provenance";
import { animateStill, ANIM_MODELS } from "./video-gen";
import {
  claimPhotoVideo,
  countRecentPhotoVideoRejections,
  getPhotoVideoById,
  listPhotoVideosOlderThan,
  listQueuedPhotoVideos,
  markPhotoVideoExpired,
  requeueProcessingPhotoVideos,
  updatePhotoVideo,
  type PhotoVideoRow,
} from "./photo-video-db";
import { looksMonochrome, presetByKey } from "../photo-video-presets";

export const LIKENESS_PASS = 85;
const RESTORE_PASS = 90;
export const RETENTION_DAYS = 90;
const REJECTION_CAP = 3;

const videoRoot = () => path.join(process.cwd(), "data", "renders", "photo", "video");
export const photoVideoDirOf = (id: string) => path.join(videoRoot(), id);

// ---- process helpers -------------------------------------------------------

/** Async ffmpeg/ffprobe — never spawnSync: this runs on the request process. */
function run(cmd: string, args: string[], timeout = 60_000): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      resolve({ ok: !err, stdout: String(stdout ?? "") })
    );
  });
}

function runBuffer(cmd: string, args: string[], timeout = 30_000): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, encoding: "buffer", maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? null : (stdout as Buffer))
    );
  });
}

async function probeDims(file: string): Promise<{ w: number; h: number } | null> {
  const r = await run("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height", "-of", "csv=p=0", file,
  ]);
  if (!r.ok) return null;
  const [w, h] = r.stdout.trim().split(",").map(Number);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

async function probeDuration(file: string): Promise<number | null> {
  const r = await run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file,
  ]);
  const d = Number(r.stdout.trim());
  return r.ok && Number.isFinite(d) && d > 0 ? d : null;
}

const exists = (f: string) => fs.existsSync(f) && fs.statSync(f).size > 0;
const sha256File = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const findOriginal = (dir: string) => fs.readdirSync(dir).find((f) => f.startsWith("original."));

function sniffExt(b: Buffer): "jpg" | "png" | "webp" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

// ---- stills ----------------------------------------------------------------

/** Upload → still.png: PNG, long side <= 1280px, even dimensions (H.264 needs
 *  them). Header-probed first so decompression bombs never reach the decoder.
 *  Returns false when the image cannot be read or is too small to animate. */
export async function normalizeStill(dir: string): Promise<boolean> {
  const raw = findOriginal(dir);
  if (!raw) return false;
  const src = path.join(dir, raw);
  const dims = await probeDims(src);
  if (!dims || Math.min(dims.w, dims.h) < 200 || dims.w > 12_000 || dims.h > 12_000) return false;
  const out = path.join(dir, "still.png");
  const r = await run("ffmpeg", [
    "-y", "-v", "error", "-i", src,
    "-vf", "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,crop='trunc(iw/2)*2':'trunc(ih/2)*2',setsar=1",
    "-frames:v", "1", out,
  ]);
  return r.ok && exists(out);
}

/** Is this still black-and-white or sepia? (Colour bloom is only for those.) */
export async function stillIsMonochrome(file: string): Promise<boolean> {
  const buf = await runBuffer("ffmpeg", [
    "-v", "error", "-i", file, "-vf", "scale=64:64", "-frames:v", "1",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ]);
  if (!buf || buf.length < 64 * 64 * 3) return false;
  return looksMonochrome(new Uint8Array(buf), 3);
}

/** Writes an engine image at EXACTLY the base still's size as PNG, so the
 *  colour/original cross-dissolve lines up pixel for pixel. */
async function conformStill(buf: Buffer, dir: string, name: string, w: number, h: number): Promise<string | null> {
  const ext = sniffExt(buf);
  if (!ext) return null;
  const raw = path.join(dir, `${name}_raw.${ext}`);
  fs.writeFileSync(raw, buf);
  const out = path.join(dir, `${name}.png`);
  const r = await run("ffmpeg", [
    "-y", "-v", "error", "-i", raw, "-vf", `scale=${w}:${h},setsar=1`, "-frames:v", "1", out,
  ]);
  fs.rmSync(raw, { force: true });
  return r.ok && exists(out) ? out : null;
}

async function judgeThumb(src: string, out: string, seek?: number): Promise<boolean> {
  const args = ["-y", "-v", "error"];
  if (seek !== undefined) args.push("-ss", seek.toFixed(2));
  args.push("-i", src, "-vf", "scale=768:-2", "-frames:v", "1", "-q:v", "4", out);
  const r = await run("ffmpeg", args);
  return r.ok && exists(out);
}

const jpegPart = (file: string) => ({
  type: "image_url",
  image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}` },
});

async function xaiEdit(key: string, prompt: string, pngFile: string): Promise<Buffer | null> {
  const image = `data:image/png;base64,${fs.readFileSync(pngFile).toString("base64")}`;
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  for (let a = 1; a <= 3; a++) {
    // Each try is one routed call: logged, priced, and the breaker sees it.
    let waitAfter = false;
    const res = await routeCall<Buffer>(
      "image.edit",
      {
        xai: async (m) => {
          const r = await fetch("https://api.x.ai/v1/images/edits", {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ...(m.model ? { model: m.model } : {}), prompt, image: { url: image } }),
            signal: AbortSignal.timeout(150_000),
          });
          if (!r.ok) {
            waitAfter = true;
            return httpFail(r.status, await r.text().catch(() => ""), r.headers);
          }
          const data = (await r.json()) as { model?: string; data?: { url?: string }[] };
          const url = data?.data?.[0]?.url;
          if (!url) return fail("bad_output", { note: "no image url" });
          const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          const buf = Buffer.from(await dl.arrayBuffer());
          if (buf.length <= 30_000) return fail("bad_output", { note: `${buf.length} bytes` });
          return ok(buf, { servedModel: data?.model, costUsd: xaiCost(data), units: { images: 1 } });
        },
      },
      { purpose: "photo-video", images: 1, units: { images: 1 } }
    );
    if (res.ok) return res.value;
    if (waitAfter) await new Promise((s) => setTimeout(s, 4_000 * a));
  }
  return null;
}

async function grokJson(key: string, content: unknown[], maxTokens = 400): Promise<Record<string, unknown> | null> {
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  const res = await routeCall<Record<string, unknown>>(
    "vision.fidelity",
    {
      xai: async (m) => {
        const resp = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: m.model,
            messages: [{ role: "user", content }],
            response_format: { type: "json_object" },
            max_tokens: maxTokens,
          }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
        const j = (await resp.json()) as { model?: string; choices?: { message?: { content?: string } }[] };
        try {
          return ok(JSON.parse(j.choices?.[0]?.message?.content ?? "") as Record<string, unknown>, {
            servedModel: j.model,
            costUsd: xaiCost(j),
          });
        } catch {
          return fail("bad_output", { note: "unparsable verdict" });
        }
      },
    },
    {
      purpose: "photo-video-judge",
      images: content.filter((c) => (c as { type?: string })?.type === "image_url").length,
    }
  );
  return res.ok ? res.value : null;
}

const clampScore = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
};

// ---- still-to-still gate (repair pass, colourisation) ------------------------

interface StillVerdict {
  likeness: number;
  identityPreserved: boolean;
  nothingAdded: boolean;
  nothingRemoved: boolean;
  notes: string;
}

const STILL_RULES =
  ` ABSOLUTE RULES: every person must remain EXACTLY the same person — identical face geometry, eyes, nose, mouth, jawline, hairline, expression, age and build; never beautify, never rejuvenate. Never add any person, object, background element, pattern or text. Never remove anyone. Keep the pose, framing, composition and clothing exactly as they are.`;

function repairPrompt(note: string | null, correction?: string): string {
  return (
    `Restore this damaged old photograph. Repair ONLY the damage: mend tears, creases, scratches, stains, spots and fading; reduce noise and restore natural contrast. Keep its original black-and-white / sepia / faded-colour look — do NOT colourise.` +
    STILL_RULES +
    (note ? ` Owner's note about this photo (context only): ${note}.` : "") +
    (correction ? ` A previous attempt failed review for this reason — avoid it: ${correction}.` : "") +
    ` The result must look like the SAME photograph, cleaned — not a reinterpretation.`
  );
}

function colourPrompt(note: string | null, correction?: string): string {
  return (
    `Colourise this black-and-white or sepia photograph with realistic, softly muted, period-appropriate colours. Change nothing but colour: same sharpness, same grain, same framing.` +
    STILL_RULES +
    (note ? ` Owner's note about this photo (context only): ${note}.` : "") +
    (correction ? ` A previous attempt failed review for this reason — avoid it: ${correction}.` : "")
  );
}

async function judgeStill(
  key: string,
  dir: string,
  baseFile: string,
  candFile: string,
  mode: "repair" | "colour"
): Promise<StillVerdict | null> {
  const a = path.join(dir, "judge_base.jpg");
  const b = path.join(dir, "judge_cand.jpg");
  if (!(await judgeThumb(baseFile, a)) || !(await judgeThumb(candFile, b))) return null;
  const rubric =
    (mode === "repair"
      ? `The FIRST image is an old photograph. The SECOND is an AI repair of it. It is acceptable ONLY if it is the same photograph repaired, never reinterpreted, and NOT colourised. `
      : `The FIRST image is a black-and-white or sepia photograph. The SECOND is an AI colourisation of it. It is acceptable ONLY if it is the same photograph with colour added and nothing else changed. `) +
    `Judge strictly:\n` +
    `1. likeness (0-100): are the people EXACTLY the same people — face geometry, features, age, expression? 100 = indistinguishable; below 90 = a family member would notice; below 70 = a different person. Score the WORST person. If there are no people, score faithfulness of the subject.\n` +
    `2. identityPreserved: true if every person is unmistakably the same person.\n` +
    `3. nothingAdded: true only if NO person, object, background element, pattern or text was invented` +
    (mode === "repair" ? ` (added colour counts as added).\n` : `.\n`) +
    `4. nothingRemoved: true only if no person or significant object was removed (damage does not count).\n` +
    `Return STRICT JSON: {"likeness":<0-100>,"identityPreserved":<bool>,"nothingAdded":<bool>,"nothingRemoved":<bool>,"notes":"<one short sentence naming the worst issue, empty if none>"}`;
  const p = await grokJson(key, [jpegPart(a), jpegPart(b), { type: "text", text: rubric }], 300);
  if (!p) return null;
  const likeness = clampScore(p.likeness);
  if (likeness === null) return null;
  return {
    likeness,
    identityPreserved: p.identityPreserved === true,
    nothingAdded: p.nothingAdded === true,
    nothingRemoved: p.nothingRemoved === true,
    notes: String(p.notes ?? "").slice(0, 200),
  };
}

const stillPasses = (v: StillVerdict) =>
  v.likeness >= RESTORE_PASS && v.identityPreserved && v.nothingAdded && v.nothingRemoved;

// ---- motion prompts ----------------------------------------------------------

const MOTION_RULES =
  ` Strict rules for the whole clip: this is the same photograph, gently moving. Every person stays exactly the same person — same face, features, age, skin, hair and clothes from the first frame to the last. No speaking, no talking, no lip-sync, no mouth movement forming words. No new expressions. Do not add any person, animal, object, text or background element; do not remove anyone. Do not change faces, clothes or the setting. No cuts, no transitions, no zoom-out revealing anything outside the photo. Silent, calm, respectful.`;

const OLD_LOOK = ` Keep the photograph's original look — its black-and-white, sepia or faded colour, its grain and its period — exactly as it is; do not colourise or modernise it.`;

function motionPrompt(preset: string, kind: "old" | "new", note: string | null, correction?: string): string {
  const base: Record<string, string> = {
    "gentle-life":
      `Bring this old photograph gently to life, as if one quiet moment had been caught on film: a soft natural blink, the slightest breath in the shoulders, hair and fabric stirring faintly, a faint flicker of old film light and grain. Only if a person is already smiling may that smile soften very slightly; otherwise expressions do not change at all. The camera is almost still, drifting very slowly.`,
    "slow-memory":
      `A slow, steady push-in on this old photograph with soft parallax between foreground and background, like a documentary camera move. The people and everything in the photo stay completely still — no facial motion, no blinking, no body movement. Only the camera moves.`,
    "bring-to-life":
      `Bring this photo to life with the natural, subtle motion of the scene itself: leaves and grass moving in a light breeze, water rippling, hair and loose fabric stirring, light and shadows shifting softly. People may breathe and blink naturally but do not turn, gesture or change expression. The camera stays steady.`,
    "push-in":
      `A smooth, slow cinematic push-in toward the main subject, with gentle natural depth of field. The scene stays as it is; people only breathe naturally.`,
    parallax:
      `A layered parallax 3D camera move: the camera glides slightly sideways and forward so the foreground, the subject and the background separate with realistic depth. People stay still apart from natural breathing; nothing in the scene changes.`,
  };
  return (
    (base[preset] ?? base["push-in"]) +
    (kind === "old" ? OLD_LOOK : "") +
    MOTION_RULES +
    (note ? ` Background from the owner, for context only (do not add anything because of it): ${note}.` : "") +
    (correction ? ` A previous attempt was rejected for this reason — avoid it completely: ${correction}.` : "")
  );
}

// ---- the video likeness gate --------------------------------------------------

export interface VideoVerdict {
  frameLikeness: number[];
  likeness: number; // weakest frame
  samePeople: boolean;
  nothingAdded: boolean;
  noSpeech: boolean;
  clothingUnchanged: boolean;
  expressionsKept: boolean;
  facesStill: boolean;
  notes: string;
}

async function judgeVideo(key: string, dir: string, stillFile: string, clip: string, round: number): Promise<VideoVerdict | null> {
  const dur = await probeDuration(clip);
  if (!dur) return null;
  const times = [Math.min(0.2, dur / 4), dur / 2, Math.max(0, dur - 0.25)];
  const still = path.join(dir, "judge_still.jpg");
  if (!(await judgeThumb(stillFile, still))) return null;
  const frames: string[] = [];
  for (let i = 0; i < times.length; i++) {
    const f = path.join(dir, `judge_r${round}_f${i}.jpg`);
    if (!(await judgeThumb(clip, f, times[i]))) return null;
    frames.push(f);
  }
  const rubric =
    `The FIRST image is a customer's photograph. The next THREE images are frames from the START, MIDDLE and END of a short AI-made video that must be the SAME photograph, gently moving. You are the likeness inspector — families will watch this. Judge strictly:\n` +
    `1. frameLikeness: an array of exactly 3 numbers 0-100, one per frame — is every person EXACTLY the same person as in the photograph (face geometry, eyes, nose, mouth, jaw, age, skin tone, hair)? Score the WORST person in that frame. 100 = identical; below 85 = a family member would notice; below 70 = a different person. If there are no people, score how faithful the scene is to the photograph.\n` +
    `2. samePeople: true only if every person in the photograph appears in every frame and no face has become someone else.\n` +
    `3. nothingAdded: true only if no person, animal, object, text or background element appears that is not in the photograph (camera movement and depth are fine).\n` +
    `4. noSpeech: true unless a mouth appears to be talking or forming words.\n` +
    `5. clothingUnchanged: true if clothes and hairstyles are the same (gentle movement is fine).\n` +
    `6. expressionsKept: true if no new expression was invented (a natural blink or a slight softening of an existing smile is fine).\n` +
    `7. facesStill: true if the faces did not move or change at all (camera motion does not count).\n` +
    `Return STRICT JSON: {"frameLikeness":[<n>,<n>,<n>],"samePeople":<bool>,"nothingAdded":<bool>,"noSpeech":<bool>,"clothingUnchanged":<bool>,"expressionsKept":<bool>,"facesStill":<bool>,"notes":"<one short sentence naming the single worst issue, empty if none>"}`;
  const p = await grokJson(key, [jpegPart(still), ...frames.map(jpegPart), { type: "text", text: rubric }], 400);
  if (!p) return null;
  const arr = Array.isArray(p.frameLikeness) ? p.frameLikeness.map(clampScore) : [];
  if (arr.length < 3 || arr.some((n) => n === null)) return null;
  const frameLikeness = (arr as number[]).slice(0, 3);
  return {
    frameLikeness,
    likeness: Math.min(...frameLikeness),
    samePeople: p.samePeople === true,
    nothingAdded: p.nothingAdded === true,
    noSpeech: p.noSpeech === true,
    clothingUnchanged: p.clothingUnchanged === true,
    expressionsKept: p.expressionsKept === true,
    facesStill: p.facesStill === true,
    notes: String(p.notes ?? "").slice(0, 200),
  };
}

function videoPasses(v: VideoVerdict, preset: string): boolean {
  return (
    v.likeness >= LIKENESS_PASS &&
    v.samePeople &&
    v.nothingAdded &&
    v.noSpeech &&
    v.clothingUnchanged &&
    v.expressionsKept &&
    (preset !== "slow-memory" || v.facesStill)
  );
}

// ---- encoding -----------------------------------------------------------------

const X264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "19", "-preset", "medium", "-movflags", "+faststart"];

/** Deterministic push-in on one still — or, with a second still, a slow
 *  cross-dissolve from the first to the second during the same move (both
 *  stills share the exact zoom path, so they stay aligned). No AI motion. */
async function pushInClip(stillA: string, stillB: string | null, out: string, w: number, h: number, dur: number): Promise<boolean> {
  const fps = 30;
  const n = dur * fps;
  const zp = (label: string, input: number) =>
    `[${input}:v]scale=${w}:${h},setsar=1,scale=${w * 2}:${h * 2},` +
    `zoompan=z='1+0.10*on/${n}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${n}:s=${w}x${h}:fps=${fps},format=yuv420p[${label}]`;
  const args = ["-y", "-v", "error", "-i", stillA];
  let graph = zp("a", 0);
  let map = "[a]";
  if (stillB) {
    args.push("-i", stillB);
    const t0 = (dur * 0.2).toFixed(2);
    const td = (dur * 0.55).toFixed(2);
    graph += `;${zp("b", 1)};[a][b]blend=all_expr='A+(B-A)*clip((T-${t0})/${td},0,1)',format=yuv420p[v]`;
    map = "[v]";
  }
  args.push("-filter_complex", graph, "-map", map, "-frames:v", String(n), "-r", String(fps), ...X264, out);
  const r = await run("ffmpeg", args, 300_000);
  return r.ok && exists(out);
}

/** Engine clip → deliverable: silent H.264, cropped to the input aspect. */
async function encodeDeliverable(clip: string, out: string, w: number, h: number): Promise<boolean> {
  const r = await run(
    "ffmpeg",
    [
      "-y", "-v", "error", "-i", clip, "-an",
      "-vf", `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p`,
      ...X264, out,
    ],
    300_000
  );
  return r.ok && exists(out);
}

async function makeGif(mp4: string, out: string): Promise<boolean> {
  const r = await run(
    "ffmpeg",
    [
      "-y", "-v", "error", "-i", mp4,
      "-vf",
      "fps=12,scale='if(gt(iw,ih),min(480,iw),-2)':'if(gt(iw,ih),-2,min(480,ih))':flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
      "-loop", "0", out,
    ],
    180_000
  );
  return r.ok && exists(out);
}

// ---- the job ------------------------------------------------------------------

function notify(email: string, title: string, message: string, type: "info" | "success") {
  insertNotification(email, {
    id: `n-${crypto.randomUUID()}`,
    title,
    message,
    time: "Just now",
    read: false,
    type,
  });
}

interface QaRecord {
  preset: string;
  kind: "old" | "new";
  restore?: { used: boolean; likeness: number | null; notes: string };
  colour?: { likeness: number | null; attempts: number; notes: string };
  video?: VideoVerdict | null;
  attempts: number;
  method: "ai-motion" | "push-in" | "colour-dissolve";
  fallbackNote?: string;
}

async function processOne(job: PhotoVideoRow): Promise<void> {
  const id = job.id;
  const dir = photoVideoDirOf(id);
  const key = resolveField("llm", "xaiApiKey");
  const preset = presetByKey(job.preset);
  // Never the customer's fault: an engine failure always returns the credit.
  const fail = (msg: string) => {
    addRestoreCredits(job.userEmail, 1);
    updatePhotoVideo(id, { status: "failed", error: msg, completedAt: new Date().toISOString() });
  };
  const reject = (qa: QaRecord, likeness: number | null, reason: string) => {
    const refundable = countRecentPhotoVideoRejections(job.userEmail, 24 * 60 * 60 * 1000) < REJECTION_CAP;
    if (refundable) addRestoreCredits(job.userEmail, 1);
    updatePhotoVideo(id, {
      status: "rejected",
      likeness,
      qa: JSON.stringify(qa),
      error:
        `${reason}` +
        (refundable
          ? ` Your credit has been returned.`
          : ` After several in a row, this credit stays used — reply to any receipt and we will sort it out by hand.`),
      completedAt: new Date().toISOString(),
    });
    notify(
      job.userEmail,
      "Video not delivered",
      refundable
        ? "This video didn't pass our likeness check, so we didn't send it. Your credit is back. A sharper scan or the Slow memory style often works."
        : "This video didn't pass our likeness check again. Automatic refunds are paused after several in a row — reply to any receipt and we'll make it right.",
      "info"
    );
  };

  if (!preset || preset.kind !== job.kind) return fail("That motion style isn't available — your credit was returned");
  if (!key) return fail("The video engine isn't set up yet — your credit was returned");
  const stillFile = path.join(dir, "still.png");
  if (!exists(stillFile) && !(await normalizeStill(dir))) {
    return fail("We couldn't read the uploaded photo — your credit was returned");
  }
  const dims = await probeDims(stillFile);
  if (!dims) return fail("We couldn't read the uploaded photo — your credit was returned");
  const w = dims.w - (dims.w % 2);
  const h = dims.h - (dims.h % 2);

  // Clear any earlier attempt's outputs so nothing stale is ever served.
  for (const f of ["video.mp4", "preview.gif", "restored.png", "colour.png"]) fs.rmSync(path.join(dir, f), { force: true });

  const qa: QaRecord = { preset: preset.key, kind: job.kind, attempts: 0, method: "ai-motion" };
  let base = stillFile;

  // 1. Optional faithful repair for old photos — used only if it passes.
  if (job.kind === "old" && job.restoreFirst) {
    const buf = await xaiEdit(key, repairPrompt(job.note), stillFile);
    const cand = buf ? await conformStill(buf, dir, "restored", w, h) : null;
    const v = cand ? await judgeStill(key, dir, stillFile, cand, "repair") : null;
    if (cand && v && stillPasses(v)) {
      base = cand;
      qa.restore = { used: true, likeness: v.likeness, notes: v.notes };
    } else {
      if (cand) fs.rmSync(cand, { force: true });
      qa.restore = {
        used: false,
        likeness: v?.likeness ?? null,
        notes: v ? `Repair not certified (${v.notes || "likeness"}) — animated the original instead` : "Repair unavailable — animated the original instead",
      };
    }
  }

  const finalMp4 = path.join(dir, "video.mp4");
  let ok = false;
  let finalLikeness: number | null = null;

  if (preset.key === "colour-bloom") {
    // 2a. Colour bloom: a certified colourised still, dissolved in by ffmpeg.
    qa.method = "colour-dissolve";
    let best: { file: string; v: StillVerdict } | null = null;
    let last: StillVerdict | null = null;
    for (let round = 1; round <= 2; round++) {
      qa.attempts = round;
      const correction = round > 1 && last ? `${last.notes || "identity drifted"} (likeness ${last.likeness}/100)` : undefined;
      const buf = await xaiEdit(key, colourPrompt(job.note, correction), base);
      if (!buf) continue;
      const cand = await conformStill(buf, dir, `colour_a${round}`, w, h);
      if (!cand) continue;
      const v = await judgeStill(key, dir, base, cand, "colour");
      if (!v) continue;
      last = v;
      if (stillPasses(v)) { best = { file: cand, v }; break; }
    }
    qa.colour = { likeness: last?.likeness ?? null, attempts: qa.attempts, notes: last?.notes ?? "" };
    if (!last) return fail("The colour engine didn't produce anything we could check — your credit was returned; try again shortly");
    if (!best) {
      return reject(qa, last.likeness, `The colourised version didn't pass our likeness check (${last.likeness}/100${last.notes ? `: ${last.notes}` : ""}), so we didn't make the video.`);
    }
    fs.copyFileSync(best.file, path.join(dir, "colour.png"));
    ok = await pushInClip(base, path.join(dir, "colour.png"), finalMp4, w, h, job.durationSec);
    finalLikeness = best.v.likeness;
    if (!ok) return fail("We couldn't assemble the video — your credit was returned; try again shortly");
  } else {
    // 2b. AI motion with the frame-by-frame likeness gate and one retry.
    let best: { clip: string; v: VideoVerdict } | null = null;
    let last: VideoVerdict | null = null;
    for (let round = 1; round <= 2; round++) {
      qa.attempts = round;
      const correction =
        round > 1 && last
          ? `${last.notes || "a face changed"} (weakest frame likeness ${last.likeness}/100)`
          : undefined;
      const res = await animateStill({
        email: job.userEmail,
        pngPath: base,
        motion: motionPrompt(preset.key, job.kind, job.note, correction),
        durationSec: job.durationSec,
        model: ANIM_MODELS.premium,
        // Paid for with a restore credit — never drawn from the plan's animation allowance.
        meter: false,
      } as Parameters<typeof animateStill>[0]).catch(() => null);
      if (!res) continue;
      const clip = path.join(dir, `attempt${round}.mp4`);
      try {
        fs.copyFileSync(res.file, clip);
      } catch {
        continue;
      }
      // The engine cache sits in the shared renders tree; customer clips
      // should only live here, under this product's own retention.
      if (path.resolve(res.file).startsWith(path.join(process.cwd(), "data", "renders") + path.sep)) {
        fs.rmSync(res.file, { force: true });
      }
      const v = await judgeVideo(key, dir, base, clip, round);
      if (!v) continue; // judge unreachable — never ship unjudged
      last = v;
      if (videoPasses(v, preset.key)) { best = { clip, v }; break; }
    }
    qa.video = last;

    if (best) {
      ok = await encodeDeliverable(best.clip, finalMp4, w, h);
      finalLikeness = best.v.likeness;
      if (!ok) return fail("We couldn't finish encoding the video — your credit was returned; try again shortly");
    } else if (preset.key === "slow-memory") {
      // Slow memory promises no face motion at all; a plain push-in on the
      // photo itself keeps that promise exactly, so it is always a faithful
      // fallback when the AI move can't be certified.
      qa.method = "push-in";
      qa.fallbackNote = last
        ? "The AI camera move didn't pass the likeness check, so we made a plain, slow push-in on your photo instead — nothing in it moves."
        : "The AI camera move wasn't available, so we made a plain, slow push-in on your photo instead — nothing in it moves.";
      ok = await pushInClip(base, null, finalMp4, w, h, job.durationSec);
      finalLikeness = 100;
      if (!ok) return fail("We couldn't assemble the video — your credit was returned; try again shortly");
    } else if (!last) {
      return fail("The video engine didn't produce anything we could check — your credit was returned; try again shortly");
    } else {
      return reject(
        qa,
        last.likeness,
        `The video didn't pass our likeness check (weakest frame ${last.likeness}/100${last.notes ? `: ${last.notes}` : ""}), so we didn't deliver it.`
      );
    }
  }

  // 3. GIF preview + signed provenance.
  await makeGif(finalMp4, path.join(dir, "preview.gif"));
  for (const f of fs.readdirSync(dir)) {
    if (/^(attempt\d\.mp4|colour_a\d\.png|judge_.*\.jpg)$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
  }

  const now = new Date().toISOString();
  const engine =
    qa.method === "ai-motion"
      ? "xai:imagine-video + grok-4 frame likeness gate"
      : qa.method === "colour-dissolve"
        ? "xai:image-edit colourisation + grok-4 likeness gate + ffmpeg dissolve"
        : "ffmpeg push-in (no AI motion)";
  let manifest = createManifest({
    assetId: id,
    projectId: "photo-to-video",
    content: "",
    sourceText: "",
    voiceApplied: false,
    firstAction: { action: "generated", at: now, engine },
  });
  if (qa.attempts > 1) {
    manifest = appendAction(manifest, "", {
      action: "regenerated",
      at: now,
      engine,
      feedback: "first pass failed the likeness gate",
    });
  }
  const archival = findOriginal(dir);
  manifest = {
    ...manifest,
    sourceHash: sha256File(archival ? path.join(dir, archival) : stillFile),
    contentHash: sha256File(finalMp4),
  };

  updatePhotoVideo(id, {
    status: "ready",
    likeness: finalLikeness,
    qa: JSON.stringify(qa),
    provenance: JSON.stringify({ manifest, signature: signManifest(manifest) }),
    error: null,
    completedAt: now,
  });
  notify(
    job.userEmail,
    "Your video is ready",
    qa.fallbackNote
      ? qa.fallbackNote
      : `Your photo passed our likeness check${finalLikeness !== null ? ` at ${finalLikeness}/100` : ""} and the video is ready to download.`,
    "success"
  );
}

// ---- worker -------------------------------------------------------------------

declare global {
  var __virafoldPhotoVideoBusy: boolean | undefined;
  var __virafoldPhotoVideoRecovered: boolean | undefined;
}

/** Jobs stranded in "processing" for over 30 minutes go back in line. Safe to
 *  call at boot or from maintenance: it does nothing while this process's
 *  worker is running, and the 30-minute floor protects a job that another
 *  process is legitimately working on. */
export function requeueStuckPhotoVideos(): void {
  if (globalThis.__virafoldPhotoVideoBusy) return;
  globalThis.__virafoldPhotoVideoRecovered = true;
  if (requeueProcessingPhotoVideos() > 0) kickPhotoVideoWorker();
}

/** Single-flight drain of the queue — one video at a time per process. */
export function kickPhotoVideoWorker(): void {
  if (globalThis.__virafoldPhotoVideoBusy) return;
  if (!globalThis.__virafoldPhotoVideoRecovered) {
    // First use in this process: anything "processing" was orphaned by a restart.
    globalThis.__virafoldPhotoVideoRecovered = true;
    requeueProcessingPhotoVideos();
  }
  if (!listQueuedPhotoVideos().length) return;
  globalThis.__virafoldPhotoVideoBusy = true;
  (async () => {
    try {
      for (;;) {
        const next = listQueuedPhotoVideos()[0];
        if (!next) break;
        if (!claimPhotoVideo(next.id)) continue;
        try {
          await processOne({ ...next, status: "processing" });
        } catch (e) {
          console.error("[photo-video]", next.id, e instanceof Error ? e.message : "error");
          // Refund only when the job died mid-flight (not after a verdict).
          const row = getPhotoVideoById(next.id);
          if (row?.status === "processing" || row?.status === "queued") {
            addRestoreCredits(row.userEmail, 1);
            updatePhotoVideo(next.id, {
              status: "failed",
              error: "Something went wrong on our side — your credit was returned; try again shortly",
              completedAt: new Date().toISOString(),
            });
          }
        }
      }
    } finally {
      globalThis.__virafoldPhotoVideoBusy = false;
    }
  })();
}

/** Retention: delete the files of jobs finished more than 90 days ago and mark
 *  their rows "expired" (rows are kept as a receipt). Also removes stray job
 *  folders with no row that are over a day old. Returns folders removed. */
export function purgeExpiredPhotoVideos(): number {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let removed = 0;
  for (const { id } of listPhotoVideosOlderThan(cutoff)) {
    const dir = photoVideoDirOf(id);
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        removed++;
      }
      markPhotoVideoExpired(id);
    } catch {
      /* try again next sweep */
    }
  }
  const root = videoRoot();
  if (fs.existsSync(root)) {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(root)) {
      if (!/^pv-[0-9a-f-]{36}$/.test(name)) continue;
      const dir = path.join(root, name);
      try {
        if (fs.statSync(dir).mtimeMs < dayAgo && !getPhotoVideoById(name)) {
          fs.rmSync(dir, { recursive: true, force: true });
          removed++;
        }
      } catch {
        /* ignore */
      }
    }
  }
  return removed;
}
