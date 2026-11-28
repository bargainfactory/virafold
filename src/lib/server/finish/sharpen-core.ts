/**
 * Sharpen (build 45), the parts with no app imports so they can be unit
 * tested against a scratch database: helper tokens, the per-user job claim,
 * the check a sharpened file must pass before it enters a library, and the
 * rules of the upload in parts (where a part may go, the disk room promised
 * to uploads, the half-uploaded files left behind).
 *
 * A helper token is `vfs_<id>_<secret>`. The id is a public handle used to
 * find the row; the secret is 32 random bytes and is stored only as its
 * SHA-256. The secret's hash is compared in constant time. A token belongs to
 * exactly one user (one token per user — making a new one replaces the old),
 * and everything a helper can reach is looked up by that user's email.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const SHARPEN_KIND = "sharpen";
/** A job a helper has not touched for this long goes back to waiting. */
export const SHARPEN_STALE_MS = 6 * 60 * 60 * 1000;
/** Largest sharpened file the server accepts. */
export const SHARPEN_MAX_BYTES = 4 * 1024 * 1024 * 1024;

const TOKEN_RE = /^vfs_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** A new token: `token` is shown to the user once; only `id` and `hash` are stored. */
export function mintToken(): { token: string; id: string; hash: string } {
  const id = randomBytes(8).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  return { token: `vfs_${id}_${secret}`, id, hash: hashSecret(secret) };
}

/** The token out of an `Authorization: Bearer …` header, or null when it is not one of ours. */
export function parseBearer(header: string | null | undefined): { id: string; secret: string } | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  const t = m ? TOKEN_RE.exec(m[1]) : null;
  return t ? { id: t[1], secret: t[2] } : null;
}

/** Constant-time comparison of two SHA-256 hex digests. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === 32 && y.length === 32 && timingSafeEqual(x, y);
}

/** Create or replace the user's token row. */
export function saveToken(db: DatabaseSync, email: string, id: string, hash: string, nowIso: string): void {
  db.prepare(
    `INSERT INTO sharpen_tokens (user_email, token_id, token_hash, created_at, last_used_at)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(user_email) DO UPDATE SET
       token_id = excluded.token_id, token_hash = excluded.token_hash,
       created_at = excluded.created_at, last_used_at = NULL`
  ).run(email.toLowerCase(), id, hash, nowIso);
}

export function revokeToken(db: DatabaseSync, email: string): boolean {
  return Number(db.prepare("DELETE FROM sharpen_tokens WHERE user_email = ?").run(email.toLowerCase()).changes) > 0;
}

export function tokenInfo(db: DatabaseSync, email: string): { createdAt: string; lastUsedAt: string | null } | null {
  const r = db
    .prepare("SELECT created_at AS createdAt, last_used_at AS lastUsedAt FROM sharpen_tokens WHERE user_email = ?")
    .get(email.toLowerCase()) as { createdAt: string; lastUsedAt: string | null } | undefined;
  return r ?? null;
}

const NO_HASH = "0".repeat(64);

/**
 * Whose helper is this? Null for anything but a current token. The hash
 * comparison runs whether or not the id exists, so a wrong id and a wrong
 * secret take the same path.
 */
export function authenticate(
  db: DatabaseSync,
  header: string | null | undefined,
  nowMs: number
): { email: string; tokenId: string } | null {
  const t = parseBearer(header);
  if (!t) return null;
  const row = db
    .prepare("SELECT user_email AS email, token_hash AS hash, last_used_at AS lastUsedAt FROM sharpen_tokens WHERE token_id = ?")
    .get(t.id) as { email: string; hash: string; lastUsedAt: string | null } | undefined;
  const ok = sameHash(hashSecret(t.secret), row?.hash ?? NO_HASH);
  if (!row || !ok) return null;
  // "Last seen" for the settings page; at most one write a minute.
  if (!row.lastUsedAt || nowMs - Date.parse(row.lastUsedAt) > 60_000) {
    db.prepare("UPDATE sharpen_tokens SET last_used_at = ? WHERE token_id = ?").run(new Date(nowMs).toISOString(), t.id);
  }
  return { email: row.email, tokenId: t.id };
}

/** Jobs whose helper went away: back to waiting, so the next poll picks them up. */
export function requeueStale(db: DatabaseSync, nowMs: number, olderThanMs = SHARPEN_STALE_MS): number {
  const cut = new Date(nowMs - olderThanMs).toISOString();
  return Number(
    db
      .prepare("UPDATE side_jobs SET status = 'queued', updated_at = ? WHERE kind = ? AND status = 'running' AND updated_at <= ?")
      .run(new Date(nowMs).toISOString(), SHARPEN_KIND, cut).changes
  );
}

/** This user's oldest waiting sharpen job, marked running. Returns its id, or null. Never another user's. */
export function claimForUser(db: DatabaseSync, email: string, nowMs: number): string | null {
  const r = db
    .prepare("SELECT id FROM side_jobs WHERE user_email = ? AND kind = ? AND status = 'queued' ORDER BY created_at, id LIMIT 1")
    .get(email.toLowerCase(), SHARPEN_KIND) as { id: string } | undefined;
  if (!r) return null;
  const done = db
    .prepare("UPDATE side_jobs SET status = 'running', updated_at = ? WHERE id = ? AND user_email = ? AND status = 'queued'")
    .run(new Date(nowMs).toISOString(), r.id, email.toLowerCase());
  return Number(done.changes) > 0 ? r.id : null;
}

/**
 * A helper says "I am (still) working on job X". True when X is this user's
 * open sharpen job; it is marked running and its clock restarted. A job that
 * was put back to waiting (a server restart does that) is taken up again by
 * the helper that already has its files.
 */
export function holdForUser(db: DatabaseSync, email: string, jobId: string, nowMs: number): boolean {
  const done = db
    .prepare(
      "UPDATE side_jobs SET status = 'running', updated_at = ? WHERE id = ? AND user_email = ? AND kind = ? AND status IN ('queued','running')"
    )
    .run(new Date(nowMs).toISOString(), jobId, email.toLowerCase(), SHARPEN_KIND);
  return Number(done.changes) > 0;
}

export interface VideoFacts {
  hasVideo: boolean;
  width: number;
  height: number;
  durationSec: number;
}

/** Can this video be sharpened at all? The message is for the customer. */
export function sourceProblem(v: VideoFacts): string | null {
  if (!v.hasVideo || !v.width || !v.height) return "This file has no picture to sharpen.";
  const long = Math.max(v.width, v.height);
  const short = Math.min(v.width, v.height);
  if (long > 1920 || short > 1080) {
    return `This video is ${v.width}x${v.height}, already larger than Full HD. Sharpening makes a Full HD (1080p) file, so it would only make this one smaller.`;
  }
  if (!(v.durationSec > 0.5)) return "This video is too short to sharpen.";
  return null;
}

/** The size a sharpened copy of this video must be. */
export function targetSize(v: { width: number; height: number }): { width: number; height: number } {
  return v.height > v.width ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
}

/**
 * Is the uploaded file a sharpened copy of the source? A picture, Full HD in
 * the source's orientation, and the same length to within half a second.
 */
export function resultProblem(source: VideoFacts, result: VideoFacts): string | null {
  if (!result.hasVideo) return "The uploaded file has no picture in it.";
  const want = targetSize(source);
  if (result.width !== want.width || result.height !== want.height) {
    return `The uploaded file is ${result.width}x${result.height}; a sharpened copy of this video must be ${want.width}x${want.height}.`;
  }
  if (!(Math.abs(result.durationSec - source.durationSec) <= 0.5)) {
    return `The uploaded file is ${result.durationSec.toFixed(1)} s long and the original is ${source.durationSec.toFixed(1)} s — they must match.`;
  }
  return null;
}

// ───────────────────────────── who may start a job ─────────────────────────────

/** Sharpen jobs one user may have waiting or running at once. Each can end in a 4 GB upload. */
export const SHARPEN_MAX_OPEN = 3;

/** A video that is itself a sharpened copy (the upload route names them `sh-<uuid>`). */
export function isSharpenedCopy(clipId: string): boolean {
  return /^sh-/.test(clipId);
}

export type SharpenRefusal = { code: "open"; jobId: string } | { code: "too_many" } | { code: "copy" };

/**
 * May this user start a sharpen job for this video NOW? Null when they may.
 * It only reads, and it is synchronous: the route calls it and inserts the
 * job with nothing awaited in between, so two requests arriving together
 * cannot both get past it.
 *   open      — this video already has a waiting or running sharpen job
 *   copy      — the video is a sharpened copy, and `force` was not given
 *               (sharpening a copy of a copy only makes 4 GB files, not detail)
 *   too_many  — the user already has SHARPEN_MAX_OPEN of them
 */
export function sharpenRefusal(db: DatabaseSync, email: string, clipId: string, force: boolean): SharpenRefusal | null {
  const rows = db
    .prepare("SELECT id, clip_id AS clipId FROM side_jobs WHERE user_email = ? AND kind = ? AND status IN ('queued','running') ORDER BY created_at")
    .all(email.toLowerCase(), SHARPEN_KIND) as unknown as { id: string; clipId: string | null }[];
  const same = rows.find((r) => r.clipId === clipId);
  if (same) return { code: "open", jobId: same.id };
  if (isSharpenedCopy(clipId) && !force) return { code: "copy" };
  if (rows.length >= SHARPEN_MAX_OPEN) return { code: "too_many" };
  return null;
}

// ───────────────────────────── the upload, in parts ─────────────────────────────
//
// A sharpened file can be gigabytes, and one long request is cut by any
// timeout between the helper and this process (Node itself ends a request
// after five minutes). So the helper sends the file in parts: each part says
// where in the file it starts, the server appends it only if that is exactly
// where its own copy ends, and otherwise answers with how much it has — which
// is also how a restarted helper learns where to carry on.

/** The part size the helper is told to use. */
export const SHARPEN_CHUNK_BYTES = 16 * 1024 * 1024;
/** The largest single part the server takes. */
export const SHARPEN_CHUNK_MAX = 32 * 1024 * 1024;
/** Room that must stay free on the disk beyond everything promised to uploads. */
export const SHARPEN_SPACE_MARGIN = 2 * 1024 * 1024 * 1024;
/** While a part is being written: below this much free disk the write stops, whatever was promised. */
export const SHARPEN_SPACE_FLOOR = 1024 * 1024 * 1024;
/** An upload that has sent nothing for this long no longer holds its place or its reserved room. */
export const SHARPEN_UPLOAD_IDLE_MS = 30 * 60 * 1000;
/** A half-uploaded file this old, whose job is not running, is deleted. */
export const SHARPEN_PART_STALE_MS = 24 * 60 * 60 * 1000;

/** The helper's name for one finished file: a new file gets a new key, so parts of two files are never joined. */
export const UPLOAD_KEY_RE = /^[a-f0-9]{16,64}$/;

/** Where a job's half-uploaded file lives: `<job>.<key>.part`. Null when either name is not safe to use. */
export function partFile(dir: string, jobId: string, key: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(jobId) || !UPLOAD_KEY_RE.test(key)) return null;
  return path.join(dir, `${jobId}.${key}.part`);
}

/** The job a part file belongs to, by its name; null for a file that is not one of these. */
export function partJobId(name: string): string | null {
  const m = /^([A-Za-z0-9_-]{1,80})\.[a-f0-9]{16,64}\.part$/.exec(name);
  return m ? m[1] : null;
}

/** Bytes of a part file on disk (0 when there is none). */
export function partSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** Delete a job's half-uploaded files — all of them, or all but the one named `keepKey`. Never throws. */
export function removeParts(dir: string, jobId: string, keepKey?: string): number {
  let n = 0;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (partJobId(name) !== jobId) continue;
    if (keepKey && name === `${jobId}.${keepKey}.part`) continue;
    try {
      fs.rmSync(path.join(dir, name), { force: true });
      n++;
    } catch {
      /* best-effort */
    }
  }
  return n;
}

/**
 * Half-uploaded files nobody is coming back for: older than a day (by their
 * last write) and belonging to no job that is running. Called when a helper
 * asks for work and from the scheduler, so they go even if no upload ever
 * arrives again. Returns how many were deleted.
 */
export function sweepStaleParts(db: DatabaseSync, dir: string, nowMs: number, olderThanMs = SHARPEN_PART_STALE_MS): number {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const running = db.prepare("SELECT 1 AS x FROM side_jobs WHERE id = ? AND kind = ? AND status = 'running'");
  let n = 0;
  for (const name of names) {
    if (!name.endsWith(".part")) continue;
    const abs = path.join(dir, name);
    try {
      if (nowMs - fs.statSync(abs).mtimeMs <= olderThanMs) continue;
      const jobId = partJobId(name);
      if (jobId && running.get(jobId, SHARPEN_KIND)) continue;
      fs.rmSync(abs, { force: true });
      n++;
    } catch {
      /* best-effort */
    }
  }
  return n;
}

export interface ChunkRefusal {
  status: number;
  code: string;
  error: string;
  /** Bytes the server holds — sent with "offset" so the helper can carry on from there. */
  received?: number;
}

/**
 * May this part be appended? `size` is what the server's copy holds now,
 * `length` the part's declared Content-Length, `total` the whole file's size
 * as the helper states it. Null when it may.
 */
export function chunkProblem(c: { offset: number; total: number; length: number; size: number }): ChunkRefusal | null {
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  if (!whole(c.total) || c.total < 1 || !whole(c.offset)) {
    return { status: 400, code: "bad_request", error: "The upload did not say where this part belongs." };
  }
  if (c.total > SHARPEN_MAX_BYTES) return { status: 413, code: "too_large", error: "The sharpened file is larger than 4 GB." };
  if (!whole(c.length) || c.length < 1) {
    return { status: 411, code: "length_required", error: "The upload did not say how large this part is." };
  }
  if (c.length > SHARPEN_CHUNK_MAX) return { status: 413, code: "chunk_too_large", error: "This part of the upload is larger than the server takes at once." };
  if (c.offset !== c.size) {
    return { status: 409, code: "offset", error: "The server holds a different amount of this file than the helper thought. The helper carries on from there.", received: c.size };
  }
  if (c.offset + c.length > c.total) {
    return { status: 400, code: "bad_request", error: "This part runs past the end of the file the helper described." };
  }
  return null;
}

export interface UploadSlot {
  email: string;
  /** Bytes this upload has still to write: the room it holds on the disk. */
  remaining: number;
  at: number;
}

/**
 * The uploads in progress and the disk room promised to them. Free space on
 * its own says nothing about three uploads that have each been told "there is
 * room": the ledger counts what the others have still to write, lets one user
 * run one upload at a time, and forgets an upload that has gone quiet.
 */
export class UploadLedger {
  readonly slots = new Map<string, UploadSlot>();

  /** Drop uploads whose job is closed or that have sent nothing for `idleMs`. */
  prune(nowMs: number, isOpen: (jobId: string) => boolean, idleMs = SHARPEN_UPLOAD_IDLE_MS): void {
    for (const [id, s] of this.slots) {
      if (nowMs - s.at > idleMs || !isOpen(id)) this.slots.delete(id);
    }
  }

  /** Bytes promised to every upload but this one. */
  reservedByOthers(jobId: string): number {
    let n = 0;
    for (const [id, s] of this.slots) if (id !== jobId) n += s.remaining;
    return n;
  }

  /**
   * Take (or keep) a place for this job with `remaining` bytes still to come.
   * `free` is the disk's free bytes now (null where it cannot be read — then
   * only the one-per-user rule applies). Null when admitted.
   */
  admit(jobId: string, email: string, remaining: number, free: number | null, nowMs: number): "busy_user" | "no_space" | null {
    const who = email.toLowerCase();
    for (const [id, s] of this.slots) if (id !== jobId && s.email === who) return "busy_user";
    if (free !== null && free - this.reservedByOthers(jobId) < remaining + SHARPEN_SPACE_MARGIN) return "no_space";
    this.slots.set(jobId, { email: who, remaining: Math.max(0, remaining), at: nowMs });
    return null;
  }

  /** After a write: what this job has still to send. */
  advance(jobId: string, remaining: number, nowMs: number): void {
    const s = this.slots.get(jobId);
    if (s) {
      s.remaining = Math.max(0, remaining);
      s.at = nowMs;
    }
  }

  release(jobId: string): void {
    this.slots.delete(jobId);
  }
}
