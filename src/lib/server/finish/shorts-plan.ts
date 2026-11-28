/**
 * Shorts from a finished video (build 45) — the pure half: which moments to
 * cut, and the ffmpeg recipe that cuts them. No imports, so the tests
 * (scripts/finish-shorts-thumb.test.mjs) load this file as it is and run the
 * exact production picker and filter graph.
 *
 * Picking: when the words and their timings are known (a script film's
 * plan.json, or the transcript of an uploaded recording) a Short starts on a
 * sentence start and ends on a sentence end — never inside a word — and the
 * strongest moments win: the hook, a line that opens on a question or an
 * exclamation, the turning point. With no words, windows are spread evenly
 * over the film and moved onto the nearest silences.
 *
 * Every time here is in FILM seconds (the caller adds a plan's lead-in).
 */

export interface PickWord {
  w: string;
  s: number;
  e: number;
}
/** A scene of the film: a picture cut happens at its start and its end. */
export interface PickBeat {
  start: number;
  end: number;
  /** The writer's hook scene. */
  hook?: boolean;
}
export interface PickSilence {
  s: number;
  e: number;
}
export interface ShortWindow {
  start: number;
  end: number;
  score: number;
  /** What both ends of the cut sit on. */
  snap: "sentence" | "word" | "silence" | "even";
  /** Why this moment, in plain words (shown in the library as the clip's note). */
  why: string[];
}
export interface PickInput {
  /** Length of the film, seconds. */
  duration: number;
  /** How many Shorts were asked for (1–5). */
  count: number;
  /** The longest a Short may be (20–60). */
  seconds: number;
  words?: PickWord[] | null;
  beats?: PickBeat[] | null;
  silences?: PickSilence[] | null;
  /** Where the story turns, film seconds (a script film: ~70% of the story). */
  turn?: number | null;
}

export const SHORTS_LIMITS = { minCount: 1, maxCount: 5, minSeconds: 20, maxSeconds: 60 } as const;
export type ShortsLayout = "fit" | "fill";
export const SHORTS_LAYOUTS: readonly ShortsLayout[] = ["fit", "fill"];

/** The shortest Short worth making when up to `seconds` were asked for. */
export function minLengthFor(seconds: number): number {
  return Math.max(10, Math.round(seconds * 0.6));
}

/** A little air before the first word and after the last, never into a neighbouring word. */
const PAD_IN = 0.15;
const PAD_OUT = 0.3;
/** Two Shorts never share a frame: at least this much film between them. */
const GAP = 0.5;
const r2 = (n: number) => Math.round(n * 100) / 100;
const ENDS_SENTENCE = /[.!?…]["'”’»)\]]*$/;

interface Sentence {
  /** Index of its first and last word. */
  a: number;
  b: number;
  s: number;
  e: number;
  /** "?" / "!" / "." / "" — how it ends. */
  end: string;
  words: number;
}

function beatAt(beats: PickBeat[], t: number): number {
  for (let i = 0; i < beats.length; i++) if (t >= beats[i].start - 1e-6 && t < beats[i].end - 1e-6) return i;
  return -1;
}

/**
 * Sentences from timed words: one ends at closing punctuation, at a real
 * pause, or where the scene changes. Transcripts with no punctuation at all
 * are split on shorter pauses instead.
 */
function sentencesOf(words: PickWord[], beats: PickBeat[]): Sentence[] {
  const punctuated = words.some((w) => ENDS_SENTENCE.test(w.w));
  const pause = punctuated ? 0.8 : 0.45;
  const out: Sentence[] = [];
  let a = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    const stop =
      !next ||
      ENDS_SENTENCE.test(w.w) ||
      next.s - w.e >= pause ||
      (beats.length > 0 && beatAt(beats, w.s) !== beatAt(beats, next.s));
    if (!stop) continue;
    const m = /([.!?…])["'”’»)\]]*$/.exec(w.w);
    out.push({ a, b: i, s: words[a].s, e: w.e, end: m ? (m[1] === "…" ? "." : m[1]) : "", words: i - a + 1 });
    a = i + 1;
  }
  return out;
}

function cleanWords(words: PickWord[] | null | undefined, duration: number): PickWord[] {
  const ok = (words ?? [])
    .filter((w) => w && typeof w.w === "string" && Number.isFinite(w.s) && Number.isFinite(w.e) && w.e > w.s && w.s >= 0 && w.s < duration)
    .map((w) => ({ w: w.w, s: w.s, e: Math.min(w.e, duration) }))
    .sort((p, q) => p.s - q.s);
  // Words that overlap the one before (ASR does this) are pulled apart, so "never mid-word" can be checked.
  for (let i = 1; i < ok.length; i++) if (ok[i].s < ok[i - 1].e) ok[i - 1].e = Math.max(ok[i - 1].s + 0.01, ok[i].s);
  return ok;
}

/** Windows cut on sentences, every candidate scored; best first. */
function sentenceCandidates(inp: PickInput, words: PickWord[], beats: PickBeat[], seconds: number, minLen: number): ShortWindow[] {
  const sents = sentencesOf(words, beats);
  const fit = seconds - PAD_IN - PAD_OUT;
  const out: ShortWindow[] = [];
  const firstInBeat = new Set<number>();
  {
    let last = -2;
    sents.forEach((s, i) => {
      const b = beatAt(beats, s.s);
      if (b !== last) firstInBeat.add(i);
      last = b;
    });
  }
  for (let i = 0; i < sents.length; i++) {
    const start = sents[i].s;
    let j = -1;
    for (let k = i; k < sents.length && sents[k].e - start <= fit; k++) j = k;
    let endWord = j >= 0 ? sents[j].b : -1;
    let snap: ShortWindow["snap"] = "sentence";
    if (j < 0 || sents[j].e - start < minLen - PAD_IN - PAD_OUT) {
      // No sentence ends in reach (one very long sentence, or a short one
      // followed by a long one): end on the last whole word that fits.
      let k = sents[i].a;
      while (k + 1 < words.length && words[k + 1].e - start <= fit) k++;
      if (words[k].e - start > fit) continue;
      endWord = k;
      snap = "word";
      j = sents.findIndex((s) => s.a <= k && k <= s.b);
    }
    const end = words[endWord].e;
    const prevEnd = sents[i].a > 0 ? words[sents[i].a - 1].e : 0;
    const nextStart = endWord + 1 < words.length ? words[endWord + 1].s : inp.duration;
    const from = r2(Math.max(0, start - Math.min(PAD_IN, Math.max(0, (start - prevEnd) / 2))));
    const to = r2(Math.min(inp.duration, end + Math.min(PAD_OUT, Math.max(0, (nextStart - end) / 2))));
    const len = to - from;
    if (len < minLen || len > seconds) continue;

    const why: string[] = [];
    let score = len / seconds; // nearer the asked length is better
    const b0 = beatAt(beats, start);
    if (b0 >= 0 && beats[b0].hook && firstInBeat.has(i)) {
      score += 4;
      why.push("the hook");
    }
    if (i === 0) {
      score += 1;
      why.push("the opening line");
    }
    if (sents[i].end === "?") {
      score += 3;
      why.push("opens on a question");
    } else if (sents[i].end === "!") {
      score += 2;
      why.push("opens on an exclamation");
    }
    if (sents[i].words <= 12) score += 0.5; // a short first line lands before the swipe
    let lively = 0;
    for (let k = i + 1; k <= j; k++) if (sents[k].end === "?" || sents[k].end === "!") lively++;
    score += Math.min(2, lively * 0.5);
    if (inp.turn != null && inp.turn >= from && inp.turn <= to) {
      score += 3;
      why.push("the turning point");
    }
    if (firstInBeat.has(i) && b0 >= 0) score += 1; // starts on a picture cut
    if (snap === "word") score -= 3;
    else if (j >= 0 && (sents[j].end === "!" || sents[j].end === "?")) score += 0.5;
    let spoken = 0;
    for (let k = sents[i].a; k <= endWord; k++) spoken += words[k].e - words[k].s;
    if (spoken / len < 0.35) score -= 2; // mostly silence or music
    if (!why.length) why.push(snap === "sentence" ? "a complete thought" : "a clean stretch of speech");
    out.push({ start: from, end: to, score: r2(score), snap, why });
  }
  return out.sort((p, q) => q.score - p.score || p.start - q.start);
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end + GAP && b.start < a.end + GAP;

/**
 * Evenly spread windows moved onto silences: each starts where a silence ends
 * (speech begins) and stops where one starts, when a silence lies within reach;
 * otherwise the cut is made at the even mark. `taken` are windows already chosen.
 */
function spreadWindows(inp: PickInput, n: number, seconds: number, minLen: number, taken: ShortWindow[]): ShortWindow[] {
  const D = inp.duration;
  const sil = (inp.silences ?? [])
    .filter((x) => x && Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s)
    .map((x) => ({ s: Math.max(0, x.s), e: Math.min(D, x.e) }))
    .sort((p, q) => p.s - q.s);
  const out: ShortWindow[] = [];
  if (D <= seconds + 0.01) {
    const w: ShortWindow = { start: 0, end: r2(D), score: 0, snap: "even", why: ["the whole video"] };
    return D >= minLen && !taken.some((t) => overlaps(t, w)) ? [w] : [];
  }
  const REACH = 5;
  for (let k = 0; k < n; k++) {
    const floor = out.length ? out[out.length - 1].end + GAP : 0;
    const ideal = Math.max(floor, Math.min(D - seconds, (D * (k + 0.5)) / n - seconds / 2));
    let start = ideal;
    let startSnapped = ideal <= 0.01; // the very start of the film is a clean start
    let best = REACH;
    for (const x of sil) {
      const d = Math.abs(x.e - ideal);
      if (x.e >= floor && x.e < D - minLen && d <= best) {
        best = d;
        start = Math.max(x.s, x.e - PAD_IN, floor);
        startSnapped = true;
      }
    }
    start = Math.max(0, start);
    let end = Math.min(D, start + seconds);
    let endSnapped = end >= D - 0.01; // so is its very end
    for (const x of sil) {
      if (x.s >= start + minLen && x.s <= start + seconds - 0.05) {
        end = Math.min(x.e, x.s + PAD_OUT, start + seconds);
        endSnapped = true; // the latest one in reach wins (sorted by start)
      }
    }
    const w: ShortWindow = {
      start: r2(start),
      end: r2(end),
      score: 0,
      snap: startSnapped && endSnapped ? "silence" : "even",
      why: [startSnapped && endSnapped ? "cut between two pauses" : "an even cut"],
    };
    if (w.end - w.start < minLen || w.end - w.start > seconds + 0.001) continue;
    if (taken.some((t) => overlaps(t, w)) || out.some((t) => overlaps(t, w))) continue;
    out.push(w);
  }
  return out;
}

/**
 * A window placed without regard to the words (a fill-in on a film that has
 * some): each end that falls inside a word moves back to that word's start,
 * so the cut is still between words.
 */
function offWords(w: ShortWindow, words: PickWord[], seconds: number): ShortWindow {
  const inside = (t: number) => words.find((x) => x.s < t && x.e > t);
  const a = inside(w.start);
  const start = a ? a.s : w.start;
  let end = Math.min(w.end, start + seconds);
  const b = inside(end);
  if (b) end = b.s;
  const spoken = words.some((x) => x.s >= start && x.e <= end);
  return { ...w, start: r2(start), end: r2(end), snap: spoken ? "word" : w.snap, why: spoken ? ["a clean stretch of speech"] : w.why };
}

/**
 * The Shorts to cut, in film order. Never more than `count`; fewer when the
 * film has no room for more. Guarantees: no two windows overlap, every length
 * is within [minLengthFor(seconds), seconds], every window lies inside the
 * film, and a window cut on words starts and ends between words.
 */
export function pickShorts(inp: PickInput): ShortWindow[] {
  const D = Number(inp.duration);
  if (!Number.isFinite(D) || D <= 0) return [];
  const count = Math.max(SHORTS_LIMITS.minCount, Math.min(SHORTS_LIMITS.maxCount, Math.floor(inp.count) || 1));
  const asked = Math.max(SHORTS_LIMITS.minSeconds, Math.min(SHORTS_LIMITS.maxSeconds, Number(inp.seconds) || 30));
  const seconds = Math.min(asked, D);
  const minLen = Math.min(minLengthFor(asked), seconds);
  if (seconds < 5) return [];
  const beats = (inp.beats ?? []).filter((b) => b && Number.isFinite(b.start) && b.end > b.start);
  const words = cleanWords(inp.words, D);
  const input = { ...inp, duration: D };

  let chosen: ShortWindow[] = [];
  if (words.length >= 8) {
    const cands = sentenceCandidates(input, words, beats, seconds, minLen);
    while (chosen.length < count) {
      // Best remaining; one right beside a chosen Short counts a little less, so the set shows the film's range.
      let best: ShortWindow | null = null;
      let bestScore = -Infinity;
      for (const c of cands) {
        if (chosen.some((t) => overlaps(t, c))) continue;
        const near = chosen.some((t) => Math.min(Math.abs(c.start - t.end), Math.abs(t.start - c.end)) < seconds / 2);
        const s = c.score - (near ? 1 : 0);
        if (s > bestScore) {
          best = c;
          bestScore = s;
        }
      }
      if (!best) break;
      chosen.push(best);
    }
    if (chosen.length < count) {
      // Best-first can strand the film in gaps too short for another Short.
      // Then try one per equal stretch of the film (the best that lies wholly
      // inside each) and keep whichever way makes more.
      const zoned: ShortWindow[] = [];
      for (let k = 0; k < count; k++) {
        const z0 = (D * k) / count;
        const z1 = (D * (k + 1)) / count;
        const best = cands.find((c) => c.start >= z0 && c.end <= z1 && !zoned.some((t) => overlaps(t, c)));
        if (best) zoned.push(best);
      }
      if (zoned.length > chosen.length) chosen = zoned;
    }
  }
  if (chosen.length < count) {
    for (const w of spreadWindows(input, count, seconds, minLen, chosen)) {
      if (chosen.length >= count) break;
      chosen.push(words.length ? offWords(w, words, seconds) : w);
    }
  }
  // Belt and braces: nothing leaves here that breaks the guarantees.
  const safe: ShortWindow[] = [];
  for (const w of chosen.sort((p, q) => p.start - q.start)) {
    const len = w.end - w.start;
    if (w.start < 0 || w.end > D + 0.001 || len < minLen - 0.001 || len > seconds + 0.001) continue;
    if (safe.some((t) => t.end > w.start)) continue;
    safe.push(w);
  }
  return safe;
}

/** `silence_start` / `silence_end` lines of ffmpeg's silencedetect, as intervals. */
export function parseSilences(stderr: string, duration: number): PickSilence[] {
  const out: PickSilence[] = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    const t = Math.max(0, Number(m[2]));
    if (m[1] === "start") open = t;
    else if (open !== null) {
      if (t > open) out.push({ s: open, e: Math.min(duration, t) });
      open = null;
    }
  }
  if (open !== null && duration > open) out.push({ s: open, e: duration });
  return out;
}

// ---- The cut -------------------------------------------------------------------

/**
 * The free-plan mark, as the clip renderer draws it (render.ts withWatermark:
 * libass, bottom right, 2.4% of the height) on the 1080x1920 canvas.
 */
export function shortsWatermarkAss(durationSec: number): string {
  const t = (sec: number) => {
    const cs = Math.round(Math.max(0, sec) * 100);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
  };
  return (
    "[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\n\n[V4+ Styles]\n" +
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n" +
    "Style: WM,DejaVu Sans,46,&H50FFFFFF,&H50FFFFFF,&H60000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,3,23,23,23,1\n\n[Events]\n" +
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
    `Dialogue: 1,${t(0)},${t(durationSec + 1)},WM,,0,0,0,,virafold.ai\n`
  );
}

/**
 * The picture graph for one Short, 1080x1920 at 30 fps.
 *  fit  — the whole frame across the width, over a blurred, darkened copy of
 *         itself (burned-in captions stay whole). The blur is made on a
 *         quarter-size copy: the same look for a fraction of the CPU.
 *  fill — the centre of the frame, cropped to 9:16.
 * `assFile` (a file name in the job folder) draws the free-plan mark. No other
 * text is ever drawn.
 */
export function shortsFilter(layout: ShortsLayout, assFile?: string | null): string {
  const tail = `setsar=1${assFile ? `,ass=${assFile}` : ""},format=yuv420p[v]`;
  if (layout === "fill") {
    return `[0:v]fps=30,crop='min(iw,ih*9/16)':ih:(iw-ow)/2:0,scale=1080:1920:flags=lanczos,${tail}`;
  }
  return (
    `[0:v]fps=30,split=2[bg][fg];` +
    `[bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=6:2,scale=1080:1920:flags=bilinear,eq=brightness=-0.18[b];` +
    `[fg]scale=1080:-2:flags=lanczos[f];` +
    `[b][f]overlay=(W-w)/2:(H-h)/2,${tail}`
  );
}

/**
 * ffmpeg arguments that cut one Short. The sound is re-encoded and otherwise
 * left alone (its loudness is the film's), with a few hundredths of a second
 * of fade at each end so the cut never clicks.
 */
export function shortsArgs(o: {
  src: string;
  out: string;
  start: number;
  end: number;
  layout: ShortsLayout;
  hasAudio: boolean;
  assFile?: string | null;
  /** Arguments that pin how the film is opened (st-media.ts clipInputArgs): as MP4, from the local disk. */
  input?: readonly string[];
}): string[] {
  const len = Math.max(1, o.end - o.start);
  const args = [
    "-y", "-v", "error", "-ss", o.start.toFixed(2), "-t", len.toFixed(2), ...(o.input ?? []), "-i", o.src,
    "-filter_complex", shortsFilter(o.layout, o.assFile), "-map", "[v]",
  ];
  if (o.hasAudio) {
    args.push(
      "-map", "0:a:0",
      "-af", `afade=t=in:d=0.04,afade=t=out:st=${Math.max(0, len - 0.12).toFixed(2)}:d=0.12`,
      "-c:a", "aac", "-b:a", "160k", "-ar", "48000" // channels as the film has them: an up-mix would change the level
    );
  } else args.push("-an");
  args.push(
    "-t", len.toFixed(2), "-r", "30",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
    "-threads", "2", "-movflags", "+faststart", o.out
  );
  return args;
}
