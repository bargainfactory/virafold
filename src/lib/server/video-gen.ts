/**
 * AI motion: animate a generated still into a short video clip via xAI's
 * Imagine Video API (images-to-video). Used by the script-video renderer to
 * turn static AI imagery beats into moving shots.
 *
 * Billing reality drives the design: generation is priced per second, so
 * every call is (a) gated by a per-plan monthly seconds allowance, (b) cached
 * by content hash so re-renders never re-bill, and (c) strictly additive —
 * any failure falls back to the existing zoompan still, never a blank beat.
 *
 * API (recon-verified 2026-10-13): POST https://api.x.ai/v1/videos/generations
 * {model, prompt, image:{url}, duration} → {request_id}; poll
 * GET /v1/videos/{id} until status done|failed|expired; download video.url.
 * The input image must be a PUBLIC url — stills are published at a one-time
 * token path under /api/frames/ for the duration of the generation.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { resolveField } from "./integrations";
import { publicOriginStatic } from "./base-url";
import { animSecondsThisMonth, insertEvent } from "./db";

export const ANIM_MODELS = {
  lite: "grok-imagine-video-1.5-lite", // $0.02/s
  premium: "grok-imagine-video-1.5", // $0.08/s
} as const;

/** Monthly AI-motion seconds by plan. Free stays 0 — per-second billing. */
export const ANIM_MONTHLY_SECONDS: Record<string, number> = {
  Free: 0,
  Lite: 60,
  Starter: 150,
  "Creator Pro": 360,
  Agency: 900,
};

export function animAllowance(plan: string, email: string): number {
  const admins = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (admins.includes(email.toLowerCase())) return Number.POSITIVE_INFINITY;
  return ANIM_MONTHLY_SECONDS[plan] ?? 0;
}

export function animSecondsLeft(plan: string, email: string): number {
  const cap = animAllowance(plan, email);
  if (!Number.isFinite(cap)) return Number.POSITIVE_INFINITY;
  return Math.max(0, cap - animSecondsThisMonth(email));
}

export const FRAMES_DIR = path.join(process.cwd(), "data", "renders", "frames");
const CACHE_DIR = path.join(process.cwd(), "data", "renders", "vidcache");
const POLL_MS = 5000;
const DEADLINE_MS = 4 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Moderation-aware result: "blocked" means the fixed content filter refused
 *  the prompt or withheld the output — callers rewrite once and retry; null
 *  is any other failure (callers keep the still). */
type AnimResult = { file: string; billedSeconds: number } | "blocked" | null;

const MOD_RE = /moderat|content[_ ]?policy|invalid_argument|flagged|unsafe|prohibit/i;

/**
 * One LLM pass that strips filter-trigger wording from a motion prompt while
 * preserving the shot. Biblical action ("strikes the giant's forehead", "fire
 * falls on the altar") overflags xAI's fixed video moderation even when the
 * visual is G-rated; a neutral cinematic rewrite usually passes. Quoted
 * dialogue is kept verbatim — speak clips speak the prompt's quotes.
 */
async function sanitizeMotion(motion: string): Promise<string | null> {
  try {
    const { llmComplete } = await import("./generate");
    const res = await llmComplete(
      "A video model's automatic content filter overflagged this motion description from a gentle children's cartoon. Rewrite it into neutral, non-graphic cinematic language: keep the same visual outcome, camera work and emotional beat; remove or soften words implying violence, impact on a person, weapons, injury, fire on people, or danger. If the text contains quoted dialogue, keep every quoted word EXACTLY unchanged. Return JSON {\"motion\":\"<rewrite>\"}.",
      motion,
      {
        type: "object",
        properties: { motion: { type: "string" } },
        required: ["motion"],
        additionalProperties: false,
      },
      { tier: "standard", maxTokens: 600, context: "anim-sanitize" }
    );
    if (!res) return null;
    const out = String((JSON.parse(res.text) as { motion?: string }).motion ?? "").trim();
    return out.length >= 10 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Animate one still. Returns the cached mp4 path and the seconds that were
 * actually billed (0 on a cache hit), or null on any failure — callers keep
 * the still. `email` is only used for the usage-telemetry event.
 */
export async function animateStill(opts: {
  email: string;
  pngPath: string;
  motion: string;
  durationSec: number;
  model: string;
  /** Character portraits for pixel-level continuity — reference_images on
   *  video-1.5 (verified live): the model matches the faces to these instead
   *  of re-imagining them from the prompt. */
  refPaths?: string[];
  /** false = do not count these seconds against the plan's monthly AI-motion
   *  allowance (products paid per item, e.g. photo-to-video credits). */
  meter?: boolean;
  /** Build 47: "720p" for every non-lip film beat (clip-gate-core
   *  ANIM_RESOLUTION). Unset = the provider's default size (about 736x400),
   *  as before. A clip that comes back under 1280x720 is asked for once more. */
  resolution?: "720p";
}): Promise<{ file: string; billedSeconds: number } | null> {
  const key = resolveField("llm", "xaiApiKey");
  if (!key) return null;
  opts = { ...opts, motion: (await import("./look")).applyLook(opts.motion) };
  const dur = Math.min(15, Math.max(1, Math.ceil(opts.durationSec)));

  let png: Buffer;
  try {
    png = fs.readFileSync(opts.pngPath);
  } catch {
    return null;
  }
  const refs: Buffer[] = [];
  for (const p of (opts.refPaths ?? []).slice(0, 6)) {
    try {
      refs.push(fs.readFileSync(p));
    } catch {
      /* missing portrait — continue without it */
    }
  }

  // Content-addressed cache: same still + same motion + same model + same
  // duration + same references = same clip; regens re-bill nothing.
  const cachePathOf = (motion: string, model: string) => {
    const h = crypto
      .createHash("sha256")
      .update(png)
      .update(motion)
      .update(model)
      .update(String(dur));
    for (const r of refs) h.update(r);
    // A 720p clip is a different clip: a small one made before is never
    // served for it. (Unset leaves every existing cache key as it was.)
    if (opts.resolution) h.update(`res:${opts.resolution}`);
    return path.join(CACHE_DIR, `${h.digest("hex").slice(0, 16)}.mp4`);
  };
  const cachedClip = (p: string) => (fs.existsSync(p) && fs.statSync(p).size > 10_000 ? { file: p, billedSeconds: 0 } : null);

  const runOnce = async (motion: string, model: string, why?: { http?: number; body?: string }): Promise<AnimResult> => {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const cachedPath = cachePathOf(motion, model);
    const hit = cachedClip(cachedPath);
    if (hit) return hit;

    // Publish the frame (and any reference portraits) at one-time token URLs.
    fs.mkdirSync(FRAMES_DIR, { recursive: true });
    const token = crypto.randomBytes(16).toString("hex");
    const framePath = path.join(FRAMES_DIR, `${token}.png`);
    fs.writeFileSync(framePath, png);
    const refTokens: string[] = [];
    for (const r of refs) {
      const t = crypto.randomBytes(16).toString("hex");
      fs.writeFileSync(path.join(FRAMES_DIR, `${t}.png`), r);
      refTokens.push(t);
    }
    const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

    /** One paid generation, downloaded: the mp4 bytes, "blocked", or null. */
    const generate = async (): Promise<Buffer | "blocked" | null> => {
      const start = await fetch("https://api.x.ai/v1/videos/generations", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          prompt: motion,
          image: { url: `${publicOriginStatic()}/api/frames/${token}` },
          ...(refTokens.length
            ? { reference_images: refTokens.map((t) => ({ url: `${publicOriginStatic()}/api/frames/${t}` })) }
            : {}),
          duration: dur,
          ...(opts.resolution ? { resolution: opts.resolution } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!start.ok) {
        // Input-side moderation surfaces as an invalid_argument error body.
        const errBody = await start.text().catch(() => "");
        if (why) {
          why.http = start.status;
          why.body = errBody.slice(0, 300);
        }
        return MOD_RE.test(errBody) ? "blocked" : null;
      }
      const started = (await start.json()) as Record<string, unknown>;
      const requestId = String(started.request_id ?? started.id ?? "");
      if (!requestId) return null;

      const deadline = Date.now() + DEADLINE_MS;
      let videoUrl: string | null = null;
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        try {
          const p = await fetch(`https://api.x.ai/v1/videos/${requestId}`, {
            headers,
            signal: AbortSignal.timeout(20_000),
          });
          if (!p.ok) continue;
          const j = (await p.json()) as {
            status?: string;
            video?: { url?: string };
            url?: string;
            respect_moderation?: boolean;
          };
          if (j.status === "done") {
            videoUrl = j.video?.url ?? j.url ?? null;
            // Output-side moderation: generation "done" but the clip was
            // withheld (respect_moderation:false / no usable url).
            if (!videoUrl || j.respect_moderation === false) return "blocked";
            break;
          }
          if (j.status === "failed" || j.status === "expired") return null;
        } catch {
          /* transient poll error — keep polling until the deadline */
        }
      }
      if (!videoUrl) return null;

      const dl = await fetch(videoUrl, { signal: AbortSignal.timeout(60_000) });
      if (!dl.ok) return null;
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length < 10_000) return null;
      // Usage telemetry → monthly allowance accounting. Billed = requested
      // duration (per-second pricing), recorded on every paid success — a
      // resolution re-request below is a second paid generation.
      insertEvent(
        opts.meter === false ? "anim_seconds_paid" : "anim_seconds",
        opts.email.toLowerCase(),
        JSON.stringify({ s: dur, m: model, ...(opts.resolution ? { r: opts.resolution } : {}) })
      );
      return buf;
    };

    try {
      let blocked = false;
      let paid = 0;
      const gen = async (): Promise<Buffer | null> => {
        // A thrown second request must not lose the first, paid clip.
        const b = await generate().catch(() => null);
        if (b === "blocked") blocked = true;
        if (!b || b === "blocked") return null;
        paid++;
        return b;
      };
      let buf: Buffer | null;
      if (opts.resolution) {
        // Build 47: a clip asked for at 720p that comes back smaller is asked
        // for ONCE more; whatever comes back then is kept, with a warning.
        const { requestAtResolution, probeClip } = await import("./clip-gate-core");
        const probeBuf = async (b: Buffer) => {
          const tmp = `${cachedPath}.${crypto.randomBytes(4).toString("hex")}.probe.mp4`;
          try {
            fs.writeFileSync(tmp, b);
            const d = await probeClip(tmp);
            return d ? { width: d.width, height: d.height } : null;
          } finally {
            fs.rmSync(tmp, { force: true });
          }
        };
        const got = await requestAtResolution(gen, probeBuf);
        buf = got.value;
        if (got.attempts > 1)
          console.warn(
            `[anim] a ${opts.resolution} request came back ${got.dims ? `${got.dims.width}x${got.dims.height}` : "at an unknown size"} — ` +
              (got.low ? "asked again once; still under 1280x720, accepted" : "asked again once; the second clip is HD")
          );
      } else buf = await gen();
      if (!buf) return blocked && paid === 0 ? "blocked" : null;
      fs.writeFileSync(cachedPath, buf);
      return { file: cachedPath, billedSeconds: dur * paid };
    } catch {
      return null;
    } finally {
      fs.rmSync(framePath, { force: true });
      for (const t of refTokens) fs.rmSync(path.join(FRAMES_DIR, `${t}.png`), { force: true });
    }
  };

  // Which model animates is model-router.ts's call (video.animate.premium /
  // .lite). Premium beats try Google Omni Flash first when a Gemini key is
  // connected (video integration): better physics and reference-sheet
  // consistency. Any failure there — block, quota, drift — falls through to
  // the xAI model; a rate-limited Omni cools and waits behind xAI a while.
  const { routeCall, ok, fail, httpFail } = await import("./model-router");
  type Clip = { file: string; billedSeconds: number };
  const premium = opts.model === ANIM_MODELS.premium;
  const task = premium ? "video.animate.premium" : "video.animate.lite";
  const clipOk = (c: Clip) =>
    ok(c, c.billedSeconds === 0 ? { costUsd: 0, note: "cache hit", cached: true } : { units: { seconds: c.billedSeconds } });
  const viaXai = (motion: string) => async (m: { model: string }) => {
    const why: { http?: number; body?: string } = {};
    const r = await runOnce(motion, m.model, why);
    if (r === "blocked") return fail("refused", { http: why.http, note: "moderation" });
    if (!r) return why.http ? httpFail(why.http, why.body) : fail("error");
    return clipOk(r);
  };
  const viaOmni = async (m: { model: string }) => {
    const { omniAnimateStill } = await import("./omni-video");
    const info: { http?: number; body?: string } = {};
    const g = await omniAnimateStill({ ...opts, omniModel: m.model }, info);
    if (g) return clipOk(g);
    return info.http ? httpFail(info.http, info.body) : fail("error");
  };
  const ctx = {
    purpose: opts.meter === false ? "photo-video" : "animate",
    seconds: dur,
    units: { seconds: dur },
    // A caller asking for some other xAI video model still gets it.
    prefer: premium || opts.model === ANIM_MODELS.lite ? null : `xai:${opts.model}`,
  };
  const xaiBlocked = (r: { ok: boolean; failures?: { id: string; kind: string }[] }) =>
    !r.ok && (r.failures ?? []).some((f) => f.id.startsWith("xai:") && f.kind === "refused");

  // Every candidate's cache is checked before anyone is paid: a shot made
  // (and approved) on either model is reused, never re-animated.
  const { omniCachedClip } = await import("./omni-video");
  const cacheOf = (motion: string) => (m: { provider: string; model: string }) =>
    m.provider === "google" ? omniCachedClip({ ...opts, motion, omniModel: m.model }) : cachedClip(cachePathOf(motion, m.model));

  let routed = await routeCall<Clip>(
    task,
    premium ? { google: viaOmni, xai: viaXai(opts.motion) } : { xai: viaXai(opts.motion) },
    ctx,
    { cached: cacheOf(opts.motion) }
  );
  if (routed.ok) return routed.value;
  if (!xaiBlocked(routed)) return null;
  // The overflag log: the retry trigger now, evidence for xAI support later.
  insertEvent("anim_blocked", opts.email.toLowerCase(), JSON.stringify({ m: opts.model, p: opts.motion.slice(0, 300) }));
  const safe = await sanitizeMotion(opts.motion);
  if (safe && safe.trim() !== opts.motion.trim()) {
    console.error("[anim] moderation blocked a motion prompt — retrying once with a sanitized rewrite");
    // The rewrite goes to xAI only, as before: Omni already had its turn.
    routed = await routeCall<Clip>(task, { xai: viaXai(safe) }, ctx, { cached: cacheOf(safe) });
    if (routed.ok) return routed.value;
    if (!xaiBlocked(routed)) return null;
  }
  insertEvent("anim_blocked", opts.email.toLowerCase(), JSON.stringify({ m: opts.model, p: "RETRY_ALSO_BLOCKED" }));
  return null;
}

/**
 * Lip-synced speaking close-up (verified live): the premium video model speaks
 * the line from the prompt in an xAI voice (reference_audios {voice_id} — the
 * form that needs no external-URL permission) while animating the character's
 * mouth to it. The returned mp4 carries the speech as its own audio track;
 * callers use that audio AS the line's voice-track segment, so picture and
 * sound are from one clip and sync is exact by construction.
 */
export async function generateSpeakClip(opts: {
  email: string;
  startImagePath: string;
  prompt: string;
  voiceId: string;
  durationSec: number;
}): Promise<{ file: string; billedSeconds: number } | null> {
  const key = resolveField("llm", "xaiApiKey");
  if (!key) return null;
  opts = { ...opts, prompt: (await import("./look")).applyLook(opts.prompt) };
  const dur = Math.min(15, Math.max(4, Math.ceil(opts.durationSec)));
  let png: Buffer;
  try {
    png = fs.readFileSync(opts.startImagePath);
  } catch {
    return null;
  }
  // The speaking model is model-router.ts's call (video.lipsync); default
  // ANIM_MODELS.premium, the one model that speaks a voice_id.
  const speakPathOf = (prompt: string, model: string) =>
    path.join(
      CACHE_DIR,
      `spk-${crypto
        .createHash("sha256")
        .update(png)
        .update(prompt)
        .update(opts.voiceId)
        .update(model)
        .update(String(dur))
        .digest("hex")
        .slice(0, 16)}.mp4`
    );
  const runOnce = async (prompt: string, model: string, why?: { http?: number; body?: string }): Promise<AnimResult> => {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const cachedPath = speakPathOf(prompt, model);
    if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 10_000) {
      return { file: cachedPath, billedSeconds: 0 };
    }
    fs.mkdirSync(FRAMES_DIR, { recursive: true });
    const token = crypto.randomBytes(16).toString("hex");
    const framePath = path.join(FRAMES_DIR, `${token}.png`);
    fs.writeFileSync(framePath, png);
    const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
    try {
      const start = await fetch("https://api.x.ai/v1/videos/generations", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          prompt,
          image: { url: `${publicOriginStatic()}/api/frames/${token}` },
          reference_audios: [{ voice_id: opts.voiceId }],
          duration: dur,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!start.ok) {
        const errBody = await start.text().catch(() => "");
        if (why) {
          why.http = start.status;
          why.body = errBody.slice(0, 300);
        }
        return MOD_RE.test(errBody) ? "blocked" : null;
      }
      const started = (await start.json()) as Record<string, unknown>;
      const requestId = String(started.request_id ?? started.id ?? "");
      if (!requestId) return null;
      const deadline = Date.now() + DEADLINE_MS;
      let videoUrl: string | null = null;
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        try {
          const p = await fetch(`https://api.x.ai/v1/videos/${requestId}`, {
            headers,
            signal: AbortSignal.timeout(20_000),
          });
          if (!p.ok) continue;
          const j = (await p.json()) as {
            status?: string;
            video?: { url?: string };
            url?: string;
            respect_moderation?: boolean;
          };
          if (j.status === "done") {
            videoUrl = j.video?.url ?? j.url ?? null;
            if (!videoUrl || j.respect_moderation === false) return "blocked";
            break;
          }
          if (j.status === "failed" || j.status === "expired") return null;
        } catch {
          /* keep polling */
        }
      }
      if (!videoUrl) return null;
      const dl = await fetch(videoUrl, { signal: AbortSignal.timeout(60_000) });
      if (!dl.ok) return null;
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length < 10_000) return null;
      fs.writeFileSync(cachedPath, buf);
      insertEvent("anim_seconds", opts.email.toLowerCase(), JSON.stringify({ s: dur, m: model, speak: 1 }));
      return { file: cachedPath, billedSeconds: dur };
    } catch {
      return null;
    } finally {
      fs.rmSync(framePath, { force: true });
    }
  };

  const { routeCall, ok, fail, httpFail } = await import("./model-router");
  type Clip = { file: string; billedSeconds: number };
  const speak = (prompt: string) => async (m: { model: string }) => {
    const why: { http?: number; body?: string } = {};
    const r = await runOnce(prompt, m.model, why);
    if (r === "blocked") return fail("refused", { http: why.http, note: "moderation" });
    if (!r) return why.http ? httpFail(why.http, why.body) : fail("error");
    return ok(r, r.billedSeconds === 0 ? { costUsd: 0, note: "cache hit", cached: true } : { units: { seconds: r.billedSeconds } });
  };
  const ctx = { purpose: `lipsync:${opts.voiceId}`, seconds: dur, units: { seconds: dur } };
  const model = ANIM_MODELS.premium; // the event-log label, as before
  const blocked = (r: { ok: boolean; failures?: { kind: string }[] }) =>
    !r.ok && (r.failures ?? []).some((f) => f.kind === "refused");

  // A clip already made for this line is reused before anything is paid.
  const spoken = (prompt: string) => (m: { model: string }) => {
    const p = speakPathOf(prompt, m.model);
    return fs.existsSync(p) && fs.statSync(p).size > 10_000 ? { file: p, billedSeconds: 0 } : null;
  };
  let res = await routeCall<Clip>("video.lipsync", { xai: speak(opts.prompt) }, ctx, { cached: spoken(opts.prompt) });
  if (res.ok) return res.value;
  if (!blocked(res)) return null;
  insertEvent("anim_blocked", opts.email.toLowerCase(), JSON.stringify({ m: model, speak: 1, p: opts.prompt.slice(0, 300) }));
  // sanitizeMotion keeps quoted dialogue verbatim, so the spoken line and
  // its lipsync are unchanged — only the scene description gets neutralized.
  const safe = await sanitizeMotion(opts.prompt);
  if (safe && safe.trim() !== opts.prompt.trim()) {
    console.error("[anim] moderation blocked a speak clip — retrying once with a sanitized rewrite");
    res = await routeCall<Clip>("video.lipsync", { xai: speak(safe) }, ctx, { cached: spoken(safe) });
    if (res.ok) return res.value;
    if (!blocked(res)) return null;
  }
  insertEvent("anim_blocked", opts.email.toLowerCase(), JSON.stringify({ m: model, speak: 1, p: "RETRY_ALSO_BLOCKED" }));
  return null;
}
