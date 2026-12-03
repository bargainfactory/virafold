/**
 * Script-authoritative caption words.
 *
 * Burned-in captions used to be the speech recogniser's own transcript of the
 * stitched narration. Recognition is good at WHEN and unreliable at WHAT: it
 * captioned "Bethel" as "APPLE", "manna" as "MANOR", "the promised Son" as
 * "SUN", dropped whole sung lines, and — because each word was assigned to a
 * speaker by time window — tinted the first words of a line in the previous
 * speaker's colour.
 *
 * The script is the truth about the words; the recogniser is only a clock.
 * So every caption word here IS a script word, in script order, carrying its
 * own line's speaker tint and song flag. A word takes the timing of the heard
 * word it aligns to; a word the recogniser missed is placed inside its own
 * line's audio slot, between its timed neighbours.
 */
import type { TranscriptWord } from "./db";

export interface CaptionLine {
  /** The line's spoken words exactly as scripted (directions and cues stripped). */
  tokens: string[];
  /** The line's slot in the stitched voice track: where its audio starts and ends. */
  s: number;
  e: number;
  sp?: number;
  k?: number;
}

/** The English fold (lang.ts holds every language's; the caller passes its own). */
const enNorm = (w: string) =>
  w
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9']/g, "")
    .replace(/'/g, "");

/** True when a and b differ by at most one edit. */
function lev1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let e = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++e > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return e + (a.length - i) + (b.length - j) <= 1;
}

const sim = (a: string, b: string) =>
  a === b
    ? 3
    : (a.length >= 4 && lev1(a, b)) || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)))
      ? 1
      : -2;

/** How far a heard word may sit outside its line's slot and still be trusted. */
const SLOT_SLACK = 0.45;

/**
 * Caption words for a multi-voice film: the script's words on the recogniser's
 * clock. Returns null when the recognition does not resemble the script well
 * enough to act as a clock (the caller keeps its window-based fallback).
 */
export function scriptCaptionWords(
  lines: CaptionLine[],
  heard: TranscriptWord[],
  /** How a word is folded for comparison (lang.ts norm); English when absent. */
  norm: (w: string) => string = enNorm
): TranscriptWord[] | null {
  const S: { n: string; t: string; li: number }[] = [];
  const first = lines.map(() => -1);
  const last = lines.map(() => -1);
  lines.forEach((L, li) => {
    for (const t of L.tokens) {
      const n = norm(t);
      if (!n) continue; // a bare dash or ellipsis is punctuation, not a word
      if (first[li] < 0) first[li] = S.length;
      last[li] = S.length;
      S.push({ n, t, li });
    }
  });
  if (!S.length || !heard.length) return null;
  const A = heard.map((w) => norm(w.w));

  // Global alignment, script x heard.
  const n = S.length;
  const m = A.length;
  const H = new Int32Array((n + 1) * (m + 1));
  const T = new Uint8Array((n + 1) * (m + 1));
  for (let i = 1; i <= n; i++) {
    H[i * (m + 1)] = -i;
    T[i * (m + 1)] = 1;
  }
  for (let j = 1; j <= m; j++) {
    H[j] = -j;
    T[j] = 2;
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const k = i * (m + 1) + j;
      const d = H[k - m - 2] + sim(S[i - 1].n, A[j - 1]);
      const u = H[k - m - 1] - 1;
      const l = H[k - 1] - 1;
      if (d >= u && d >= l) {
        H[k] = d;
        T[k] = 0;
      } else if (u >= l) {
        H[k] = u;
        T[k] = 1;
      } else {
        H[k] = l;
        T[k] = 2;
      }
    }
  }
  const ops: { si: number; hj: number }[] = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const t = T[i * (m + 1) + j];
    if (i > 0 && j > 0 && t === 0) {
      ops.push({ si: i - 1, hj: j - 1 });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || t === 1)) {
      ops.push({ si: i - 1, hj: -1 });
      i--;
    } else {
      ops.push({ si: -1, hj: j - 1 });
      j--;
    }
  }
  ops.reverse();
  const exact = (o: { si: number; hj: number }) => o.si >= 0 && o.hj >= 0 && S[o.si].n === A[o.hj];
  if (ops.filter(exact).length < S.length * 0.6) return null;

  // Pass 1 — a candidate timing for every script word the recogniser can vouch for.
  const tim: ({ s: number; e: number } | null)[] = S.map(() => null);
  for (let k = 0; k < ops.length; ) {
    if (exact(ops[k])) {
      const o = ops[k];
      tim[o.si] = { s: heard[o.hj].s, e: heard[o.hj].e };
      k++;
      continue;
    }
    let e = k;
    while (e < ops.length && !exact(ops[e])) e++;
    const ss = ops.slice(k, e).filter((o) => o.si >= 0).map((o) => o.si);
    const hs = ops.slice(k, e).filter((o) => o.hj >= 0).map((o) => heard[o.hj]);
    if (ss.length && hs.length) {
      if (ss.length === hs.length) {
        // A mis-hearing, word for word: the script's word on the heard word's clock.
        ss.forEach((i, q) => {
          tim[i] = { s: hs[q].s, e: hs[q].e };
        });
      } else if (ss.length <= Math.max(6, 2 * hs.length + 2)) {
        // "Now me," for "Naomi,": share the heard span between the script's words.
        const s0 = hs[0].s;
        const per = (hs[hs.length - 1].e - s0) / ss.length;
        ss.forEach((i, q) => {
          tim[i] = { s: s0 + q * per, e: s0 + (q + 1) * per };
        });
      }
      // Far more script than heard words: recognition dropped speech — slot-timed below.
    }
    // Heard words with no script counterpart carry no caption at all.
    k = e;
  }

  // Pass 2 — a timing must sit inside its own line's slot. Recognition stretches the
  // neighbours of a line it dropped, and can match a repeated word a line too early.
  for (let q = 0; q < S.length; q++) {
    const t = tim[q];
    if (!t) continue;
    const L = lines[S[q].li];
    if (t.s < L.s - SLOT_SLACK || t.s > L.e + SLOT_SLACK) {
      tim[q] = null;
      continue;
    }
    if (t.e > L.e + SLOT_SLACK) t.e = Math.max(t.s, L.e);
  }

  // Pass 3 — place the words with no usable timing: between their timed neighbours,
  // at the line's own pace, hugging the neighbour they belong beside.
  for (let li = 0; li < lines.length; li++) {
    if (first[li] < 0) continue;
    const a0 = first[li];
    const b0 = last[li];
    const L = lines[li];
    const cum = [0];
    for (let q = a0; q <= b0; q++) cum.push(cum[cum.length - 1] + S[q].t.length + 1);
    const C = cum[cum.length - 1];
    const span = Math.max(0.1, L.e - L.s);
    for (let q = a0; q <= b0; ) {
      if (tim[q]) {
        q++;
        continue;
      }
      let r = q;
      while (r + 1 <= b0 && !tim[r + 1]) r++;
      let lo = q > a0 ? tim[q - 1]!.e : L.s;
      let hi = r < b0 ? tim[r + 1]!.s : L.e;
      lo = Math.max(lo, L.s - SLOT_SLACK);
      hi = Math.min(hi, L.e + SLOT_SLACK);
      const c0 = cum[q - a0];
      const cw = cum[r - a0 + 1] - c0;
      const est = (span * cw) / C;
      if (q === a0 && r < b0) lo = Math.max(lo, hi - est);
      else if (q > a0 && r === b0) hi = Math.min(hi, lo + est);
      if (hi < lo) hi = lo;
      if (hi - lo < 0.12 * (r - q + 1)) {
        // No room left: a neighbour was stretched across these words — share its span.
        if (q > a0) {
          const p = tim[q - 1]!;
          const pc = S[q - 1].t.length + 1;
          const all = Math.max(hi, p.e) - p.s;
          if (all > 0.1) {
            const cut = p.s + (all * pc) / (pc + cw);
            hi = p.s + all;
            p.e = cut;
            lo = cut;
          }
        } else if (r < b0) {
          const x = tim[r + 1]!;
          const xc = S[r + 1].t.length + 1;
          const from = Math.min(lo, x.s);
          const all = x.e - from;
          if (all > 0.1) {
            const cut = x.e - (all * xc) / (xc + cw);
            lo = from;
            hi = cut;
            x.s = cut;
          }
        }
      }
      for (let z = q; z <= r; z++) {
        tim[z] = {
          s: lo + ((hi - lo) * (cum[z - a0] - c0)) / cw,
          e: lo + ((hi - lo) * (cum[z - a0 + 1] - c0)) / cw,
        };
      }
      q = r + 1;
    }
  }

  // Pass 4 — script order is time order, and a line never overlaps the next.
  const out: TranscriptWord[] = [];
  for (let q = 0; q < S.length; q++) {
    const t = tim[q]!;
    let s = t.s;
    let e = Math.max(t.e, t.s);
    const p = out[out.length - 1];
    if (p) {
      if (s < p.s) s = p.s;
      if (e < s) e = s;
      if (S[q].li !== S[q - 1].li && p.e > s) p.e = Math.max(p.s, s);
    }
    const L = lines[S[q].li];
    out.push({
      w: S[q].t,
      s: Math.round(s * 1000) / 1000,
      e: Math.round(e * 1000) / 1000,
      ...(L.sp !== undefined ? { sp: L.sp } : {}),
      ...(L.k ? { k: 1 } : {}),
    });
  }
  return out;
}
