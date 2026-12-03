/**
 * DRAFT-CUT — the parts of the draft cut with no app imports, so they can be
 * unit tested (scripts/draft-cut.test.mjs). Spec and costs: docs/draft-cut.md.
 *
 * A draft cut (clips.draft = 1) is a script film made to judge story, pacing
 * and staging before the expensive render: the same planner, beats, final
 * voices, captions, score and mix, but every beat an eased still painted
 * once, no animation, no lip-sync, no inspector, no clip gate, no upscaling,
 * 720p, "DRAFT" burned into a corner, and never publishable by the app.
 *
 * Promotion: a draft banks every voice line it paid for in its plan folder
 * (`voices/<key>.mp3`, raw, before any voice effect). A later full render
 * queued with clips.promote_from = <draft clip id> takes each line whose
 * language, voice and exact text are unchanged from that bank instead of
 * paying for it again; the stitch, gaps and beats are computed from those
 * same files by the same code, so an unchanged script lands on the draft's
 * timing. Stills are always painted again at full quality.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The word burned into every draft, and the folder a draft banks voices in. */
export const DRAFT_MARK = "DRAFT";
export const VOICE_BANK_DIR = "voices";
export const VOICE_BANK_INDEX = "index.json";

/** A draft's canvas: 720p in the film's own orientation. */
export function draftRes(wide: boolean): { w: number; h: number } {
  return wide ? { w: 1280, h: 720 } : { w: 720, h: 1280 };
}

function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

/**
 * A complete .ass document holding only the mark: "DRAFT" in the top-right
 * corner for the whole film (captions sit at the bottom or middle, the
 * free-plan brand mark bottom-right, YouTube's badge bottom-right). libass,
 * like every other caption here — drawtext depends on fontconfig.
 */
export function draftMarkAss(res: { w: number; h: number }, durationSec: number): string {
  const short = Math.min(res.w, res.h);
  const size = Math.max(24, Math.round(short * 0.075));
  const margin = Math.max(12, Math.round(short * 0.03));
  const outline = Math.max(2, Math.round(size / 14));
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${res.w}`,
    `PlayResY: ${res.h}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // White at ~80% over a dark outline: readable on any picture, alignment 9 = top-right.
    `Style: Draft,DejaVu Sans,${size},&H30FFFFFF,&H30FFFFFF,&H40000000,&H00000000,-1,0,0,0,100,100,4,0,1,${outline},0,9,${margin},${margin},${margin},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 9,${assTime(0)},${assTime(durationSec + 5)},Draft,,0,0,0,,${DRAFT_MARK}`,
    "",
  ].join("\n");
}

/** One voice line's identity: the language, the voice asked for and the exact
 *  text handed to the speech engine. Any change makes a different key. */
export function voiceKey(lang: string, voice: string | null | undefined, text: string): string {
  return crypto
    .createHash("sha1")
    .update(JSON.stringify([String(lang || "en").toLowerCase(), voice ?? "", text]))
    .digest("hex");
}

export interface VoiceBankEntry {
  key: string;
  /** Position in the script's dialogue (-1: the whole-script narration). */
  line: number;
  speaker: string;
  voice: string | null;
  provider: string;
  chars: number;
}

export interface VoiceBank {
  /** True when this render saves or takes lines at all. */
  readonly active: boolean;
  /** The banked audio for this key from the promoted draft, or null. */
  take(key: string): Buffer | null;
  /** Save a line this render paid for (drafts only; a no-op otherwise). */
  keep(entry: VoiceBankEntry, bytes: Buffer): void;
  /** Lines taken from the bank / lines paid for, and by which engine. */
  stats(): { reused: number; paid: number; providers: Record<string, number> };
  /** Write the bank's index beside the files (drafts only). */
  flush(): void;
}

/**
 * `saveDir`: where a draft banks its lines (null: do not bank).
 * `fromDir`: the promoted draft's bank (null: nothing to take).
 * With both null every method is inert — the path every ordinary render takes.
 */
export function openVoiceBank(saveDir: string | null, fromDir: string | null): VoiceBank {
  const entries: VoiceBankEntry[] = [];
  const providers: Record<string, number> = {};
  let reused = 0;
  let paid = 0;
  const from = fromDir && fs.existsSync(fromDir) ? fromDir : null;
  return {
    active: !!saveDir || !!from,
    take(key) {
      if (!from || !/^[0-9a-f]{40}$/.test(key)) return null;
      try {
        const p = path.join(from, `${key}.mp3`);
        if (!fs.existsSync(p)) return null;
        const buf = fs.readFileSync(p);
        // The renderer's own floor for a real line of speech.
        if (buf.length < 1024) return null;
        reused++;
        return buf;
      } catch {
        return null;
      }
    },
    keep(entry, bytes) {
      paid++;
      providers[entry.provider] = (providers[entry.provider] ?? 0) + 1;
      if (!saveDir) return;
      try {
        fs.mkdirSync(saveDir, { recursive: true });
        fs.writeFileSync(path.join(saveDir, `${entry.key}.mp3`), bytes);
        entries.push(entry);
      } catch {
        /* the bank is a saving for later, never a reason to fail a render */
      }
    },
    stats() {
      return { reused, paid, providers: { ...providers } };
    },
    flush() {
      if (!saveDir || !entries.length) return;
      try {
        fs.writeFileSync(
          path.join(saveDir, VOICE_BANK_INDEX),
          JSON.stringify({ v: 1, note: "raw speech lines of a draft cut, before voice effects (docs/draft-cut.md)", lines: entries }, null, 1),
          "utf8"
        );
      } catch {
        /* as above */
      }
    },
  };
}

/** A promoted render against the draft it came from: one line for the log. */
export function promotionLine(
  draftPlan: { duration?: number; beats?: unknown[] } | null,
  now: { duration: number; beats: number },
  voices: { reused: number; paid: number }
): string {
  const head = `voices reused ${voices.reused}, paid ${voices.paid}`;
  if (!draftPlan || typeof draftPlan.duration !== "number") return `${head}; the draft's plan.json was not found, timing not compared`;
  const dBeats = Array.isArray(draftPlan.beats) ? draftPlan.beats.length : 0;
  const same = Math.abs(draftPlan.duration - now.duration) < 0.05 && dBeats === now.beats;
  return `${head}; draft ${draftPlan.duration.toFixed(2)}s / ${dBeats} beats, this render ${now.duration.toFixed(2)}s / ${now.beats} beats — ${same ? "same timing" : "TIMING DIFFERS (script, cast or voices changed since the draft)"}`;
}

// ───────────────────────────── cost ─────────────────────────────

/** Unit prices, read from model-router.ts MODELS by the caller (USD). */
export interface DraftPrices {
  /** image.generate, per still. */
  image: number;
  /** tts, per 1,000 characters. */
  ttsKchar: number;
  /** video.animate.lite at 720p, per second. */
  animLiteSec: number;
  /** video.lipsync / premium, per second. */
  animPremiumSec: number;
  /** Per animation request (measured, model-router.ts notes). */
  animRequest: number;
  /** music and sfx, per minute. */
  musicMin: number;
  sfxMin: number;
  /** llm.standard, per 1M tokens in / out; vision per 1M tokens in. */
  llmIn: number;
  llmOut: number;
  visionIn: number;
}

/** What a film is made of. `tenMinuteFilm()` is the reference shape. */
export interface FilmShape {
  voiceSeconds: number;
  spokenChars: number;
  beats: number;
  /** Character sheets and place plates painted new for this film. */
  newSheets: number;
  /** Share of stills painted a second time in a full render (bars, inspector). */
  stillRerollRate: number;
  /** Seconds animated in a full render, and how many of them are lip/premium. */
  animSeconds: number;
  premiumSeconds: number;
  premiumClips: number;
  /** Share of animated clips the clip gate has re-rolled. */
  gateRerollRate: number;
  musicMinutes: number;
  sfxMinutes: number;
  llmTokensIn: number;
  llmTokensOut: number;
  /** Vision tokens per picture or clip looked at (inspector, gate). */
  visionTokensPerLook: number;
}

/** A 10-minute widescreen premium film (animate 3), shaped on the ledger's
 *  first renders (scripts/production-ledger.csv: 95–115 beats, 500–940 s
 *  animated, 98–162 voice lines for 10–12 minutes). */
export function tenMinuteFilm(): FilmShape {
  return {
    voiceSeconds: 600,
    spokenChars: 9500,
    beats: 100,
    newSheets: 6,
    stillRerollRate: 0.15,
    animSeconds: 600,
    premiumSeconds: 80,
    premiumClips: 10,
    gateRerollRate: 0.1,
    musicMinutes: 3,
    sfxMinutes: 5,
    llmTokensIn: 150_000,
    llmTokensOut: 30_000,
    visionTokensPerLook: 4000,
  };
}

export interface CostLines {
  voice: number;
  stills: number;
  stillRerolls: number;
  inspector: number;
  animation: number;
  gate: number;
  music: number;
  planning: number;
  total: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * What a film of this shape costs in provider calls, as a draft, as a full
 * render, or as a full render promoted from a draft (its voices are free).
 * An estimate from list prices — the ledger is the truth after a render.
 */
export function estimateFilmCost(p: DraftPrices, f: FilmShape, mode: "draft" | "full" | "promoted"): CostLines {
  const full = mode !== "draft";
  const voice = mode === "promoted" ? 0 : (f.spokenChars / 1000) * p.ttsKchar;
  const stills = (f.beats + f.newSheets) * p.image;
  const stillRerolls = full ? f.beats * f.stillRerollRate * p.image : 0;
  const inspector = full ? (f.beats * (1 + f.stillRerollRate) * f.visionTokensPerLook * p.visionIn) / 1e6 : 0;
  const liteSeconds = Math.max(0, f.animSeconds - f.premiumSeconds);
  const clips = f.beats;
  const animOnce = liteSeconds * p.animLiteSec + f.premiumSeconds * p.animPremiumSec + clips * p.animRequest;
  const animation = full ? animOnce : 0;
  const gate = full
    ? (clips * (1 + f.gateRerollRate) * f.visionTokensPerLook * p.visionIn) / 1e6 +
      f.gateRerollRate * (liteSeconds * p.animLiteSec + (clips - f.premiumClips) * p.animRequest)
    : 0;
  const music = f.musicMinutes * p.musicMin + f.sfxMinutes * p.sfxMin;
  const planning = (f.llmTokensIn * p.llmIn + f.llmTokensOut * p.llmOut) / 1e6;
  const lines = { voice, stills, stillRerolls, inspector, animation, gate, music, planning };
  const total = Object.values(lines).reduce((a, b) => a + b, 0);
  return {
    voice: cents(voice),
    stills: cents(stills),
    stillRerolls: cents(stillRerolls),
    inspector: cents(inspector),
    animation: cents(animation),
    gate: cents(gate),
    music: cents(music),
    planning: cents(planning),
    total: cents(total),
  };
}
