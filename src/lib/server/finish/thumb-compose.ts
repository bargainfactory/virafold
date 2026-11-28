/**
 * Thumbnail maker (build 45) — the server half: compose a 1280x720 JPEG in
 * the channel style from the person's own words, colour and band, over a
 * frame of the video, one of a film's painted stills, or their own picture.
 *
 * The result is stored like every other thumbnail candidate (gen_images,
 * data/renders/img-<id>.jpg), so GET /api/images/<id> shows it and
 * POST /api/clips/<id>/thumb { imageId } installs it. Nothing about the video
 * changes here, and a film's plan folder is only read.
 *
 * One frame grab and one compose is light enough for the request itself:
 * nice'd, two threads, and killed after 45 s.
 */
import fs from "node:fs";
import path from "node:path";
import { getGenImage, insertGenImage, type Clip } from "../db";
import { channelFont, channelThumbArgs, heroRanking, isSeriesPlan, textWidthAt200, thumbWordsOf, type OpeningPlan, type Runner } from "../opening";
import { clipInputArgs, imageInputArgs, probeMedia, runFf, sniffStill } from "./st-media";
import { THUMB_LIMITS, cleanThumbWords, fitThumbSize, sniffImage, thumbComposeArgs, type ThumbBand, type ThumbColor } from "./thumb-style";

const RENDERS = () => path.join(process.cwd(), "data", "renders");
const newImageId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const run: Runner = async (cmd, args, cwd) => {
  const r = await runFf(cmd as "ffmpeg", args, cwd, 30_000);
  return { code: r.code, err: r.err };
};

export type ThumbSource = { kind: "frame"; at: number } | { kind: "still"; pick: number } | { kind: "upload"; imageId: string };

/** The request's `source`, checked. */
export function parseThumbSource(raw: unknown): ThumbSource | null {
  const s = raw as Record<string, unknown> | null;
  if (!s || typeof s !== "object") return null;
  if (s.kind === "frame" && Number.isFinite(Number(s.at)) && Number(s.at) >= 0) return { kind: "frame", at: Number(s.at) };
  if (s.kind === "still" && Number.isInteger(Number(s.pick)) && Number(s.pick) >= 0) return { kind: "still", pick: Number(s.pick) };
  if (s.kind === "upload" && typeof s.imageId === "string" && /^[0-9a-f]{12}$/.test(s.imageId)) return { kind: "upload", imageId: s.imageId };
  return null;
}

/**
 * A film's painted stills that can lead a thumbnail, best first (opening.ts
 * heroRanking: story pictures nearest the turning point; a series film also
 * leaves out the lamp room, other episodes' pictures and the end card).
 * Empty when the video has no plan on the server.
 */
export function heroStills(clip: Clip): { abs: string; scene: number }[] {
  if (clip.kind !== "script") return [];
  const planDir = path.join(RENDERS(), `plan-${clip.id}`);
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(planDir, "plan.json"), "utf8")) as OpeningPlan;
    if (!Array.isArray(plan.beats)) return [];
    return heroRanking(planDir, plan, isSeriesPlan(plan)).map((x) => ({ abs: path.join(planDir, x.still), scene: x.b.i + 1 }));
  } catch {
    return [];
  }
}

/** Words to start from: the title's own 2–3 thumbnail words, name first — when they fit the rules. */
export function suggestedWords(title: string): string {
  const c = cleanThumbWords(thumbWordsOf(title));
  return c.ok ? c.words : "";
}

type Fail = { ok: false; status: number; error: string };


export async function composeThumb(o: {
  email: string;
  clip: Clip;
  words: string;
  color: ThumbColor;
  band: ThumbBand;
  source: ThumbSource;
}): Promise<{ ok: true; id: string; size: number; scene?: number; candidates?: number; pick?: number } | Fail> {
  // The picture under the words.
  let source = "";
  // How the source is opened: never left to ffmpeg to guess for a file that
  // came from outside (st-media.ts).
  let input: string[] = [];
  let at: number | null = null;
  let scene: number | undefined;
  let candidates: number | undefined;
  let pick: number | undefined;
  if (o.source.kind === "frame") {
    if (o.clip.status !== "ready" || !o.clip.outputPath) return { ok: false, status: 400, error: "A thumbnail can be made once the video has finished rendering." };
    source = path.join(process.cwd(), o.clip.outputPath);
    if (!fs.existsSync(source)) return { ok: false, status: 404, error: "The video file is no longer on the server." };
    const pin = clipInputArgs(source);
    const info = pin ? await probeMedia(source, pin) : null;
    if (!pin || !info || !info.duration) return { ok: false, status: 422, error: "The video file could not be read — choose a still or upload a picture instead." };
    input = pin;
    at = Math.max(0, Math.min(o.source.at, info.duration - 0.2));
  } else if (o.source.kind === "still") {
    const stills = heroStills(o.clip);
    if (!stills.length) return { ok: false, status: 409, error: "This video has no painted stills on the server — choose a frame of the video instead." };
    pick = o.source.pick % stills.length;
    source = stills[pick].abs;
    scene = stills[pick].scene;
    candidates = stills.length;
    // A film's still can be a picture its owner uploaded in the editor, kept
    // as it arrived. It is opened as the picture its bytes say it is, or not at all.
    const kind = sniffStill(source);
    if (!kind) return { ok: false, status: 422, error: "That still could not be read as a picture — choose another still, or a frame of the video." };
    input = imageInputArgs(kind);
  } else {
    const img = getGenImage(o.email, o.source.imageId);
    source = img ? path.join(process.cwd(), img.path) : "";
    if (!img || !fs.existsSync(source)) return { ok: false, status: 404, error: "That picture is no longer available — upload it again." };
    // The person's own picture: opened as the JPEG or PNG its bytes say it is,
    // and as nothing else. (An upload is only ever stored when it is one of
    // the two — storeThumbUpload — so a picture that is neither is one this
    // server made itself; it is still read from the local disk only.)
    const kind = sniffStill(source);
    input = kind ? imageInputArgs(kind) : ["-protocol_whitelist", "file"];
  }

  const id = newImageId();
  const rel = path.join("data", "renders", `img-${id}.jpg`);
  const outAbs = path.join(process.cwd(), rel);
  const jobDir = path.join(RENDERS(), `tmp-thumbc-${id}`);
  fs.mkdirSync(jobDir, { recursive: true });
  try {
    const font = channelFont(jobDir);
    if (!font) return { ok: false, status: 500, error: "The lettering could not be loaded on the server. Please tell support." };
    fs.writeFileSync(path.join(jobDir, "line.txt"), o.words, "utf8");
    const size = fitThumbSize(o.words, await textWidthAt200(run, jobDir, "line.txt", font), o.band);
    const r = await runFf(
      "ffmpeg",
      thumbComposeArgs(channelThumbArgs, { source, at, out: outAbs, font, textfile: "line.txt", size, color: o.color, band: o.band, input }),
      jobDir,
      45_000
    );
    const made = r.code === 0 && fs.existsSync(outAbs) ? await probeMedia(outAbs) : null;
    if (!made || made.width !== 1280 || made.height !== 720) {
      fs.rmSync(outAbs, { force: true });
      console.error(`[thumb-compose] ${o.clip.id} failed: ${r.timedOut ? "timeout" : r.err.slice(-300)}`);
      return {
        ok: false,
        status: r.timedOut ? 503 : 500,
        error: r.timedOut ? "The server is busy right now — try again in a minute." : "The thumbnail could not be made — try another frame or picture.",
      };
    }
    insertGenImage(o.email, id, `compose:${o.clip.id}:${o.words}`, rel);
    return { ok: true, id, size, scene, candidates, pick };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

/**
 * Keep an uploaded picture as a thumbnail candidate: JPEG or PNG by its own
 * bytes, at most 10 MB, and a picture ffprobe can really read.
 */
export async function storeThumbUpload(
  email: string,
  clipId: string,
  bytes: Buffer
): Promise<{ ok: true; id: string; width: number; height: number } | Fail> {
  if (bytes.length > THUMB_LIMITS.maxUploadBytes) return { ok: false, status: 413, error: "That picture is larger than 10 MB. Save a smaller copy and try again." };
  const ext = sniffImage(bytes);
  if (!ext) return { ok: false, status: 415, error: "Upload a JPEG or PNG picture." };
  const id = newImageId();
  const rel = path.join("data", "renders", `img-${id}.${ext}`);
  const abs = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  const info = await probeMedia(abs, imageInputArgs(ext));
  const okCodec = info && (ext === "jpg" ? info.vcodec === "mjpeg" : info.vcodec === "png");
  const bad = (status: number, error: string): Fail => {
    fs.rmSync(abs, { force: true });
    return { ok: false, status, error };
  };
  if (!info || !okCodec) return bad(415, "That file could not be read as a JPEG or PNG picture.");
  if (info.width < THUMB_LIMITS.minWidth || info.height < THUMB_LIMITS.minHeight) {
    return bad(422, "That picture is too small. Use one that is 1280x720 or larger.");
  }
  if (info.width > THUMB_LIMITS.maxSide || info.height > THUMB_LIMITS.maxSide || info.width * info.height > THUMB_LIMITS.maxPixels) {
    return bad(422, "That picture is too large to work with. Save a copy no wider than 8000 pixels.");
  }
  insertGenImage(email, id, `upload:${clipId}`, rel);
  return { ok: true, id, width: info.width, height: info.height };
}
