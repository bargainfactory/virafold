/**
 * Passport & visa photo orders. One row per finished photo set; the files
 * live in data/renders/photo/passport/<id>/ (the renders volume has the disk room;
 * "photo" is a durable entry there, cleaned only by purgeExpiredPassportOrders).
 *
 * An order starts as 'preview' (the customer has seen the watermarked
 * preview, retakes are free) and becomes 'paid' once the $14.99 checkout
 * completes, which unlocks the clean digital file and the print sheet.
 */

import fs from "node:fs";
import path from "node:path";
import { getDb } from "./db";

export type PassportOrderStatus = "preview" | "paid";

export interface PassportOrderMeta {
  digital: { widthPx: number; heightPx: number; bytes: number; quality: number };
  sheet: { copies: number; widthPx: number; heightPx: number } | null;
  background: "replace" | "keep";
  exposure: { faceLuma: number; gamma: number } | null;
  crop: { x: number; y: number; w: number; h: number };
  checks: unknown;
}

export interface PassportOrderRow {
  id: string;
  email: string;
  status: PassportOrderStatus;
  specKey: string;
  createdAt: string;
  paidAt: string | null;
  meta: PassportOrderMeta | null;
}

const UNPAID_DAYS = 7;
const PAID_DAYS = 30;

export const passportRoot = () => path.join(process.cwd(), "data", "renders", "photo", "passport");
export const passportDirOf = (id: string) => path.join(passportRoot(), id);

/** Order ids are ours: "pp-" + a UUID. Anything else never reaches the disk. */
export function isPassportOrderId(id: string): boolean {
  return /^pp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
}

let ready = false;
function ensure() {
  if (ready) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS passport_orders (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      spec_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'preview',
      meta TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_passport_orders_email ON passport_orders(email, created_at);
  `);
  ready = true;
}

interface RawRow {
  id: string;
  email: string;
  spec_key: string;
  status: string;
  meta: string | null;
  created_at: string;
  paid_at: string | null;
}

function toRow(r: RawRow): PassportOrderRow {
  let meta: PassportOrderMeta | null = null;
  try {
    meta = r.meta ? (JSON.parse(r.meta) as PassportOrderMeta) : null;
  } catch {
    meta = null;
  }
  return {
    id: r.id,
    email: r.email,
    status: r.status === "paid" ? "paid" : "preview",
    specKey: r.spec_key,
    createdAt: r.created_at,
    paidAt: r.paid_at,
    meta,
  };
}

export function insertPassportOrder(email: string, id: string, specKey: string, meta: PassportOrderMeta): void {
  ensure();
  getDb()
    .prepare("INSERT INTO passport_orders (id, email, spec_key, status, meta, created_at) VALUES (?, ?, ?, 'preview', ?, ?)")
    .run(id, email.toLowerCase(), specKey, JSON.stringify(meta), new Date().toISOString());
}

/** The full row for the owner, or null. */
export function getPassportOrderRow(email: string, id: string): PassportOrderRow | null {
  ensure();
  const r = getDb()
    .prepare("SELECT * FROM passport_orders WHERE id = ? AND email = ?")
    .get(id, email.toLowerCase()) as RawRow | undefined;
  return r ? toRow(r) : null;
}

/** Called by the checkout pack route to check that `ref` is the buyer's unpaid order. */
export function getPassportOrder(
  email: string,
  id: string
): { id: string; status: "preview" | "paid"; specKey: string; createdAt: string; paidAt: string | null } | null {
  const r = getPassportOrderRow(email, id);
  if (!r) return null;
  return { id: r.id, status: r.status, specKey: r.specKey, createdAt: r.createdAt, paidAt: r.paidAt };
}

/** Unlocks the order. True only on the preview → paid transition for that owner. */
export function markPassportOrderPaid(id: string, email: string): boolean {
  ensure();
  const res = getDb()
    .prepare("UPDATE passport_orders SET status = 'paid', paid_at = ? WHERE id = ? AND email = ? AND status = 'preview'")
    .run(new Date().toISOString(), id, email.toLowerCase());
  return Number(res.changes) > 0;
}

/** The owner's recent orders, newest first. */
export function listPassportOrders(email: string, limit = 20): PassportOrderRow[] {
  ensure();
  const rows = getDb()
    .prepare("SELECT * FROM passport_orders WHERE email = ? ORDER BY created_at DESC LIMIT ?")
    .all(email.toLowerCase(), limit) as unknown as RawRow[];
  return rows.map(toRow);
}

/** Retakes in the last hour, for a soft abuse cap beyond the rate limiter. */
export function countRecentPassportOrders(email: string, sinceMs: number): number {
  ensure();
  const since = new Date(Date.now() - sinceMs).toISOString();
  const r = getDb()
    .prepare("SELECT COUNT(*) AS n FROM passport_orders WHERE email = ? AND created_at >= ?")
    .get(email.toLowerCase(), since) as { n: number } | undefined;
  return Number(r?.n ?? 0);
}

/**
 * Retention: unpaid previews are deleted after 7 days, paid orders (and their
 * clean files) after 30. Also removes stray folders with no row (an upload
 * that failed midway). Returns the number of orders removed.
 */
export function purgeExpiredPassportOrders(): number {
  ensure();
  const db = getDb();
  const now = Date.now();
  const unpaidCut = new Date(now - UNPAID_DAYS * 86_400_000).toISOString();
  const paidCut = new Date(now - PAID_DAYS * 86_400_000).toISOString();
  const rows = db
    .prepare(
      "SELECT id FROM passport_orders WHERE (status = 'preview' AND created_at < ?) OR (status = 'paid' AND COALESCE(paid_at, created_at) < ?)"
    )
    .all(unpaidCut, paidCut) as unknown as { id: string }[];

  const del = db.prepare("DELETE FROM passport_orders WHERE id = ?");
  let n = 0;
  for (const { id } of rows) {
    if (isPassportOrderId(id)) {
      try {
        fs.rmSync(passportDirOf(id), { recursive: true, force: true });
      } catch {
        /* the row still goes; a later pass sweeps the folder as a stray */
      }
    }
    del.run(id);
    n++;
  }

  // Strays: folders older than a day with no matching row.
  try {
    const root = passportRoot();
    if (fs.existsSync(root)) {
      const has = db.prepare("SELECT 1 FROM passport_orders WHERE id = ?");
      for (const name of fs.readdirSync(root)) {
        if (!isPassportOrderId(name)) continue;
        const dir = path.join(root, name);
        const age = now - fs.statSync(dir).mtimeMs;
        if (age > 86_400_000 && !has.get(name)) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  } catch {
    /* best effort */
  }
  return n;
}
