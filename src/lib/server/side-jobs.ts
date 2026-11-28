/**
 * Side jobs (build 45): small finishing jobs a customer starts on a finished
 * video — cutting Shorts, laying a melody in, a quality report, and so on.
 *
 * The server has ONE CPU core, and a film render owns it for hours. So side
 * jobs run one at a time and only while no render is running: the worker is
 * kicked by the scheduler tick and by every enqueue, and it stands down
 * whenever the render worker is busy. A job that is running when a render
 * starts is allowed to finish (they are short); nothing new starts until the
 * render is done.
 *
 * A feature registers one handler per job kind:
 *
 *   registerSideJob("shorts", async (job, ctx) => { ...; return { files: [...] }; });
 *
 * and a route enqueues with `enqueueSideJob(email, "shorts", clipId, input)`.
 * The handler's return value becomes `job.result`. To tell the customer why a
 * job could not be done, throw a `CustomerError` — its message is stored as
 * `job.error` and shown to them, so write it for them. ANY OTHER error (a
 * failed file call, a bug, a library's message — all of which can carry server
 * paths) is logged in full here and the customer is shown one generic
 * sentence instead.
 */
import {
  claimNextSideJob,
  insertNotification,
  insertSideJob,
  updateSideJob,
  type SideJob,
} from "./db";
import { customerMessage, isCustomerError } from "./side-jobs-core";

export { CustomerError, GENERIC_JOB_ERROR, customerMessage, isCustomerError } from "./side-jobs-core";

export interface SideJobContext {
  /** Report progress the UI can show; cheap, call it freely. */
  progress(p: { done?: number; total?: number; note?: string }): void;
}
export type SideJobHandler = (
  job: SideJob & { userEmail: string },
  ctx: SideJobContext
) => Promise<Record<string, unknown> | void>;

interface Registered {
  run: SideJobHandler;
  /** Shown in the "ready" notification, e.g. "Your Shorts are ready". Omit for no notification. */
  doneTitle?: string;
}

declare global {
  var __virafoldSideHandlers: Map<string, Registered> | undefined;
  var __virafoldSideBusy: boolean | undefined;
  var __virafoldRenderBusy: boolean | undefined;
}

function handlers(): Map<string, Registered> {
  if (!globalThis.__virafoldSideHandlers) globalThis.__virafoldSideHandlers = new Map();
  return globalThis.__virafoldSideHandlers;
}

export function registerSideJob(kind: string, run: SideJobHandler, opts: { doneTitle?: string } = {}): void {
  handlers().set(kind, { run, doneTitle: opts.doneTitle });
}

export function enqueueSideJob(
  email: string,
  kind: string,
  clipId: string | null,
  input: Record<string, unknown>
): SideJob {
  const job = insertSideJob(email, kind, clipId, input);
  // Start soon, off the request path.
  setTimeout(() => void kickSideJobWorker(), 50);
  return job;
}

/** True while a film render holds the CPU; side jobs wait. */
export function renderIsBusy(): boolean {
  return globalThis.__virafoldRenderBusy === true;
}

export async function kickSideJobWorker(): Promise<void> {
  if (globalThis.__virafoldSideBusy) return;
  globalThis.__virafoldSideBusy = true;
  try {
    for (;;) {
      if (renderIsBusy()) return;
      const job = claimNextSideJob([...handlers().keys()]);
      if (!job) return;
      const h = handlers().get(job.kind)!;
      let last = 0;
      const ctx: SideJobContext = {
        progress(p) {
          const now = Date.now();
          if (now - last < 1000 && p.done !== p.total) return;
          last = now;
          try { updateSideJob(job.id, { progress: { ...p, at: new Date().toISOString() } }); } catch { /* progress is best-effort */ }
        },
      };
      try {
        const result = (await h.run(job, ctx)) ?? {};
        updateSideJob(job.id, { status: "done", result, error: null });
        if (h.doneTitle) {
          try {
            insertNotification(job.userEmail, {
              id: `n-${job.id}`,
              title: h.doneTitle,
              message: typeof result.summary === "string" ? result.summary : "Open Finishing tools to see it.",
              time: new Date().toISOString(),
              read: false,
              type: "success",
            });
          } catch { /* a missed notification never fails the job */ }
        }
      } catch (e) {
        // The full error stays in the server log; the customer reads it only
        // when it was written for them.
        if (isCustomerError(e)) console.error(`[side-job] ${job.kind} ${job.id} failed: ${e.message}`);
        else console.error(`[side-job] ${job.kind} ${job.id} failed (not shown to the customer):`, e);
        updateSideJob(job.id, { status: "failed", error: customerMessage(e) });
      }
    }
  } finally {
    globalThis.__virafoldSideBusy = false;
  }
}
