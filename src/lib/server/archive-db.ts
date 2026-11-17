/**
 * Family archive albums — a captioned, ordered collection of restorations.
 *
 * An album owns no files of its own: every photo is an ordinary restoration
 * (same credit, same likeness gate, same signed record, same folder under the
 * restore root). This module only keeps the album rows, the order, the
 * captions and the private share token. Deleting an album deletes these rows;
 * the restorations stay in the owner's account unless the owner also asks to
 * delete the photos (deleteRestorationsFor).
 *
 * Tables are created lazily here (not in db.ts) so the feature ships as one
 * self-contained module.
 *
 * It also holds the cached grid thumbnails (archiveThumb), so the album and
 * family-link routes share one implementation. It deliberately does NOT
 * import ./restore: restore.ts imports isArchiveRestoration from here, and
 * callers pass the restoration folder in instead.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { getDb } from "./db";

export const MAX_ALBUM_PHOTOS = 200;
export const MAX_ALBUMS_PER_USER = 60;

let ready = false;
function ensure() {
  if (ready) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS archives (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      title TEXT NOT NULL,
      decade TEXT,
      colorize INTEGER NOT NULL DEFAULT 0,
      share_token TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_archives_user ON archives(user_email, created_at);
    CREATE TABLE IF NOT EXISTS archive_items (
      archive_id TEXT NOT NULL,
      restoration_id TEXT NOT NULL PRIMARY KEY,
      position INTEGER NOT NULL,
      file_name TEXT,
      cap_who TEXT,
      cap_when TEXT,
      cap_where TEXT,
      cap_story TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_archive_items_archive ON archive_items(archive_id, position);
  `);
  ready = true;
}

export interface ArchiveRow {
  id: string;
  userEmail: string;
  title: string;
  decade: string | null;
  colorize: boolean;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveSummary extends ArchiveRow {
  total: number;
  certified: number;
  inFlight: number;
  coverId: string | null;
}

export type ItemStatus = "queued" | "processing" | "ready" | "rejected" | "failed";

export interface ArchiveItem {
  restorationId: string;
  position: number;
  fileName: string | null;
  who: string;
  when: string;
  where: string;
  story: string;
  status: ItemStatus;
  colorize: boolean;
  likeness: number | null;
  error: string | null;
  createdAt: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToArchive(r: any): ArchiveRow {
  return {
    id: r.id,
    userEmail: r.user_email,
    title: r.title,
    decade: r.decade ?? null,
    colorize: Boolean(r.colorize),
    shareToken: r.share_token ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToItem(r: any): ArchiveItem {
  return {
    restorationId: r.restoration_id,
    position: Number(r.position),
    fileName: r.file_name ?? null,
    who: r.cap_who ?? "",
    when: r.cap_when ?? "",
    where: r.cap_where ?? "",
    story: r.cap_story ?? "",
    // A restoration row that vanished reads as failed rather than crashing the album.
    status: (r.status ?? "failed") as ItemStatus,
    colorize: Boolean(r.colorize),
    likeness: r.likeness ?? null,
    error: r.error ?? null,
    createdAt: r.created_at,
  };
}

const clip = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const clipStory = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, 2000);

export function listArchives(email: string): ArchiveSummary[] {
  ensure();
  const rows = getDb()
    .prepare(
      `SELECT a.*,
         (SELECT COUNT(*) FROM archive_items i WHERE i.archive_id = a.id) AS total,
         (SELECT COUNT(*) FROM archive_items i JOIN restorations r ON r.id = i.restoration_id
            WHERE i.archive_id = a.id AND r.status = 'ready') AS certified,
         (SELECT COUNT(*) FROM archive_items i JOIN restorations r ON r.id = i.restoration_id
            WHERE i.archive_id = a.id AND r.status IN ('queued','processing')) AS in_flight,
         (SELECT i.restoration_id FROM archive_items i JOIN restorations r ON r.id = i.restoration_id
            WHERE i.archive_id = a.id AND r.status = 'ready' ORDER BY i.position LIMIT 1) AS cover_id
       FROM archives a WHERE a.user_email = ? ORDER BY a.updated_at DESC`
    )
    .all(email.toLowerCase()) as Record<string, unknown>[];
  return rows.map((r) => ({
    ...rowToArchive(r),
    total: Number(r.total ?? 0),
    certified: Number(r.certified ?? 0),
    inFlight: Number(r.in_flight ?? 0),
    coverId: (r.cover_id as string | null) ?? null,
  }));
}

export function countArchives(email: string): number {
  ensure();
  const r = getDb()
    .prepare("SELECT COUNT(*) AS n FROM archives WHERE user_email = ?")
    .get(email.toLowerCase()) as { n: number } | undefined;
  return r?.n ?? 0;
}

export function createArchive(
  email: string,
  opts: { title: string; decade?: string | null; colorize?: boolean }
): ArchiveRow {
  ensure();
  const id = `arc-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const title = clip(opts.title, 120) || "Family album";
  const decade = clip(opts.decade, 40) || null;
  getDb()
    .prepare(
      `INSERT INTO archives (id, user_email, title, decade, colorize, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, email.toLowerCase(), title, decade, opts.colorize ? 1 : 0, now, now);
  return getArchive(email, id)!;
}

export function getArchive(email: string, id: string): ArchiveRow | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM archives WHERE id = ? AND user_email = ?")
    .get(id, email.toLowerCase());
  return r ? rowToArchive(r) : null;
}

export function getArchiveByToken(token: string): ArchiveRow | null {
  ensure();
  // Tokens are 32 url-safe chars; anything else is never a valid link.
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) return null;
  const r = getDb().prepare("SELECT * FROM archives WHERE share_token = ?").get(token);
  return r ? rowToArchive(r) : null;
}

export function listArchiveItems(archiveId: string): ArchiveItem[] {
  ensure();
  return (
    getDb()
      .prepare(
        `SELECT i.*, r.status, r.colorize, r.likeness, r.error
         FROM archive_items i LEFT JOIN restorations r ON r.id = i.restoration_id
         WHERE i.archive_id = ? ORDER BY i.position, i.created_at`
      )
      .all(archiveId) as unknown[]
  ).map(rowToItem);
}

export function countArchiveItems(archiveId: string): number {
  ensure();
  const r = getDb()
    .prepare("SELECT COUNT(*) AS n FROM archive_items WHERE archive_id = ?")
    .get(archiveId) as { n: number } | undefined;
  return r?.n ?? 0;
}

/** Membership check for the share route: is this restoration in this album? */
export function archiveHasItem(archiveId: string, restorationId: string): boolean {
  ensure();
  return Boolean(
    getDb()
      .prepare("SELECT 1 FROM archive_items WHERE archive_id = ? AND restoration_id = ?")
      .get(archiveId, restorationId)
  );
}

/** Is this restoration a photo in any album? restore.ts uses it to exempt
 *  album photos from the rolling rejection-refund cap — a 200-photo shoebox
 *  can legitimately have more than three that fail the likeness check, and
 *  each one is promised its credit back. */
export function isArchiveRestoration(restorationId: string): boolean {
  ensure();
  return Boolean(
    getDb().prepare("SELECT 1 FROM archive_items WHERE restoration_id = ?").get(String(restorationId))
  );
}

/** Unlinks one photo from the album (caller verified ownership). The
 *  restoration itself, its files and its record stay in the account. */
export function removeArchiveItem(archiveId: string, restorationId: string): boolean {
  ensure();
  const res = getDb()
    .prepare("DELETE FROM archive_items WHERE archive_id = ? AND restoration_id = ?")
    .run(archiveId, restorationId);
  const ok = Number(res.changes) > 0;
  if (ok) touchArchive(archiveId);
  return ok;
}

/** Appends a restoration to the end of the album. Atomic against the size
 *  cap: returns false (and inserts nothing) once the album is full. */
export function addArchiveItem(
  archiveId: string,
  restorationId: string,
  opts: { fileName?: string | null; when?: string | null } = {}
): boolean {
  ensure();
  const res = getDb()
    .prepare(
      `INSERT INTO archive_items (archive_id, restoration_id, position, file_name, cap_when, created_at)
       SELECT ?, ?, COALESCE(MAX(position), 0) + 1, ?, ?, ?
       FROM archive_items WHERE archive_id = ?
       HAVING COUNT(*) < ?`
    )
    .run(
      archiveId,
      restorationId,
      clip(opts.fileName, 200) || null,
      clip(opts.when, 80) || null,
      new Date().toISOString(),
      archiveId,
      MAX_ALBUM_PHOTOS
    );
  if (Number(res.changes) > 0) touchArchive(archiveId);
  return Number(res.changes) > 0;
}

function touchArchive(id: string) {
  getDb().prepare("UPDATE archives SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
}

export function updateArchive(
  email: string,
  id: string,
  fields: { title?: string; decade?: string | null; colorize?: boolean }
): void {
  ensure();
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  if (fields.title !== undefined) { sets.push("title = ?"); vals.push(clip(fields.title, 120) || "Family album"); }
  if (fields.decade !== undefined) { sets.push("decade = ?"); vals.push(clip(fields.decade, 40) || null); }
  if (fields.colorize !== undefined) { sets.push("colorize = ?"); vals.push(fields.colorize ? 1 : 0); }
  if (!sets.length) return;
  sets.push("updated_at = ?");
  vals.push(new Date().toISOString(), id, email.toLowerCase());
  getDb().prepare(`UPDATE archives SET ${sets.join(", ")} WHERE id = ? AND user_email = ?`).run(...vals);
}

export interface CaptionPatch {
  id: string;
  who?: string;
  when?: string;
  where?: string;
  story?: string;
}

/** Caller must have verified album ownership. Only rows of THIS album change. */
export function updateCaptions(archiveId: string, patches: CaptionPatch[]): number {
  ensure();
  const db = getDb();
  let n = 0;
  for (const p of patches.slice(0, MAX_ALBUM_PHOTOS)) {
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    if (p.who !== undefined) { sets.push("cap_who = ?"); vals.push(clip(p.who, 200) || null); }
    if (p.when !== undefined) { sets.push("cap_when = ?"); vals.push(clip(p.when, 80) || null); }
    if (p.where !== undefined) { sets.push("cap_where = ?"); vals.push(clip(p.where, 200) || null); }
    if (p.story !== undefined) { sets.push("cap_story = ?"); vals.push(clipStory(p.story) || null); }
    if (!sets.length) continue;
    vals.push(archiveId, String(p.id));
    const res = db
      .prepare(`UPDATE archive_items SET ${sets.join(", ")} WHERE archive_id = ? AND restoration_id = ?`)
      .run(...vals);
    n += Number(res.changes);
  }
  if (n) touchArchive(archiveId);
  return n;
}

/** Rewrites positions 1..n in the given order. Ids not in the album are
 *  ignored; album items missing from the list keep their relative order
 *  after the listed ones. */
export function reorderItems(archiveId: string, orderedIds: string[]): void {
  ensure();
  const current = listArchiveItems(archiveId).map((i) => i.restorationId);
  const inAlbum = new Set(current);
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of orderedIds) {
    if (inAlbum.has(id) && !seen.has(id)) { next.push(id); seen.add(id); }
  }
  for (const id of current) if (!seen.has(id)) next.push(id);
  const db = getDb();
  const stmt = db.prepare("UPDATE archive_items SET position = ? WHERE archive_id = ? AND restoration_id = ?");
  db.exec("BEGIN");
  try {
    next.forEach((id, i) => stmt.run(i + 1, archiveId, id));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  touchArchive(archiveId);
}

/** Turns the private family link on (returns the token — the existing one if
 *  already on) or off (revokes it; old links stop working at once). */
export function setArchiveShare(email: string, id: string, on: boolean): string | null {
  ensure();
  const a = getArchive(email, id);
  if (!a) return null;
  if (!on) {
    getDb().prepare("UPDATE archives SET share_token = NULL WHERE id = ? AND user_email = ?").run(id, email.toLowerCase());
    return null;
  }
  if (a.shareToken) return a.shareToken;
  const token = randomBytes(24).toString("base64url"); // 32 chars, 192 bits
  getDb().prepare("UPDATE archives SET share_token = ? WHERE id = ? AND user_email = ?").run(token, id, email.toLowerCase());
  return token;
}

/** Deletes the album and its caption rows. The restorations themselves (and
 *  their files) stay in the owner's account — the route calls
 *  deleteRestorationsFor first when the owner chose to delete the photos too. */
export function deleteArchive(email: string, id: string): boolean {
  ensure();
  if (!getArchive(email, id)) return false;
  const db = getDb();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM archive_items WHERE archive_id = ?").run(id);
    db.prepare("DELETE FROM archives WHERE id = ? AND user_email = ?").run(id, email.toLowerCase());
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return true;
}

export interface DeletedRestorations {
  /** Rows removed — the caller removes their folders. */
  deleted: string[];
  /** Of those, how many were still waiting in the queue (owed a credit back). */
  refundable: number;
  /** Being restored right now — left alone (unlinked only), never yanked mid-job. */
  busy: number;
}

/**
 * Deletes the owner's restoration ROWS for these ids (only rows that belong
 * to `email`). Queued rows are deleted atomically against the worker's claim
 * (a row the worker has already claimed is skipped), finished rows
 * (ready / rejected / failed) are deleted outright, and rows being processed
 * right now are skipped and reported as `busy`. Files are not touched here:
 * the caller removes restoreDirOf(id) for every id in `deleted`.
 */
export function deleteRestorationsFor(email: string, ids: string[]): DeletedRestorations {
  ensure();
  const db = getDb();
  const owner = email.toLowerCase();
  const out: DeletedRestorations = { deleted: [], refundable: 0, busy: 0 };
  const delQueued = db.prepare("DELETE FROM restorations WHERE id = ? AND user_email = ? AND status = 'queued'");
  const delDone = db.prepare(
    "DELETE FROM restorations WHERE id = ? AND user_email = ? AND status IN ('ready','rejected','failed')"
  );
  const exists = db.prepare("SELECT status FROM restorations WHERE id = ? AND user_email = ?");
  for (const raw of ids.slice(0, MAX_ALBUM_PHOTOS)) {
    const id = String(raw);
    if (!/^rst-[0-9a-f-]{36}$/.test(id)) continue;
    if (Number(delQueued.run(id, owner).changes) > 0) {
      out.deleted.push(id);
      out.refundable++;
      continue;
    }
    if (Number(delDone.run(id, owner).changes) > 0) {
      out.deleted.push(id);
      continue;
    }
    const row = exists.get(id, owner) as { status?: string } | undefined;
    if (row?.status === "processing") out.busy++;
  }
  return out;
}

// ---- grid thumbnails --------------------------------------------------------

export const THUMB_EDGE = 480;
const THUMB_CONCURRENCY = 2;
let thumbsRunning = 0;
const thumbWaiters: (() => void)[] = [];
const thumbInFlight = new Map<string, Promise<string | null>>();

async function withThumbSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (thumbsRunning >= THUMB_CONCURRENCY) await new Promise<void>((r) => thumbWaiters.push(r));
  thumbsRunning++;
  try {
    return await fn();
  } finally {
    thumbsRunning--;
    thumbWaiters.shift()?.();
  }
}

function ffmpegThumb(src: string, out: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "ffmpeg",
      [
        "-y", "-v", "error", "-i", src,
        "-vf", `scale='min(${THUMB_EDGE},iw)':'min(${THUMB_EDGE},ih)':force_original_aspect_ratio=decrease`,
        "-frames:v", "1", "-q:v", "4", "-f", "image2", out,
      ],
      { timeout: 60_000 },
      (err) => resolve(!err && fs.existsSync(out) && fs.statSync(out).size > 0)
    );
  });
}

/**
 * A ≤ 480 px JPEG of one restoration's restored photo or original scan,
 * cached next to it as thumb_restored.jpg / thumb_original.jpg and rebuilt
 * whenever the source is newer (a redo replaces restored.png). Returns the
 * thumbnail path, or null when the source doesn't exist or can't be read.
 * The caller has already checked ownership / membership / status.
 */
export async function archiveThumb(dir: string, v: "restored" | "original"): Promise<string | null> {
  let source: string | null = null;
  if (v === "restored") {
    const f = path.join(dir, "restored.png");
    source = fs.existsSync(f) ? f : null;
  } else if (fs.existsSync(dir)) {
    // The server's working copy decodes fastest; fall back to the archival file.
    const work = path.join(dir, "work.png");
    const orig = fs.readdirSync(dir).find((f) => f.startsWith("original."));
    source = fs.existsSync(work) ? work : orig ? path.join(dir, orig) : null;
  }
  if (!source) return null;
  const out = path.join(dir, `thumb_${v}.jpg`);
  try {
    if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(source).mtimeMs) return out;
  } catch { /* rebuild */ }

  const pending = thumbInFlight.get(out);
  if (pending) return pending;
  const src = source;
  const job = withThumbSlot(async () => {
    const tmp = path.join(dir, `thumb_${v}.${process.pid}.${Date.now()}.tmp.jpg`);
    try {
      if (!(await ffmpegThumb(src, tmp))) return null;
      fs.renameSync(tmp, out);
      return out;
    } catch {
      return null;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }).finally(() => thumbInFlight.delete(out));
  thumbInFlight.set(out, job);
  return job;
}
