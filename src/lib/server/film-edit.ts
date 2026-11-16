/**
 * Shared rules for everything that changes a finished film in place: the scene
 * editor, the Cutting Room, the frame review and "animate film".
 *
 * Two things were missing everywhere and are owned here:
 *
 *  - ONE change at a time per film. Every editor reads plan.json, works for
 *    seconds to minutes, then writes plan.json and the film back. Two of them
 *    at once (two tabs, an impatient second click, the phone and the laptop)
 *    each wrote their own copy and one edit was lost — or two ffmpeg runs
 *    wrote the same film.
 *
 *  - Which film the customer is actually served. A film that went through the
 *    GPU master is a different, better file than anything the server can
 *    splice. Re-splicing it here quietly swaps the mastered film for the
 *    standard cut, so the editors need to know, and say so.
 */

import { filmServing, getMasterJob } from "./db";

declare global {
  // Survives route-bundle duplication and dev-mode module reloads.
  var __virafoldFilmLocks: Set<string> | undefined;
}

const locks = (): Set<string> => (globalThis.__virafoldFilmLocks ??= new Set<string>());

export const FILM_BUSY =
  "This film is already being changed — wait for that to finish, then try again.";

/** Run `fn` as the film's only editor. Returns null when another change to the
 *  same film is still running (the caller answers 409 with FILM_BUSY). */
export async function withFilmLock<T>(clipId: string, fn: () => Promise<T>): Promise<T | null> {
  const held = locks();
  if (held.has(clipId)) return null;
  held.add(clipId);
  try {
    return await fn();
  } finally {
    held.delete(clipId);
  }
}

/** True while some editor holds the film (uploads check this before reading it). */
export function filmIsBeingEdited(clipId: string): boolean {
  return locks().has(clipId);
}

/**
 * The film went through (or is waiting for) the GPU master: the file being
 * served is the laptop's, not the server's own splice.
 */
export function masterState(email: string, clipId: string): "none" | "queued" | "running" | "done" | "failed" | "hold" {
  const job = getMasterJob(email, clipId);
  if (!job) return "none";
  return (["queued", "running", "done", "failed", "hold"] as const).find((s) => s === job.status) ?? "none";
}

/**
 * Is the film people are served right now the GPU master (or about to be)?
 *
 *  - a master is queued or running → yes: whatever is on disk is about to be
 *    replaced by the laptop's build of the current plan;
 *  - a master finished and the file has not been rewritten since → yes —
 *    also when a LATER pass failed: the previous master is still the file;
 *  - a master finished but the film was re-cut on the server afterwards → no,
 *    the standard cut is being served again;
 *  - no master ever finished → no.
 *
 * When it is, a change must travel THROUGH the master (update the plan and
 * queue a pass) — a server splice would swap the mastered film for the
 * standard cut without telling anyone.
 */
export function servedFilmIsMaster(email: string, clip: { id: string; outputPath: string | null }): boolean {
  const job = getMasterJob(email, clip.id);
  if (!job) return false;
  if (job.status === "queued" || job.status === "running") return true;
  // Whatever the job row says NOW (a later pass may have failed, a successful
  // one may have ended re-queued): is the file on disk the master's?
  return filmServing(clip.id, clip.outputPath, job).mastered;
}

/** A master pass is queued or running: the film on disk is about to be
 *  replaced by the laptop's build of the plan. */
export function masterPending(email: string, clipId: string): boolean {
  const s = getMasterJob(email, clipId)?.status;
  return s === "queued" || s === "running";
}

export const NO_SEGMENTS =
  "This change needs the film's per-scene video files, and they are no longer on the server (older films drop them to save space). " +
  "Render the film again to make this kind of edit.";

/** What the editors say after a change that travels through the GPU master. */
export const VIA_MASTER =
  "Saved. This film is GPU-mastered, so the change appears in the film after the next master pass — it is queued now and runs when the studio laptop is online.";
