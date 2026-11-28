/**
 * Dub drafts (build 45): the translation of a script film, made as a job so
 * the customer can read and correct it BEFORE a full render is spent on it.
 *
 * Job kind `dub-draft`. It is deliberately NOT registered with the side-job
 * runner: that runner stands down for as long as a film is rendering (hours),
 * and a translation is an AI call that uses no CPU here — there is no reason
 * to make it wait. This module runs the kind itself, one draft at a time:
 *   - the draft route kicks it after queueing a job,
 *   - a slow timer kicks it again, which is what picks a draft back up after a
 *     restart (the scheduler puts interrupted side jobs back to "queued" at
 *     boot; a draft that was half-translated simply starts over).
 *
 * It takes its jobs with the same claim as the side-job runner, so every start
 * counts as an attempt: a draft that has been interrupted twice is failed at
 * the next boot instead of being started a third time (side-jobs-core.ts).
 * And like that runner it shows the customer only errors written for them.
 */
import { createHash } from "node:crypto";
import { claimNextSideJob, getClip, insertNotification, updateSideJob } from "../db";
import { CustomerError, customerMessage, isCustomerError } from "../side-jobs-core";
import { llmComplete } from "../generate";
import { DUB_LANGS, spokenRows, translateScript, type DubComplete } from "../../dub-script";

export const DUB_DRAFT_KIND = "dub-draft";

/** Translate a screenplay's spoken lines with the app's own model chain. */
export function translateForDub(
  script: string,
  languageName: string,
  onProgress?: (done: number, total: number) => void
): Promise<string | null> {
  return translateScript(script, languageName, llmComplete as unknown as DubComplete, onProgress);
}

/** Fingerprint of a film's script: a draft is only good for the script it was made from. */
export function scriptFingerprint(script: string): string {
  return createHash("sha256").update(script).digest("hex").slice(0, 32);
}

declare global {
  var __virafoldDubDraftBusy: boolean | undefined;
  var __virafoldDubDraftTimer: ReturnType<typeof setInterval> | undefined;
}

const FAILED = "The translation could not be completed just now — nothing was rendered or charged. Press Translate to try again.";

export async function kickDubDrafts(): Promise<void> {
  if (globalThis.__virafoldDubDraftBusy) return;
  globalThis.__virafoldDubDraftBusy = true;
  try {
    for (;;) {
      const job = claimNextSideJob([DUB_DRAFT_KIND]);
      if (!job) return;
      try {
        const lang = String(job.input.language ?? "");
        const clip = job.clipId ? getClip(job.userEmail, job.clipId) : null;
        if (!clip || !clip.script || !DUB_LANGS[lang]) {
          throw new CustomerError("The film this translation was for is no longer in your library.");
        }
        let last = 0;
        const translated = await translateForDub(clip.script, DUB_LANGS[lang], (done, total) => {
          const now = Date.now();
          if (now - last < 1000 && done !== total) return;
          last = now;
          try {
            updateSideJob(job.id, { progress: { done, total, note: "translating", at: new Date().toISOString() } });
          } catch {
            /* progress is best-effort */
          }
        });
        if (!translated) throw new CustomerError(FAILED);
        updateSideJob(job.id, {
          status: "done",
          error: null,
          result: {
            language: lang,
            script: translated,
            // What was said in the original, line for line, for the review screen.
            original: spokenRows(clip.script),
            sourceHash: scriptFingerprint(clip.script),
            summary: `"${clip.title}" is translated into ${DUB_LANGS[lang]} and ready for you to read.`,
          },
        });
        try {
          insertNotification(job.userEmail, {
            id: `n-${job.id}`,
            title: "Your translation is ready to read",
            message: `"${clip.title}" is translated into ${DUB_LANGS[lang]}. Open Finishing tools → Dub to read it over before the film is made.`,
            time: new Date().toISOString(),
            read: false,
            type: "success",
          });
        } catch {
          /* a missed notification never fails the job */
        }
      } catch (e) {
        if (isCustomerError(e)) console.error(`[dub-draft] ${job.id} failed: ${e.message}`);
        else console.error(`[dub-draft] ${job.id} failed (not shown to the customer):`, e);
        try {
          updateSideJob(job.id, { status: "failed", error: customerMessage(e) });
        } catch {
          /* the next boot requeues it */
        }
      }
    }
  } finally {
    globalThis.__virafoldDubDraftBusy = false;
  }
}

// After a restart nobody presses Translate again: look for waiting drafts
// shortly after boot and every few minutes after that. One indexed SELECT
// when there is nothing to do.
if (!globalThis.__virafoldDubDraftTimer) {
  const t = setInterval(() => void kickDubDrafts().catch(() => {}), 3 * 60 * 1000);
  t.unref?.();
  globalThis.__virafoldDubDraftTimer = t;
  setTimeout(() => void kickDubDrafts().catch(() => {}), 20_000).unref?.();
}
