/**
 * Scheduled times, server side.
 *
 * The browser used to send the raw value of its date-time picker
 * ("2026-11-17T09:00" — no time zone) and the server read it in ITS OWN zone.
 * The server runs in UTC and the people scheduling do not, so every post went
 * out hours early: 9:00 AM New York was published at 4:00 AM.
 *
 * Browsers now send an absolute instant (ISO-8601 with "Z"), which is stored
 * as-is. A zone-less value can still arrive from a page loaded before this
 * change; it keeps its old meaning (server-local) so nothing shifts silently.
 */

export type SchedTime = { ok: true; value: string; at: number } | { ok: false; error: string };

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Validate a schedule time and return what to store. `allowPastMs` is the
 *  grace for clock skew and slow clicks. */
export function parseSchedTime(raw: unknown, now = Date.now(), allowPastMs = 2 * 60 * 1000): SchedTime {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: false, error: "Pick a date and time first" };
  const at = new Date(s).getTime();
  if (Number.isNaN(at)) return { ok: false, error: "That date and time could not be read — pick it again" };
  if (at < now - allowPastMs) {
    return {
      ok: false,
      error:
        "That time has already passed — pick a later one. (If the time shown looks right, reload the page and try again.)",
    };
  }
  if (at > now + 366 * 24 * 60 * 60 * 1000) {
    return { ok: false, error: "That is more than a year away — pick an earlier date" };
  }
  return { ok: true, at, value: HAS_ZONE.test(s) ? new Date(at).toISOString() : s };
}
