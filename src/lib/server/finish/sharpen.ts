/**
 * Sharpen (build 45), server side. AI upscaling needs a graphics card and the
 * server has none, so the customer's own computer does the work: they run a
 * small helper program (public/helper/virafold-sharpen.mjs) that signs in with
 * a helper token, takes THEIR waiting sharpen jobs, downloads the video, and
 * uploads the sharpened copy.
 *
 * The job is a `side_jobs` row of kind "sharpen". No handler is registered for
 * that kind, so the server's own side-job runner never picks it up — only a
 * helper can, through the worker routes under /api/sharpen/worker, and only
 * for the user its token belongs to.
 *
 * This is separate from the owner's GPU master queue (master_queue, the
 * master-agent on the studio laptop), which is not touched.
 */
import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDb, getSideJob, type SideJob } from "../db";
import { clientIp, rateLimit } from "../rate-limit";
import { copyPoster } from "../side-jobs-core";
import {
  authenticate,
  claimForUser,
  holdForUser,
  removeParts,
  requeueStale,
  SHARPEN_KIND,
  sweepStaleParts,
  UploadLedger,
  type VideoFacts,
} from "./sharpen-core";
import { clipInputArgs } from "./st-media";

export const RENDERS_DIR = path.join(process.cwd(), "data", "renders");
/** Uploads land here first; nothing in it is ever served. */
export const SHARPEN_TMP_DIR = path.join(process.cwd(), "data", "sharpen-tmp");

export type WorkerAuth = { email: string; tokenId: string };

/**
 * Who is calling a worker route? Only `Authorization: Bearer <helper token>`
 * counts — a browser session does not. `limit` is requests per minute for
 * this token on this group of routes. The token itself is never logged.
 */
export function workerAuth(req: { headers: Headers }, group: string, limit: number): WorkerAuth | NextResponse {
  const who = authenticate(getDb(), req.headers.get("authorization"), Date.now());
  if (!who) {
    // Guessing is hopeless against 256 random bits; this only keeps a broken
    // or hostile client from hammering the database.
    const gate = rateLimit(`sharpen-bad:${clientIp(req)}`, 30, 60_000);
    return NextResponse.json(
      { error: "This helper token is not valid. Make a new one under Finishing tools → Sharpen and start the helper with it." },
      { status: gate.ok ? 401 : 429 }
    );
  }
  const gate = rateLimit(`sharpen-w:${group}:${who.tokenId}`, limit, 60_000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "Too many requests from this helper. It will carry on by itself in a minute." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  return who;
}

/** What a helper is told about a job: nothing but what it needs to do it. */
export function jobForHelper(job: SideJob): Record<string, unknown> {
  return {
    id: job.id,
    title: String(job.input.title ?? "video"),
    bytes: Number(job.input.bytes ?? 0),
    durationSec: Number(job.input.durationSec ?? 0),
    width: Number(job.input.width ?? 0),
    height: Number(job.input.height ?? 0),
    force: job.input.force === true,
  };
}

/** The next job for this user's helper: the one it asks to carry on with, else their oldest waiting one. */
export function nextJobFor(email: string, resumeId: string | null): { job: SideJob | null; resumeGone: boolean } {
  const db = getDb();
  const now = Date.now();
  requeueStale(db, now);
  sweepSharpenParts(now);
  if (resumeId) {
    if (holdForUser(db, email, resumeId, now)) return { job: getSideJob(email, resumeId), resumeGone: false };
    return { job: null, resumeGone: true };
  }
  const id = claimForUser(db, email, now);
  return { job: id ? getSideJob(email, id) : null, resumeGone: false };
}

/**
 * The open sharpen job a helper is working on, with its clock restarted — or
 * null when it is not this user's, not a sharpen job, or already finished.
 */
export function heldJob(email: string, jobId: string): SideJob | null {
  if (!holdForUser(getDb(), email, jobId, Date.now())) return null;
  const job = getSideJob(email, jobId);
  return job && job.kind === SHARPEN_KIND ? job : null;
}

declare global {
  var __virafoldSharpenLedger: UploadLedger | undefined;
  var __virafoldSharpenSwept: number | undefined;
}

/** The uploads in progress and the disk room promised to them (one ledger for the whole process). */
export function uploadLedger(): UploadLedger {
  return (globalThis.__virafoldSharpenLedger ??= new UploadLedger());
}

/** Is this sharpen job still waiting or running? (An upload holds its place only while it is.) */
export function sharpenJobOpen(jobId: string): boolean {
  try {
    const r = getDb().prepare("SELECT status FROM side_jobs WHERE id = ? AND kind = ?").get(jobId, SHARPEN_KIND) as { status: string } | undefined;
    return r?.status === "queued" || r?.status === "running";
  } catch {
    return false;
  }
}

/** A job that has ended (failed, cancelled): nothing of its upload is kept, and its reserved room is given back. */
export function dropSharpenUpload(jobId: string): void {
  removeParts(SHARPEN_TMP_DIR, jobId);
  uploadLedger().release(jobId);
}

/**
 * Delete half-uploaded files nobody is coming back for (a day old, their job
 * not running). Cheap, and at most once every ten minutes: called whenever a
 * helper asks for work and from the scheduler's tick.
 */
export function sweepSharpenParts(nowMs = Date.now()): number {
  if (nowMs - (globalThis.__virafoldSharpenSwept ?? 0) < 10 * 60 * 1000) return 0;
  globalThis.__virafoldSharpenSwept = nowMs;
  try {
    return sweepStaleParts(getDb(), SHARPEN_TMP_DIR, nowMs);
  } catch {
    return 0;
  }
}

/**
 * Width, height and length of a video file. ffprobe reads headers only —
 * light enough to run beside a render.
 *
 * The file may be a stranger's (a helper's upload), so it is never left to
 * ffprobe to guess what it is: it must be an MP4 by its own first bytes, and
 * it is opened as an MP4 and nothing else, from the local disk and nowhere
 * else (st-media.ts). Anything else is "not a video" — null.
 */
export function probeVideo(abs: string): Promise<VideoFacts | null> {
  const pin = clipInputArgs(abs);
  if (!pin) return Promise.resolve(null);
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    const finish = (v: VideoFacts | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const p = spawn(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", ...pin, abs],
      { stdio: ["ignore", "pipe", "ignore"] }
    );
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      finish(null);
    }, 60_000);
    p.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    p.on("error", () => finish(null));
    p.on("close", (code) => {
      if (code !== 0) return finish(null);
      try {
        const j = JSON.parse(out) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
        const s = j.streams?.[0];
        finish({
          hasVideo: Boolean(s?.width && s?.height),
          width: Number(s?.width ?? 0),
          height: Number(s?.height ?? 0),
          durationSec: Number(j.format?.duration ?? 0),
        });
      } catch {
        finish(null);
      }
    });
  });
}

/**
 * The sharpened copy as its own video in the library: a NEW row and a NEW
 * file beside the original, which is left exactly as it was. The row takes
 * the original's kind, language and shape so it sits next to it, and its OWN
 * copy of the original's poster (<newId>-thumb.jpg) — the original's poster
 * file is deleted with the original. It has no editing files of its own
 * (has_plan stays 0).
 */
export function insertSharpenedClip(email: string, sourceId: string, newId: string, title: string, outputPath: string): boolean {
  const db = getDb();
  const who = email.toLowerCase();
  const src = db.prepare("SELECT thumb_path AS thumbPath FROM clips WHERE id = ? AND user_email = ?").get(sourceId, who) as
    | { thumbPath: string | null }
    | undefined;
  if (!src) return false;
  const poster = copyPoster(process.cwd(), src.thumbPath, newId);
  let made = false;
  try {
    const r = db
      .prepare(
        `INSERT INTO clips (id, user_email, project_id, title, start_sec, end_sec, score, reason, matched, status, style, position, created_at, kind, script, lang, orient, thumb_path, output_path)
         SELECT ?, user_email, project_id, ?, start_sec, end_sec, score, reason, matched, 'ready', style, position, ?, kind, script, lang, orient, ?, ?
         FROM clips WHERE id = ? AND user_email = ?`
      )
      .run(newId, title, new Date().toISOString(), poster, outputPath, sourceId, who);
    made = Number(r.changes) > 0;
  } finally {
    // No row, no poster: a copied picture with nothing to belong to is litter.
    if (!made && poster) {
      try {
        fs.rmSync(path.join(process.cwd(), poster), { force: true });
      } catch {
        /* best-effort */
      }
    }
  }
  return made;
}

/** Free bytes on the volume that holds the videos, or null where it cannot be read. */
export function freeBytes(): number | null {
  try {
    const s = fs.statfsSync(path.join(process.cwd(), "data"));
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}
