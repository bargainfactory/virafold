/**
 * Model router — the one place that decides which AI model serves each task,
 * what happens when it fails, and what every call cost.
 *
 * DESIGN (build 43)
 *
 * Task taxonomy (TaskId, below): one id per kind of work, not per call site.
 *   llm.flagship / llm.standard / llm.fast  — llmComplete's tiers (planning,
 *     scripts, cast selection, scene plans, coaching, one-line rewrites)
 *   llm.translate — translations (site content, dubbing scripts)
 *   llm.search    — live web/X search (trend radar)
 *   vision.picture-qa — the render QA gate (qa-gate.ts)
 *   vision.judge      — frame QA + thumbnail scoring (images.visionJson)
 *   vision.describe   — describe a prop/persona image (images.describeImage)
 *   vision.fidelity   — identity judge for restorations / photo-to-video
 *   image.generate / image.edit / image.edit.multi (2–5 images) / image.sheet
 *     (2D→3D place & character sheet conversion)
 *   video.animate.premium / video.animate.lite / video.lipsync
 *   tts / tts.expressive (lines carrying performable [cue] tags) / stt
 *   music.cue / music.score / sfx
 *
 * Registry (MODELS): provider, API model id ("" = the request omits it and
 * the provider's default serves), capabilities (vision, json, web search,
 * images per request, clip seconds, upload bytes, languages), unit cost, and
 * a latency class.
 *
 * Routes (ROUTES): per task an ordered quality ranking. Every rank carries
 * its evidence — this project's own measurements where they exist, else the
 * provider's docs. `q` is the quality tier: equal q = equal quality, which is
 * the only place the cost guard may pick the cheaper model.
 *
 * Routing (planRoute): candidates = owner config (data/model-routes.json) ??
 * operator tier override (the old "routing" integration) ?? built-in ranking;
 * then keep only models that can do the task's kind of work (`needs`), that
 * the call site can speak (it passes one executor per provider), that meet
 * the request's needs (image count, seconds, bytes, language), and whose
 * provider has a key. Cost guard: cheapest first within an equal-q group,
 * and an optional per-call USD cap. Breaker: an auth-cooled model (dead key,
 * refused model) moves to the back of its group; a rate-limited or failing
 * one is skipped only while a healthy REGULAR candidate can take the call;
 * last resorts (Gemini, custom) always come after every regular candidate,
 * cooling or not — the breaker never promotes them. A cooling model is still
 * tried, so a single-provider task behaves exactly as before. TTS and premium
 * animation run with the breaker off (their order never changes).
 *
 * Fallback (routeCall): an error, timeout, refusal, unusable output or 429 on
 * one candidate moves to the next. Breaker: 429 → that model cools for its
 * Retry-After (else 120 s); 401 → the provider cools 30 min (a dead key);
 * 403 or a missing-permission 401 → that model only; 3 server/network
 * failures or timeouts in a row on one task → 60 s (4xx never count).
 * Refusals and cache hits never touch the breaker. For paid work our own
 * cache can answer (animation), every candidate's cache is checked before any
 * provider is called.
 *
 * Log: every attempt is a row in model_calls (task, purpose, model, served
 * model, ok, status, http, latency, attempt, fallback, cost, units, note,
 * call id). Cost is the provider's own figure when the response carries one
 * (xAI cost_in_usd_ticks), else units × the registry's unit price.
 *
 * Config without redeploy: data/model-routes.json, read at call time
 * (mtime-cached), validated entry by entry — an invalid entry is ignored with
 * a warning and that task keeps its built-in default. Example:
 *   { "tasks": {
 *       "llm.flagship": { "order": ["anthropic:claude-opus-5"] },   // re-rank (built-ins follow)
 *       "vision.picture-qa": { "pin": "xai:grok-4.7" },             // only this model
 *       "llm.fast": { "order": [["xai:grok-4.7", "xai:grok-4.3"]] }, // equal group → cheapest
 *       "video.animate.premium": { "maxUsd": 0.9, "exclude": [] } },
 *     "models": { "xai:grok-4.8": { "like": "xai:grok-4.7", "model": "grok-4.8" } },
 *     "disabled": ["google:gemini-3.8-flash"],
 *     "cooldown": { "rateLimitSec": 120, "authSec": 1800, "errorSec": 60, "errorsToTrip": 3 } }
 *
 * This file has no static imports from the app (only node:fs/path), so the
 * routing logic runs under plain Node in the unit tests
 * (scripts/model-router.test.mjs) with injected deps.
 */

import fs from "node:fs";
import path from "node:path";

export type Provider = "anthropic" | "xai" | "openai" | "google" | "elevenlabs" | "deepgram" | "custom";

export const TASKS = [
  "llm.flagship",
  "llm.standard",
  "llm.fast",
  "llm.translate",
  "llm.search",
  "vision.picture-qa",
  "vision.judge",
  "vision.describe",
  "vision.fidelity",
  "image.generate",
  "image.edit",
  "image.edit.multi",
  "image.sheet",
  "video.animate.premium",
  "video.animate.lite",
  "video.lipsync",
  "tts",
  "tts.expressive",
  "stt",
  "music.cue",
  "music.score",
  "sfx",
] as const;
export type TaskId = (typeof TASKS)[number];

export type CostUnit = "mtok" | "image" | "second" | "kchar" | "hour" | "minute";

/** What a model can be asked to do — a task needs exactly one of these. */
export type Skill =
  | "text"
  | "vision"
  | "search"
  | "image-gen"
  | "image-edit"
  | "video"
  | "lipsync"
  | "tts"
  | "stt"
  | "music"
  | "sfx";

export interface ModelEntry {
  /** Registry key, "provider:name". */
  id: string;
  provider: Provider;
  /** Model id sent to the API; "" = omitted (the provider default serves). */
  model: string;
  /** The kinds of work it can serve (config cannot route other work to it). */
  does: Skill[];
  caps: {
    json?: boolean;
    /** Images one request may carry. */
    maxImages?: number;
    /** Longest clip/audio one request may ask for. */
    maxSeconds?: number;
    /** Largest upload one request may carry. */
    maxBytes?: number;
    /** Absent = any language. */
    languages?: string[];
  };
  /** Price per unit (mtok: usd = input, outUsd = output, per 1M tokens). */
  cost: { unit: CostUnit; usd: number; outUsd?: number };
  latency: "fast" | "medium" | "slow";
  note?: string;
}

export interface Units {
  inTok?: number;
  outTok?: number;
  images?: number;
  seconds?: number;
  chars?: number;
}

const M = (e: ModelEntry): [string, ModelEntry] => [e.id, e];
const LLM: Pick<ModelEntry, "does" | "caps"> = { does: ["text", "vision"], caps: { json: true } };

/** Built-in registry. Prices: provider docs/pricing pages as of 2026-11-27. */
export const MODELS: Record<string, ModelEntry> = Object.fromEntries([
  // --- language + vision ---
  M({ id: "anthropic:claude-opus-5-5", provider: "anthropic", model: "claude-opus-5-5", ...LLM, cost: { unit: "mtok", usd: 4, outUsd: 20 }, latency: "slow" }),
  M({ id: "anthropic:claude-opus-5", provider: "anthropic", model: "claude-opus-5", ...LLM, cost: { unit: "mtok", usd: 5, outUsd: 25 }, latency: "slow" }),
  M({ id: "xai:grok-4.7", provider: "xai", model: "grok-4.7", ...LLM, does: ["text", "vision", "search"], cost: { unit: "mtok", usd: 2, outUsd: 6 }, latency: "medium" }),
  M({ id: "xai:grok-4", provider: "xai", model: "grok-4", ...LLM, cost: { unit: "mtok", usd: 1.25, outUsd: 2.5 }, latency: "medium", note: "alias; served by grok-4.3 (probe 2026-11-27)" }),
  M({ id: "xai:grok-4.3", provider: "xai", model: "grok-4.3", ...LLM, cost: { unit: "mtok", usd: 1.25, outUsd: 2.5 }, latency: "medium" }),
  M({ id: "openai:gpt-4o", provider: "openai", model: "gpt-4o", ...LLM, cost: { unit: "mtok", usd: 2.5, outUsd: 10 }, latency: "medium" }),
  M({ id: "openai:gpt-4o-mini", provider: "openai", model: "gpt-4o-mini", ...LLM, cost: { unit: "mtok", usd: 0.15, outUsd: 0.6 }, latency: "fast" }),
  M({ id: "google:gemini-3.8-flash", provider: "google", model: "gemini-3.8-flash", ...LLM, cost: { unit: "mtok", usd: 0.75, outUsd: 3.75 }, latency: "fast", note: "via Gemini's OpenAI-compatible endpoint; price doubles 2027-01-01" }),
  M({ id: "custom:configured", provider: "custom", model: "", does: ["text"], caps: { json: true }, cost: { unit: "mtok", usd: 0, outUsd: 0 }, latency: "medium", note: "the customllm integration's model; cost unknown" }),
  // --- images ---
  M({ id: "xai:grok-imagine-image-2.0", provider: "xai", model: "grok-imagine-image-2.0", does: ["image-gen"], caps: {}, cost: { unit: "image", usd: 0.04 }, latency: "medium" }),
  M({ id: "openai:dall-e-3", provider: "openai", model: "dall-e-3", does: ["image-gen"], caps: {}, cost: { unit: "image", usd: 0.08 }, latency: "medium" }),
  M({ id: "xai:imagine-edit", provider: "xai", model: "", does: ["image-edit"], caps: { maxImages: 5 }, cost: { unit: "image", usd: 0.02 }, latency: "medium", note: "/v1/images/edits with no model field — the shape every repaint tool uses; input images are billed too (actual cost logged when returned)" }),
  M({ id: "xai:grok-imagine-image-2.0-edit", provider: "xai", model: "grok-imagine-image-2.0", does: ["image-edit"], caps: { maxImages: 5 }, cost: { unit: "image", usd: 0.04 }, latency: "medium", note: "edits with the model named explicitly (pinnable)" }),
  // --- video ---
  M({ id: "google:gemini-omni-1.1-flash", provider: "google", model: "gemini-omni-1.1-flash", does: ["video"], caps: {}, cost: { unit: "second", usd: 0.1 }, latency: "slow", note: "start frame + 1 sheet and 3–10 s (omni-video.ts trims both); Google routes 1.1 to 1.2 on 2026-12-03" }),
  M({ id: "google:gemini-omni-1.2-flash", provider: "google", model: "gemini-omni-1.2-flash", does: ["video"], caps: {}, cost: { unit: "second", usd: 0.07 }, latency: "slow", note: "≈$0.07/s at 720p (pricing page)" }),
  M({ id: "xai:grok-imagine-video-1.5", provider: "xai", model: "grok-imagine-video-1.5", does: ["video", "lipsync"], caps: { maxSeconds: 15, maxImages: 7 }, cost: { unit: "second", usd: 0.08 }, latency: "slow", note: "$0.08/s + $0.01 a request measured at its default size (lip clips, 848x480, cost_in_usd_ticks 2026-11-30). Build 47 asks 720p for non-lip premium beats (dolly, bloom, cast-reference); the 720p rate is NOT measured and the docs give one rate, though they say resolution affects cost. If it scales like lite, expect about $0.12/s." }),
  M({ id: "xai:grok-imagine-video-1.5-lite", provider: "xai", model: "grok-imagine-video-1.5-lite", does: ["video"], caps: { maxSeconds: 15, maxImages: 7 }, cost: { unit: "second", usd: 0.03 }, latency: "slow", note: "Build 47 animates at 720p. Measured from the API usage field (cost_in_usd_ticks, 1e-10 USD): 720p = $0.03/s + $0.01 a request (115 clips, 3-15 s, 2026-11-30..12-01); the provider default (about 736x400) = $0.02/s + $0.01 (one 12 s clip). xAI docs list only $0.02/s and say resolution affects the price." }),
  // --- speech ---
  M({ id: "elevenlabs:eleven_multilingual_v2", provider: "elevenlabs", model: "eleven_multilingual_v2", does: ["tts"], caps: {}, cost: { unit: "kchar", usd: 0.08 }, latency: "medium" }),
  M({ id: "elevenlabs:eleven_v3", provider: "elevenlabs", model: "eleven_v3", does: ["tts"], caps: {}, cost: { unit: "kchar", usd: 0.08 }, latency: "medium" }),
  M({ id: "elevenlabs:eleven_v4", provider: "elevenlabs", model: "eleven_v4", does: ["tts"], caps: {}, cost: { unit: "kchar", usd: 0.08 }, latency: "medium", note: "probed working 2026-10-28; pinnable" }),
  M({ id: "elevenlabs:eleven_flash_v2", provider: "elevenlabs", model: "eleven_flash_v2", does: ["tts"], caps: { languages: ["en"] }, cost: { unit: "kchar", usd: 0.04 }, latency: "fast", note: "English only" }),
  M({ id: "xai:tts", provider: "xai", model: "", does: ["tts"], caps: {}, cost: { unit: "kchar", usd: 0.015 }, latency: "fast" }),
  M({ id: "openai:tts-1", provider: "openai", model: "tts-1", does: ["tts"], caps: {}, cost: { unit: "kchar", usd: 0.015 }, latency: "fast" }),
  M({ id: "deepgram:nova-2", provider: "deepgram", model: "nova-2", does: ["stt"], caps: {}, cost: { unit: "minute", usd: 0.0043 }, latency: "fast" }),
  M({ id: "xai:stt", provider: "xai", model: "", does: ["stt"], caps: {}, cost: { unit: "hour", usd: 0.1 }, latency: "fast" }),
  M({ id: "openai:whisper-1", provider: "openai", model: "whisper-1", does: ["stt"], caps: { maxBytes: 25 * 1024 * 1024 }, cost: { unit: "minute", usd: 0.006 }, latency: "medium" }),
  // --- music + effects ---
  M({ id: "elevenlabs:music-default", provider: "elevenlabs", model: "", does: ["music"], caps: {}, cost: { unit: "minute", usd: 0.15 }, latency: "slow", note: "/v1/music with no model_id" }),
  M({ id: "elevenlabs:music_v1", provider: "elevenlabs", model: "music_v1", does: ["music"], caps: {}, cost: { unit: "minute", usd: 0.15 }, latency: "slow", note: "deprecated; removed 2027-01-31" }),
  M({ id: "elevenlabs:music_v2_5", provider: "elevenlabs", model: "music_v2_5", does: ["music"], caps: {}, cost: { unit: "minute", usd: 0.15 }, latency: "slow", note: "docs: recommended successor (pinnable)" }),
  M({ id: "elevenlabs:sfx-default", provider: "elevenlabs", model: "", does: ["sfx"], caps: { maxSeconds: 10 }, cost: { unit: "minute", usd: 0.12 }, latency: "medium", note: "/v1/sound-generation with no model_id" }),
  M({ id: "elevenlabs:eleven_text_to_sound_v3", provider: "elevenlabs", model: "eleven_text_to_sound_v3", does: ["sfx"], caps: { maxSeconds: 10 }, cost: { unit: "minute", usd: 0.12 }, latency: "medium", note: "docs: recommended (pinnable)" }),
]);

export interface Rank {
  id: string;
  /** Quality tier, 1 = best. Equal q = equal quality (cost guard may reorder). */
  q: number;
  why: string;
  /** Tried only after every other candidate — even ones that are cooling.
   *  The breaker never promotes a last resort to first choice. */
  lastResort?: boolean;
}

export interface RouteDef {
  /** The skill every model on this route must have. */
  needs: Skill;
  ranks: Rank[];
  /** false = the breaker neither reorders nor records this task: TTS (a
   *  demoted ElevenLabs line would flip a mapped character to a stock voice)
   *  and premium animation (the old Omni-then-xAI order is kept exactly). */
  breaker?: boolean;
}

const LEGACY_LLM =
  "Legacy chain position (llmComplete tried anthropic → xai → openai → custom, one model each).";
const STANDARD_RANKS: Rank[] = [
  { id: "xai:grok-4.7", q: 1, why: "Measured: 477 standard-tier calls served (llm_standard telemetry, Aug–Nov 2026) incl. every scene plan, cast selection and dub translation." },
  { id: "anthropic:claude-opus-5-5", q: 2, why: "CHANGED from claude-opus-5 — docs: Opus 5.5 succeeds Opus 5 at $4/$20 vs $5/$25. Key on file returns 401 (probe 2026-11-27)." },
  { id: "openai:gpt-4o", q: 3, why: LEGACY_LLM + " No key on file." },
  { id: "custom:configured", q: 4, why: LEGACY_LLM, lastResort: true },
  { id: "google:gemini-3.8-flash", q: 5, lastResort: true, why: "NEW last resort (Gemini key on file; docs: stable 3.x Flash). Reached only when every model above failed — before, the caller got null." },
];

export const ROUTES: Record<TaskId, RouteDef> = {
  "llm.flagship": {
    needs: "text",
    ranks: [
      { id: "anthropic:claude-opus-5-5", q: 1, why: "CHANGED from claude-opus-5 — docs (claude-api, 2026-11-03): Opus 5.5 succeeds Opus 5, same features, $4/$20 vs $5/$25; effort pinned to high (Opus 5's default). Key on file returns 401 (probe 2026-11-27), so the breaker skips it today." },
      { id: "xai:grok-4.7", q: 2, why: "Measured: served the flagship tier each time Anthropic failed (llm_flagship telemetry)." },
      { id: "openai:gpt-4o", q: 3, why: LEGACY_LLM + " No key on file." },
      { id: "custom:configured", q: 4, why: LEGACY_LLM, lastResort: true },
      { id: "google:gemini-3.8-flash", q: 5, lastResort: true, why: "NEW last resort, as in llm.standard." },
    ],
  },
  "llm.standard": { needs: "text", ranks: STANDARD_RANKS },
  "llm.translate": { needs: "text", ranks: STANDARD_RANKS },
  "llm.fast": {
    needs: "text",
    ranks: [
      { id: "openai:gpt-4o-mini", q: 1, why: "Legacy first choice for the fast tier (no key on file)." },
      // Listed in the legacy order; the cost guard reorders the equal pair,
      // so { "llm.fast": { "costGuard": false } } restores Opus-first.
      { id: "anthropic:claude-opus-5-5", q: 2, why: "Legacy second choice. Equal to grok-4.7 for one-line work, so the COST GUARD tries the cheaper grok-4.7 first." },
      { id: "xai:grok-4.7", q: 2, why: "Measured: 106 of 106 fast-tier calls since 2026-11-03 (foley lists, A/B rewrites) served by grok-4.7 with no recorded fault." },
      { id: "custom:configured", q: 3, why: LEGACY_LLM, lastResort: true },
      { id: "google:gemini-3.8-flash", q: 4, lastResort: true, why: "NEW last resort, as in llm.standard." },
    ],
  },
  "llm.search": {
    needs: "search",
    ranks: [{ id: "xai:grok-4.7", q: 1, why: "Only provider on file with live web + X search (/v1/responses web_search)." }],
  },
  "vision.picture-qa": {
    needs: "vision",
    ranks: [
      { id: "xai:grok-4", q: 1, why: "Measured: the inspector behind every S1/S2 render (alias now served by grok-4.3). Its big miss — 63 of 95 correct S2E01 pictures failed — was a prompt bug (boilerplate matched), fixed in 19a0791, not the model. No other model is measured on this rubric, so no default fallback: QA stays best-effort." },
    ],
  },
  "vision.judge": {
    needs: "vision",
    ranks: [{ id: "xai:grok-4.7", q: 1, why: "Measured: frame QA + Thumbnail Lab CTR scoring since build 24; ≤4 images per call." }],
  },
  "vision.describe": {
    needs: "vision",
    ranks: [{ id: "xai:grok-4.7", q: 1, why: "Measured: prop/persona descriptions injected into scene prompts." }],
  },
  "vision.fidelity": {
    needs: "vision",
    ranks: [{ id: "xai:grok-4", q: 1, why: "Measured: the identity gate of restorations, headshots and photo-to-video (alias served by grok-4.3)." }],
  },
  "image.generate": {
    needs: "image-gen",
    ranks: [
      { id: "xai:grok-imagine-image-2.0", q: 1, why: "Docs: xAI's recommended image model; the look book and every film still were painted on it." },
      { id: "openai:dall-e-3", q: 2, why: "Legacy fallback and the forceProvider escape hatch (no key on file)." },
    ],
  },
  "image.edit": {
    needs: "image-edit",
    ranks: [{ id: "xai:imagine-edit", q: 1, why: "Measured: every repaint, Cutting Room edit, restoration and cast-sheet anchor; callers fall back to fresh generation." }],
  },
  "image.edit.multi": {
    needs: "image-edit",
    ranks: [{ id: "xai:imagine-edit", q: 1, why: "Measured: one edit held two people + the ark plate (S1E05) but not eight; docs cap = 5 source images." }],
  },
  "image.sheet": {
    needs: "image-edit",
    ranks: [{ id: "xai:imagine-edit", q: 1, why: "Measured: 2D→3D place and character sheet conversion (look.ts) and the 3D lamp-room cast sheet." }],
  },
  "video.animate.premium": {
    needs: "video",
    // Omni first, xAI second, always — as before the router. A cooling Omni
    // must not hand an approved shot to xAI (a different picture at $0.08/s).
    breaker: false,
    ranks: [
      { id: "google:gemini-omni-1.1-flash", q: 1, why: "Docs-verified 2026-11-01: stronger physics + turnaround-sheet consistency; start frame + 1 sheet only (API 400s on more)." },
      { id: "xai:grok-imagine-video-1.5", q: 2, why: "Measured: the chain every film fell back to; 15 s clip cap; reference_images portraits." },
    ],
  },
  "video.animate.lite": {
    needs: "video",
    ranks: [{ id: "xai:grok-imagine-video-1.5-lite", q: 1, why: "Measured: ordinary beats at $0.03/s at 720p (build 47; $0.02/s at the default size); 15 s cap." }],
  },
  "video.lipsync": {
    needs: "lipsync",
    ranks: [{ id: "xai:grok-imagine-video-1.5", q: 1, why: "Measured (builds 33/34): the only model that speaks a voice_id with matching mouths; 4–15 s." }],
  },
  tts: {
    needs: "tts",
    breaker: false,
    ranks: [
      { id: "elevenlabs:eleven_multilingual_v2", q: 1, why: "Measured: the cast's voices; French narrator picked by STT back-check (EL Guillaume 1.3% WER vs 2.5% / 8.8%)." },
      { id: "xai:tts", q: 2, why: "Measured: the gender-safe fallback voice set; $15/1M chars." },
      { id: "openai:tts-1", q: 3, why: "Legacy last resort (no key on file)." },
    ],
  },
  "tts.expressive": {
    needs: "tts",
    breaker: false,
    ranks: [
      { id: "elevenlabs:eleven_v3", q: 1, why: "Measured: performs [whispers]/[awe] cues; every other engine reads them aloud (S1 bug)." },
      { id: "xai:tts", q: 2, why: "Fallback with cues stripped." },
      { id: "openai:tts-1", q: 3, why: "Legacy last resort (no key on file)." },
    ],
  },
  stt: {
    needs: "stt",
    ranks: [
      { id: "deepgram:nova-2", q: 1, why: "Legacy first choice (no key on file)." },
      { id: "xai:stt", q: 2, why: "Measured: word timings + diarization behind captions, lip-sync word checks and voice back-checks." },
      { id: "openai:whisper-1", q: 3, why: "Legacy last resort, ≤25 MB (no key on file)." },
    ],
  },
  "music.cue": {
    needs: "music",
    ranks: [{ id: "elevenlabs:music-default", q: 1, why: "Measured: the signature jingle and song slots." }],
  },
  "music.score": {
    needs: "music",
    ranks: [{ id: "elevenlabs:music_v1", q: 1, why: "Measured: every composed score. Deprecated 2027-01-31 — music_v2_5 is pinnable, but a model change mid-season changes the sound." }],
  },
  sfx: {
    needs: "sfx",
    ranks: [{ id: "elevenlabs:sfx-default", q: 1, why: "Measured: per-beat foley and the shadow motif; ≤10 s." }],
  },
};

// ---------------------------------------------------------------------------
// Owner config (data/model-routes.json)

export interface TaskOverride {
  /** Best first. A nested array is an equal-quality group (cost guard picks
   *  the cheapest inside it). Unlisted built-in ranks follow as fallbacks. */
  order?: (string | string[])[];
  /** Only this model — no fallbacks. */
  pin?: string;
  exclude?: string[];
  /** false = keep the listed order even inside equal-quality groups. */
  costGuard?: boolean;
  /** Skip candidates whose estimated cost for this call exceeds the cap. */
  maxUsd?: number;
}

export interface RoutesConfig {
  tasks: Partial<Record<TaskId, TaskOverride>>;
  /** Extra registry entries, cloned from an existing one ("like"). */
  models: Record<string, ModelEntry>;
  disabled: string[];
  cooldown: { rateLimitSec: number; authSec: number; errorSec: number; errorsToTrip: number };
}

const DEFAULT_COOLDOWN = { rateLimitSec: 120, authSec: 1800, errorSec: 60, errorsToTrip: 3 };

export function emptyConfig(): RoutesConfig {
  return { tasks: {}, models: {}, disabled: [], cooldown: { ...DEFAULT_COOLDOWN } };
}

const isObj = (x: unknown): x is Record<string, unknown> =>
  Boolean(x) && typeof x === "object" && !Array.isArray(x);

/** Validate an owner config. Invalid entries are dropped with an error; the
 *  rest applies. Never throws. */
export function validateRoutesConfig(raw: unknown): { config: RoutesConfig; errors: string[] } {
  const config = emptyConfig();
  const errors: string[] = [];
  if (!isObj(raw)) return { config, errors: ["config must be a JSON object"] };

  if (raw.models !== undefined) {
    if (!isObj(raw.models)) errors.push("models must be an object");
    else
      for (const [id, v] of Object.entries(raw.models)) {
        if (!isObj(v) || typeof v.like !== "string" || !MODELS[v.like]) {
          errors.push(`models.${id}: needs "like" naming a built-in model`);
          continue;
        }
        const base = MODELS[v.like];
        if (!id.startsWith(`${base.provider}:`)) {
          errors.push(`models.${id}: id must start with "${base.provider}:"`);
          continue;
        }
        const entry: ModelEntry = { ...base, id, does: [...base.does], caps: { ...base.caps }, cost: { ...base.cost }, note: `config, like ${base.id}` };
        if (typeof v.model === "string") entry.model = v.model;
        if (isObj(v.cost) && typeof v.cost.usd === "number" && v.cost.usd >= 0) {
          entry.cost.usd = v.cost.usd;
          if (typeof v.cost.outUsd === "number" && v.cost.outUsd >= 0) entry.cost.outUsd = v.cost.outUsd;
        }
        if (isObj(v.caps)) {
          for (const k of ["maxImages", "maxSeconds", "maxBytes"] as const)
            if (typeof v.caps[k] === "number") entry.caps[k] = v.caps[k] as number;
        }
        config.models[id] = entry;
      }
  }
  const known = (id: string) => Boolean(MODELS[id] || config.models[id]);
  // A route may only name models that can do its kind of work: image.edit
  // pinned to the generation model would fail every call, silently.
  const unfit = (task: TaskId, ids: string[]): string | null => {
    const need = ROUTES[task].needs;
    const bad = ids.filter((id) => !(config.models[id] ?? MODELS[id]).does.includes(need));
    return bad.length ? `${bad.join(", ")} cannot do ${need}` : null;
  };

  if (raw.disabled !== undefined) {
    if (!Array.isArray(raw.disabled)) errors.push("disabled must be an array of model ids");
    else
      for (const id of raw.disabled) {
        if (typeof id === "string" && known(id)) config.disabled.push(id);
        else errors.push(`disabled: unknown model ${JSON.stringify(id)}`);
      }
  }

  if (raw.cooldown !== undefined) {
    if (!isObj(raw.cooldown)) errors.push("cooldown must be an object");
    else
      for (const k of Object.keys(DEFAULT_COOLDOWN) as (keyof typeof DEFAULT_COOLDOWN)[]) {
        const v = raw.cooldown[k];
        if (v === undefined) continue;
        if (typeof v === "number" && v >= 0 && v <= 86_400) config.cooldown[k] = v;
        else errors.push(`cooldown.${k}: must be a number 0–86400`);
      }
  }

  if (raw.tasks !== undefined) {
    if (!isObj(raw.tasks)) errors.push("tasks must be an object");
    else
      for (const [task, v] of Object.entries(raw.tasks)) {
        if (!(TASKS as readonly string[]).includes(task)) {
          errors.push(`tasks.${task}: unknown task`);
          continue;
        }
        if (!isObj(v)) {
          errors.push(`tasks.${task}: must be an object`);
          continue;
        }
        const o: TaskOverride = {};
        let bad = "";
        if (v.pin !== undefined) {
          if (typeof v.pin !== "string" || !known(v.pin)) bad = `pin: unknown model ${JSON.stringify(v.pin)}`;
          else {
            const why = unfit(task as TaskId, [v.pin]);
            if (why) bad = `pin: ${why}`;
            else o.pin = v.pin;
          }
        }
        if (v.order !== undefined) {
          const ok =
            Array.isArray(v.order) &&
            v.order.length > 0 &&
            v.order.every((g) =>
              typeof g === "string"
                ? known(g)
                : Array.isArray(g) && g.length > 0 && g.every((x) => typeof x === "string" && known(x))
            );
          const why = ok ? unfit(task as TaskId, (v.order as (string | string[])[]).flat()) : null;
          if (!ok) bad = "order: must be a non-empty array of known model ids (or arrays of them)";
          else if (why) bad = `order: ${why}`;
          else o.order = v.order as (string | string[])[];
        }
        if (v.exclude !== undefined) {
          if (Array.isArray(v.exclude) && v.exclude.every((x) => typeof x === "string")) o.exclude = v.exclude as string[];
          else bad = "exclude: must be an array of model ids";
        }
        if (v.costGuard !== undefined) {
          if (typeof v.costGuard === "boolean") o.costGuard = v.costGuard;
          else bad = "costGuard: must be true or false";
        }
        if (v.maxUsd !== undefined) {
          if (typeof v.maxUsd === "number" && v.maxUsd > 0) o.maxUsd = v.maxUsd;
          else bad = "maxUsd: must be a positive number";
        }
        // One bad field voids the whole task override: half an override is a
        // route nobody chose.
        if (bad) errors.push(`tasks.${task}.${bad} — built-in route kept`);
        else config.tasks[task as TaskId] = o;
      }
  }
  return { config, errors };
}

// ---------------------------------------------------------------------------
// Planning (pure)

export interface RouteCtx {
  /** Free label for the log: which feature made the call. */
  purpose?: string;
  /** Images this request carries. */
  images?: number;
  /** Seconds of clip/audio requested. */
  seconds?: number;
  /** Upload size. */
  bytes?: number;
  /** BCP-47 language of the output. */
  language?: string;
  /** Operator override ("provider:model") from the older settings: tried
   *  first, replacing the built-in ranks of the same provider. */
  prefer?: string | null;
  /** Expected size of the work, for cost estimates and the cost cap. */
  units?: Units;
}

export interface Planned {
  entry: ModelEntry;
  q: number;
  lastResort?: boolean;
  /** Why it is cooling, when it is. */
  cooling?: string;
}

/** A breaker verdict: "auth" = the key or model is refused (always moved
 *  back); "soft" = rate-limited or failing (skipped only while a healthy
 *  regular candidate can take the call). */
export type Cooling = { kind: "auth" | "soft"; why: string };

export interface Plan {
  candidates: Planned[];
  skipped: { id: string; why: string }[];
  /** The first choice after the filters and the cost guard, before the
   *  breaker — anything else that serves the call is a fallback. */
  primary: string | null;
  costGuard: boolean;
}

export function estimateCost(e: ModelEntry, u: Units | undefined): number {
  if (!u) return 0;
  const c = e.cost;
  switch (c.unit) {
    case "mtok":
      return ((u.inTok ?? 0) * c.usd + (u.outTok ?? 0) * (c.outUsd ?? c.usd)) / 1e6;
    case "image":
      return (u.images ?? 1) * c.usd;
    case "second":
      return (u.seconds ?? 0) * c.usd;
    case "minute":
      return ((u.seconds ?? 0) / 60) * c.usd;
    case "hour":
      return ((u.seconds ?? 0) / 3600) * c.usd;
    case "kchar":
      return ((u.chars ?? 0) / 1000) * c.usd;
  }
}

/** A per-unit price comparable across models of the same unit — used by the
 *  cost guard when the call's size is not known yet. */
function unitPrice(e: ModelEntry): number {
  return e.cost.unit === "mtok" ? e.cost.usd + (e.cost.outUsd ?? e.cost.usd) : e.cost.usd;
}

function resolveEntry(id: string, config: RoutesConfig, task: TaskId): ModelEntry | null {
  const hit = config.models[id] ?? MODELS[id];
  if (hit) return hit;
  // An operator override naming a model the registry does not know yet
  // ("xai:grok-4.8"): clone the task's own model of that provider, so a new
  // release stays a settings change.
  const i = id.indexOf(":");
  if (i < 1) return null;
  const provider = id.slice(0, i) as Provider;
  const model = id.slice(i + 1).trim();
  if (!model) return null;
  const like =
    ROUTES[task].ranks.map((r) => MODELS[r.id]).find((e) => e && e.provider === provider) ??
    Object.values(MODELS).find((e) => e.provider === provider);
  if (!like) return null;
  return { ...like, id, model, note: `override, like ${like.id}` };
}

function meets(e: ModelEntry, ctx: RouteCtx, need: Skill): string | null {
  const c = e.caps;
  if (!e.does.includes(need)) return `cannot do ${need}`;
  if (ctx.images !== undefined && c.maxImages !== undefined && ctx.images > c.maxImages)
    return `takes at most ${c.maxImages} images`;
  if (ctx.seconds !== undefined && c.maxSeconds !== undefined && ctx.seconds > c.maxSeconds)
    return `takes at most ${c.maxSeconds} s`;
  if (ctx.bytes !== undefined && c.maxBytes !== undefined && ctx.bytes > c.maxBytes)
    return `takes at most ${c.maxBytes} bytes`;
  if (ctx.language && c.languages && !c.languages.includes(ctx.language.split("-")[0].toLowerCase()))
    return `does not speak ${ctx.language}`;
  return null;
}

export function planRoute(
  task: TaskId,
  ctx: RouteCtx,
  env: {
    speaks: Provider[];
    keyed: (p: Provider) => boolean;
    cooling: (e: ModelEntry) => Cooling | null;
    config: RoutesConfig;
  }
): Plan {
  const def = ROUTES[task];
  const over = env.config.tasks[task] ?? {};
  const skipped: Plan["skipped"] = [];

  // 1. The ranking: pin > owner order > operator override > built-in. A model
  //    the owner names is never a last resort; built-in tails keep the flag.
  let ranks: { id: string; q: number; lastResort?: boolean }[];
  if (over.pin) {
    ranks = [{ id: over.pin, q: 1, lastResort: false }];
  } else if (over.order) {
    ranks = [];
    over.order.forEach((g, k) => {
      for (const id of Array.isArray(g) ? g : [g]) ranks.push({ id, q: k + 1, lastResort: false });
    });
    const tail = over.order.length + 1;
    for (const r of def.ranks)
      if (!ranks.some((x) => x.id === r.id)) ranks.push({ id: r.id, q: tail + r.q, lastResort: r.lastResort });
  } else {
    ranks = def.ranks.map((r) => ({ id: r.id, q: r.q, lastResort: r.lastResort }));
    if (ctx.prefer) {
      const p = resolveEntry(ctx.prefer, env.config, task);
      if (p) {
        ranks = ranks.filter((r) => (env.config.models[r.id] ?? MODELS[r.id])?.provider !== p.provider);
        ranks.unshift({ id: p.id, q: 0, lastResort: false });
      }
    }
  }
  const excluded = new Set([...(over.exclude ?? []), ...env.config.disabled]);

  // 2. Resolve + filter (what this call site can speak, what the request
  //    needs, keys, the owner's cost cap).
  const keep: Planned[] = [];
  for (const r of ranks) {
    if (keep.some((k) => k.entry.id === r.id)) continue;
    if (excluded.has(r.id)) {
      skipped.push({ id: r.id, why: "excluded by config" });
      continue;
    }
    const entry = resolveEntry(r.id, env.config, task);
    if (!entry) {
      skipped.push({ id: r.id, why: "unknown model" });
      continue;
    }
    if (!env.speaks.includes(entry.provider)) {
      skipped.push({ id: r.id, why: "no executor here" });
      continue;
    }
    const lacks = meets(entry, ctx, def.needs);
    if (lacks) {
      skipped.push({ id: r.id, why: lacks });
      continue;
    }
    if (!env.keyed(entry.provider)) {
      skipped.push({ id: r.id, why: "no key" });
      continue;
    }
    if (over.maxUsd !== undefined && ctx.units && estimateCost(entry, ctx.units) > over.maxUsd) {
      skipped.push({ id: r.id, why: `over the $${over.maxUsd} cap` });
      continue;
    }
    keep.push({ entry, q: r.q, lastResort: Boolean(r.lastResort) });
  }

  // 3. Cost guard: within an equal-quality group, cheapest first (stable).
  const costGuard = over.costGuard !== false;
  const price = (p: Planned) => (ctx.units ? estimateCost(p.entry, ctx.units) : unitPrice(p.entry));
  const ordered = keep
    .map((p, k) => ({ p, k }))
    .sort((a, b) => a.p.q - b.p.q || (costGuard ? price(a.p) - price(b.p) : 0) || a.k - b.k)
    .map((x) => x.p);
  // The first choice is decided here — after the filters and the cost guard,
  // before the breaker — so "fallback" in the log means the breaker or a
  // failure moved the call, not that a provider simply has no key.
  const primary = ordered[0]?.entry.id ?? null;

  // 4. Breaker. Regular candidates first, last resorts after every one of
  //    them (cooling or not). Within each group: an auth-cooled model (dead
  //    key, refused model) always moves to the back; a rate-limited or
  //    failing one is skipped only while a healthy candidate of the same
  //    group can take the call, so the breaker never promotes a last resort.
  const useBreaker = def.breaker !== false;
  const arrange = (group: Planned[]): Planned[] => {
    const healthy: Planned[] = [];
    const soft: Planned[] = [];
    const auth: Planned[] = [];
    for (const p of group) {
      const c = useBreaker ? env.cooling(p.entry) : null;
      if (!c) healthy.push(p);
      else if (c.kind === "auth") auth.push({ ...p, cooling: c.why });
      else soft.push({ ...p, cooling: c.why });
    }
    // With nobody healthy, the soft-cooled keep their rank order up front.
    return [...healthy, ...soft, ...auth];
  };
  const candidates = [...arrange(ordered.filter((p) => !p.lastResort)), ...arrange(ordered.filter((p) => p.lastResort))];
  return { candidates, skipped, primary, costGuard };
}
// ---------------------------------------------------------------------------
// Outcomes

export type FailKind = "error" | "timeout" | "rate_limited" | "auth" | "refused" | "bad_output";

/** "provider" = the key itself is refused (401): every model of that
 *  provider cools. "model" = this model/endpoint is refused (403, or a
 *  401 that names a missing permission): only that model cools. */
export type AuthScope = "provider" | "model";

export type Outcome<T> =
  | { ok: true; value: T; servedModel?: string; costUsd?: number; units?: Units; note?: string; cached?: boolean }
  | { ok: false; kind: FailKind; http?: number; note?: string; retryAfterSec?: number; authScope?: AuthScope };

export function ok<T>(
  value: T,
  /** cached = served from our own cache: no provider was asked, so the
   *  breaker learns nothing from it. */
  extra: { servedModel?: string; costUsd?: number; units?: Units; note?: string; cached?: boolean } = {}
): Outcome<T> {
  return { ok: true, value, ...extra };
}

export function fail<T = never>(
  kind: FailKind,
  extra: { http?: number; note?: string; retryAfterSec?: number; authScope?: AuthScope } = {}
): Outcome<T> {
  return { ok: false, kind, ...extra };
}

const MOD_RE = /moderat|content[_ ]?policy|flagged|unsafe|prohibit|safety|refus/i;

/** Anything that looks like a credential is cut from log notes. */
export function scrub(s: string): string {
  return s
    .replace(/(xai-|sk-ant-|sk-|sk_|AIza|gsk_|dg_|re_)[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "[hex]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

/** Classify a non-OK HTTP answer. */
export function httpFail<T = never>(status: number, body = "", headers?: { get(name: string): string | null }): Outcome<T> {
  const note = scrub(`HTTP ${status} ${body}`);
  if (status === 429) {
    const ra = Number(headers?.get("retry-after"));
    return fail("rate_limited", { http: status, note, ...(Number.isFinite(ra) && ra > 0 ? { retryAfterSec: ra } : {}) });
  }
  if (status === 401 || status === 403) {
    // ElevenLabs answers a used-up quota with 401 — that is a rate limit on
    // the account, not a dead key.
    if (/quota_exceeded/.test(body)) return fail("rate_limited", { http: status, note });
    // A 403, or a 401 naming a missing permission (the restricted ElevenLabs
    // key does this), refuses this model or endpoint — not the whole key.
    const scope: AuthScope = status === 403 || /missing_permissions|permission/i.test(body) ? "model" : "provider";
    return fail("auth", { http: status, note, authScope: scope });
  }
  if (status === 408 || status === 504) return fail("timeout", { http: status, note });
  if (status === 400 && MOD_RE.test(body)) return fail("refused", { http: status, note });
  return fail("error", { http: status, note });
}

/** Classify a thrown error (network, abort, SDK error with a status). */
export function thrownFail<T = never>(e: unknown): Outcome<T> {
  const err = e as { name?: string; message?: string; status?: unknown };
  const msg = String(err?.message ?? e);
  if (err?.name === "TimeoutError" || err?.name === "AbortError" || /timed? ?out/i.test(msg))
    return fail("timeout", { note: scrub(msg) });
  if (typeof err?.status === "number") return httpFail(err.status, msg);
  return fail("error", { note: scrub(msg) });
}

/** xAI bills in 1e-10 USD ticks and says so on every response. */
export function xaiCost(data: unknown): number | undefined {
  const t = (data as { usage?: { cost_in_usd_ticks?: unknown } } | null)?.usage?.cost_in_usd_ticks;
  return typeof t === "number" && t >= 0 ? t / 1e10 : undefined;
}

// ---------------------------------------------------------------------------
// Runtime state, deps, config loading

export interface CallLogRow {
  ts: number;
  callId: string;
  task: TaskId;
  purpose: string | null;
  model: string;
  provider: Provider;
  served: string | null;
  ok: boolean;
  status: "ok" | FailKind;
  http: number | null;
  latencyMs: number;
  attempt: number;
  fallback: boolean;
  costUsd: number;
  costSrc: "actual" | "est" | "none";
  units: string | null;
  note: string | null;
}

export interface RouterDeps {
  keyed: (p: Provider) => boolean | Promise<boolean>;
  log: (row: CallLogRow) => void | Promise<void>;
  now: () => number;
  configFile: () => string;
}

const KEY_FIELDS: Record<Provider, [string, string][]> = {
  anthropic: [["llm", "anthropicApiKey"]],
  xai: [["llm", "xaiApiKey"]],
  openai: [["llm", "openaiApiKey"]],
  google: [["video", "googleApiKey"]],
  elevenlabs: [["voiceover", "elevenlabsApiKey"]],
  deepgram: [["transcription", "deepgramApiKey"]],
  custom: [
    ["customllm", "baseUrl"],
    ["customllm", "model"],
  ],
};

const defaultDeps: RouterDeps = {
  keyed: async (p) => {
    const { resolveField } = await import("./integrations");
    return KEY_FIELDS[p].every(([n, k]) => Boolean(resolveField(n, k)));
  },
  log: async (row) => {
    try {
      const { insertModelCall } = await import("./db");
      insertModelCall(row);
    } catch {
      /* the log is best-effort — it never fails a call */
    }
  },
  now: () => Date.now(),
  configFile: () => process.env.MODEL_ROUTES_FILE || path.join(process.cwd(), "data", "model-routes.json"),
};

interface Breaker {
  until: number;
  why: string;
  errors: number;
}

interface RouterState {
  deps: RouterDeps;
  breakers: Map<string, Breaker>;
  cfg: { sig: string; config: RoutesConfig; errors: string[] } | null;
  seq: number;
}

// One state per process (survives dev HMR): the breaker must see every call.
const G = globalThis as unknown as { __vfModelRouter?: RouterState };
function state(): RouterState {
  if (!G.__vfModelRouter) G.__vfModelRouter = { deps: defaultDeps, breakers: new Map(), cfg: null, seq: 0 };
  return G.__vfModelRouter;
}

/** Tests only: swap deps and clear breaker/config state. */
export function __setRouterDeps(deps: Partial<RouterDeps> | null): void {
  const s = state();
  s.deps = deps ? { ...defaultDeps, ...deps } : defaultDeps;
  s.breakers.clear();
  s.cfg = null;
}

/** The owner's routes file, re-read whenever it changes on disk. A missing
 *  file is the built-in defaults; an unreadable one is too, with a warning. */
export function loadRoutesConfig(): { config: RoutesConfig; errors: string[] } {
  const s = state();
  const file = s.deps.configFile();
  let sig = "none";
  try {
    const st = fs.statSync(file);
    sig = `${st.mtimeMs}:${st.size}`;
  } catch {
    /* no file: built-in defaults */
  }
  if (s.cfg && s.cfg.sig === sig) return s.cfg;
  let res: { config: RoutesConfig; errors: string[] } = { config: emptyConfig(), errors: [] };
  if (sig !== "none") {
    try {
      res = validateRoutesConfig(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (e) {
      res = { config: emptyConfig(), errors: [`${path.basename(file)} is not valid JSON (${String((e as Error).message).slice(0, 80)}) — built-in routes in force`] };
    }
    for (const err of res.errors) console.warn(`[router] ${err}`);
  }
  s.cfg = { sig, ...res };
  return s.cfg;
}

// Breaker keys:
//   p:<provider>       the key is refused (401) — every model of the provider
//   a:<model id>       this model/endpoint is refused (403, missing permission)
//   r:<model id>       rate-limited — shared by every task on that model,
//                      because provider rate limits are per model per account
//                      (a 429 seen by vision.judge is real for llm.standard)
//   e:<task>:<model id> consecutive server/network failures — per task, so
//                      one feature's bad requests never cool another's model
function coolingOf(e: ModelEntry, task: TaskId): Cooling | null {
  const s = state();
  const t = s.deps.now();
  const left = (b: Breaker) => `${b.why} for ${Math.ceil((b.until - t) / 1000)} s`;
  for (const k of [`p:${e.provider}`, `a:${e.id}`]) {
    const b = s.breakers.get(k);
    if (b && b.until > t) return { kind: "auth", why: left(b) };
  }
  for (const k of [`r:${e.id}`, `e:${task}:${e.id}`]) {
    const b = s.breakers.get(k);
    if (b && b.until > t) return { kind: "soft", why: left(b) };
  }
  return null;
}

/** Only real provider answers teach the breaker: a cache hit asked nobody,
 *  and a 4xx is about the request, not the model's health. */
function noteOutcome(e: ModelEntry, task: TaskId, out: Outcome<unknown>, cd: RoutesConfig["cooldown"]): void {
  if (ROUTES[task].breaker === false) return;
  if (out.ok && out.cached) return;
  const s = state();
  const t = s.deps.now();
  const ek = `e:${task}:${e.id}`;
  if (out.ok) {
    for (const k of [ek, `r:${e.id}`, `a:${e.id}`, `p:${e.provider}`]) s.breakers.delete(k);
    return;
  }
  if (out.kind === "rate_limited") {
    const sec = Math.min(600, out.retryAfterSec ?? cd.rateLimitSec);
    s.breakers.set(`r:${e.id}`, { until: t + sec * 1000, why: "rate-limited", errors: 0 });
  } else if (out.kind === "auth") {
    const scope = out.authScope ?? (out.http === 403 ? "model" : "provider");
    s.breakers.set(scope === "provider" ? `p:${e.provider}` : `a:${e.id}`, {
      until: t + cd.authSec * 1000,
      why: scope === "provider" ? "key refused" : "model refused",
      errors: 0,
    });
  } else if (out.kind === "timeout" || (out.kind === "error" && (out.http === undefined || out.http >= 500))) {
    const b = s.breakers.get(ek) ?? { until: 0, why: "", errors: 0 };
    b.errors += 1;
    if (b.errors >= cd.errorsToTrip) {
      b.until = t + cd.errorSec * 1000;
      b.why = `${b.errors} failures in a row`;
      b.errors = 0;
    }
    s.breakers.set(ek, b);
  }
  // refused / bad_output / 4xx: the model is healthy; the next request may pass.
}

/** Secret-free snapshot for the console: config errors and open breakers. */
export function routerStatus(): { configErrors: string[]; cooling: { key: string; why: string; secondsLeft: number }[] } {
  const s = state();
  const t = s.deps.now();
  const cfg = loadRoutesConfig();
  return {
    configErrors: cfg.errors,
    cooling: [...s.breakers.entries()]
      .filter(([, b]) => b.until > t)
      .map(([key, b]) => ({ key, why: b.why, secondsLeft: Math.ceil((b.until - t) / 1000) })),
  };
}

// ---------------------------------------------------------------------------
// The call

export type Executor<T> = (m: ModelEntry) => Promise<Outcome<T>>;

export type RouteResult<T> =
  | { ok: true; value: T; entry: ModelEntry; attempts: number; fallback: boolean }
  | { ok: false; attempts: number; failures: { id: string; kind: FailKind }[]; reason: string };

/**
 * Run one task: plan the candidates, try them best-first, log every attempt.
 * Executors perform exactly the request their call site always made, with
 * the routed model's id (m.model); they return ok(...) / fail(...) or throw.
 *
 * `opts.cached`: for paid work our own cache can answer (animation clips),
 * every candidate's cache is checked BEFORE any provider is called, so an
 * approved, already-paid result is always reused — whichever model made it.
 */
export async function routeCall<T>(
  task: TaskId,
  executors: Partial<Record<Provider, Executor<T>>>,
  ctx: RouteCtx = {},
  opts: { cached?: (m: ModelEntry) => T | null | Promise<T | null> } = {}
): Promise<RouteResult<T>> {
  const s = state();
  const { config } = loadRoutesConfig();
  const speaks = (Object.keys(executors) as Provider[]).filter((p) => executors[p]);
  const keyCache = new Map<Provider, boolean>();
  for (const p of speaks) {
    try {
      keyCache.set(p, Boolean(await s.deps.keyed(p)));
    } catch {
      keyCache.set(p, false);
    }
  }
  const plan = planRoute(task, ctx, {
    speaks,
    keyed: (p) => keyCache.get(p) === true,
    cooling: (e) => coolingOf(e, task),
    config,
  });
  const callId = `${s.deps.now().toString(36)}-${(++s.seq).toString(36)}`;
  const failures: { id: string; kind: FailKind }[] = [];
  if (!plan.candidates.length) {
    return {
      ok: false,
      attempts: 0,
      failures,
      reason: plan.skipped.map((x) => `${x.id}: ${x.why}`).join("; ") || "no model for this task",
    };
  }

  // The log is best-effort: a failing write never fails the call.
  const row = (r: Omit<CallLogRow, "callId" | "task" | "purpose">) =>
    (async () => s.deps.log({ callId, task, purpose: ctx.purpose ?? null, ...r }))().catch(() => {});

  if (opts.cached) {
    for (const c of plan.candidates) {
      let hit: T | null = null;
      try {
        hit = (await opts.cached(c.entry)) ?? null;
      } catch {
        hit = null;
      }
      if (hit === null) continue;
      await row({
        ts: s.deps.now(), model: c.entry.id, provider: c.entry.provider, served: c.entry.model || null,
        ok: true, status: "ok", http: null, latencyMs: 0, attempt: 1, fallback: false,
        costUsd: 0, costSrc: "actual", units: null, note: "cache hit",
      });
      return { ok: true, value: hit, entry: c.entry, attempts: 0, fallback: false };
    }
  }

  for (let k = 0; k < plan.candidates.length; k++) {
    const c = plan.candidates[k];
    const exec = executors[c.entry.provider]!;
    const t0 = s.deps.now();
    let out: Outcome<T>;
    try {
      out = await exec(c.entry);
    } catch (e) {
      out = thrownFail<T>(e);
    }
    const latencyMs = s.deps.now() - t0;
    noteOutcome(c.entry, task, out, config.cooldown);
    const fallback = c.entry.id !== plan.primary;

    let costUsd = 0;
    let costSrc: CallLogRow["costSrc"] = "none";
    let units: Units | undefined;
    if (out.ok) {
      units = out.units ?? ctx.units;
      if (typeof out.costUsd === "number") {
        costUsd = out.costUsd;
        costSrc = "actual";
      } else if (units) {
        costUsd = estimateCost(c.entry, units);
        costSrc = "est";
      }
    }
    // The first attempt also says what the plan passed over and why.
    const deferred = plan.candidates.filter((p) => p.cooling && p !== c);
    const planNote =
      k === 0
        ? [
            deferred.length ? `deferred ${deferred.map((p) => `${p.entry.id} (${p.cooling})`).join(", ")}` : "",
            plan.skipped.length ? `skipped ${plan.skipped.map((x) => `${x.id} (${x.why})`).join(", ")}` : "",
          ]
        : [];
    const note = [out.note, c.cooling ? `tried while cooling: ${c.cooling}` : "", ...planNote]
      .filter(Boolean)
      .join(" | ");
    {
      await row({
        ts: t0,
        model: c.entry.id,
        provider: c.entry.provider,
        served: out.ok ? (out.servedModel ?? (c.entry.model || null)) : null,
        ok: out.ok,
        status: out.ok ? "ok" : out.kind,
        http: out.ok ? null : (out.http ?? null),
        latencyMs,
        attempt: k + 1,
        fallback,
        costUsd: Math.round(costUsd * 1e6) / 1e6,
        costSrc,
        units: units ? JSON.stringify(units) : null,
        note: note ? scrub(note) : null,
      });
    }
    if (out.ok) return { ok: true, value: out.value, entry: c.entry, attempts: k + 1, fallback };
    failures.push({ id: c.entry.id, kind: out.kind });
  }
  return {
    ok: false,
    attempts: plan.candidates.length,
    failures,
    reason: failures.map((f) => `${f.id}: ${f.kind}`).join("; "),
  };
}
