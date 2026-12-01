/**
 * Upscaling choice (build 47), the parts with no app imports so they can be
 * unit tested: what may happen to a film after it is finished, how the film's
 * own choice and the account's setting combine, and the provider adapters for
 * the two options that run on someone else's graphics card.
 *
 *   own_gpu   "My computer's graphics card" — the Sharpen helper
 *             (public/helper/virafold-sharpen.mjs): a sharpen job is queued
 *             for it the moment the film is finished.
 *   rent_gpu  "Rent a graphics card for this job" — a GPU rented per job.
 *   hosted    "A hosted upscaling service".
 *   keep720   "Keep 720p" — no upscale. The default for everyone.
 *
 * rent_gpu and hosted go through UpscaleProvider. Each has ONE concrete
 * adapter, and both are stubs: "not configured" until the owner adds the
 * provider's key, and even then they say plainly that sending a job is not
 * built yet. No account was created with either provider.
 *
 * Spec: virafold-sharp-pipeline §4 ("Where it runs" is the owner's decision).
 */
import type { DatabaseSync } from "node:sqlite";

export const UPSCALE_CHOICES = ["own_gpu", "rent_gpu", "hosted", "keep720"] as const;
export type UpscaleChoice = (typeof UPSCALE_CHOICES)[number];
export const DEFAULT_UPSCALE: UpscaleChoice = "keep720";

export function parseUpscaleChoice(v: unknown): UpscaleChoice | null {
  return typeof v === "string" && (UPSCALE_CHOICES as readonly string[]).includes(v) ? (v as UpscaleChoice) : null;
}

/** The film's own choice wins; else the account's; else Keep 720p. */
export function effectiveUpscale(film: unknown, account: unknown): UpscaleChoice {
  return parseUpscaleChoice(film) ?? parseUpscaleChoice(account) ?? DEFAULT_UPSCALE;
}

// ───────────────────────────── estimates ─────────────────────────────

/**
 * Graphics-card seconds per second of film, for a 720p film taken to 1080p by
 * Real-ESRGAN x2. ROUGH: from the owner's S2E01 v9 run (about 14,600 GPU
 * seconds for 85 clips, which included the face blend) on his own card. A
 * rented card of the same class should be in this range; measure on the first
 * real job and change this number.
 */
export const GPU_SECONDS_PER_FILM_SECOND = 20;

export interface UpscaleEstimate {
  usd: number;
  gpuHours: number;
  /** In plain words: where the number comes from. */
  basis: string;
}

export function estimateFor(usdPerGpuHour: number, filmSeconds: number, basis: string): UpscaleEstimate {
  const gpuHours = (Math.max(0, filmSeconds) * GPU_SECONDS_PER_FILM_SECOND) / 3600;
  return { usd: Math.round(gpuHours * usdPerGpuHour * 100) / 100, gpuHours: Math.round(gpuHours * 100) / 100, basis };
}

// ───────────────────────────── providers ─────────────────────────────

export interface UpscaleJob {
  clipId: string;
  /** Where the provider may fetch the finished 720p film (a signed, expiring URL). */
  sourceUrl: string;
  durationSec: number;
  width: number;
  height: number;
}

export type SubmitResult = { ok: true; providerJobId: string } | { ok: false; reason: string };

/** One way of upscaling on someone else's graphics card. */
export interface UpscaleProvider {
  id: string;
  kind: "rent_gpu" | "hosted";
  /** The provider's name, for the owner's settings page. */
  name: string;
  /** Environment variables that must be set before it can be used (names only, never values). */
  needs: string[];
  configured(env: Record<string, string | undefined>): boolean;
  /** Estimated price for a film of this length (prices checked 2026-12-01; not billed by us yet). */
  estimate(filmSeconds: number): UpscaleEstimate;
  submit(job: UpscaleJob, env: Record<string, string | undefined>): Promise<SubmitResult>;
}

const has = (env: Record<string, string | undefined>, keys: string[]) => keys.every((k) => (env[k] ?? "").trim().length > 0);

/**
 * Rent a graphics card per job: RunPod serverless (an RTX 4090 worker, billed
 * by the second while it runs). Price from runpod.io/pricing on 2026-12-01:
 * serverless RTX 4090 $1.34/hour. A Real-ESRGAN worker would have to be set up
 * there by the owner first (RUNPOD_UPSCALE_ENDPOINT).
 */
export const RUNPOD_ADAPTER: UpscaleProvider = {
  id: "runpod",
  kind: "rent_gpu",
  name: "RunPod (rented RTX 4090, per second)",
  needs: ["RUNPOD_API_KEY", "RUNPOD_UPSCALE_ENDPOINT"],
  configured(env) {
    return has(env, this.needs);
  },
  estimate(filmSeconds) {
    return estimateFor(1.34, filmSeconds, "RTX 4090 at $1.34 an hour (RunPod serverless list price, 2026-12-01), about 20 seconds of card time per second of film");
  },
  async submit(_job, env) {
    if (!this.configured(env)) return { ok: false, reason: "not configured" };
    return { ok: false, reason: "not built yet: the RunPod worker and its job call are a later build" };
  },
};

/**
 * A hosted upscaling service: Replicate (GPU billed by the second). Price from
 * replicate.com/pricing on 2026-12-01: an L40S at $3.51/hour. The model to run
 * (a Real-ESRGAN video version) is the owner's pick (REPLICATE_UPSCALE_MODEL).
 */
export const REPLICATE_ADAPTER: UpscaleProvider = {
  id: "replicate",
  kind: "hosted",
  name: "Replicate (hosted Real-ESRGAN)",
  needs: ["REPLICATE_API_TOKEN", "REPLICATE_UPSCALE_MODEL"],
  configured(env) {
    return has(env, this.needs);
  },
  estimate(filmSeconds) {
    return estimateFor(3.51, filmSeconds, "an L40S at $3.51 an hour (Replicate list price, 2026-12-01), about 20 seconds of card time per second of film");
  },
  async submit(_job, env) {
    if (!this.configured(env)) return { ok: false, reason: "not configured" };
    return { ok: false, reason: "not built yet: the Replicate job call is a later build" };
  },
};

export const PROVIDERS: Record<"rent_gpu" | "hosted", UpscaleProvider> = {
  rent_gpu: RUNPOD_ADAPTER,
  hosted: REPLICATE_ADAPTER,
};

/** Can this choice be picked right now? own_gpu and keep720 always; the others once configured. */
export function choiceAvailable(choice: UpscaleChoice, env: Record<string, string | undefined>): boolean {
  if (choice === "rent_gpu" || choice === "hosted") return PROVIDERS[choice].configured(env);
  return true;
}

// ───────────────────────────── settings (scratch-db testable) ─────────────────────────────

export function accountUpscale(db: DatabaseSync, email: string): UpscaleChoice {
  const r = db.prepare("SELECT upscale FROM users WHERE email = ?").get(email.toLowerCase()) as { upscale?: string } | undefined;
  return parseUpscaleChoice(r?.upscale) ?? DEFAULT_UPSCALE;
}

export function setAccountUpscale(db: DatabaseSync, email: string, choice: UpscaleChoice): boolean {
  return Number(db.prepare("UPDATE users SET upscale = ? WHERE email = ?").run(choice, email.toLowerCase()).changes) > 0;
}

/** null clears the film's own choice (the account's setting applies). Only the owner's own film. */
export function setFilmUpscale(db: DatabaseSync, email: string, clipId: string, choice: UpscaleChoice | null): boolean {
  return Number(db.prepare("UPDATE clips SET upscale = ? WHERE id = ? AND user_email = ?").run(choice, clipId, email.toLowerCase()).changes) > 0;
}

export function filmUpscale(db: DatabaseSync, email: string, clipId: string): { film: UpscaleChoice | null; effective: UpscaleChoice } | null {
  const r = db.prepare("SELECT upscale FROM clips WHERE id = ? AND user_email = ?").get(clipId, email.toLowerCase()) as { upscale?: string | null } | undefined;
  if (!r) return null;
  const film = parseUpscaleChoice(r.upscale);
  return { film, effective: film ?? accountUpscale(db, email) };
}

/**
 * What happens when a film finishes, decided without doing it:
 *   queue-sharpen  own_gpu: put a sharpen job in line for the helper
 *   provider       rent_gpu / hosted, configured: hand it to the adapter
 *   unconfigured   rent_gpu / hosted with no key: nothing; the film stays 720p
 *   none           keep720
 */
export type FinishAction =
  | { do: "queue-sharpen" }
  | { do: "provider"; provider: UpscaleProvider }
  | { do: "unconfigured"; provider: UpscaleProvider }
  | { do: "none" };

export function actionFor(choice: UpscaleChoice, env: Record<string, string | undefined>): FinishAction {
  if (choice === "own_gpu") return { do: "queue-sharpen" };
  if (choice === "rent_gpu" || choice === "hosted") {
    const provider = PROVIDERS[choice];
    return provider.configured(env) ? { do: "provider", provider } : { do: "unconfigured", provider };
  }
  return { do: "none" };
}
