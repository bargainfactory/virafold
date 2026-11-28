/**
 * Documentary scene planning for script-videos.
 *
 * Instead of one AI image + identical slow zoom per beat (the "AI feel"),
 * each narration beat is classified and rendered in the style that fits it:
 *   - stat  → a typographic big-number card (drawbox/drawtext, campaign-04 style)
 *   - chart → horizontal bars drawn from numbers IN the narration
 *   - list  → a titled bullet card
 *   - quote → a large pull-quote card
 *   - image → AI imagery with rotating documentary art direction
 *
 * Honesty is enforced mechanically: any number on a stat or chart card must
 * appear verbatim in that beat's narration, or the scene is downgraded to
 * imagery. The planner can suggest; it cannot invent.
 *
 * Slide rendering uses ffmpeg drawtext (Linux server only — segfaults on the
 * Windows dev ffmpeg; the whole render worker already runs server-side).
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { llmComplete } from "./generate";
import { sceneMood } from "./music";

export interface SceneBar {
  label: string;
  value: number;
}

export interface Scene {
  kind: "image" | "stat" | "chart" | "list" | "quote" | "broll";
  text: string;
  dur: number;
  imageSubject?: string;
  /** Stock-footage search phrase (concrete, filmable) for b-roll scenes. */
  brollQuery?: string;
  stat?: { value: string; label: string };
  chart?: { title: string; bars: SceneBar[] };
  list?: { title: string; items: string[] };
  quote?: string;
}

const FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const BG = "0x0b0714";
const PURPLE = "0xa855f7";
const BLUE = "0x3b82f6";
const WHITE = "0xf5f3ff";
const MUTED = "0x9d94b8";

/** Rotating art direction so consecutive image beats never look alike. */
const IMAGE_STYLES = [
  "documentary photograph, 35mm film still, natural window light, muted colors with a violet cast",
  "editorial magazine illustration, textured risograph print style, deep purple and electric blue inks",
  "archival photo aesthetic, high-contrast monochrome with a subtle purple duotone, film grain",
  "macro detail photograph, shallow depth of field, moody studio lighting, cool blue accents",
  "overhead documentary shot of a real workspace, cinematic haze, practical lights",
];

export function imagePromptFor(subject: string, index: number): string {
  const style = IMAGE_STYLES[index % IMAGE_STYLES.length];
  return `${style}; depicting ${subject}. Vertical 9:16 composition, realistic and grounded, absolutely no text or letters or words or logos, no watermark.`;
}

// --- Visual styles (Animation Studio) ---
//
// Preset-driven looks in the Higgsfield mold: each style bakes its own art
// direction AND its own camera/motion language, so creators pick a style
// instead of writing prompts. `castSheet` styles get OpenArt-style character
// consistency — one character described once, injected into every scene.

export interface VideoStyle {
  key: string;
  /** Full image prompt for a beat (replaces the documentary rotation). */
  /** pos = the beat's position in the film (0..1) — styles that grade their
   *  palette across the story arc use it; index-rotation otherwise. */
  imagePrompt: (subject: string, index: number, cast?: string, pos?: number) => string;
  /** Motion prompt for AI animation of this style's stills. */
  motionPrompt: (subject: string) => string;
  /** Real stock footage clashes with drawn/graphic styles. */
  allowBroll: boolean;
  /** Branded data cards fit explainers, break cartoons. */
  allowCards: boolean;
  /** Generate a recurring-character sheet for visual continuity. */
  castSheet: boolean;
}

const NO_TEXT = "absolutely no text or letters or words or logos, no watermark";

// Cinematic director rotations: shot framing per beat index, camera move per
// beat subject — a deterministic shot list.
const CINE_FRAMING = [
  "wide establishing shot",
  "intimate close-up",
  "medium shot at eye level",
  "extreme detail macro shot",
  "low-angle hero shot",
];
const CINE_MOVES = [
  "slow dolly push-in",
  "gentle lateral tracking move",
  "slow pull-back reveal",
  "subtle handheld drift",
  "slow rising crane move",
];

const CARTOON_LOOKS = [
  "warm golden-hour palette, soft rim lighting",
  "cool evening palette, glowing accents",
  "bright daylight palette, crisp shadows",
];

// Cartoon shot list: framing rotates per beat like a storyboard, so a feature
// cut has planned visual variety (wide → close → low angle) instead of a wall
// of identical mediums. Deterministic by index — stills stay cacheable.
const CARTOON_FRAMING = [
  "wide establishing shot",
  "medium shot at character eye level",
  "intimate close-up on the emotional beat",
  "low-angle wonder shot",
  "three-quarter view drawing the eye into the scene",
];

export const VIDEO_STYLES: Record<string, VideoStyle> = {
  cartoon: {
    key: "cartoon",
    // Structured like a feature-film shot brief — subject & design, emotion,
    // camera, lighting, render finish — which is what the image model rewards.
    // Style language is descriptive only (no studio names), identical phrases
    // every scene for series consistency.
    imagePrompt: (subject, index, cast, pos) => {
      // Act-aware color journey: the palette follows the story's arc like a
      // feature's color script — golden-hour warmth to open and close (the
      // fireside bookends), bright daylight through the adventure, cooling
      // into evening as the story gathers toward its lesson. Index-rotation
      // stays the fallback for clips rendered without a position.
      const look =
        pos === undefined
          ? CARTOON_LOOKS[index % CARTOON_LOOKS.length]
          : pos < 0.18 || pos >= 0.8
            ? CARTOON_LOOKS[0]
            : pos < 0.55
              ? CARTOON_LOOKS[2]
              : CARTOON_LOOKS[1];
      // "Hand-painted 2D" leads the prompt — a "feature film" opener primes
      // the model toward 3D renders and the style drifts shot to shot.
      return `Hand-painted 2D storybook cartoon illustration, flat painterly animation style (never 3D render): ${CARTOON_FRAMING[index % CARTOON_FRAMING.length]}, soft rounded appealing shapes, characters with large expressive eyes and bright catchlights, one clear emotion readable in every pose, ${look}, soft warm three-point lighting with gentle rim light and soft shadows, subtle volumetric glow around light sources, warm family-film color grade; depicting ${subject}.` +
      (cast
        ? ` Recurring characters present in THIS scene — keep each one's design EXACTLY the same as in every other scene where they appear: ${cast}.`
        : "") +
      ` Show only the people and things this scene describes — no mascots, no invented animal companions, no extra recurring characters. Each character appears EXACTLY ONCE in the frame: never two copies of the same person, the same child, or the same lamb. Vertical 9:16 composition, ${NO_TEXT}.`;
    },
    // Image-to-video rule: describe motion, emotion and ONE camera move only —
    // never re-describe the scene the still already fixes. The camera's
    // character follows the scene's mood, same signal the score reads.
    motionPrompt: (subject) => {
      const mood = sceneMood(subject);
      // Camera v3 vocabulary: the narration's own words pick award moves
      // before the mood fallback — overhead descents for the divine gaze,
      // pull-back reveals for scale, face push-ins for realizations, rack
      // focus for small-object moments, strong parallax on journeys.
      const cam =
        /\b(he saw (them|him|her)|god (saw|watched|remember)|looked down (from|on)|from (far )?above)\b/i.test(subject)
          ? "a slow overhead descent, a God's-eye view drifting gently downward over the scene"
          : /\b(five thousand|whole (city|crowd|hillside|valley)|stretched (from|across)|thousands upon thousands)\b/i.test(subject)
            ? "a slow pull-back reveal, starting close and widening until the full scale of the scene fills the frame"
            : /\b(gasped|stared|amazed|astonish|realiz|eyes (went|grew|widened)|could not believe|froze)\b/i.test(subject)
              ? "a slow, committed push-in on the character's face as the realization lands"
              : /\b(coins?|bread|loaves|stones?|lamp|cup|seed|leaf)\b.*\b(hand|palm|close|held)\b/i.test(subject)
                ? "a gentle rack focus, pulling focus from the small object in the foreground to the scene behind it"
                : mood === "tension" || mood === "storm"
                  ? "a slow, creeping push-in with the faintest handheld sway"
                  : mood === "sorrow"
                    ? "a slow, mournful drift that settles into stillness"
                    : mood === "joy"
                      ? "a buoyant, gently drifting camera"
                      : mood === "majesty"
                        ? "a stately, slowly rising wide move"
                        : mood === "wonder"
                          ? "a gentle rising crane move"
                          : mood === "travel"
                            ? "a steady lateral tracking move following the journey, with strong parallax — the foreground passing faster than the distant background"
                            : mood === "night"
                              ? "an almost-still camera that barely breathes"
                              : "a slow, gentle push-in";
      // The classic principles, named (Williams / Thomas & Johnston): every
      // large action telegraphs with a small opposite preparation; nothing
      // stops all at once; motion travels on arcs; walkers carry weight.
      const walk = /\b(walk|journey|traveled?|road|set out|marched|climbed)\b/i.test(subject)
        ? " Walking figures carry real weight — each step shifts the body, the head gently rising and falling."
        : "";
      return `One clear emotional performance beat: ${subject}. The character's feeling leads the motion — the eyes decide first, then brows and posture follow naturally. Every large action begins with a small opposite preparation: a settle before the turn, an inhale before the shout, a crouch before the leap. Movement travels on gentle arcs, never straight lines; when a body stops, hair, cloth and ears settle a beat later — nothing stops all at once. Gentle character movement with soft bouncy secondary motion and slow background parallax.${walk} One camera move only: ${cam}. Keep the exact same art style, character designs, lighting and framing. Add no new characters, no new objects, no text.`;
    },
    allowBroll: false,
    allowCards: false,
    castSheet: true,
  },
  explainer: {
    key: "explainer",
    imagePrompt: (subject, _index, cast) =>
      `Flat vector explainer-video illustration: minimal modern infographic style, simple geometric shapes, clean composition, deep indigo background with violet and electric-blue accents; depicting ${subject}.` +
      (cast ? ` Recurring mascot character (EXACT same design in every scene): ${cast}.` : "") +
      ` Vertical 9:16 composition, ${NO_TEXT}.`,
    motionPrompt: (subject) =>
      `Smooth explainer-video motion for ${subject}: flat vector elements glide and float gently, subtle looping movement, steady locked camera. Keep the flat vector style exactly. Add no new elements, no text.`,
    allowBroll: false,
    allowCards: true,
    castSheet: false,
  },
  ugc: {
    key: "ugc",
    // The persona image replaces generation for UGC beats; this prompt only
    // serves the rare fallback where a beat has no persona frame.
    imagePrompt: (subject) =>
      `Photorealistic UGC creator-style shot, person facing the camera, natural smartphone look; depicting ${subject}. Vertical 9:16 composition, ${NO_TEXT}.`,
    motionPrompt: () =>
      "The same person speaking directly to the camera: natural mouth movement while talking, small hand gestures, subtle head motion and blinking. Keep the person's identity, outfit, framing, and background EXACTLY the same. No new people, no new objects, no text.",
    allowBroll: false,
    allowCards: false,
    castSheet: false,
  },
  cinematic: {
    key: "cinematic",
    // Director pass: framing and camera move rotate per beat the way a shot
    // list would — wide establisher, close-up, detail, low angle — so the cut
    // has planned variety instead of five identical dolly push-ins.
    imagePrompt: (subject, index) => {
      const framing = CINE_FRAMING[index % CINE_FRAMING.length];
      const grade = index % 2 === 0 ? "warm highlights and teal shadows" : "cool moonlit tones";
      return `Cinematic film still, ${framing}, anamorphic feel, dramatic motivated lighting, shallow depth of field, rich filmic color grade with ${grade}; depicting ${subject}. Vertical 9:16 composition, photorealistic, ${NO_TEXT}.`;
    },
    // Deterministic per subject (NOT random) so the animation cache still
    // dedups re-renders of the same beat.
    motionPrompt: (subject) =>
      `One camera move only — ${CINE_MOVES[subject.length % CINE_MOVES.length]} — on ${subject}, with soft parallax and natural ambient motion; any visible emotion plays through subtle performance, not action. Preserve the scene exactly; no new objects, no people appearing, no text.`,
    allowBroll: true,
    allowCards: true,
    castSheet: false,
  },
};

export function getVideoStyle(key: string | null | undefined): VideoStyle | null {
  return key ? (VIDEO_STYLES[key] ?? null) : null;
}

const CAST_SCHEMA = {
  type: "object",
  properties: { character: { type: "string" } },
  required: ["character"],
  additionalProperties: false,
};

const STORY_CAST_SCHEMA = {
  type: "object",
  properties: {
    characters: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          design: { type: "string" },
          aliases: { type: "array", items: { type: "string" } },
        },
        required: ["name", "design", "aliases"],
        additionalProperties: false,
      },
    },
  },
  required: ["characters"],
  additionalProperties: false,
};

/** One recurring story character: design pinned once, matched to beats by
 *  name/alias in code — never left to the image model's judgment. */
export interface StoryCastChar {
  name: string;
  design: string;
  aliases: string[];
}

/**
 * Recurring STORY characters for narrated tales with a frame/story split: the
 * people inside the story being told, designed ONCE and injected into every
 * story illustration — so the tale's hero wears the same face in scene 3 and
 * scene 60, exactly like the frame cast does around the lamp.
 */
export async function storyCastFor(title: string, script: string): Promise<StoryCastChar[] | null> {
  const res = await llmComplete(
    [
      "From this narrated screenplay, pick the 1-4 MAIN recurring characters of the STORY BEING TOLD — the tale's own world. Exclude the storyteller and listeners who frame the tale, the narrator, and one-scene extras.",
      "A recurring GROUP counts as ONE entry when the story keeps returning to it (a ship's crew, 'the disciples', an army, the brothers): give the group one collective design ('twelve bearded Galilean fishermen in earth-tone robes and head-wraps') and aliases like 'the disciples', 'the men', 'the crew' — otherwise every scene invents a different crowd.",
      "For each, give: name (exactly as the script calls them); design — a concrete visual description under 35 words: age, build, hair, skin tone, clothing with specific colors, one distinctive feature, period-appropriate to the story's setting; and aliases — 2-6 OTHER phrases the narration uses to refer to this character (e.g. 'the giant', 'the king', 'the shepherd boy'). Aliases must be phrases that unambiguously mean THIS character in THIS story — never a word that could mean someone else.",
      "KINSHIP AND ROLE ALIASES ARE MANDATORY: narration constantly says 'the father', 'his son', 'the boy', 'the mother', 'his wife', 'the old man' instead of a name — scan the script for every such phrase and list each as an alias of the one character it means in this story. A missed kinship alias makes the painter invent a stranger for that scene.",
      "Describe ONLY the character's appearance and clothing — never held objects, carried items, props, or actions (a 'clutching coins' detail would wrongly appear in every single scene).",
      "State each character's AGE explicitly and concretely at the age they are DURING the story's main events (e.g. 'an elderly man of about eighty with white hair', 'a boy of about ten') — age drift between scenes is the most jarring failure, so the stated age must hold for every scene.",
      "Make every design VISUALLY DISTINCT from the others: different clothing colors and silhouettes, so no two characters could ever be mistaken for each other. A king must read as a king (crown or circlet, royal colors), never as a soldier or a giant.",
      "Historical accuracy for biblical and ancient Near-Eastern stories: describe people with warm tan, sun-browned Middle-Eastern skin tones. If Jesus appears, describe Him reverently and consistently: tall — six feet two, standing clearly taller than those around Him — a deep warm tan, sun-browned Middle-Eastern complexion, long dark wavy hair and beard, simple robes, a calm and kind face.",
      "Only characters that actually appear in the script. If the tale has no recurring character, return an empty list.",
      "AUTHORITATIVE PROFILES: if the script contains '# CAST' production-note lines (lines starting with #), those profiles are the writer's own scripture-grounded designs — derive each character's design and aliases FROM them verbatim where given, condensing to the word limit; never contradict them.",
    ].join("\n"),
    `Title: ${title}\n\nScript:\n${script.slice(0, 8000)}`,
    STORY_CAST_SCHEMA as unknown as Record<string, unknown>,
    { tier: "standard", maxTokens: 700, context: "story-cast" }
  );
  if (!res) return null;
  try {
    const parsed = JSON.parse(res.text) as { characters: StoryCastChar[] };
    if (!Array.isArray(parsed.characters) || parsed.characters.length === 0) return null;
    return parsed.characters.slice(0, 4).map((c) => ({
      name: String(c.name || "").trim(),
      design: String(c.design || "").trim(),
      aliases: Array.isArray(c.aliases) ? c.aliases.map((a) => String(a).trim()).filter(Boolean) : [],
    })).filter((c) => c.name && c.design);
  } catch {
    return null;
  }
}

/**
 * OpenArt-style consistency, approximated at the prompt level: one recurring
 * character described once, repeated verbatim in every scene prompt. Null on
 * any failure — scenes still render, just without a shared protagonist.
 */
export async function castSheetFor(title: string, script: string): Promise<string | null> {
  const res = await llmComplete(
    [
      "Invent ONE recurring main character for an animated short telling this story.",
      "Return a purely VISUAL description (max 40 words): kind of character, build, outfit, 2-3 signature colors, one distinctive accessory.",
      "No name, no backstory, no camera directions — only what they look like.",
    ].join("\n"),
    `Title: ${title}\n\nScript:\n${script.slice(0, 1500)}`,
    CAST_SCHEMA as unknown as Record<string, unknown>,
    { tier: "standard", maxTokens: 200, context: "cast-sheet" }
  );
  if (!res) return null;
  try {
    const parsed = JSON.parse(res.text) as { character?: unknown };
    const c = typeof parsed.character === "string" ? parsed.character.trim() : "";
    return c.length > 10 ? c.slice(0, 300) : null;
  } catch {
    return null;
  }
}

/**
 * Fit a planned scene list to a style's constraints: kinds the style can't
 * carry are downgraded to imagery, never dropped.
 */
export function constrainScenes(scenes: Scene[], style: VideoStyle): Scene[] {
  return scenes.map((s) => {
    if (s.kind === "broll" && !style.allowBroll) {
      return { ...s, kind: "image" as const, imageSubject: s.imageSubject ?? s.brollQuery ?? s.text.slice(0, 120) };
    }
    if (!style.allowCards && (s.kind === "stat" || s.kind === "chart" || s.kind === "list" || s.kind === "quote")) {
      return { ...s, kind: "image" as const, imageSubject: s.imageSubject ?? s.text.slice(0, 120) };
    }
    return s;
  });
}

// --- Planning ---

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["image", "stat", "chart", "list", "quote", "broll"] },
          imageSubject: { type: "string" },
          brollQuery: { type: "string" },
          statValue: { type: "string" },
          statLabel: { type: "string" },
          chartTitle: { type: "string" },
          chartBars: {
            type: "array",
            items: {
              type: "object",
              properties: { label: { type: "string" }, value: { type: "number" } },
              required: ["label", "value"],
            },
          },
          listTitle: { type: "string" },
          listItems: { type: "array", items: { type: "string" } },
          quote: { type: "string" },
        },
        required: ["kind"],
      },
    },
  },
  required: ["scenes"],
} as const;

/** Every digit-string on a data card must literally appear in the narration. */
function numbersAppearIn(text: string, candidates: string[]): boolean {
  const hay = text.replace(/,/g, "");
  return candidates.every((c) => {
    const nums = String(c).replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? [];
    return nums.every((n) => hay.includes(n));
  });
}

function deterministicScene(beat: { text: string; dur: number }, i: number): Scene {
  const m = beat.text.match(/(\$?\d[\d,]*(?:\.\d+)?\s*(?:%|percent|x|k|K|M)?)/);
  // A beat built around one clear number becomes a stat card; the label is
  // the sentence it lives in, trimmed.
  if (m && m[1].replace(/\D/g, "").length >= 2) {
    const sentence =
      beat.text.split(/(?<=[.!?])\s+/).find((s) => s.includes(m[1])) ?? beat.text;
    return {
      kind: "stat",
      text: beat.text,
      dur: beat.dur,
      stat: { value: m[1].trim(), label: sentence.trim().slice(0, 120) },
    };
  }
  return {
    kind: "image",
    text: beat.text,
    dur: beat.dur,
    imageSubject: beat.text.slice(0, 120),
  };
}

const STORY_PROPS_SCHEMA = {
  type: "object",
  properties: {
    props: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          keywords: { type: "array", items: { type: "string" } },
          design: { type: "string" },
        },
        required: ["name", "keywords", "design"],
        additionalProperties: false,
      },
    },
  },
  required: ["props"],
  additionalProperties: false,
};

/**
 * Recurring STORY objects/places (a ship, an ark, a den, an inn) designed
 * ONCE per film — the object-continuity lock. Injected into every beat whose
 * narration mentions them, so the ship that leaves the harbor is the same
 * ship the crew rows and the same ship the hero is thrown from (a real
 * failure: one film drew four different vessels).
 */
export async function storyPropsFor(
  title: string,
  script: string
): Promise<{ name: string; keywords: string[]; design: string }[] | null> {
  const res = await llmComplete(
    [
      "From this narrated screenplay, pick up to 3 recurring OBJECTS or PLACES of the story being told that appear in several scenes (a ship, an ark, a pit, a den, an inn, a tree). Skip anything that appears only once and skip people and animals.",
      "For each give: name; keywords — 3-6 lowercase words/phrases from the script that signal the object is in a scene (e.g. for a ship: ship, deck, sail, hold, overboard); design — a concrete visual description under 30 words that PINS the object's look and SCALE (size relative to people, color, materials, distinctive features, mast/sail count if a vessel).",
      "SCALE must be stated AGAINST A PERSON, concretely — 'large enough to hold thirteen men', 'its first branch at twice a man's height', 'the opening taller than a man' — because without a human anchor every scene re-invents the size.",
      "The design must stay true for the whole story — if the object is large (a ship, an ark), say LARGE and state it clearly so no scene shrinks it.",
    ].join("\n"),
    `Title: ${title}\n\nScript:\n${script.slice(0, 6000)}`,
    STORY_PROPS_SCHEMA as unknown as Record<string, unknown>,
    { tier: "standard", maxTokens: 500, context: "story-props" }
  );
  if (!res) return null;
  try {
    const parsed = JSON.parse(res.text) as { props: { name: string; keywords: string[]; design: string }[] };
    if (!Array.isArray(parsed.props) || parsed.props.length === 0) return null;
    return parsed.props.slice(0, 3).map((p) => ({
      name: String(p.name).slice(0, 40),
      keywords: (p.keywords ?? []).slice(0, 6).map((k) => String(k).toLowerCase()),
      design: String(p.design).slice(0, 220),
    }));
  } catch {
    return null;
  }
}

/** The scene plan's reply cap for a film of `n` beats: 45 tokens a scene + 400, 1800–8000. */
export function sceneCapFor(n: number): number {
  return Math.min(8000, Math.max(1800, Math.round(n * 45 + 400)));
}

export async function planScenes(
  beats: { text: string; dur: number }[],
  title: string
): Promise<Scene[]> {
  const fallback = beats.map(deterministicScene);
  const res = await llmComplete(
    [
      "You are the art director of a short documentary. For each narration beat, choose the visual that makes it land:",
      "- stat: the beat centers on ONE number → statValue (the number exactly as spoken, e.g. \"87\" or \"$49\" or \"30+\") + statLabel (short phrase, max 8 words).",
      "- chart: the beat compares 2-4 numbers → chartTitle + chartBars [{label (max 3 words), value (number)}]. ONLY numbers spoken in the beat.",
      "- list: the beat enumerates 2-4 concrete steps/items → listTitle + listItems (max 5 words each).",
      "- quote: the beat is one punchy declarative line worth reading on screen → quote (the line, max 12 words, verbatim or lightly trimmed).",
      "- broll: the beat describes a real-world activity, place, or object that stock footage definitely has (someone typing, rain on a window, a busy street, pouring coffee) → brollQuery: a 2-5 word stock-footage search phrase, concrete and literal.",
      "- image: everything else → imageSubject: a concrete, filmable subject (max 12 words), literal not abstract — a person doing something, an object, a place. Never 'abstract concept of growth'. The subject must restate what THIS beat's narration itself describes — never a subject the narration doesn't mention. When the narration dwells on a small object (coins, bread, stones, a lamp), make the subject an extreme close-up detail shot of that object.",
      "HARD RULE: every number you output must appear verbatim in that beat's narration. Never invent or round numbers.",
      "HARD RULE — story chronology: the beats are in story order, and each subject may only show what has ALREADY happened by that beat. Nobody is wounded before the attack, rescued before the rescue, or present after they have left; an object under construction is not finished early. When a beat's narration is ambiguous, match the state set by the beats before it.",
      "Return scenes in the same order and count as the beats. Vary the kinds — a run of three identical kinds is a failure unless the narration demands it.",
    ].join("\n"),
    `Video title: ${title}\n\nNarration beats:\n${beats
      .map((b, i) => `${i + 1}. ${b.text}`)
      .join("\n")}`,
    PLAN_SCHEMA as unknown as Record<string, unknown>,
    // About 45 tokens a scene: a flat 1800 cut S1E05's 118-scene plan short
    // (o=1800), and every subject fell back to a slice of raw text (build 44).
    { tier: "standard", maxTokens: sceneCapFor(beats.length), context: "scene-plan" }
  );
  if (!res) return fallback;

  try {
    const parsed = JSON.parse(res.text) as {
      scenes: {
        kind: string;
        imageSubject?: string;
        brollQuery?: string;
        statValue?: string;
        statLabel?: string;
        chartTitle?: string;
        chartBars?: SceneBar[];
        listTitle?: string;
        listItems?: string[];
        quote?: string;
      }[];
    };
    if (!Array.isArray(parsed.scenes) || parsed.scenes.length !== beats.length) {
      return fallback;
    }
    return parsed.scenes.map((s, i) => {
      const base = { text: beats[i].text, dur: beats[i].dur };
      switch (s.kind) {
        case "stat":
          if (s.statValue && s.statLabel && numbersAppearIn(base.text, [s.statValue])) {
            return { kind: "stat", ...base, stat: { value: s.statValue, label: s.statLabel } };
          }
          break;
        case "chart": {
          const bars = (s.chartBars ?? []).slice(0, 4);
          if (
            s.chartTitle &&
            bars.length >= 2 &&
            numbersAppearIn(base.text, bars.map((b) => String(b.value)))
          ) {
            return { kind: "chart", ...base, chart: { title: s.chartTitle, bars } };
          }
          break;
        }
        case "list": {
          const items = (s.listItems ?? []).slice(0, 4);
          if (s.listTitle && items.length >= 2) {
            return { kind: "list", ...base, list: { title: s.listTitle, items } };
          }
          break;
        }
        case "quote":
          if (s.quote && s.quote.length <= 90) {
            return { kind: "quote", ...base, quote: s.quote };
          }
          break;
        case "broll":
          if (s.brollQuery && s.brollQuery.trim().length >= 3) {
            return {
              kind: "broll",
              ...base,
              brollQuery: s.brollQuery.trim().slice(0, 60),
              imageSubject: s.brollQuery.trim().slice(0, 120), // fallback art
            };
          }
          break;
      }
      return {
        kind: "image",
        ...base,
        imageSubject: s.imageSubject?.slice(0, 120) || base.text.slice(0, 120),
      };
    });
  } catch {
    return fallback;
  }
}

// --- Slide rendering (drawtext/drawbox → PNG) ---

function esc(s: string): string {
  // NB: '%' must NOT be backslash-escaped — \% silently blanks the whole
  // drawtext (verified on the prod ffmpeg); a bare % renders literally.
  return s
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "’")
    .replace(/[:,;\[\]=]/g, (c) => `\\${c}`)
    .replace(/%\{/g, "% {") // %{...} is drawtext's expansion syntax
    .replace(/\r?\n/g, " ");
}

function wrap(s: string, width: number, maxLines: number): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > width && cur) {
      lines.push(cur.trim());
      cur = w;
      if (lines.length === maxLines) break;
    } else {
      cur = (cur + " " + w).trim();
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur.trim());
  if (lines.length === maxLines && cur && !lines.includes(cur)) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s+\S*$/, "") + "…";
  }
  return lines;
}

function dt(
  text: string,
  opts: { size: number; y: number | string; color?: string; font?: string; x?: string; alpha?: number }
): string {
  return (
    `drawtext=fontfile=${opts.font ?? FONT_BOLD}:text='${esc(text)}'` +
    `:fontsize=${opts.size}:fontcolor=${opts.color ?? WHITE}` +
    (opts.alpha !== undefined ? `@${opts.alpha}` : "") +
    `:x=${opts.x ?? "(w-text_w)/2"}:y=${opts.y}`
  );
}

function box(x: number, y: number, w: number, h: number, color: string): string {
  return `drawbox=x=${x}:y=${y}:w=${Math.max(2, Math.round(w))}:h=${h}:color=${color}:t=fill`;
}

/** The shared slide chrome: accent rule top-left, faint frame. */
const CHROME = [box(90, 200, 210, 8, PURPLE), box(90, 214, 90, 8, BLUE)];

function statFilters(sc: Scene): string[] {
  const label = wrap(sc.stat!.label, 26, 3);
  return [
    ...CHROME,
    dt(sc.stat!.value, { size: sc.stat!.value.length > 5 ? 200 : 280, y: 640, color: WHITE }),
    box(390, 1010, 300, 6, PURPLE),
    ...label.map((l, i) => dt(l, { size: 56, y: 1090 + i * 80, color: MUTED, font: FONT_REG })),
  ];
}

function chartFilters(sc: Scene): string[] {
  const bars = sc.chart!.bars;
  const max = Math.max(...bars.map((b) => b.value), 1);
  const title = wrap(sc.chart!.title, 24, 2);
  const f: string[] = [
    ...CHROME,
    ...title.map((l, i) => dt(l, { size: 72, y: 330 + i * 92 })),
  ];
  const top = 640;
  const rowH = 210;
  bars.forEach((b, i) => {
    const y = top + i * rowH;
    const w = 90 + (b.value / max) * 700;
    f.push(dt(b.label, { size: 46, y, x: "110", color: MUTED, font: FONT_REG }));
    f.push(box(110, y + 64, w, 84, i === 0 ? BLUE : PURPLE));
    f.push(dt(String(b.value), { size: 54, y: y + 76, x: `${Math.round(130 + w)}` }));
  });
  return f;
}

function listFilters(sc: Scene): string[] {
  const title = wrap(sc.list!.title, 24, 2);
  const f: string[] = [
    ...CHROME,
    ...title.map((l, i) => dt(l, { size: 76, y: 340 + i * 96 })),
  ];
  sc.list!.items.forEach((item, i) => {
    const y = 680 + i * 190;
    f.push(box(110, y + 14, 34, 34, i % 2 ? BLUE : PURPLE));
    for (const [j, l] of wrap(item, 30, 2).entries()) {
      f.push(dt(l, { size: 56, y: y + j * 68, x: "190", font: FONT_REG }));
    }
  });
  return f;
}

function quoteFilters(sc: Scene): string[] {
  const lines = wrap(sc.quote!, 20, 4);
  const startY = 960 - lines.length * 55;
  return [
    ...CHROME,
    dt('“', { size: 300, y: startY - 320, color: PURPLE }),
    ...lines.map((l, i) => dt(l, { size: 84, y: startY + i * 110 })),
  ];
}

function runFfmpeg(args: string[], cwd: string): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    const child = spawn("ffmpeg", args, { cwd });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", () => resolve({ code: -1, err: "ENOENT" }));
    child.on("close", (code) => resolve({ code: code ?? -1, err }));
  });
}

// --- Stock b-roll (Pexels; free API, license permits commercial reuse) ---

const BROLL_MAX_BYTES = 45 * 1024 * 1024;

async function downloadClip(url: string, dest: string): Promise<boolean> {
  try {
    const dl = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!dl.ok) return false;
    const len = Number(dl.headers.get("content-length") ?? 0);
    if (len > BROLL_MAX_BYTES) return false;
    const bytes = Buffer.from(await dl.arrayBuffer());
    if (!bytes.length || bytes.length > BROLL_MAX_BYTES) return false;
    fs.writeFileSync(dest, bytes);
    return true;
  } catch {
    return false;
  }
}

async function pexelsBroll(key: string, query: string, dest: string): Promise<boolean> {
  try {
    const res = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&per_page=3`,
      { headers: { Authorization: key }, signal: AbortSignal.timeout(12000) }
    );
    if (!res.ok) return false;
    const data = (await res.json()) as {
      videos?: { video_files?: { link: string; width: number; height: number; file_type: string }[] }[];
    };
    for (const v of data.videos ?? []) {
      // Smallest portrait file that still covers 1080x1920.
      const file = (v.video_files ?? [])
        .filter((f) => f.file_type === "video/mp4" && f.height >= 1280 && f.height <= 2200)
        .sort((a, b) => a.height - b.height)[0];
      if (file && (await downloadClip(file.link, dest))) return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

async function pixabayBroll(key: string, query: string, dest: string): Promise<boolean> {
  try {
    const res = await fetch(
      `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&per_page=5&safesearch=true`,
      { signal: AbortSignal.timeout(12000) }
    );
    if (!res.ok) return false;
    const data = (await res.json()) as {
      hits?: {
        videos?: Record<string, { url: string; width: number; height: number; size?: number }>;
      }[];
    };
    // medium is 1080p and "available for all Pixabay videos" (large is often
    // 4K and blows the size cap). No orientation filter exists on the video
    // search — prefer genuinely portrait hits; landscape center-crops to
    // 9:16 in the renderer. The per-API-docs `size` field screens downloads.
    const candidates = (data.hits ?? [])
      .map((h) => {
        const m = h.videos?.medium;
        const r = m?.url && m.height >= 1080 ? m : h.videos?.large;
        return r?.url ? r : null;
      })
      .filter(
        (r): r is { url: string; width: number; height: number; size?: number } =>
          !!r && r.height >= 1080 && (r.size ?? 0) <= BROLL_MAX_BYTES
      )
      .sort((a, b) => Number(b.height > b.width) - Number(a.height > a.width));
    for (const r of candidates) {
      if (await downloadClip(r.url, dest)) return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

/**
 * Fetch a real field recording from Freesound, CC0-ONLY (public domain — no
 * attribution needed, commercial use fine; CC-BY/NC results are excluded at
 * the query). HQ preview MP3s download with just the token and are plenty
 * for a low-passed ambient bed. Null on any miss — ambient audio then stays
 * fully synthesized.
 */
export async function fetchFieldRecording(
  jobDir: string,
  name: string,
  query: string
): Promise<string | null> {
  const { resolveField } = await import("./integrations");
  const key = resolveField("stockmedia", "freesoundApiKey");
  if (!key) return null;
  try {
    const filter = encodeURIComponent('license:"Creative Commons 0" duration:[40 TO 600]');
    const res = await fetch(
      `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=${filter}&fields=name,username,duration,previews&sort=rating_desc&page_size=5&token=${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(12000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      results?: { duration: number; previews?: Record<string, string> }[];
    };
    for (const r of data.results ?? []) {
      const url = r.previews?.["preview-hq-mp3"] ?? r.previews?.["preview-lq-mp3"];
      if (!url) continue;
      if (await downloadClip(url, path.join(jobDir, name))) return name;
    }
  } catch {
    /* fall through */
  }
  return null;
}

export type BrollProvider = "Pexels" | "Pixabay";

/**
 * Fetch a stock clip matching the query into jobDir — Pexels first when
 * keyed (portrait-native), else Pixabay (free keys still issued; their API
 * terms ask that the source be shown, so the provider is returned and lands
 * in the video description as a credit). Null on any miss — the beat then
 * falls back to AI imagery, so b-roll is strictly additive.
 */
export async function fetchBrollVideo(
  jobDir: string,
  name: string,
  query: string
): Promise<{ file: string; provider: BrollProvider } | null> {
  const { resolveField } = await import("./integrations");
  const dest = path.join(jobDir, name);
  const pexels = resolveField("stockmedia", "pexelsApiKey");
  if (pexels && (await pexelsBroll(pexels, query, dest))) return { file: name, provider: "Pexels" };
  const pixabay = resolveField("stockmedia", "pixabayApiKey");
  if (pixabay && (await pixabayBroll(pixabay, query, dest))) {
    return { file: name, provider: "Pixabay" };
  }
  return null;
}

/** Draw a data/text scene to a PNG in jobDir. Null → caller falls back to imagery. */
export async function renderSceneStill(
  jobDir: string,
  name: string,
  scene: Scene
): Promise<string | null> {
  if (!fs.existsSync(FONT_BOLD)) return null; // Windows dev box, or fonts missing
  let filters: string[];
  switch (scene.kind) {
    case "stat":
      filters = statFilters(scene);
      break;
    case "chart":
      filters = chartFilters(scene);
      break;
    case "list":
      filters = listFilters(scene);
      break;
    case "quote":
      filters = quoteFilters(scene);
      break;
    default:
      return null;
  }
  // Soft vertical wash behind the type so slides aren't dead-flat.
  const vf = [
    box(0, 0, 1080, 1920, `${BG}@1`),
    `drawbox=x=0:y=1400:w=1080:h=520:color=${PURPLE}@0.07:t=fill`,
    ...filters,
  ].join(",");
  const res = await runFfmpeg(
    ["-y", "-f", "lavfi", "-i", `color=c=${BG}:s=1080x1920`, "-vf", vf, "-frames:v", "1", name],
    jobDir
  );
  const out = path.join(jobDir, name);
  if (res.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size === 0) return null;
  return name;
}
