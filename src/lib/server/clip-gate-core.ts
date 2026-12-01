/**
 * Native 720p animation and the clip gate (build 47), the parts with no app
 * imports so they can be unit tested: the resolution rule and its one
 * re-request, the expectations read from a beat's DIRECTION (never from the
 * prompt's guard sentences), the deterministic checks (first frame against
 * the still, hard cuts, resolution, duration), the reading of the one vision
 * answer, the verdict, and the gate's flow — pass, else one re-roll with the
 * fault written into the prompt, else the beat's eased still.
 *
 * Spec: virafold-clip-gate + virafold-sharp-pipeline (owner's skill drafts).
 * NOT built here (later builds, hooks left in runClipGate): the region lock
 * and the camera move in post from virafold-motion-integrity, the per-still
 * gate, the rulebook, and the "eased still straight away for counts over two"
 * rule.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// ───────────────────────────── 720p ─────────────────────────────

/**
 * Every non-lip animated beat asks the animator for 720p. Proven 2026-11-30 /
 * 2026-12-01 on grok-imagine-video-1.5-lite (anim4.mjs, VRES=720p): clips came
 * back 1280x720 instead of about 736x400. Lip clips (video-1.5 with
 * reference_audios, 848x480) are NOT proven at 720p and do not send it.
 */
export const ANIM_RESOLUTION = "720p" as const;

/** At least 1280x720 in either orientation (a 9:16 film's clips are 720x1280). */
export function meetsHd(width: number, height: number): boolean {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  return long >= 1280 && short >= 720;
}

/**
 * One generation, checked for size: a clip under 1280x720 is requested ONCE
 * more; whatever the second request returns is then accepted (the caller logs
 * a warning when it is still small). A failed second request keeps the first
 * clip. `gen` returns null on failure; `dimsOf` null when the size cannot be
 * read (accepted as is — never a third request).
 */
export async function requestAtResolution<T>(
  gen: () => Promise<T | null>,
  dimsOf: (v: T) => Promise<{ width: number; height: number } | null>
): Promise<{ value: T | null; attempts: number; low: boolean; dims: { width: number; height: number } | null }> {
  const first = await gen();
  if (first === null) return { value: null, attempts: 1, low: false, dims: null };
  const d1 = await dimsOf(first);
  if (!d1 || meetsHd(d1.width, d1.height)) return { value: first, attempts: 1, low: false, dims: d1 };
  const second = await gen();
  if (second === null) return { value: first, attempts: 2, low: true, dims: d1 };
  const d2 = await dimsOf(second);
  // Keep the larger of the two; an unreadable second is taken as no better.
  if (!d2 || d2.width * d2.height < d1.width * d1.height) return { value: first, attempts: 2, low: true, dims: d1 };
  return { value: second, attempts: 2, low: !meetsHd(d2.width, d2.height), dims: d2 };
}

// ───────────────────────────── thresholds ─────────────────────────────

export const GATE = {
  /** SSIM of the clip's first frame against the still at 320x180. */
  firstSsim: 0.6,
  /** SSIM between consecutive sampled frames below this = collapsed (a cut). */
  cutSsim: 0.3,
  /** ffmpeg's scene score between ANY two consecutive frames above this = a hard cut. */
  cutScene: 0.45,
  /** The renderer slows a short clip to fit its beat by up to this much. */
  maxSlow: 1.45,
  /** The animator's longest clip. */
  maxClipSec: 15,
  /** People counts above this are a crowd: not counted. */
  crowd: 6,
  /** Stated counts above this are not checked (a crowd of a kind). */
  maxCount: 12,
} as const;

// ───────────────────────────── expectations ─────────────────────────────

/** What the beat's words lead us to expect in its clip. */
export interface GateExpect {
  /** The picture was directed with nobody in it. */
  empty: boolean;
  /** "seven sheep", "two angels" — only from positive clauses, 2..12. */
  counts: { n: number; what: string }[];
  /** The words put things in the air (rain, manna, birds flying, petals…). */
  allowRain: boolean;
  /** The words name wings. */
  allowWings: boolean;
  /** A paint-into-being shot: its first frame is unformed by design. */
  bloom: boolean;
}

const NEG = /\b(?:no|not|nobody|never|none|without|nothing|nor|neither|don't|doesn't|isn't|aren't|any)\b|n't\b/i;

/**
 * The clauses of the writer's direction that say what IS there. A clause with
 * any denial in it ("do NOT add any person", "no wings appear", "nobody
 * enters") is dropped whole: guard wording never becomes an expectation.
 * (Commit 19a0791: the still inspector read such boilerplate as a demand and
 * repainted 63 good pictures; this gate never sees the prompt at all, and
 * drops denials from the direction too.)
 */
export function positiveText(direction: string): string {
  return direction
    .split(/[.;:!?—–]|,\s/)
    .map((c) => c.trim())
    .filter((c) => c && !NEG.test(c))
    .join(". ");
}

const NUM: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  pair: 2, both: 2,
};
const IRREGULAR = new Set(["sheep", "men", "women", "children", "people", "fish", "deer", "oxen", "geese", "mice", "teeth", "folk", "cattle", "lambs"]);
/** Plural nouns that are measures or times, not things in the picture. */
const NOT_THINGS = new Set([
  "years", "days", "nights", "weeks", "months", "hours", "minutes", "seconds", "times", "cubits", "feet", "steps",
  "miles", "shekels", "inches", "metres", "meters", "yards", "paces", "chapters", "verses", "words", "seasons",
]);
const STOP = new Set(["of", "and", "or", "with", "in", "on", "at", "by", "to", "from", "the", "a", "an", "is", "are", "who", "that", "which", "as"]);

export function statedCounts(positive: string): { n: number; what: string }[] {
  const out: { n: number; what: string }[] = [];
  // The words after the number are a lookahead, so "2 camels and two angels"
  // finds both counts.
  const re = /\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|pair of|both)\s+(?=([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*){0,2}))/gi;
  for (const m of positive.matchAll(re)) {
    const raw = m[1].toLowerCase().replace(/\s+of$/, "");
    const n = /^\d+$/.test(raw) ? Number(raw) : NUM[raw];
    if (!n || n < 2 || n > GATE.maxCount) continue;
    const words = m[2].toLowerCase().split(/\s+/);
    // "five thousand people", "two hundred sheep": a crowd, not a count.
    if (/^(?:hundred|thousand|million|dozen|score)s?$/.test(words[0])) continue;
    const kept: string[] = [];
    let noun = "";
    for (const w of words) {
      if (STOP.has(w)) break;
      kept.push(w);
      if (IRREGULAR.has(w) || (w.length > 3 && /s$/.test(w) && !/ss$/.test(w))) {
        noun = w;
        break;
      }
    }
    if (!noun || NOT_THINGS.has(noun)) continue;
    const what = kept.join(" ");
    if (!out.some((c) => c.what === what)) out.push({ n, what });
  }
  return out;
}

const AIRBORNE = /\b(?:rain|rains|raining|rained|manna|snow|snows|snowing|hail|falling|falls|fall|pours?|pouring|petals|leaves|sparks|embers|confetti|flying|fly|flies|flutter|flutters|fluttering|flock|flocks|birds?|doves?|butterfl(?:y|ies)|stars?)\b/i;

export function expectationsFrom(direction: string, flags: { empty?: boolean; bloom?: boolean } = {}): GateExpect {
  const pos = positiveText(direction);
  return {
    empty: flags.empty === true,
    counts: statedCounts(pos),
    allowRain: AIRBORNE.test(pos),
    allowWings: /\bwings?\b|\bwinged\b/i.test(pos),
    bloom: flags.bloom === true,
  };
}

// ───────────────────────────── checks ─────────────────────────────

export type GateCheckId =
  | "firstFrame"
  | "cut"
  | "resolution"
  | "duration"
  | "people"
  | "counts"
  | "passThrough"
  | "faceInLight"
  | "wings"
  | "faceCovered"
  | "raining"
  | "propShape"
  | "vision";

export interface GateCheck {
  id: GateCheckId;
  ok: boolean;
  /** "fail" decides the verdict; "warn" is recorded only. */
  severity: "fail" | "warn";
  detail?: string;
}

export interface ClipMeasure {
  width: number;
  height: number;
  /** Seconds of the returned clip. */
  clipDur: number;
  /** Seconds the beat must fill. */
  beatDur: number;
  /** Seconds that were asked of the animator. */
  requestedDur: number;
  /** First frame vs the still, 320x180; null when it could not be measured. */
  firstSsim: number | null;
  /** Between consecutive sampled frames (first, 25%, 50%, 75%, last). */
  chainSsim: number[];
  /** Hard cuts found by ffmpeg's scene score over every frame; null = not measured. */
  sceneCuts?: number | null;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function deterministicChecks(m: ClipMeasure, e: GateExpect): GateCheck[] {
  const out: GateCheck[] = [];
  if (m.firstSsim === null) out.push({ id: "firstFrame", ok: true, severity: "warn", detail: "not measured" });
  else {
    const ok = m.firstSsim >= GATE.firstSsim;
    // A bloom shot starts unformed on purpose: recorded, never failed.
    out.push({ id: "firstFrame", ok, severity: e.bloom ? "warn" : "fail", detail: `ssim ${r3(m.firstSsim)}${e.bloom ? " (bloom)" : ""}` });
  }
  // Sampled-frame SSIM alone misses a cut to a similar-looking scene (natural
  // motion over a second lowers it too), so every frame's scene score counts.
  const low = m.chainSsim.length ? Math.min(...m.chainSsim) : null;
  const cuts = m.sceneCuts ?? 0;
  out.push({
    id: "cut",
    ok: (low === null || low >= GATE.cutSsim) && cuts === 0,
    severity: "fail",
    detail: [low !== null ? `lowest ssim ${r3(low)}` : "", m.sceneCuts != null ? `${cuts} scene cut(s)` : ""].filter(Boolean).join(", "),
  });
  // The animator was already asked twice for 720p (video-gen.ts): recorded only.
  out.push({ id: "resolution", ok: meetsHd(m.width, m.height), severity: "warn", detail: `${m.width}x${m.height}` });
  const covers = m.clipDur * GATE.maxSlow >= m.beatDur - 0.05;
  // A beat longer than the longest clip slowed down cannot be covered by any
  // re-roll; the renderer holds the last frame. Recorded only.
  const coverable = m.beatDur <= GATE.maxClipSec * GATE.maxSlow && m.requestedDur < GATE.maxClipSec + 0.01;
  out.push({
    id: "duration",
    ok: covers,
    severity: coverable && m.clipDur + 0.25 < m.requestedDur ? "fail" : "warn",
    detail: `clip ${r3(m.clipDur)}s for a ${r3(m.beatDur)}s beat`,
  });
  return out;
}

/** The one vision question: a contact sheet of the still and five frames. */
export function visionPrompt(e: GateExpect): string {
  const counts = e.counts.length
    ? ` "counts": one entry per item in this list, in order: ${e.counts.map((c) => `"${c.what}"`).join(", ")} — each {"what": <the item>, "n": [6 numbers: how many of it are visible in the still and in frames 1-5]}.`
    : ` "counts": [].`;
  return (
    "This contact sheet has six pictures in two rows of three. Top-left is a painted still. The other five are frames from ONE short animated clip made from that still, in reading order: top-middle is frame 1 (the first), top-right frame 2, bottom-left frame 3, bottom-middle frame 4, bottom-right frame 5 (the last). " +
    "Compare the frames with the still and with each other. Do not judge art style, lighting, colour or camera movement. Answer only JSON with these keys:" +
    ' "people": [6 numbers: how many people or human-like figures are visible in the still and in frames 1-5, counting partly visible ones];' +
    counts +
    ' "passThrough": true if in any frame a body or object passes through, merges into, sinks into or floats off another body, an object or the ground;' +
    ' "faceInLight": true if in any frame a figure or shape made of light has a face (eyes, nose or mouth);' +
    ' "wingsAppear": true if wings are visible in any frame that are not in the still;' +
    ' "faceCovered": true if a face that is visible in the still is covered, hidden by cloth or blanked out in any frame;' +
    ' "objectsRaining": true if objects fall, rain or fly through the air in the frames;' +
    ' "propShapeChange": true if a main object of the still (furniture, a boat, a manger, a bed, a door, a building, a tool) changes shape, size or number across the frames.'
  );
}

const nums = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length >= 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : null;

/** The vision answer as checks. A missing or malformed key is not a fault (best-effort). */
export function visionChecks(j: Record<string, unknown> | null, e: GateExpect): GateCheck[] {
  if (!j) return [{ id: "vision", ok: true, severity: "warn", detail: "no answer" }];
  const out: GateCheck[] = [];
  const people = nums(j.people);
  if (people) {
    const [still, ...frames] = people;
    if (e.empty) {
      const most = Math.max(...frames);
      out.push({ id: "people", ok: most === 0, severity: "fail", detail: `empty picture, frames ${frames.join("/")}` });
    } else if (still > GATE.crowd) {
      out.push({ id: "people", ok: true, severity: "warn", detail: `crowd of ${still}: not counted` });
    } else {
      const slack = still >= 4 ? 1 : 0;
      const bad = frames.filter((f) => Math.abs(f - still) > slack);
      out.push({ id: "people", ok: bad.length === 0, severity: "fail", detail: `still ${still}, frames ${frames.join("/")}` });
    }
  }
  if (e.counts.length && Array.isArray(j.counts)) {
    const answers = j.counts as { what?: unknown; n?: unknown }[];
    e.counts.forEach((c, k) => {
      const a = answers.find((x) => typeof x?.what === "string" && x.what.toLowerCase() === c.what) ?? answers[k];
      const n = nums(a?.n);
      if (!n) return;
      const [still, ...frames] = n;
      if (still !== c.n) {
        // The still itself is off: that is the picture's fault, not the clip's.
        out.push({ id: "counts", ok: true, severity: "warn", detail: `${c.what}: words say ${c.n}, still shows ${still}` });
        return;
      }
      const ok = frames.every((f) => f === c.n);
      out.push({ id: "counts", ok, severity: "fail", detail: `${c.what}: ${c.n} expected, frames ${frames.join("/")}` });
    });
  }
  const flag = (key: string, id: GateCheckId, allowed = false) => {
    if (typeof j[key] !== "boolean") return;
    const seen = j[key] === true;
    out.push({ id, ok: !seen || allowed, severity: allowed ? "warn" : "fail", ...(seen ? { detail: allowed ? "seen; the words allow it" : "seen" } : {}) });
  };
  flag("passThrough", "passThrough");
  flag("faceInLight", "faceInLight");
  flag("wingsAppear", "wings", e.allowWings);
  flag("faceCovered", "faceCovered");
  flag("objectsRaining", "raining", e.allowRain);
  flag("propShapeChange", "propShape");
  return out;
}

export function gateVerdict(checks: GateCheck[]): { pass: boolean; failing: GateCheck[] } {
  const failing = checks.filter((c) => !c.ok && c.severity === "fail");
  return { pass: failing.length === 0, failing };
}

/**
 * The re-roll's extra sentence: each failing item written as what must hold.
 * Null = a re-roll cannot help, go to the still. An EMPTY picture gets no
 * sentence about people at all (build 44: naming people is what made the
 * animator add them) — a person in an empty picture goes straight to the still.
 */
export function fixSentence(failing: GateCheck[], e: GateExpect): string | null {
  const parts: string[] = [];
  for (const c of failing) {
    switch (c.id) {
      case "people":
        if (e.empty) return null;
        parts.push("The same people as in the image stay in it the whole time: nobody enters, leaves, splits or doubles.");
        break;
      case "counts":
        for (const k of e.counts) parts.push(`Exactly ${k.n} ${k.what} the whole time.`);
        break;
      case "firstFrame":
        parts.push("The first frame is exactly the painted image, unchanged.");
        break;
      case "cut":
        parts.push("One continuous shot of this one picture: no cut, no new scene.");
        break;
      case "duration":
        parts.push("One continuous take for the full length.");
        break;
      case "passThrough":
        parts.push("Every body and object stays solid: nothing passes through, sinks into or floats off anything; feet and bodies rest on what holds them.");
        break;
      case "faceInLight":
        parts.push("A figure or face made of light stays pure featureless light: no eyes, nose or mouth ever form in it.");
        break;
      case "wings":
        parts.push("Nobody grows wings.");
        break;
      case "faceCovered":
        parts.push("Every face stays uncovered and visible exactly as painted.");
        break;
      case "raining":
        parts.push("Nothing falls or flies through the air.");
        break;
      case "propShape":
        parts.push("Every object keeps its exact shape, size and place.");
        break;
      default:
        break;
    }
  }
  const uniq = [...new Set(parts)];
  return uniq.length ? uniq.join(" ") : null;
}

// ───────────────────────────── the gate's flow ─────────────────────────────

export type GateVerdict = "pass" | "reroll-pass" | "still";

/** Stored as plan.beats[i].gate. */
export interface GateRecord {
  /** The checks of the last clip looked at. */
  checks: GateCheck[];
  verdict: GateVerdict;
  /** Clips looked at: 1, or 2 after a re-roll. */
  attempts: number;
  /** The first clip's failing items, when it failed. */
  failed?: GateCheckId[];
  /** The sentence the re-roll carried. */
  fix?: string;
  /** Vision calls spent on this beat. */
  visionCalls: number;
  /** Why the still plays, when it does. */
  why?: string;
}

export interface GateDeps {
  /** The deterministic checks of a clip file. */
  measure: (file: string) => Promise<GateCheck[]>;
  /** The one vision call; null = no answer. Called only when the deterministic checks pass. */
  look: (file: string) => Promise<Record<string, unknown> | null>;
  /** Animate again with the fix appended to the motion prompt; the new file, or null. */
  reroll: ((fix: string) => Promise<string | null>) | null;
  /**
   * LATER (virafold-motion-integrity §3): a prop fault alone gets the region
   * lock — the still's pixels composited inside the rigid props' masks —
   * instead of a re-roll. Not built; leave undefined.
   */
  regionLock?: (file: string, failing: GateCheck[]) => Promise<string | null>;
  /**
   * LATER (virafold-motion-integrity §3): the beat's camera move applied in
   * post to the accepted, locked-off clip. Not built; leave undefined.
   */
  postMove?: (file: string) => Promise<string>;
}

async function inspect(file: string, e: GateExpect, deps: GateDeps): Promise<{ checks: GateCheck[]; vision: number }> {
  const det = await deps.measure(file);
  // Cheap checks first: a clip that fails them is not worth a vision call.
  if (!gateVerdict(det).pass) return { checks: det, vision: 0 };
  const j = await deps.look(file).catch(() => null);
  return { checks: [...det, ...visionChecks(j, e)], vision: 1 };
}

/**
 * Pass; else one re-roll with the failing items written into the prompt; else
 * the beat's still (file null: the renderer's eased still motion plays).
 */
export async function runClipGate(file: string, e: GateExpect, deps: GateDeps): Promise<{ file: string | null; record: GateRecord }> {
  const accept = async (f: string) => (deps.postMove ? deps.postMove(f) : f);
  const one = await inspect(file, e, deps);
  let v = gateVerdict(one.checks);
  if (v.pass) return { file: await accept(file), record: { checks: one.checks, verdict: "pass", attempts: 1, visionCalls: one.vision } };
  const failed = v.failing.map((c) => c.id);
  if (deps.regionLock && v.failing.every((c) => c.id === "propShape")) {
    const locked = await deps.regionLock(file, v.failing).catch(() => null);
    if (locked) return { file: await accept(locked), record: { checks: one.checks, verdict: "pass", attempts: 1, failed, visionCalls: one.vision, why: "region lock" } };
  }
  const fix = fixSentence(v.failing, e);
  const still = (why: string, checks = one.checks, extra: Partial<GateRecord> = {}): { file: null; record: GateRecord } => ({
    file: null,
    record: { checks, verdict: "still", attempts: 1, failed, visionCalls: one.vision, why, ...extra },
  });
  if (fix === null) return still("no re-roll can fix this");
  if (!deps.reroll) return still("no re-roll allowed");
  const again = await deps.reroll(fix).catch(() => null);
  if (!again) return still("the re-roll failed", one.checks, { fix });
  const two = await inspect(again, e, deps);
  v = gateVerdict(two.checks);
  const visionCalls = one.vision + two.vision;
  if (v.pass) return { file: await accept(again), record: { checks: two.checks, verdict: "reroll-pass", attempts: 2, failed, fix, visionCalls } };
  return { file: null, record: { checks: two.checks, verdict: "still", attempts: 2, failed, fix, visionCalls, why: `re-roll failed: ${v.failing.map((c) => c.id).join(", ")}` } };
}

/** The film's gate cost line (plan.gate and the log). */
export interface GateStats {
  clips: number;
  passed: number;
  rerolls: number;
  rerollPassed: number;
  stills: number;
  visionCalls: number;
}

export function gateStats(records: GateRecord[]): GateStats {
  return {
    clips: records.length,
    passed: records.filter((r) => r.verdict === "pass").length,
    rerolls: records.filter((r) => r.fix !== undefined).length,
    rerollPassed: records.filter((r) => r.verdict === "reroll-pass").length,
    stills: records.filter((r) => r.verdict === "still").length,
    visionCalls: records.reduce((s, r) => s + r.visionCalls, 0),
  };
}

// ───────────────────────────── ffmpeg measuring ─────────────────────────────

function runTool(cmd: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ code: 1, out, err });
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout?.on("data", (d) => (out += String(d)));
    child.stderr?.on("data", (d) => (err += String(d)));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: 1, out, err });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out, err });
    });
  });
}

/** Width, height and duration of a local video; null when unreadable. */
export async function probeClip(abs: string): Promise<{ width: number; height: number; duration: number } | null> {
  const r = await runTool("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", abs]);
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
    const s = j.streams?.[0];
    if (!s?.width || !s?.height) return null;
    return { width: s.width, height: s.height, duration: Number(j.format?.duration ?? 0) || 0 };
  } catch {
    return null;
  }
}

/** ffmpeg's ssim filter summary ("… All:0.912345 (10.5)") → 0.912345. */
export function parseSsim(stderr: string): number | null {
  const m = /All:\s*([0-9.]+)/.exec(stderr);
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) ? v : null;
}

/** SSIM of two pictures, both scaled to w x h in grey. */
export async function ssimOf(a: string, b: string, w = 320, h = 180): Promise<number | null> {
  const r = await runTool("ffmpeg", [
    "-v", "info", "-nostats", "-i", a, "-i", b,
    "-lavfi", `[0:v]scale=${w}:${h},format=gray[a];[1:v]scale=${w}:${h},format=gray[b];[a][b]ssim`,
    "-f", "null", "-",
  ]);
  return r.code === 0 ? parseSsim(r.err) : null;
}

/** Frames whose scene score jumps past GATE.cutScene (hard cuts); null when unreadable. */
export async function sceneCuts(abs: string): Promise<number | null> {
  const r = await runTool("ffmpeg", ["-nostats", "-v", "info", "-i", abs, "-an", "-vf", `scale=160:90,select='gt(scene,${GATE.cutScene})',showinfo`, "-f", "null", "-"]);
  if (r.code !== 0) return null;
  return (r.err.match(/pts_time:/g) ?? []).length;
}

/** Sample times for five frames: first, 25%, 50%, 75%, last. */
export function sampleTimes(dur: number): number[] {
  const d = Math.max(0.1, dur);
  return [0, d * 0.25, d * 0.5, d * 0.75, Math.max(0, d - 0.1)];
}

/**
 * Measure one clip against its still. Frames land in `workDir` (the job's
 * qa folder) as `<tag>_f0..f4.png` at 480x270 (270x480 for a vertical clip)
 * and the contact sheet as `<tag>_sheet.png` for the vision call.
 */
export async function measureClip(opts: {
  clipAbs: string;
  stillAbs: string;
  workDir: string;
  tag: string;
  beatDur: number;
  requestedDur: number;
}): Promise<{ measure: ClipMeasure; frames: string[]; stillSmall: string | null } | null> {
  const p = await probeClip(opts.clipAbs);
  if (!p) return null;
  fs.mkdirSync(opts.workDir, { recursive: true });
  const vertical = p.height > p.width;
  const [W, H] = vertical ? [270, 480] : [480, 270];
  const [sw, sh] = vertical ? [180, 320] : [320, 180];
  const frames: string[] = [];
  for (const [k, t] of sampleTimes(p.duration).entries()) {
    const out = path.join(opts.workDir, `${opts.tag}_f${k}.png`);
    const r = await runTool("ffmpeg", ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", opts.clipAbs, "-frames:v", "1", "-vf", `scale=${W}:${H}`, out]);
    if (r.code === 0 && fs.existsSync(out)) frames.push(out);
  }
  const stillSmall = path.join(opts.workDir, `${opts.tag}_still.png`);
  const rs = await runTool("ffmpeg", ["-y", "-v", "error", "-i", opts.stillAbs, "-frames:v", "1", "-vf", `scale=${W}:${H}`, stillSmall]);
  const haveStill = rs.code === 0 && fs.existsSync(stillSmall);
  const firstSsim = haveStill && frames.length === 5 ? await ssimOf(frames[0], stillSmall, sw, sh) : null;
  const chainSsim: number[] = [];
  if (frames.length === 5) {
    for (let k = 1; k < 5; k++) {
      const s = await ssimOf(frames[k - 1], frames[k], sw, sh);
      if (s !== null) chainSsim.push(s);
    }
  }
  return {
    measure: {
      width: p.width,
      height: p.height,
      clipDur: p.duration,
      beatDur: opts.beatDur,
      requestedDur: opts.requestedDur,
      firstSsim,
      chainSsim,
      sceneCuts: await sceneCuts(opts.clipAbs),
    },
    frames,
    stillSmall: haveStill ? stillSmall : null,
  };
}

/** The still and five frames in two rows of three — one picture for one vision call. */
export async function contactSheet(still: string, frames: string[], out: string): Promise<string | null> {
  if (frames.length !== 5) return null;
  const r = await runTool("ffmpeg", [
    "-y", "-v", "error",
    "-i", still, ...frames.flatMap((f) => ["-i", f]),
    "-filter_complex", "[0:v][1:v][2:v]hstack=inputs=3[t];[3:v][4:v][5:v]hstack=inputs=3[b];[t][b]vstack=inputs=2",
    "-frames:v", "1", out,
  ]);
  return r.code === 0 && fs.existsSync(out) ? out : null;
}
