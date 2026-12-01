/**
 * Upscaling choice (build 47), app side: what the settings page shows, and the
 * step the render worker takes when a film is finished. The choices and the
 * adapters are in upscale-core.ts.
 *
 * "My computer's graphics card" queues an ordinary sharpen job — exactly the
 * job the Sharpen tool's button makes (side_jobs, kind "sharpen"), with the
 * same refusals — and the customer's helper picks it up. Nothing here runs on
 * the server's own CPU.
 */
import fs from "node:fs";
import path from "node:path";
import { isAdminEmail } from "../auth";
import { bestPlanFor, getClip, getDb, insertSideJob } from "../db";
import { probeVideo } from "./sharpen";
import { SHARPEN_KIND, SHARPEN_MAX_BYTES, sharpenRefusal, sourceProblem } from "./sharpen-core";
import {
  accountUpscale,
  actionFor,
  choiceAvailable,
  effectiveUpscale,
  PROVIDERS,
  UPSCALE_CHOICES,
  type UpscaleChoice,
} from "./upscale-core";

const env = () => process.env as Record<string, string | undefined>;

/** The four options as the settings card shows them (no key names or values). */
export function upscaleOptions(filmSeconds = 600): {
  id: UpscaleChoice;
  available: boolean;
  provider?: string;
  estimate?: { usd: number; gpuHours: number; basis: string; filmSeconds: number };
}[] {
  return UPSCALE_CHOICES.map((id) => {
    if (id === "rent_gpu" || id === "hosted") {
      const p = PROVIDERS[id];
      return { id, available: choiceAvailable(id, env()), provider: p.name, estimate: { ...p.estimate(filmSeconds), filmSeconds } };
    }
    return { id, available: true };
  });
}

export function upscaleChoiceAvailable(choice: UpscaleChoice): boolean {
  return choiceAvailable(choice, env());
}

/**
 * Queue a sharpen job for a finished film, for the customer's helper. The
 * same checks as the Sharpen button (one open job per film, at most three at
 * a time, a sharpened copy is never re-sharpened, paid plans only) without
 * the button's per-hour limit — one finished film makes at most one job.
 */
export async function queueHelperSharpen(email: string, clipId: string): Promise<{ queued: boolean; why?: string; jobId?: string }> {
  const clip = getClip(email, clipId);
  if (!clip || clip.status !== "ready" || !clip.outputPath) return { queued: false, why: "not a finished film" };
  if (bestPlanFor(email) === "Free" && !isAdminEmail(email)) return { queued: false, why: "free plan" };
  const early = sharpenRefusal(getDb(), email, clipId, false);
  if (early) return { queued: false, why: early.code };
  const abs = path.join(process.cwd(), clip.outputPath);
  let bytes = 0;
  try {
    bytes = fs.statSync(abs).size;
  } catch {
    return { queued: false, why: "file missing" };
  }
  const facts = await probeVideo(abs);
  if (!facts) return { queued: false, why: "unreadable" };
  const problem = sourceProblem(facts);
  if (problem) return { queued: false, why: problem };
  if (bytes > SHARPEN_MAX_BYTES) return { queued: false, why: "too large" };
  // Checked again with nothing awaited before the insert (as in the route).
  const late = sharpenRefusal(getDb(), email, clipId, false);
  if (late) return { queued: false, why: late.code };
  const job = insertSideJob(email, SHARPEN_KIND, clipId, {
    title: clip.title,
    bytes,
    durationSec: facts.durationSec,
    width: facts.width,
    height: facts.height,
    force: false,
    auto: true,
  });
  return { queued: true, jobId: job.id };
}

/**
 * Called by the render worker when a film is finished. Best-effort: it never
 * fails the render. Returns a one-line note for the log.
 */
export async function upscaleAfterFinish(email: string, clipId: string): Promise<string> {
  const clip = getClip(email, clipId);
  if (!clip) return "upscale: film not found";
  const choice = effectiveUpscale(clip.upscale, accountUpscale(getDb(), email));
  const act = actionFor(choice, env());
  switch (act.do) {
    case "none":
      return "upscale: keep 720p";
    case "queue-sharpen": {
      const r = await queueHelperSharpen(email, clipId);
      return r.queued ? `upscale: sharpen job ${r.jobId} queued for the helper` : `upscale: helper job not queued (${r.why})`;
    }
    case "unconfigured":
      return `upscale: ${act.provider.name} is not configured — the film stays 720p`;
    case "provider": {
      // The adapters are stubs: they say "not built yet" and the film stays 720p.
      const r = await act.provider
        .submit({ clipId, sourceUrl: "", durationSec: 0, width: 0, height: 0 }, env())
        .catch((e: unknown) => ({ ok: false as const, reason: String(e instanceof Error ? e.message : e).slice(0, 120) }));
      return r.ok ? `upscale: sent to ${act.provider.name} (${r.providerJobId})` : `upscale: ${act.provider.name}: ${r.reason} — the film stays 720p`;
    }
  }
}
