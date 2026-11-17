/**
 * Event Gallery storage: events, their photos (with on-device face
 * descriptors) and guest removal requests.
 *
 * Privacy model: face descriptors are computed in the ORGANISER's browser
 * and stored here, int8-quantized, only so a guest who chooses to search can
 * fetch them (GET /api/e/<code>/faces, never the main index) and match on
 * their own phone. A guest's selfie never reaches the server. Descriptors
 * live in the event_photos rows and are deleted with the photo / event, and
 * by purgeExpiredEvents() when an event's 90 days are up.
 *
 * Tables are created lazily (ensure()) so db.ts stays untouched.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/server/db";

export const EVENT_LIVE_DAYS = 90;
export const UNPAID_PHOTO_LIMIT = 25;
export const PAID_PHOTO_LIMIT = 1000;
const DRAFT_MAX_AGE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

let ready = false;

function ensure(): void {
  if (ready) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id            TEXT PRIMARY KEY,
      owner_email   TEXT NOT NULL,
      code          TEXT NOT NULL UNIQUE,
      title         TEXT NOT NULL,
      event_date    TEXT,
      pin_hash      TEXT,
      face_search   INTEGER NOT NULL DEFAULT 1,
      consent_at    TEXT,
      paid          INTEGER NOT NULL DEFAULT 0,
      paid_at       TEXT,
      expires_at    TEXT,
      purged        INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_owner ON events(owner_email);
    CREATE TABLE IF NOT EXISTS event_photos (
      id               TEXT PRIMARY KEY,
      event_id         TEXT NOT NULL,
      name             TEXT,
      width            INTEGER NOT NULL DEFAULT 0,
      height           INTEGER NOT NULL DEFAULT 0,
      bytes            INTEGER NOT NULL DEFAULT 0,
      faces            TEXT,
      hidden           INTEGER NOT NULL DEFAULT 0,
      removal_pending  INTEGER NOT NULL DEFAULT 0,
      created_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_event_photos_event ON event_photos(event_id);
    CREATE TABLE IF NOT EXISTS event_removals (
      id          TEXT PRIMARY KEY,
      event_id    TEXT NOT NULL,
      photo_ids   TEXT NOT NULL,
      note        TEXT,
      status      TEXT NOT NULL DEFAULT 'open',
      created_at  TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_event_removals_event ON event_removals(event_id);
  `);
  // Added after the first release: how many photos a request hid at once
  // (the per-event hourly cap reads it).
  const cols = db.prepare("PRAGMA table_info(event_removals)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "hidden_count")) {
    db.exec("ALTER TABLE event_removals ADD COLUMN hidden_count INTEGER NOT NULL DEFAULT 0");
  }
  ready = true;
}

// ---------------------------------------------------------------- helpers

export function eventsRoot(): string {
  return path.join(process.cwd(), "data", "renders", "photo", "events");
}

/** Event ids are generated here (evt-<uuid>), but re-check before touching disk. */
export function eventDirOf(id: string): string {
  if (!/^evt-[0-9a-f-]{36}$/.test(id)) throw new Error("bad event id");
  return path.join(eventsRoot(), id);
}

export function photoFileOf(eventId: string, photoId: string, size: "full" | "thumb"): string {
  if (!/^eph-[0-9a-f-]{36}$/.test(photoId)) throw new Error("bad photo id");
  return path.join(eventDirOf(eventId), size === "thumb" ? `${photoId}_t.jpg` : `${photoId}.jpg`);
}

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (s && s.length >= 16) return s;
  if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET must be set");
  return "virafold-dev-insecure-session-key";
}

function hashPin(eventId: string, pin: string): string {
  return crypto.createHmac("sha256", secret()).update(`event-pin:${eventId}:${pin}`).digest("hex");
}

// No 0/O/1/I/L — readable off a printed table card. 31^8 ≈ 8.5e11 codes.
const CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
function newCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}

export function isValidCode(code: string): boolean {
  return /^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/.test(code);
}

// ---------------------------------------------------------------- types

interface EventRow {
  id: string;
  owner_email: string;
  code: string;
  title: string;
  event_date: string | null;
  pin_hash: string | null;
  face_search: number;
  consent_at: string | null;
  paid: number;
  paid_at: string | null;
  expires_at: string | null;
  purged: number;
  created_at: string;
}

export interface EventInfo {
  id: string;
  ownerEmail: string;
  code: string;
  title: string;
  date: string | null;
  hasPin: boolean;
  faceSearch: boolean;
  consentAt: string | null;
  paid: boolean;
  paidAt: string | null;
  expiresAt: string | null;
  /** paid and not yet expired */
  live: boolean;
  /** paid, past expires_at (files purged or about to be) */
  expired: boolean;
  createdAt: string;
  photoLimit: number;
}

function toInfo(r: EventRow): EventInfo {
  const now = Date.now();
  const paid = r.paid === 1;
  const expired = paid && (r.purged === 1 || (!!r.expires_at && Date.parse(r.expires_at) <= now));
  return {
    id: r.id,
    ownerEmail: r.owner_email,
    code: r.code,
    title: r.title,
    date: r.event_date,
    hasPin: !!r.pin_hash,
    faceSearch: r.face_search === 1,
    consentAt: r.consent_at,
    paid,
    paidAt: r.paid_at,
    expiresAt: r.expires_at,
    live: paid && !expired,
    expired,
    createdAt: r.created_at,
    photoLimit: paid ? PAID_PHOTO_LIMIT : UNPAID_PHOTO_LIMIT,
  };
}

export interface EventPhoto {
  id: string;
  eventId: string;
  name: string | null;
  width: number;
  height: number;
  bytes: number;
  /** null = never scanned (face search was off, or the model failed, at upload) */
  faces: QFace[] | null;
  hidden: boolean;
  removalPending: boolean;
  createdAt: string;
}

interface PhotoRow {
  id: string;
  event_id: string;
  name: string | null;
  width: number;
  height: number;
  bytes: number;
  faces: string | null;
  hidden: number;
  removal_pending: number;
  created_at: string;
}

function toPhoto(r: PhotoRow, withFaces: boolean): EventPhoto {
  let faces: QFace[] | null = null;
  if (withFaces && r.faces) {
    try {
      faces = readStoredFaces(JSON.parse(r.faces));
    } catch {
      faces = null;
    }
  }
  return {
    id: r.id,
    eventId: r.event_id,
    name: r.name,
    width: r.width,
    height: r.height,
    bytes: r.bytes,
    faces,
    hidden: r.hidden === 1,
    removalPending: r.removal_pending === 1,
    createdAt: r.created_at,
  };
}

// ---------------------------------------------------------------- descriptors

/** int8-quantized face signature: q[i] = round(x[i] * 127 / s), s = max|x|. */
export interface QFace {
  s: number;
  q: number[];
}

function quantize(row: number[]): QFace {
  let max = 0;
  for (const v of row) max = Math.max(max, Math.abs(v));
  if (!(max > 0)) return { s: 0, q: row.map(() => 0) };
  const s = Math.round(max * 10000) / 10000 || max;
  return { s, q: row.map((v) => Math.max(-127, Math.min(127, Math.round((v * 127) / s)))) };
}

function isQFace(f: unknown): f is QFace {
  if (!f || typeof f !== "object") return false;
  const o = f as { s?: unknown; q?: unknown };
  return (
    typeof o.s === "number" &&
    Number.isFinite(o.s) &&
    o.s >= 0 &&
    o.s <= 10 &&
    Array.isArray(o.q) &&
    o.q.length === 128 &&
    o.q.every((v) => Number.isInteger(v) && v >= -127 && v <= 127)
  );
}

/** Stored rows are QFace[]; rows written before quantization hold float
 *  arrays and are quantized on read. */
function readStoredFaces(v: unknown): QFace[] | null {
  if (!Array.isArray(v)) return null;
  const out: QFace[] = [];
  for (const f of v) {
    if (isQFace(f)) out.push({ s: f.s, q: f.q });
    else if (Array.isArray(f) && f.length === 128 && f.every((x) => typeof x === "number" && Number.isFinite(x))) {
      out.push(quantize(f as number[]));
    } else return null;
  }
  return out;
}

/** Validates an untrusted face-descriptor payload: an array of at most 30
 *  faces, each exactly 128 finite numbers. Returns them int8-quantized, which
 *  is how they are stored and served. */
export function sanitizeFaces(input: unknown): QFace[] | null {
  if (!Array.isArray(input) || input.length > 30) return null;
  const out: QFace[] = [];
  for (const f of input) {
    if (!Array.isArray(f) || f.length !== 128) return null;
    for (const v of f) {
      if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 10) return null;
    }
    out.push(quantize(f as number[]));
  }
  return out;
}

// ---------------------------------------------------------------- events

/** Used by the checkout pack route + webhook. Owner-scoped. */
export function getEvent(
  email: string,
  id: string
): ({ id: string; paid: boolean; title: string } & Record<string, unknown>) | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM events WHERE id = ? AND owner_email = ?")
    .get(id, email.toLowerCase()) as EventRow | undefined;
  if (!r) return null;
  const info = toInfo(r);
  return { ...info } as { id: string; paid: boolean; title: string } & Record<string, unknown>;
}

/** Owner-scoped full info. */
export function getOwnedEvent(email: string, id: string): EventInfo | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM events WHERE id = ? AND owner_email = ?")
    .get(id, email.toLowerCase()) as EventRow | undefined;
  return r ? toInfo(r) : null;
}

export function getEventByCode(rawCode: string): EventInfo | null {
  ensure();
  const code = String(rawCode ?? "").trim().toLowerCase();
  if (!isValidCode(code)) return null;
  const r = getDb().prepare("SELECT * FROM events WHERE code = ?").get(code) as EventRow | undefined;
  return r ? toInfo(r) : null;
}

/** Unpaid → paid for that owner only. Starts the 90-day live window.
 *  Returns true only on the transition (idempotent for webhook retries). */
export function markEventPaid(id: string, email: string): boolean {
  ensure();
  const now = new Date();
  const expires = new Date(now.getTime() + EVENT_LIVE_DAYS * DAY_MS);
  const res = getDb()
    .prepare(
      "UPDATE events SET paid = 1, paid_at = ?, expires_at = ? WHERE id = ? AND owner_email = ? AND paid = 0 AND purged = 0"
    )
    .run(now.toISOString(), expires.toISOString(), id, email.toLowerCase());
  return Number(res.changes) > 0;
}

export interface EventListItem extends EventInfo {
  photoCount: number;
  openRemovals: number;
}

export function listEvents(email: string): EventListItem[] {
  ensure();
  const rows = getDb()
    .prepare("SELECT * FROM events WHERE owner_email = ? ORDER BY created_at DESC LIMIT 200")
    .all(email.toLowerCase()) as unknown as EventRow[];
  const count = getDb().prepare("SELECT COUNT(*) AS n FROM event_photos WHERE event_id = ?");
  const rem = getDb().prepare("SELECT COUNT(*) AS n FROM event_removals WHERE event_id = ? AND status = 'open'");
  return rows.map((r) => ({
    ...toInfo(r),
    photoCount: Number((count.get(r.id) as { n: number }).n),
    openRemovals: Number((rem.get(r.id) as { n: number }).n),
  }));
}

export function createEvent(
  email: string,
  input: { title: string; date: string | null; pin: string | null; faceSearch: boolean }
): EventInfo {
  ensure();
  const db = getDb();
  const id = `evt-${crypto.randomUUID()}`;
  let code = newCode();
  for (let i = 0; i < 5 && db.prepare("SELECT 1 FROM events WHERE code = ?").get(code); i++) code = newCode();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO events (id, owner_email, code, title, event_date, pin_hash, face_search, consent_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    email.toLowerCase(),
    code,
    input.title,
    input.date,
    input.pin ? hashPin(id, input.pin) : null,
    input.faceSearch ? 1 : 0,
    input.faceSearch ? now : null,
    now
  );
  return getOwnedEvent(email, id)!;
}

export function updateEvent(
  email: string,
  id: string,
  patch: { title?: string; date?: string | null; pin?: string | null; faceSearch?: boolean }
): EventInfo | null {
  ensure();
  const ev = getOwnedEvent(email, id);
  if (!ev) return null;
  const db = getDb();
  if (patch.title !== undefined) db.prepare("UPDATE events SET title = ? WHERE id = ?").run(patch.title, id);
  if (patch.date !== undefined) db.prepare("UPDATE events SET event_date = ? WHERE id = ?").run(patch.date, id);
  if (patch.pin !== undefined) {
    db.prepare("UPDATE events SET pin_hash = ? WHERE id = ?").run(patch.pin ? hashPin(id, patch.pin) : null, id);
  }
  if (patch.faceSearch !== undefined) {
    db.prepare("UPDATE events SET face_search = ?, consent_at = CASE WHEN ? = 1 THEN ? ELSE consent_at END WHERE id = ?").run(
      patch.faceSearch ? 1 : 0,
      patch.faceSearch ? 1 : 0,
      new Date().toISOString(),
      id
    );
  }
  return getOwnedEvent(email, id);
}

export function checkEventPin(ev: EventInfo, pin: string): boolean {
  ensure();
  const r = getDb().prepare("SELECT pin_hash FROM events WHERE id = ?").get(ev.id) as { pin_hash: string | null } | undefined;
  if (!r?.pin_hash) return true;
  const a = Buffer.from(hashPin(ev.id, pin), "hex");
  const b = Buffer.from(r.pin_hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function removeEventFiles(id: string): void {
  try {
    fs.rmSync(eventDirOf(id), { recursive: true, force: true });
  } catch {
    /* already gone */
  }
}

/** Deletes the event, every photo, descriptor and removal request. */
export function deleteEvent(email: string, id: string): boolean {
  ensure();
  const ev = getOwnedEvent(email, id);
  if (!ev) return false;
  const db = getDb();
  db.prepare("DELETE FROM event_photos WHERE event_id = ?").run(id);
  db.prepare("DELETE FROM event_removals WHERE event_id = ?").run(id);
  db.prepare("DELETE FROM events WHERE id = ?").run(id);
  removeEventFiles(id);
  return true;
}

/**
 * Retention sweep (call from maintenance):
 *  - paid events past expires_at: photos, thumbs and face descriptors are
 *    deleted; the event row stays (purged=1) so the organiser sees it closed.
 *  - unpaid drafts older than 30 days: deleted entirely.
 * Returns the number of events swept.
 */
export function purgeExpiredEvents(): number {
  ensure();
  const db = getDb();
  const nowIso = new Date().toISOString();
  const draftCutoff = new Date(Date.now() - DRAFT_MAX_AGE_DAYS * DAY_MS).toISOString();
  let n = 0;

  const expired = db
    .prepare("SELECT id FROM events WHERE paid = 1 AND purged = 0 AND expires_at IS NOT NULL AND expires_at <= ?")
    .all(nowIso) as { id: string }[];
  for (const { id } of expired) {
    db.prepare("DELETE FROM event_photos WHERE event_id = ?").run(id);
    db.prepare("DELETE FROM event_removals WHERE event_id = ?").run(id);
    db.prepare("UPDATE events SET purged = 1, pin_hash = NULL WHERE id = ?").run(id);
    removeEventFiles(id);
    n++;
  }

  const drafts = db
    .prepare("SELECT id FROM events WHERE paid = 0 AND created_at <= ?")
    .all(draftCutoff) as { id: string }[];
  for (const { id } of drafts) {
    db.prepare("DELETE FROM event_photos WHERE event_id = ?").run(id);
    db.prepare("DELETE FROM event_removals WHERE event_id = ?").run(id);
    db.prepare("DELETE FROM events WHERE id = ?").run(id);
    removeEventFiles(id);
    n++;
  }

  // Orphan directories (event row gone but files left behind by a crash).
  try {
    const root = eventsRoot();
    if (fs.existsSync(root)) {
      const has = db.prepare("SELECT purged FROM events WHERE id = ?");
      for (const d of fs.readdirSync(root)) {
        if (!/^evt-[0-9a-f-]{36}$/.test(d)) continue;
        const row = has.get(d) as { purged: number } | undefined;
        if (!row || row.purged === 1) removeEventFiles(d);
      }
    }
  } catch {
    /* best effort */
  }
  return n;
}

// ---------------------------------------------------------------- photos

export function countPhotos(eventId: string): number {
  ensure();
  return Number(
    (getDb().prepare("SELECT COUNT(*) AS n FROM event_photos WHERE event_id = ?").get(eventId) as { n: number }).n
  );
}

/** Reads face_search straight from the row (not a cached EventInfo). */
export function isFaceSearchOn(eventId: string): boolean {
  ensure();
  const r = getDb().prepare("SELECT face_search FROM events WHERE id = ?").get(eventId) as
    | { face_search: number }
    | undefined;
  return r?.face_search === 1;
}

/** Inserts the photo. Faces are written only if face search is still on at
 *  the moment of the insert (re-read inside the statement), so a photo that
 *  finished uploading after face search was switched off stores none.
 *  Returns whether faces were stored. */
export function insertPhoto(
  eventId: string,
  photo: { id: string; name: string | null; width: number; height: number; bytes: number; faces: QFace[] | null }
): boolean {
  ensure();
  const db = getDb();
  db.prepare(
    `INSERT INTO event_photos (id, event_id, name, width, height, bytes, faces, created_at)
     VALUES (?, ?, ?, ?, ?, ?,
       CASE WHEN (SELECT face_search FROM events WHERE id = ?) = 1 THEN ? ELSE NULL END, ?)`
  ).run(
    photo.id,
    eventId,
    photo.name,
    photo.width,
    photo.height,
    photo.bytes,
    eventId,
    photo.faces ? JSON.stringify(photo.faces) : null,
    new Date().toISOString()
  );
  const r = db.prepare("SELECT faces FROM event_photos WHERE id = ?").get(photo.id) as { faces: string | null } | undefined;
  return !!r?.faces;
}

/** Organiser view: every photo including hidden ones. */
export function listPhotos(eventId: string, opts: { withFaces?: boolean; visibleOnly?: boolean } = {}): EventPhoto[] {
  ensure();
  const sql = opts.visibleOnly
    ? "SELECT * FROM event_photos WHERE event_id = ? AND hidden = 0 ORDER BY created_at, id"
    : "SELECT * FROM event_photos WHERE event_id = ? ORDER BY created_at, id";
  const rows = getDb().prepare(sql).all(eventId) as unknown as PhotoRow[];
  return rows.map((r) => toPhoto(r, !!opts.withFaces));
}

export function getPhoto(eventId: string, photoId: string): EventPhoto | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM event_photos WHERE id = ? AND event_id = ?")
    .get(photoId, eventId) as PhotoRow | undefined;
  return r ? toPhoto(r, false) : null;
}

export function setPhotoHidden(eventId: string, photoId: string, hidden: boolean): boolean {
  ensure();
  const res = getDb()
    .prepare(
      "UPDATE event_photos SET hidden = ?, removal_pending = CASE WHEN ? = 0 THEN 0 ELSE removal_pending END WHERE id = ? AND event_id = ?"
    )
    .run(hidden ? 1 : 0, hidden ? 1 : 0, photoId, eventId);
  const changed = Number(res.changes) > 0;
  // Un-hiding is the organiser's decision on any open removal request for it.
  if (changed && !hidden) pruneFromOpenRemovals(eventId, photoId, "restored");
  return changed;
}

/** Removes a photo id from every open removal request of the event; a request
 *  left with no photos is closed with `status`. */
function pruneFromOpenRemovals(eventId: string, photoId: string, status: "restored" | "deleted"): void {
  const db = getDb();
  const rows = db
    .prepare("SELECT id, photo_ids FROM event_removals WHERE event_id = ? AND status = 'open'")
    .all(eventId) as { id: string; photo_ids: string }[];
  for (const r of rows) {
    let ids: string[] = [];
    try {
      ids = JSON.parse(r.photo_ids) as string[];
    } catch {
      ids = [];
    }
    if (!ids.includes(photoId)) continue;
    const rest = ids.filter((x) => x !== photoId);
    if (rest.length === 0) {
      db.prepare("UPDATE event_removals SET photo_ids = ?, status = ?, resolved_at = ? WHERE id = ?").run(
        "[]",
        status,
        new Date().toISOString(),
        r.id
      );
    } else {
      db.prepare("UPDATE event_removals SET photo_ids = ? WHERE id = ?").run(JSON.stringify(rest), r.id);
    }
  }
}

/** Attaches faces only while face search is on (re-read in the statement). */
export function setPhotoFaces(eventId: string, photoId: string, faces: QFace[]): boolean {
  ensure();
  const res = getDb()
    .prepare(
      "UPDATE event_photos SET faces = ? WHERE id = ? AND event_id = ? AND (SELECT face_search FROM events WHERE id = ?) = 1"
    )
    .run(JSON.stringify(faces), photoId, eventId, eventId);
  return Number(res.changes) > 0;
}

/** Turning face search off also deletes every stored descriptor. */
export function clearEventFaces(eventId: string): void {
  ensure();
  getDb().prepare("UPDATE event_photos SET faces = NULL WHERE event_id = ?").run(eventId);
}

export function deletePhoto(eventId: string, photoId: string): boolean {
  ensure();
  const res = getDb().prepare("DELETE FROM event_photos WHERE id = ? AND event_id = ?").run(photoId, eventId);
  if (Number(res.changes) === 0) return false;
  pruneFromOpenRemovals(eventId, photoId, "deleted");
  for (const size of ["full", "thumb"] as const) {
    try {
      fs.rmSync(photoFileOf(eventId, photoId, size), { force: true });
    } catch {
      /* ignore */
    }
  }
  return true;
}

// ---------------------------------------------------------------- removals

export interface RemovalRequest {
  id: string;
  photoIds: string[];
  note: string | null;
  status: "open" | "restored" | "deleted";
  createdAt: string;
  resolvedAt: string | null;
}

/** At most this many photos are hidden straight away by one request. */
export const REMOVAL_HIDE_PER_REQUEST = 30;
/** At most this many photos per event are hidden by guests per hour. */
export const REMOVAL_HIDE_PER_EVENT_HOUR = 100;

/**
 * A guest asks to take photos of them down. Up to 30 per request (and 100
 * per event per hour, across all guests) are hidden at once; the rest are
 * flagged for the organiser's review but stay visible until the organiser
 * decides. Photos already hidden, or already flagged, are skipped.
 */
export function requestRemoval(
  eventId: string,
  photoIds: string[],
  note: string | null
): { hiddenIds: string[]; flaggedIds: string[] } {
  ensure();
  const db = getDb();
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recent = Number(
    (
      db
        .prepare("SELECT COALESCE(SUM(hidden_count), 0) AS n FROM event_removals WHERE event_id = ? AND created_at > ?")
        .get(eventId, hourAgo) as { n: number }
    ).n
  );
  let budget = Math.max(0, Math.min(REMOVAL_HIDE_PER_REQUEST, REMOVAL_HIDE_PER_EVENT_HOUR - recent));
  const hide = db.prepare(
    "UPDATE event_photos SET hidden = 1, removal_pending = 1 WHERE id = ? AND event_id = ? AND hidden = 0"
  );
  const flag = db.prepare(
    "UPDATE event_photos SET removal_pending = 1 WHERE id = ? AND event_id = ? AND hidden = 0 AND removal_pending = 0"
  );
  const hiddenIds: string[] = [];
  const flaggedIds: string[] = [];
  for (const pid of photoIds) {
    if (budget > 0) {
      if (Number(hide.run(pid, eventId).changes) > 0) {
        hiddenIds.push(pid);
        budget--;
      }
    } else if (Number(flag.run(pid, eventId).changes) > 0) {
      flaggedIds.push(pid);
    }
  }
  const all = [...hiddenIds, ...flaggedIds];
  if (all.length > 0) {
    db.prepare(
      "INSERT INTO event_removals (id, event_id, photo_ids, note, hidden_count, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(`erm-${crypto.randomUUID()}`, eventId, JSON.stringify(all), note, hiddenIds.length, new Date().toISOString());
  }
  return { hiddenIds, flaggedIds };
}

export function listRemovals(eventId: string): RemovalRequest[] {
  ensure();
  const rows = getDb()
    .prepare("SELECT * FROM event_removals WHERE event_id = ? ORDER BY created_at DESC LIMIT 200")
    .all(eventId) as {
    id: string;
    photo_ids: string;
    note: string | null;
    status: string;
    created_at: string;
    resolved_at: string | null;
  }[];
  return rows.map((r) => {
    let ids: string[] = [];
    try {
      ids = JSON.parse(r.photo_ids) as string[];
    } catch {
      ids = [];
    }
    return {
      id: r.id,
      photoIds: ids,
      note: r.note,
      status: (r.status === "restored" || r.status === "deleted" ? r.status : "open") as RemovalRequest["status"],
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    };
  });
}

/** Organiser decision on a removal request: put the photos back, or delete them. */
export function resolveRemoval(eventId: string, removalId: string, action: "restore" | "delete"): boolean {
  ensure();
  const db = getDb();
  const r = db
    .prepare("SELECT photo_ids FROM event_removals WHERE id = ? AND event_id = ? AND status = 'open'")
    .get(removalId, eventId) as { photo_ids: string } | undefined;
  if (!r) return false;
  let ids: string[] = [];
  try {
    ids = JSON.parse(r.photo_ids) as string[];
  } catch {
    ids = [];
  }
  for (const pid of ids) {
    if (action === "delete") deletePhoto(eventId, pid);
    else db.prepare("UPDATE event_photos SET hidden = 0, removal_pending = 0 WHERE id = ? AND event_id = ?").run(pid, eventId);
  }
  db.prepare("UPDATE event_removals SET status = ?, resolved_at = ? WHERE id = ?").run(
    action === "delete" ? "deleted" : "restored",
    new Date().toISOString(),
    removalId
  );
  return true;
}

// ---------------------------------------------------------------- guest cookie

export const GUEST_COOKIE_TTL_S = 12 * 60 * 60;
export const guestCookieName = (code: string) => `vf_eg_${code}`;

export function signGuestToken(eventId: string): string {
  const exp = Math.floor(Date.now() / 1000) + GUEST_COOKIE_TTL_S;
  const mac = crypto.createHmac("sha256", secret()).update(`event-guest:${eventId}:${exp}`).digest("base64url");
  return `${exp}.${mac}`;
}

export function verifyGuestToken(eventId: string, token: string | undefined): boolean {
  if (!token) return false;
  const [expS, mac] = token.split(".");
  const exp = Number(expS);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now() || !mac) return false;
  const want = crypto.createHmac("sha256", secret()).update(`event-guest:${eventId}:${exp}`).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** What an organiser's browser sees of an event (never the owner email or PIN hash). */
export function eventForOwner(e: EventInfo, extra: { photoCount?: number; openRemovals?: number } = {}) {
  return {
    id: e.id,
    code: e.code,
    title: e.title,
    date: e.date,
    hasPin: e.hasPin,
    faceSearch: e.faceSearch,
    paid: e.paid,
    live: e.live,
    expired: e.expired,
    expiresAt: e.expiresAt,
    createdAt: e.createdAt,
    photoLimit: e.photoLimit,
    photoCount: extra.photoCount,
    openRemovals: extra.openRemovals,
  };
}
