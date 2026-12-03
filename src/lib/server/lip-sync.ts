/**
 * Lip-sync for every speaking character, in the character's own acted voice.
 *
 * The voice a child hears is the ElevenLabs reading (the acting the series
 * was cast for) and it is never touched. For the PICTURE of a spoken line the
 * video model animates that line's own painted frame with the speaker saying
 * the words in a stock voice; that stock audio is thrown away, and the
 * picture is re-timed word by word so each mouth movement lands on the same
 * word of the real reading. Voice, timeline and captions stay exactly as
 * they were; only the picture of the beat changes, and any failure leaves
 * the beat to the ordinary animation.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { TranscriptWord } from "./db";

export interface LipLine {
  /** Script speaker tag, e.g. NAOMI or MARY. */
  speaker: string;
  /** What the speaker looks like (cast description), when known. */
  desc: string;
  /** Engine voice name of the speaker (used only to pick a stock voice). */
  voice: string | null;
  /** The spoken words, feeling tags removed. */
  say: string;
  /** Feeling tags of the line ("playfully", "awe"): the acting note. */
  tags: string[];
  /** The line's own voice file in the job folder. */
  file: string;
}

export interface WarpSegment {
  /** Source span in the generated clip, seconds. */
  a: number;
  b: number;
  /** Time multiplier for the span (2 = twice as slow). */
  f: number;
}

const enNorm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, "");

/** Share of the script's words the clip was heard to say (0..1). */
export function wordsHeard(script: string, heard: TranscriptWord[], norm: (w: string) => string = enNorm): number {
  const want = script.split(/\s+/).map(norm).filter(Boolean);
  if (!want.length) return 0;
  const pool = new Map<string, number>();
  for (const h of heard) {
    const k = norm(h.w);
    if (k) pool.set(k, (pool.get(k) ?? 0) + 1);
  }
  let hit = 0;
  for (const w of want) {
    const n = pool.get(w) ?? 0;
    if (n > 0) {
      hit++;
      pool.set(w, n - 1);
    }
  }
  return hit / want.length;
}

/**
 * The re-timing plan: which stretch of the generated clip plays at what
 * speed so the words fall where the real reading has them.
 * `lead` > 0 means hold the first frame that long before the clip starts.
 */
export function lipWarp(
  src: TranscriptWord[],
  dst: TranscriptWord[],
  srcDur: number
): { lead: number; segments: WarpSegment[] } | null {
  if (!src.length || !dst.length) return null;
  // Word-for-word anchors when both recognitions agree on the word count;
  // otherwise only the first and last word are trusted.
  const pairs: [number, number][] = [];
  if (src.length === dst.length) {
    let ls = -1;
    let ld = -1;
    for (let k = 0; k < src.length; k++) {
      if (k === 0 || (src[k].s - ls >= 0.35 && dst[k].s - ld >= 0.35)) {
        pairs.push([src[k].s, dst[k].s]);
        ls = src[k].s;
        ld = dst[k].s;
      }
    }
  } else {
    pairs.push([src[0].s, dst[0].s]);
  }
  const lastS = src[src.length - 1].e;
  const lastD = dst[dst.length - 1].e;
  const tail = pairs[pairs.length - 1];
  if (lastS - tail[0] > 0.15 && lastD - tail[1] > 0.15) pairs.push([lastS, lastD]);
  // The opening: start the clip late, or hold its first frame, so the first
  // word begins on time without stretching a silence.
  const [s0, d0] = pairs[0];
  const lead = Math.max(0, d0 - s0);
  const start = Math.max(0, s0 - d0);
  const segments: WarpSegment[] = [];
  if (s0 - start > 0.02) segments.push({ a: start, b: s0, f: 1 });
  for (let k = 1; k < pairs.length; k++) {
    const a = pairs[k - 1][0];
    const b = pairs[k][0];
    if (b - a < 0.05) continue;
    const want = (pairs[k][1] - pairs[k - 1][1]) / (b - a);
    segments.push({ a, b, f: Math.min(2.5, Math.max(0.45, want)) });
  }
  // After the last word the clip plays on only briefly, then its last frame
  // holds: left to run, the video model drifts off the painted face (build
  // 33 test: Adam's skin and features changed four seconds after his line).
  const end = Math.min(srcDur, lastS + 0.8);
  if (end - lastS > 0.05) segments.push({ a: lastS, b: end, f: 1 });
  return segments.length ? { lead, segments } : null;
}

/** The ffmpeg filter graph that applies a warp and holds the last frame. */
export function warpFilter(w: { lead: number; segments: WarpSegment[] }, total: number): string {
  const parts: string[] = [];
  const labels: string[] = [];
  w.segments.forEach((s, k) => {
    parts.push(
      `[0:v:0]trim=start=${s.a.toFixed(3)}:end=${s.b.toFixed(3)},setpts=(PTS-STARTPTS)*${s.f.toFixed(4)}[w${k}]`
    );
    labels.push(`[w${k}]`);
  });
  const lead = w.lead > 0.02 ? `tpad=start_mode=clone:start_duration=${w.lead.toFixed(3)},` : "";
  parts.push(
    `${labels.join("")}concat=n=${labels.length}:v=1:a=0,fps=30,${lead}tpad=stop_mode=clone:stop_duration=${Math.max(1, total).toFixed(2)},trim=end=${total.toFixed(2)},setpts=PTS-STARTPTS[v]`
  );
  return parts.join(";");
}

/** The words the video model is asked to act out. */
export function lipPrompt(line: LipLine, scene: string, frame: boolean): string {
  const elder = /elderly|grandmother|grandfather|old (wo)?man/i.test(line.desc);
  const manner = [
    ...new Set(line.tags),
    elder ? "slowly and warmly, an unhurried storytelling pace" : "clearly, every word distinct, not rushed",
  ].join(", ");
  const name = line.speaker.replace(/[_-]+/g, " ").trim();
  const look = line.desc ? line.desc.split(".")[0].slice(0, 170).replace(/\s+\S*$/, "") : "";
  const who = look ? `${name} (${look})` : `${name}, the character this picture is about`;
  const where = scene ? ` The scene: ${scene.slice(0, 260)}.` : "";
  const light = frame
    ? " The only light is the small clay oil lamp, its flame flickering softly; no glass, no bulbs, nothing modern."
    : " Nothing modern anywhere.";
  return (
    `Keep this exact hand-painted 2D storybook illustration: the same painted style, the same faces, clothes, place and light as the start image, nothing redrawn in 3D or made realistic, nobody added and nobody removed. Every garment, covering, hairstyle and skin tone stays exactly as painted from the first frame to the last: nothing is uncovered, nobody grows wings or anything new, and nobody touches or picks up anything they are not already holding.${where} ` +
    `One character speaks: ${who}. Everyone else in the picture only listens, mouths closed, and nobody else speaks. No voice comes from the sky or from any light. ` +
    `The speaker says, exactly, word for word, ${manner}: "${line.say}". ` +
    `Natural mouth movement matching the words, a living expression that fits the feeling, small natural head and body motion.${light} The camera holds still. No text on screen.`
  );
}

const run = (cmd: string, args: string[], cwd: string): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 180_000, maxBuffer: 1 << 26 }, (err) => resolve(!err));
  });

/**
 * Make the lip-synced clip for one beat. Returns the file name written in
 * `jobDir`, or null when anything at all goes wrong.
 */
export async function buildLipClip(opts: {
  email: string;
  jobDir: string;
  idx: number;
  stillName: string;
  beatDur: number;
  line: LipLine;
  scene: string;
  frame: boolean;
  /** A film in another language (lang.ts): its recogniser language and word fold. */
  lang?: { stt: string | null; norm: (w: string) => string };
}): Promise<string | null> {
  const { jobDir, idx, line } = opts;
  try {
    const { generateSpeakClip } = await import("./video-gen");
    const { isXaiVoice } = await import("./dialogue");
    const { transcribeMedia } = await import("./transcribe");
    const female = /\b(woman|girl|grandmother|mother|she|her|queen|maid|maiden|sister|wife|daughter|bride|lady|mary|eve|elizabeth|anna|sarah|ruth|naomi|hannah|esther|martha|miriam|rachel|rebekah|leah)\b/i.test(
      `${line.speaker} ${line.desc}`
    );
    // The video model knows fewer voices than the speech model ("aurora" and
    // "liora" are refused with a 400), and a refused voice is a lost clip.
    const stock =
      line.voice && isXaiVoice(line.voice) && !/^(aurora|liora)$/i.test(line.voice)
        ? line.voice
        : female
          ? "eve"
          : "kepler";
    const res = await generateSpeakClip({
      email: opts.email,
      startImagePath: path.join(jobDir, opts.stillName),
      prompt: lipPrompt(line, opts.scene, opts.frame),
      voiceId: stock,
      durationSec: Math.min(15, Math.ceil(line.say.length / 13 + 3)),
    });
    if (!res) {
      console.warn(`[lip] beat ${idx} (${line.speaker}): no talking clip came back (voice ${stock}) - ordinary animation instead`);
      return null;
    }
    const raw = `lipraw${idx}.mp4`;
    fs.copyFileSync(res.file, path.join(jobDir, raw));
    const heardFile = `lipraw${idx}.mp3`;
    if (!(await run("ffmpeg", ["-y", "-i", raw, "-vn", "-ac", "1", "-c:a", "libmp3lame", "-q:a", "4", heardFile], jobDir)))
      return null;
    const [heard, real] = await Promise.all([
      transcribeMedia(fs.readFileSync(path.join(jobDir, heardFile)), heardFile, "audio/mpeg", { language: opts.lang?.stt }),
      transcribeMedia(fs.readFileSync(path.join(jobDir, line.file)), line.file, "audio/mpeg", { language: opts.lang?.stt }),
    ]);
    const src = heard?.words ?? [];
    const dst = real?.words ?? [];
    // A clip that says something else, or says nothing, is not this line.
    if (src.length < 2 || dst.length < 2 || wordsHeard(line.say, src, opts.lang?.norm) < 0.7) {
      console.warn(`[lip] beat ${idx} (${line.speaker}): the clip did not say the line - ordinary animation instead`);
      return null;
    }
    const srcDur = await new Promise<number>((resolve) =>
      execFile(
        "ffprobe",
        ["-v", "error", "-select_streams", "v:0", "-show_entries", "format=duration", "-of", "csv=p=0", raw],
        { cwd: jobDir },
        (err, out) => resolve(err ? 0 : Number(String(out).trim()) || 0)
      )
    );
    const warp = srcDur > 1 ? lipWarp(src, dst, srcDur) : null;
    if (!warp) return null;
    const total = opts.beatDur + 0.6;
    const out = `lip${idx}.mp4`;
    const ok = await run(
      "ffmpeg",
      ["-y", "-i", raw, "-filter_complex", warpFilter(warp, total), "-map", "[v]", "-an",
       "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", out],
      jobDir
    );
    if (!ok || !fs.existsSync(path.join(jobDir, out)) || fs.statSync(path.join(jobDir, out)).size < 20_000) return null;
    fs.writeFileSync(
      path.join(jobDir, `lip${idx}.json`),
      JSON.stringify({ speaker: line.speaker, say: line.say, heard: src.map((w) => w.w).join(" "), words: [src.length, dst.length], warp }, null, 1)
    );
    console.log(`[lip] beat ${idx} (${line.speaker}): lip-synced to the character's own reading (${warp.segments.length} spans)`);
    return out;
  } catch (e) {
    console.warn(`[lip] beat ${idx} failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
    return null;
  }
}
