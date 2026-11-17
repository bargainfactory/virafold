/**
 * Guest access to an event gallery (/e/<code>), shared by the guest routes.
 *
 *  - expired: closed for everyone, the organiser included (410).
 *  - live event (paid, inside 90 days): anyone with the link; a PIN-protected
 *    event also needs the short-lived signed guest cookie from POST /api/e/<code>.
 *  - unpaid preview: only the organiser (signed in) can open it.
 *
 * The organiser is identified by the REAL session (getRealSessionUser): a
 * manager acting as a client never gets owner access to personal photos.
 */

import { cookies } from "next/headers";
import { getRealSessionUser } from "@/lib/server/auth";
import { getEventByCode, guestCookieName, verifyGuestToken, type EventInfo } from "@/lib/server/event-db";

export type GuestAccess =
  | { ok: true; event: EventInfo; owner: boolean }
  | { ok: false; status: 401 | 404 | 410; error: string; event?: EventInfo };

/** Codes are lowercase; links typed or printed in capitals still work. */
export const normCode = (code: string) => String(code ?? "").trim().toLowerCase();

export async function resolveGuestAccess(rawCode: string): Promise<GuestAccess> {
  const event = getEventByCode(normCode(rawCode));
  if (!event) return { ok: false, status: 404, error: "not_found" };
  if (event.expired) return { ok: false, status: 410, error: "closed", event };
  const user = await getRealSessionUser();
  const owner = !!user && user.email.toLowerCase() === event.ownerEmail;
  if (owner) return { ok: true, event, owner };
  if (!event.live) return { ok: false, status: 404, error: "not_published" };
  if (event.hasPin) {
    const store = await cookies();
    if (!verifyGuestToken(event.id, store.get(guestCookieName(event.code))?.value)) {
      return { ok: false, status: 401, error: "pin_required", event };
    }
  }
  return { ok: true, event, owner };
}

// ---------------------------------------------------------------- PIN failures

/**
 * Only WRONG PINs count. Two windows, both in memory (single long-lived
 * Node process, like rate-limit.ts):
 *  - per device + event: 10 failures / 15 min, then that device is refused
 *    until the window ends;
 *  - per event: 100 failures / hour. Once reached, a device that has already
 *    failed on this event is refused without a check ("try again shortly"),
 *    while a guest's first try is still checked, so a flood of wrong guesses
 *    can't lock real guests out. A correct PIN never uses any budget.
 */
const IP_FAILS = 10;
const IP_WINDOW_MS = 15 * 60 * 1000;
const EVENT_FAILS = 100;
const EVENT_WINDOW_MS = 60 * 60 * 1000;

interface Window {
  count: number;
  resetAt: number;
}
const fails = new Map<string, Window>();

function current(key: string, now: number): Window | null {
  const w = fails.get(key);
  if (!w) return null;
  if (w.resetAt <= now) {
    fails.delete(key);
    return null;
  }
  return w;
}

function bump(key: string, windowMs: number, now: number): void {
  const w = current(key, now);
  if (w) w.count += 1;
  else fails.set(key, { count: 1, resetAt: now + windowMs });
  if (fails.size > 5000) {
    for (const [k, v] of fails) if (v.resetAt <= now) fails.delete(k);
  }
}

export type PinGate = { ok: true } | { ok: false; retryAfterSeconds: number; error: string };

/** Call before checking a PIN. `ip` must come from clientIp(). */
export function pinGate(ip: string, code: string): PinGate {
  const now = Date.now();
  const mine = current(`ip:${ip}:${code}`, now);
  if (mine && mine.count >= IP_FAILS) {
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil((mine.resetAt - now) / 1000)),
      error: "Too many wrong PINs from this device. Please wait a few minutes and check the PIN with the organiser.",
    };
  }
  const ev = current(`ev:${code}`, now);
  if (ev && ev.count >= EVENT_FAILS && mine && mine.count > 0) {
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.min(60, Math.ceil((ev.resetAt - now) / 1000))),
      error: "Lots of people are trying PINs for this gallery right now. Please try again shortly.",
    };
  }
  return { ok: true };
}

/** Call after a wrong PIN only. */
export function recordPinFailure(ip: string, code: string): void {
  const now = Date.now();
  bump(`ip:${ip}:${code}`, IP_WINDOW_MS, now);
  bump(`ev:${code}`, EVENT_WINDOW_MS, now);
}
