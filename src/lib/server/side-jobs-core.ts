/**
 * Side jobs (build 45), the parts with no app imports so they can be unit
 * tested against a scratch database and a scratch folder: which errors a
 * customer may read, the claim and the requeue-at-boot with their attempt
 * counter, the list limit, and the poster a finished copy takes with it.
 */
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

// ───────────────────────────── errors ─────────────────────────────

/** What a customer reads when a job failed for a reason that is ours, not theirs. */
export const GENERIC_JOB_ERROR = "Something went wrong on our side. Please try again; if it keeps happening, contact support.";

/**
 * An error whose message was WRITTEN FOR THE CUSTOMER. A job handler throws
 * this for anything the customer should read ("This video is already
 * vertical…"). Every other error — a failed fs call, a bug, a library's
 * message, all of which can carry server paths — is logged in full and the
 * customer is shown GENERIC_JOB_ERROR instead.
 *
 * It is recognised by its mark, not by `instanceof`: the measuring modules
 * (quality-core, melody-core) have no imports and mark their own errors, and
 * a bundler may load this file more than once.
 */
export class CustomerError extends Error {
  readonly customerFacing = true;
  constructor(message: string) {
    super(message);
    this.name = "CustomerError";
  }
}

export function isCustomerError(e: unknown): e is Error {
  return e instanceof Error && (e as { customerFacing?: unknown }).customerFacing === true;
}

/** The sentence stored as a failed job's `error`: the error's own words only when they were written for the customer. */
export function customerMessage(e: unknown): string {
  return isCustomerError(e) && e.message.trim() ? e.message.slice(0, 500) : GENERIC_JOB_ERROR;
}

// ───────────────────────────── attempts ─────────────────────────────

/**
 * How many times the server starts one job. A job that takes the whole
 * process down with it (a file built to exhaust memory) is "running" again
 * at the next boot; without a limit it would be requeued and bring the
 * server down at every boot.
 */
export const SIDE_JOB_MAX_ATTEMPTS = 2;
export const SIDE_JOB_GAVE_UP =
  "This job stopped twice before it could finish, so we have stopped trying. Nothing was changed. If the video plays normally, contact support and we will look at it.";

/** Oldest queued job among the given kinds, marked running and counted as one more attempt. Returns its id. */
export function claimNextSideJobId(db: DatabaseSync, kinds: string[], nowIso: string): string | null {
  if (!kinds.length) return null;
  const r = db
    .prepare(`SELECT id FROM side_jobs WHERE status = 'queued' AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY created_at LIMIT 1`)
    .get(...kinds) as { id: string } | undefined;
  if (!r) return null;
  const done = db
    .prepare("UPDATE side_jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'")
    .run(nowIso, r.id);
  return Number(done.changes) > 0 ? r.id : null;
}

/**
 * After a restart nothing is running. Jobs that were interrupted go back in
 * the queue — except one the server has already started SIDE_JOB_MAX_ATTEMPTS
 * times, which is failed with words for the customer instead. (A sharpen job
 * is run by the customer's helper and never counts attempts here, so it is
 * always put back.)
 */
export function requeueStuckSideJobRows(
  db: DatabaseSync,
  nowMs: number,
  olderThanMs = 0,
  maxAttempts = SIDE_JOB_MAX_ATTEMPTS
): { requeued: number; failed: number } {
  const cut = new Date(nowMs - olderThanMs).toISOString();
  const now = new Date(nowMs).toISOString();
  const failed = Number(
    db
      .prepare("UPDATE side_jobs SET status = 'failed', error = ?, progress = NULL, updated_at = ? WHERE status = 'running' AND updated_at <= ? AND attempts >= ?")
      .run(SIDE_JOB_GAVE_UP, now, cut, maxAttempts).changes
  );
  const requeued = Number(
    db.prepare("UPDATE side_jobs SET status = 'queued', updated_at = ? WHERE status = 'running' AND updated_at <= ?").run(now, cut).changes
  );
  return { requeued, failed };
}

// ───────────────────────────── small things ─────────────────────────────

/** A `?limit=` as SQLite's LIMIT needs it: a whole number from 1 to `max` (2.5, "abc", -3 and 1e9 all become one). */
export function clampLimit(raw: unknown, fallback = 30, max = 200): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
}

/**
 * The poster a finished copy takes with it. A copy used to point at the
 * original's own `<id>-thumb.jpg`, which is deleted with the original — and
 * the copy lost its picture. The file is copied to `<newId>-thumb.jpg` beside
 * the videos and that path (relative to `cwd`, like every thumb_path) is
 * returned; null when the original has no poster on disk.
 */
export function copyPoster(cwd: string, thumbPath: string | null | undefined, newId: string): string | null {
  if (!thumbPath || !/^[A-Za-z0-9_-]{1,120}$/.test(newId)) return null;
  const rel = path.join("data", "renders", `${newId}-thumb.jpg`);
  try {
    const dest = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(cwd, thumbPath), dest);
    return rel;
  } catch {
    return null;
  }
}
