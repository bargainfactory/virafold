/**
 * Storage for the photo-to-video product. Self-contained: the table is created
 * lazily on first use (no edits to the shared db.ts schema), on the same
 * process-wide SQLite connection.
 */

import { getDb } from "./db";

export type PhotoVideoStatus = "queued" | "processing" | "ready" | "rejected" | "failed" | "expired";
export type PhotoVideoKind = "old" | "new";

export interface PhotoVideoRow {
  id: string;
  userEmail: string;
  status: PhotoVideoStatus;
  kind: PhotoVideoKind;
  preset: string;
  durationSec: number;
  restoreFirst: boolean;
  note: string | null;
  consentAt: string;
  likeness: number | null;
  qa: string | null;
  provenance: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiredAt: string | null;
}

let ready = false;

function ensure(): void {
  if (ready) return;
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS photo_videos (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      kind TEXT NOT NULL,
      preset TEXT NOT NULL,
      duration_sec INTEGER NOT NULL DEFAULT 6,
      restore_first INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      consent_at TEXT NOT NULL,
      likeness INTEGER,
      qa TEXT,
      provenance TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      expired_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_photo_videos_user ON photo_videos(user_email, created_at);
    CREATE INDEX IF NOT EXISTS idx_photo_videos_status ON photo_videos(status, created_at);
  `);
  ready = true;
}

type Raw = Record<string, unknown>;

function toRow(r: Raw): PhotoVideoRow {
  return {
    id: String(r.id),
    userEmail: String(r.user_email),
    status: String(r.status) as PhotoVideoStatus,
    kind: (String(r.kind) === "new" ? "new" : "old") as PhotoVideoKind,
    preset: String(r.preset),
    durationSec: Number(r.duration_sec) === 10 ? 10 : 6,
    restoreFirst: Number(r.restore_first) === 1,
    note: r.note == null ? null : String(r.note),
    consentAt: String(r.consent_at),
    likeness: r.likeness == null ? null : Number(r.likeness),
    qa: r.qa == null ? null : String(r.qa),
    provenance: r.provenance == null ? null : String(r.provenance),
    error: r.error == null ? null : String(r.error),
    createdAt: String(r.created_at),
    startedAt: r.started_at == null ? null : String(r.started_at),
    completedAt: r.completed_at == null ? null : String(r.completed_at),
    expiredAt: r.expired_at == null ? null : String(r.expired_at),
  };
}

export function insertPhotoVideo(
  email: string,
  id: string,
  opts: { kind: PhotoVideoKind; preset: string; durationSec: number; restoreFirst: boolean; note?: string }
): void {
  ensure();
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO photo_videos (id, user_email, status, kind, preset, duration_sec, restore_first, note, consent_at, created_at)
       VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      email.toLowerCase(),
      opts.kind,
      opts.preset,
      opts.durationSec === 10 ? 10 : 6,
      opts.restoreFirst ? 1 : 0,
      opts.note ?? null,
      now,
      now
    );
}

/** Owner-scoped read — the only lookup the HTTP routes use. */
export function getPhotoVideo(email: string, id: string): PhotoVideoRow | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM photo_videos WHERE id = ? AND user_email = ?")
    .get(id, email.toLowerCase()) as Raw | undefined;
  return r ? toRow(r) : null;
}

/** Worker-side read (no owner scope). */
export function getPhotoVideoById(id: string): PhotoVideoRow | null {
  ensure();
  const r = getDb().prepare("SELECT * FROM photo_videos WHERE id = ?").get(id) as Raw | undefined;
  return r ? toRow(r) : null;
}

export function listPhotoVideos(email: string, limit = 60): PhotoVideoRow[] {
  ensure();
  return (
    getDb()
      .prepare("SELECT * FROM photo_videos WHERE user_email = ? ORDER BY created_at DESC LIMIT ?")
      .all(email.toLowerCase(), limit) as Raw[]
  ).map(toRow);
}

export function listQueuedPhotoVideos(): PhotoVideoRow[] {
  ensure();
  return (
    getDb()
      .prepare("SELECT * FROM photo_videos WHERE status = 'queued' ORDER BY created_at ASC LIMIT 50")
      .all() as Raw[]
  ).map(toRow);
}

export function countInFlightPhotoVideos(email: string): number {
  ensure();
  const r = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM photo_videos WHERE user_email = ? AND status IN ('queued','processing')"
    )
    .get(email.toLowerCase()) as { n: number } | undefined;
  return Number(r?.n ?? 0);
}

/** Abuse cap for the reject-and-refund loop (mirrors countRecentRejections). */
export function countRecentPhotoVideoRejections(email: string, windowMs: number): number {
  ensure();
  const since = new Date(Date.now() - windowMs).toISOString();
  const r = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM photo_videos WHERE user_email = ? AND status = 'rejected' AND completed_at >= ?"
    )
    .get(email.toLowerCase(), since) as { n: number } | undefined;
  return Number(r?.n ?? 0);
}

const COLS: Record<string, string> = {
  status: "status",
  likeness: "likeness",
  qa: "qa",
  provenance: "provenance",
  error: "error",
  startedAt: "started_at",
  completedAt: "completed_at",
  expiredAt: "expired_at",
};

export function updatePhotoVideo(
  id: string,
  patch: Partial<
    Pick<PhotoVideoRow, "status" | "likeness" | "qa" | "provenance" | "error" | "startedAt" | "completedAt" | "expiredAt">
  >
): void {
  ensure();
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const col = COLS[k];
    if (!col || v === undefined) continue;
    sets.push(`${col} = ?`);
    vals.push(v as string | number | null);
  }
  if (!sets.length) return;
  getDb()
    .prepare(`UPDATE photo_videos SET ${sets.join(", ")} WHERE id = ?`)
    .run(...vals, id);
}

/** Atomic claim: queued → processing. False if another loop got there first. */
export function claimPhotoVideo(id: string): boolean {
  ensure();
  const res = getDb()
    .prepare("UPDATE photo_videos SET status = 'processing', started_at = ? WHERE id = ? AND status = 'queued'")
    .run(new Date().toISOString(), id);
  return Number(res.changes) > 0;
}

/** A job is "stuck" only once it has been processing this long — a live job
 *  (two engine rounds plus encoding) finishes well inside it. */
export const STUCK_AFTER_MS = 30 * 60 * 1000;

/** Jobs left mid-flight by a restart go back in line — only rows whose
 *  started_at is older than STUCK_AFTER_MS, so a job another process is
 *  still working on is never handed out twice. Returns how many. */
export function requeueProcessingPhotoVideos(olderThanMs = STUCK_AFTER_MS): number {
  ensure();
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  const res = getDb()
    .prepare(
      `UPDATE photo_videos SET status = 'queued', started_at = NULL
       WHERE status = 'processing' AND (started_at IS NULL OR started_at < ?)`
    )
    .run(cutoff);
  return Number(res.changes);
}

/** Finished rows (any terminal state) whose files are past retention. */
export function listPhotoVideosOlderThan(cutoffIso: string, limit = 500): { id: string }[] {
  ensure();
  return getDb()
    .prepare(
      `SELECT id FROM photo_videos
       WHERE status IN ('ready','rejected','failed') AND COALESCE(completed_at, created_at) < ?
       ORDER BY created_at ASC LIMIT ?`
    )
    .all(cutoffIso, limit) as { id: string }[];
}

export function markPhotoVideoExpired(id: string): void {
  ensure();
  getDb()
    .prepare("UPDATE photo_videos SET status = 'expired', expired_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}
