/**
 * Public-domain melodies under a chosen moment (build 45) — the tunes, the
 * synthesis and the mix.
 *
 * Until now this was a command-line tool on the studio laptop
 * (scripts/season2/tools/melodies/tunes.mjs): hymn and carol tunes entered
 * note by note from printed sources, played by a wordless synthesized choir
 * with harp. This file carries the same tune data and the same synthesis into
 * the server, so a customer can lay one of those tunes under a moment of a
 * finished film:
 *
 *  1. the catalogue — every tune with the provenance tunes.mjs cites, and
 *     nothing that file does not source;
 *  2. the synthesis — a straight port (same voices, same seeds, same harp),
 *     deterministic, in plain JS; it runs as a generator so the server can
 *     breathe between voices instead of blocking for seconds;
 *  3. the fit — tempo nudged, and the tune repeated or stopped at the end of a
 *     phrase, so the music ends where the chosen moment ends;
 *  4. the mix — one ffmpeg run: the tune goes through the room treatment
 *     tunes.mjs documents, is laid UNDER the film's own sound inside the
 *     window only, the picture is copied untouched, the sound is encoded once.
 *
 * Plain TypeScript with node: imports only and erasable syntax (like
 * letterbox.ts): the side-job handler, the preview route and the unit tests
 * import this very file.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

export const SR = 44100;

type Note = [string, number];
type Chord = [string[], number];

interface TuneData {
  /** Seconds per unit at the tune's own tempo. */
  unit: number;
  /** Semitones from the key the notes are entered in (the source's key). */
  transpose?: number;
  melody: Note[];
  chords: Chord[];
}

export interface TuneInfo {
  id: string;
  title: string;
  /** Which part of the tune is played. */
  part: string;
  composer: string;
  year: string;
  /** Where the notes were taken from, as tunes.mjs records it. */
  source: string;
  /** Why nobody needs a licence for the tune. */
  publicDomain: string;
  /** Length at the tune's own tempo, seconds (music only, without the ring-out). */
  seconds: number;
  notes: number;
  /** A note this many units long (or longer) ends a phrase: where the tune may stop early. */
  phrase: number;
}

// ───────────────────────────── the tunes (from tunes.mjs, note for note) ─────────────────────────────

const rep = (ch: string[], n: number, len: number): Chord[] => Array.from({ length: n }, () => [ch, len] as Chord);

const C = ["C3", "G3", "E4"], G7 = ["G2", "G3", "D4"];
const Em = ["E3", "G3", "B3"], B7 = ["B2", "F#3", "B3"], G = ["G2", "B3", "D4"], D = ["D3", "F#3", "A3"], Am = ["A2", "A3", "C4"], Cg = ["C3", "G3", "C4"];

// ALL THINGS BRIGHT AND BEAUTIFUL, William Henry Monk (1823-1889), tune of 1887 (dated 1885 in
// the 1906 book). Melody entered from two scans of hymnals printed before 1929:
//   The Riverdale Hymn Book (1912) no. 417, "W. H. Monk, 1887" (hymnary.org/hymn/RHB1912/417), and
//   The Sunday School Hymnary (4th ed., 1906) no. 68a, "W. H. Monk, Mus. Doc., 1885" (hymnary.org/hymn/SSH1905/68a).
// Both in D major, 4/4; the verse moves to A major. Unit = one quarter. Harmony: simple chords on
// the bass line of the 1906 setting.
const ATB_REFRAIN: Note[] = [
  ["D5", 1], ["F#4", 1], ["G4", 1], ["B4", 1], ["A4", 1.5], ["F#4", 0.5], ["D4", 1], ["F#4", 1],
  ["E4", 1], ["C#5", 1], ["C#5", 1], ["B4", 1], ["A4", 4],
  ["D5", 1], ["F#4", 1], ["G4", 1], ["B4", 1], ["A4", 1.5], ["F#4", 0.5], ["D4", 1], ["B4", 1],
  ["A4", 1], ["D5", 1], ["F#4", 1.5], ["E4", 0.5],
];
const D_ = ["D3", "F#3", "A3"], D6 = ["F#3", "A3", "D4"], GB = ["B2", "G3", "D4"], Em6 = ["E3", "G3", "C#4"], EmT = ["E3", "G3", "B3"];
const Bm = ["B2", "F#3", "B3"], AC = ["C#3", "E3", "A3"], A_ = ["A2", "E3", "A3"], AE = ["E3", "A3", "C#4"], E_ = ["E3", "G#3", "B3"];
const AM = ["A2", "E3", "C#4"], A7 = ["A2", "G3", "C#4"], A7E = ["E3", "G3", "C#4"], A7G = ["G2", "A3", "C#4"], DA = ["A2", "F#3", "D4"];
const ATB_REFRAIN_CH: Chord[] = [
  [D_, 2], [GB, 1], [Em6, 1], [D6, 2], [GB, 1], [Bm, 1],
  [AC, 1], [A_, 1], [AE, 1], [E_, 1], [AM, 3], [A7, 1],
  [D6, 1], [D_, 1], [A7E, 1], [A7G, 1], [D6, 2], [GB, 1], [EmT, 1],
  [D6, 1], [GB, 1], [DA, 1.5], [A7, 0.5],
];
const ATB_VERSE: Note[] = [
  ["E4", 1], ["A4", 1], ["A4", 1.5], ["G#4", 0.5], ["A4", 2], ["A4", 1], ["F#4", 1],
  ["E4", 1], ["A4", 1], ["A4", 1.5], ["G#4", 0.5], ["A4", 3], ["A#4", 1],
  ["B4", 1.5], ["C#5", 0.5], ["D5", 1], ["B4", 1], ["G#4", 2], ["A4", 1], ["F#4", 1],
  ["E4", 1.5], ["F#4", 0.5], ["G#4", 1], ["B4", 1], ["A4", 4],
];
const DD = ["D3", "A3", "D4"], Bm7 = ["B2", "F#3", "D4"], EG = ["G#2", "E3", "B3"], Fm = ["F#2", "F#3", "C#4"], E7 = ["E3", "B3", "D4"];
const F7 = ["F#3", "C#4", "E4"], BmD = ["D3", "F#3", "B3"], E7b = ["E3", "G#3", "D4"];
const ATB_VERSE_CH: Chord[] = [
  [AC, 1], [AM, 1], [Bm7, 1.5], [EG, 0.5], [AM, 3], [DD, 1],
  [AC, 1], [Fm, 1], [AE, 1.5], [E7, 0.5], [AM, 3], [F7, 1],
  [Bm7, 2], [Bm, 1], [BmD, 1], [E7, 2], [Fm, 1], [DD, 1],
  [AE, 2], [E7, 1], [E7b, 1], [AM, 3], [A7, 1],
];

// DIX, Conrad Kocher (1786-1872), "Treuer Heiland, wir sind hier" (Stimmen aus dem Reiche Gottes,
// 1838), abridged by W. H. Monk (1823-1889) for Hymns Ancient and Modern (1861). Melody and parts
// entered from The English Hymnal (1906) no. 39 as transcribed by the Open Hymnal Project
// (openhymnal.org, public domain), checked note by note against the scan of Services for
// Congregational Worship (1914) no. 13 (hymnary.org/hymn/SCWI1914/13). G major, 4/4.
const DIX_A: Note[] = [
  ["G4", 1], ["F#4", 0.5], ["G4", 0.5], ["A4", 1], ["G4", 1], ["C5", 1], ["C5", 1], ["B4", 2],
  ["E4", 1], ["F#4", 1], ["G4", 1], ["E4", 1], ["D4", 1], ["D4", 1], ["D4", 2],
];
const DIX_A_CH: Chord[] = [
  [["G3", "D4", "B3"], 1], [["A3", "D4", "C4"], 0.5], [["G3", "D4", "B3"], 0.5], [["F#3", "D4", "A3"], 1], [["G3", "D4", "B3"], 1],
  [["E3", "C4", "G3"], 1], [["F#3", "D4", "A3"], 1], [["G3", "D4", "G3"], 2],
  [["C3", "E4", "G3"], 1], [["C3", "D4", "A3"], 1], [["B2", "D4", "G3"], 1], [["C3", "C4", "G3"], 1],
  [["D3", "B3", "G3"], 1], [["D3", "A3", "F#3"], 1], [["G2", "B3", "G3"], 2],
];
const DIX_B: Note[] = [
  ["B4", 1], ["A4", 1], ["G4", 1], ["B4", 1], ["D5", 1.5], ["C5", 0.5], ["B4", 2],
  ["E4", 1], ["F#4", 1], ["G4", 1], ["C5", 1], ["B4", 1], ["A4", 1],
];
const DIX_B_CH: Chord[] = [
  [["G3", "D4", "G3"], 1], [["F#3", "D4", "D4"], 0.5], [["F#3", "D4", "C4"], 0.5], [["G3", "D4", "B3"], 1], [["G3", "D4", "G3"], 1],
  [["F#3", "D4", "A3"], 1], [["D3", "D4", "F#3"], 1], [["G3", "D4", "G3"], 2],
  [["C3", "E4", "G3"], 1], [["C3", "D4", "A3"], 1], [["B2", "D4", "G3"], 1], [["E3", "C4", "G3"], 1],
  [["D3", "D4", "G3"], 1], [["D3", "D4", "F#3"], 0.5], [["D3", "C4", "F#3"], 0.5],
];

const TUNES: Record<string, TuneData> = {
  // Stille Nacht (Franz Gruber, 1818), C major, 6/8. Unit = one eighth note.
  "silent-night": {
    unit: 0.6,
    melody: [
      ["G4", 1.5], ["A4", 0.5], ["G4", 1], ["E4", 3], ["G4", 1.5], ["A4", 0.5], ["G4", 1], ["E4", 3],
      ["D5", 2], ["D5", 1], ["B4", 3], ["C5", 2], ["C5", 1], ["G4", 3],
      ["C5", 1], ["G4", 1], ["E4", 1], ["G4", 1.5], ["F4", 0.5], ["D4", 1], ["C4", 6],
    ],
    chords: [...rep(C, 4, 3), ...rep(G7, 2, 3), ...rep(C, 2, 3), [C, 3], [G7, 3], [C, 6]],
  },
  // We Three Kings (John Henry Hopkins Jr., 1857), verse, E minor, 3/8. Unit = one eighth note.
  "we-three-kings": {
    unit: 0.4,
    melody: [
      ["B4", 2], ["A4", 1], ["G4", 2], ["E4", 1], ["F#4", 1], ["G4", 1], ["F#4", 1], ["E4", 3],
      ["B4", 2], ["A4", 1], ["G4", 2], ["E4", 1], ["F#4", 1], ["G4", 1], ["F#4", 1], ["E4", 3],
      ["G4", 2], ["G4", 1], ["A4", 2], ["A4", 1], ["B4", 2], ["B4", 1], ["D5", 1], ["C5", 1], ["B4", 1],
      ["A4", 1], ["B4", 1], ["A4", 1], ["G4", 2], ["F#4", 1], ["E4", 6],
    ],
    chords: [
      [Em, 3], [Em, 3], [B7, 3], [Em, 3], [Em, 3], [Em, 3], [B7, 3], [Em, 3],
      [G, 3], [D, 3], [G, 3], [G, 3], [Am, 3], [Em, 3], [Em, 6],
    ],
  },
  // Adeste Fideles (John Francis Wade, c. 1743), refrain, G major, 4/4. Unit = one quarter note.
  "adeste-refrain": {
    unit: 0.56,
    melody: [
      ["G4", 1], ["G4", 1], ["F#4", 1], ["G4", 1], ["A4", 1], ["G4", 2], ["D4", 1],
      ["B4", 1], ["B4", 1], ["A4", 1], ["B4", 1], ["C5", 1], ["B4", 2], ["A4", 1],
      ["B4", 1], ["C5", 1], ["B4", 1], ["A4", 1], ["G4", 1], ["F#4", 2], ["G4", 1], ["C5", 1],
      ["B4", 2], ["A4", 1.5], ["G4", 0.5], ["G4", 5],
    ],
    chords: [
      [G, 1], [G, 2], [G, 2], [G, 2], [D, 2], [G, 2], [G, 2], [G, 2], [D, 2],
      [Am, 2], [G, 2], [D, 2], [Em, 1], [Cg, 1], [["D3", "G3", "B3"], 2], [D, 2], [G, 5],
    ],
  },
  // F major (+3 from the printed D), 128 units a minute. Every note as printed except the last,
  // held one beat longer. Full: refrain, verse 1, refrain (as the 1894/1906 books direct).
  "all-things-bright": {
    unit: 60 / 128, transpose: 3,
    melody: [...ATB_REFRAIN, ["D4", 3], ["F#4", 1], ...ATB_VERSE, ...ATB_REFRAIN, ["D4", 4]],
    chords: [...ATB_REFRAIN_CH, [D_, 3], [DD, 1], ...ATB_VERSE_CH, ...ATB_REFRAIN_CH, [D_, 4]],
  },
  "all-things-bright-refrain": {
    unit: 60 / 128, transpose: 3,
    melody: [...ATB_REFRAIN, ["D4", 4]],
    chords: [...ATB_REFRAIN_CH, [D_, 4]],
  },
  // G major as printed. Every note as printed except the last, held one beat longer.
  // Full: all six lines (A A B), 80 units a minute.
  "dix": {
    unit: 60 / 80, transpose: 0,
    melody: [...DIX_A, ...DIX_A, ...DIX_B, ["G4", 3]],
    chords: [...DIX_A_CH, ...DIX_A_CH, ...DIX_B_CH, [["G2", "B3", "G3"], 3]],
  },
  // Short: first and last line pairs (A B), 96 units a minute.
  "dix-short": {
    unit: 60 / 96, transpose: 0,
    melody: [...DIX_A, ...DIX_B, ["G4", 3]],
    chords: [...DIX_A_CH, ...DIX_B_CH, [["G2", "B3", "G3"], 3]],
  },
};

const ATB_SOURCE =
  "Entered from two hymnals printed before 1929: The Riverdale Hymn Book (1912) no. 417 and The Sunday School Hymnary (4th ed., 1906) no. 68a.";
const DIX_SOURCE =
  "Entered from The English Hymnal (1906) no. 39 as transcribed by the Open Hymnal Project (public domain), checked against Services for Congregational Worship (1914) no. 13.";
const OWN_HARMONY = "Melody entered note by note; the simple chords under it are our own.";

const META: Omit<TuneInfo, "seconds" | "notes">[] = [
  {
    id: "silent-night", title: "Silent Night (Stille Nacht)", part: "Opening lines and the closing line",
    composer: "Franz Gruber", year: "1818", source: OWN_HARMONY,
    publicDomain: "Composed in 1818 — published long before 1929, so the tune is in the public domain.", phrase: 3,
  },
  {
    id: "we-three-kings", title: "We Three Kings", part: "The verse",
    composer: "John Henry Hopkins Jr.", year: "1857", source: OWN_HARMONY,
    publicDomain: "Composed in 1857 — published long before 1929, so the tune is in the public domain.", phrase: 3,
  },
  {
    id: "adeste-refrain", title: "Adeste Fideles (O Come, All Ye Faithful)", part: "The refrain: “O come, let us adore Him”",
    composer: "John Francis Wade", year: "c. 1743", source: OWN_HARMONY,
    publicDomain: "Composed about 1743 — published long before 1929, so the tune is in the public domain.", phrase: 2,
  },
  {
    id: "all-things-bright", title: "All Things Bright and Beautiful", part: "Refrain, first verse, refrain",
    composer: "William Henry Monk (1823–1889)", year: "1887", source: ATB_SOURCE,
    publicDomain: "Composed in 1887 by a composer who died in 1889, and taken from books printed in 1906 and 1912 — in the public domain.", phrase: 3,
  },
  {
    id: "all-things-bright-refrain", title: "All Things Bright and Beautiful (short)", part: "The refrain alone",
    composer: "William Henry Monk (1823–1889)", year: "1887", source: ATB_SOURCE,
    publicDomain: "Composed in 1887 by a composer who died in 1889, and taken from books printed in 1906 and 1912 — in the public domain.", phrase: 3,
  },
  {
    id: "dix", title: "Dix (For the Beauty of the Earth / As with Gladness)", part: "All six lines",
    composer: "Conrad Kocher (1786–1872), abridged by W. H. Monk (1823–1889)", year: "1838 / 1861", source: DIX_SOURCE,
    publicDomain: "Composed in 1838 and abridged in 1861; taken from a 1906 hymnal — in the public domain.", phrase: 2,
  },
  {
    id: "dix-short", title: "Dix (short)", part: "First and last pairs of lines",
    composer: "Conrad Kocher (1786–1872), abridged by W. H. Monk (1823–1889)", year: "1838 / 1861", source: DIX_SOURCE,
    publicDomain: "Composed in 1838 and abridged in 1861; taken from a 1906 hymnal — in the public domain.", phrase: 2,
  },
];

const units = (a: [unknown, number][]) => a.reduce((s, n) => s + n[1], 0);

/** Every tune a customer can choose, with where it comes from. */
export function catalogue(): TuneInfo[] {
  return META.map((m) => {
    const t = TUNES[m.id];
    return { ...m, seconds: Math.round(units(t.melody) * t.unit * 10) / 10, notes: t.melody.length };
  });
}
export const tuneInfo = (id: string): TuneInfo | null => catalogue().find((t) => t.id === id) ?? null;
export const isTune = (id: unknown): id is string => typeof id === "string" && Object.prototype.hasOwnProperty.call(TUNES, id);
/** The tune's notes as entered: [name, length in units] (for the tests and for anyone checking a tune). */
export const tuneNotes = (id: string): Note[] => TUNES[id].melody.map((n) => [n[0], n[1]] as Note);
export const tuneChordUnits = (id: string): number => units(TUNES[id].chords);

// ───────────────────────────── the fit (pure) ─────────────────────────────

/** Silence before the first note, and how long the last chord rings after it. */
export const LEAD_S = 0.15;
export const RING_S = 3.5;
/** The last note ends this long before the moment does, and rings out under the fade. */
export const TAIL_S = 1.6;
export const MIN_WINDOW_S = 8;
export const MAX_WINDOW_S = 180;
/** How far the tempo may move from the tune's own: slower than 0.8× or faster than 1.25× stops sounding like the tune. */
export const SLOWEST = 1.22;
export const FASTEST = 0.82;

export interface Fit {
  tune: string;
  /** Seconds per unit as played. */
  unit: number;
  /** Tempo against the tune's own (1 = as written, above 1 = slower). */
  stretch: number;
  /** Whole times through the tune, then this many more notes (0 = it ends on the tune's last note). */
  repeats: number;
  extraNotes: number;
  notes: number;
  /** Length of the music, first note to the end of the last, seconds. */
  seconds: number;
  /** True when the tune stops at the end of a phrase rather than at its own end. */
  endsEarly: boolean;
  /** True when even the shortest phrase at the fastest tempo is longer than the moment: the fade ends it. */
  trimmed: boolean;
}

/**
 * Fit a tune to a moment `window` seconds long: choose how many times it plays
 * (and, when it cannot end on its own last note, which phrase it stops after)
 * so the tempo stays as close to the tune's own as it can.
 */
export function fitTune(id: string, window: number): Fit {
  const T = TUNES[id];
  const info = tuneInfo(id);
  if (!T || !info) throw new Error("Unknown tune.");
  const target = Math.max(1, window - LEAD_S - TAIL_S);
  const U0 = units(T.melody);
  // Where the tune may stop inside one pass: after each phrase-ending long note (in units, with the note count).
  const stops: { units: number; notes: number }[] = [];
  let u = 0;
  T.melody.forEach(([, len], k) => {
    u += len;
    if (len >= info.phrase && k < T.melody.length - 1) stops.push({ units: u, notes: k + 1 });
  });
  const maxRep = Math.ceil(target / (U0 * T.unit * FASTEST)) + 1;
  type Cand = { units: number; repeats: number; extraNotes: number };
  const cands: Cand[] = [];
  for (let r = 0; r <= maxRep; r++) {
    if (r > 0) cands.push({ units: r * U0, repeats: r, extraNotes: 0 });
    for (const s of stops) cands.push({ units: r * U0 + s.units, repeats: r, extraNotes: s.notes });
  }
  let best: { c: Cand; stretch: number; cost: number } | null = null;
  for (const c of cands) {
    const stretch = target / (c.units * T.unit);
    if (stretch < FASTEST || stretch > SLOWEST) continue;
    // Ending on the tune's own last note is worth a little tempo.
    const cost = Math.abs(Math.log(stretch)) + (c.extraNotes ? 0.07 : 0);
    if (!best || cost < best.cost) best = { c, stretch, cost };
  }
  let trimmed = false;
  if (!best) {
    // Nothing lands inside the tempo range (a short moment): the longest piece
    // that fits at its fastest, or — when even the first phrase is too long —
    // the first phrase at its fastest, ended by the fade.
    const fits = cands.filter((c) => c.units * T.unit * FASTEST <= target).sort((a, b) => b.units - a.units)[0];
    const c = fits ?? [...cands].sort((a, b) => a.units - b.units)[0];
    trimmed = !fits;
    best = { c, stretch: fits ? Math.min(SLOWEST, Math.max(FASTEST, target / (c.units * T.unit))) : FASTEST, cost: 0 };
  }
  const unit = T.unit * best.stretch;
  return {
    tune: id,
    unit,
    stretch: Math.round(best.stretch * 1000) / 1000,
    repeats: best.c.repeats,
    extraNotes: best.c.extraNotes,
    notes: best.c.repeats * T.melody.length + best.c.extraNotes,
    seconds: Math.round(best.c.units * unit * 100) / 100,
    endsEarly: best.c.extraNotes > 0,
    trimmed,
  };
}

/** The tune once through at its own tempo. */
export function plainFit(id: string): Fit {
  const T = TUNES[id];
  if (!T) throw new Error("Unknown tune.");
  return { tune: id, unit: T.unit, stretch: 1, repeats: 1, extraNotes: 0, notes: T.melody.length, seconds: units(T.melody) * T.unit, endsEarly: false, trimmed: false };
}

/** A short taste of the tune for the Play button: its opening phrases, about ten seconds. */
export function previewFit(id: string): Fit {
  const T = TUNES[id];
  const info = tuneInfo(id);
  if (!T || !info) throw new Error("Unknown tune.");
  let u = 0;
  let stop: { units: number; notes: number } | null = null;
  for (let k = 0; k < T.melody.length - 1; k++) {
    u += T.melody[k][1];
    if (T.melody[k][1] >= info.phrase && u * T.unit >= 8) {
      stop = { units: u, notes: k + 1 };
      break;
    }
  }
  if (!stop || stop.units * T.unit > 20) return plainFit(id).seconds <= 20 ? plainFit(id) : { ...plainFit(id), ...cut(T, 14) };
  return { ...plainFit(id), repeats: 0, extraNotes: stop.notes, notes: stop.notes, seconds: stop.units * T.unit, endsEarly: true };
}
function cut(T: TuneData, seconds: number): Partial<Fit> {
  let u = 0;
  let k = 0;
  while (k < T.melody.length && (u + T.melody[k][1]) * T.unit <= seconds) u += T.melody[k++][1];
  return { repeats: 0, extraNotes: k, notes: k, seconds: u * T.unit, endsEarly: true };
}

// ───────────────────────────── the synthesis (a port of tunes.mjs) ─────────────────────────────

const midi = (n: string): number => {
  const m = /^([A-G])([#b]?)(\d)$/.exec(n);
  if (!m) throw new Error(`bad note ${n}`);
  const base = ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[m[1]];
  return 12 * (Number(m[3]) + 1) + base + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
};

function formant(f: number): number {
  const g = (c: number, w: number, a: number) => a * Math.exp(-(((f - c) / w) ** 2));
  return g(750, 260, 1) + g(1180, 300, 0.55) + g(2850, 500, 0.22) + 0.03;
}

/** One pass of notes and chords into L/R, starting at `t0`. Yields after every voice so a caller can breathe. */
function* pass(L: Float32Array, R: Float32Array, melody: Note[], chords: Chord[], U: number, shift: number, t0: number): Generator<void, void, void> {
  const hz = (n: string) => 440 * 2 ** ((midi(n) + shift - 69) / 12);
  const voice = (freq: number, at: number, dur: number, amp: number, pan: number, seed: number, attack = 0.09, release = 0.22) => {
    const vibHz = 4.6 + (seed % 7) * 0.13, vibDepth = 0.0045 + (seed % 5) * 0.0006, det = 1 + ((seed % 11) - 5) * 0.0011;
    const nh = Math.min(24, Math.floor(9000 / freq));
    const gains: number[] = [];
    for (let h = 1; h <= nh; h++) gains.push(formant(freq * h) / h ** 0.6);
    const s0 = Math.floor(at * SR), n = Math.floor((dur + release) * SR);
    let ph = seed * 1.7;
    const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
    for (let i = 0; i < n && s0 + i < L.length; i++) {
      const t = i / SR;
      const f = freq * det * (1 + Math.min(1, t / 0.35) * vibDepth * Math.sin(2 * Math.PI * vibHz * t + seed));
      ph += (2 * Math.PI * f) / SR;
      // sin(ph·h) for h = 1..nh by the recurrence sin((h+1)x) = 2cos(x)·sin(hx) − sin((h−1)x):
      // the same partials as tunes.mjs sums one sine at a time, for a tenth of the work.
      const c2 = 2 * Math.cos(ph);
      let sPrev = 0, sCur = Math.sin(ph);
      let v = gains[0] * sCur;
      for (let h = 2; h <= nh; h++) {
        const sNext = c2 * sCur - sPrev;
        v += gains[h - 1] * sNext;
        sPrev = sCur;
        sCur = sNext;
      }
      let env = Math.min(1, t / attack);
      if (t > dur) env *= Math.max(0, 1 - (t - dur) / release);
      env *= 0.85 + 0.15 * Math.sin(Math.PI * Math.min(1, t / dur));
      v *= env * amp;
      L[s0 + i] += v * lg;
      R[s0 + i] += v * rg;
    }
  };
  const harp = (freq: number, at: number, amp: number, pan: number) => {
    const s0 = Math.floor(at * SR), n = Math.floor(2.4 * SR);
    const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
    for (let i = 0; i < n && s0 + i < L.length; i++) {
      const t = i / SR;
      // Six partials, each sin(2πf·h·t)/h^1.5 · e^(−t(1.6+0.9h)), by the same recurrence.
      const x = 2 * Math.PI * freq * t;
      const c2 = 2 * Math.cos(x), q = Math.exp(-t * 0.9);
      let sPrev = 0, sCur = Math.sin(x), e = Math.exp(-t * 1.6) * q;
      let v = sCur * e;
      for (let h = 2; h <= 6; h++) {
        const sNext = c2 * sCur - sPrev;
        e *= q;
        v += (sNext / h ** 1.5) * e;
        sPrev = sCur;
        sCur = sNext;
      }
      v *= Math.min(1, t / 0.004) * amp;
      L[s0 + i] += v * lg;
      R[s0 + i] += v * rg;
    }
  };

  let t = t0;
  for (let k = 0; k < melody.length; k++) {
    const [n, len] = melody[k];
    const f = hz(n), d = len * U, att = d < 0.4 ? 0.05 : 0.09;
    for (let v = 0; v < 4; v++) {
      voice(f, t, d * 0.98, 0.05, 0.2 + v * 0.2, k * 4 + v + 1, att);
      yield;
    }
    for (let v = 0; v < 2; v++) {
      voice(f / 2, t, d * 0.98, 0.035, 0.35 + v * 0.3, k * 3 + v + 50, att);
      yield;
    }
    harp(f, t, 0.11, 0.5);
    t += d;
  }
  let tc = t0;
  for (let k = 0; k < chords.length; k++) {
    const [ch, len] = chords[k];
    const d = len * U;
    for (let j = 0; j < ch.length; j++) {
      const f = hz(ch[j]);
      for (let v = 0; v < 2; v++) {
        voice(f, tc, d * 0.99, j === 0 ? 0.04 : 0.028, 0.15 + j * 0.3 + v * 0.1, k * 5 + j * 2 + v + 200, 0.14, 0.3);
        yield;
      }
      harp(f, tc + j * 0.045, 0.05, 0.25 + j * 0.25);
    }
    tc += d;
  }
}

/** The chords under the first `u` units of a tune (the last one cut where the melody stops). */
function chordsFor(chords: Chord[], u: number): Chord[] {
  const out: Chord[] = [];
  let at = 0;
  for (const [ch, len] of chords) {
    if (at >= u - 1e-9) break;
    out.push([ch, Math.min(len, u - at)]);
    at += len;
  }
  return out;
}

export interface Rendered {
  sampleRate: number;
  L: Float32Array;
  R: Float32Array;
  /** Every melody note with its start time in the audio, seconds. */
  notes: { t: number; dur: number; note: string; midi: number }[];
  /** When the last melody note ends, seconds. */
  musicEnd: number;
  seconds: number;
}

/**
 * Play a fitted tune: `repeats` whole passes and then `extraNotes` more notes.
 * A pass is synthesized once and laid down as many times as it plays (the
 * synthesis is deterministic, so every pass is the same performance).
 */
export function* renderSteps(fit: Fit): Generator<void, Rendered, void> {
  const T = TUNES[fit.tune];
  if (!T) throw new Error("Unknown tune.");
  const mu = units(T.melody), cu = units(T.chords);
  if (Math.abs(mu - cu) > 1e-6) throw new Error(`melody ${mu} units, chords ${cu} units — they must match`);
  const U = fit.unit;
  const shift = T.transpose || 0;
  const head = T.melody.slice(0, fit.extraNotes);
  const headUnits = units(head);
  const totalUnits = fit.repeats * mu + headUnits;
  const len = Math.ceil((LEAD_S + totalUnits * U + RING_S) * SR);
  const L = new Float32Array(len), R = new Float32Array(len);

  const lay = (pl: Float32Array, pr: Float32Array, at: number) => {
    const s0 = Math.floor(at * SR);
    for (let i = 0; i < pl.length && s0 + i < len; i++) {
      L[s0 + i] += pl[i];
      R[s0 + i] += pr[i];
    }
  };
  if (fit.repeats > 0) {
    const n = Math.ceil((mu * U + RING_S) * SR);
    const pl = new Float32Array(n), pr = new Float32Array(n);
    yield* pass(pl, pr, T.melody, T.chords, U, shift, 0);
    for (let r = 0; r < fit.repeats; r++) lay(pl, pr, LEAD_S + r * mu * U);
  }
  if (head.length) {
    const n = Math.ceil((headUnits * U + RING_S) * SR);
    const pl = new Float32Array(n), pr = new Float32Array(n);
    yield* pass(pl, pr, head, chordsFor(T.chords, headUnits), U, shift, 0);
    lay(pl, pr, LEAD_S + fit.repeats * mu * U);
  }

  let peak = 0;
  for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = peak > 0 ? 0.8 / peak : 0;
  for (let i = 0; i < len; i++) {
    L[i] *= g;
    R[i] *= g;
  }

  const notes: Rendered["notes"] = [];
  let t = LEAD_S;
  const seq = [...Array.from({ length: fit.repeats }, () => T.melody).flat(), ...head];
  for (const [n, l] of seq) {
    notes.push({ t: +t.toFixed(4), dur: +(l * U).toFixed(4), note: n, midi: midi(n) + shift });
    t += l * U;
  }
  return { sampleRate: SR, L, R, notes, musicEnd: t, seconds: len / SR };
}

/** Synthesize in one go (tests, tools). Seconds of CPU: never call it on a request path. */
export function renderTune(fit: Fit): Rendered {
  const g = renderSteps(fit);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Synthesize while letting the server answer other requests every ~20 ms. */
export async function renderTuneAsync(fit: Fit): Promise<Rendered> {
  const g = renderSteps(fit);
  let last = Date.now();
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
    if (Date.now() - last > 20) {
      await new Promise<void>((res) => setImmediate(res));
      last = Date.now();
    }
  }
}

/** 16-bit stereo WAV. */
export function encodeWav(L: Float32Array, R: Float32Array, sampleRate = SR): Buffer {
  const n = L.length;
  const pcm = Buffer.alloc(44 + n * 4);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(36 + n * 4, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(2, 22);
  pcm.writeUInt32LE(sampleRate, 24);
  pcm.writeUInt32LE(sampleRate * 4, 28);
  pcm.writeUInt16LE(4, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(n * 4, 40);
  const c = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));
  for (let i = 0; i < n; i++) {
    pcm.writeInt16LE(c(L[i]), 44 + i * 4);
    pcm.writeInt16LE(c(R[i]), 46 + i * 4);
  }
  return pcm;
}

// ───────────────────────────── the room (the finish tunes.mjs documents) ─────────────────────────────

/** The S2E01 treatment as an ffmpeg chain: rumble and hiss off, an early-reflection echo, a long faint one. */
export const ROOM_CHAIN = "highpass=f=90,lowpass=f=7500,aecho=0.8:0.7:70|140|260|410:0.35|0.28|0.2|0.14,aecho=0.8:0.6:900:0.18";

function biquad(x: Float32Array, kind: "hp" | "lp", f: number): void {
  const w = (2 * Math.PI * f) / SR, cs = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2);
  const b1 = kind === "hp" ? -(1 + cs) : 1 - cs;
  const b0 = Math.abs(b1) / 2, a0 = 1 + al, a1 = -2 * cs, a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = (b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = v; y2 = y1; y1 = y;
    x[i] = y;
  }
}
function echo(x: Float32Array, inGain: number, outGain: number, delaysMs: number[], decays: number[]): void {
  const dry = Float32Array.from(x);
  const d = delaysMs.map((ms) => Math.round((ms / 1000) * SR));
  for (let i = 0; i < x.length; i++) {
    let v = dry[i] * inGain;
    for (let j = 0; j < d.length; j++) if (i >= d[j]) v += dry[i - d[j]] * decays[j];
    x[i] = v * outGain;
  }
}

/**
 * The same treatment in plain JS, for the short previews (so the Play button
 * never starts an ffmpeg): filters, both echoes, a fade at the end, and the
 * level set by peak.
 */
export function roomInJs(r: Rendered, fadeFrom: number, fadeLen = 2.4): Rendered {
  const end = Math.min(r.L.length, Math.ceil((fadeFrom + fadeLen) * SR));
  const L = r.L.slice(0, end), R = r.R.slice(0, end);
  for (const ch of [L, R]) {
    biquad(ch, "hp", 90);
    biquad(ch, "lp", 7500);
    echo(ch, 0.8, 0.7, [70, 140, 260, 410], [0.35, 0.28, 0.2, 0.14]);
    echo(ch, 0.8, 0.6, [900], [0.18]);
  }
  const f0 = Math.floor(fadeFrom * SR);
  let peak = 0;
  for (let i = 0; i < end; i++) {
    const g = i < f0 ? 1 : Math.max(0, 1 - (i - f0) / (fadeLen * SR));
    L[i] *= g;
    R[i] *= g;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  const g = peak > 0 ? 0.7 / peak : 0;
  for (let i = 0; i < end; i++) {
    L[i] *= g;
    R[i] *= g;
  }
  return { ...r, L, R, seconds: end / SR };
}

/** The Play-button preview of a tune, as a WAV. */
export async function renderPreviewWav(id: string): Promise<Buffer> {
  const fit = previewFit(id);
  const dry = await renderTuneAsync(fit);
  const wet = roomInJs(dry, dry.musicEnd + 0.4);
  return encodeWav(wet.L, wet.R);
}

// ───────────────────────────── the mix ─────────────────────────────

export type Level = "soft" | "medium";
/** How far under the film's own loudness the tune sits, LU. */
export const LEVEL_UNDER: Record<Level, number> = { soft: 12, medium: 7 };
export const MAX_FILM_S = 30 * 60;
export const FADE_IN_S = 0.6;
export const FADE_OUT_S = 2.4;

/**
 * An error whose message was written for the customer. side-jobs.ts shows a
 * failed job's message only when the error carries this mark
 * (side-jobs-core.ts CustomerError does too); this file has no imports, so
 * it marks its own.
 */
export class CustomerError extends Error {
  readonly customerFacing = true;
}

interface Ran {
  code: number;
  err: string;
  out: string;
}
function run(cmd: string, args: string[], timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let err = "";
    let out = "";
    let p;
    try {
      const [bin, argv] = process.platform === "win32" ? [cmd, args] : ["nice", ["-n", "15", cmd, ...args]];
      p = spawn(bin, argv, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, err: String(e), out: "" });
      return;
    }
    const killer = setTimeout(() => {
      try { p.kill("SIGKILL"); } catch { /* gone */ }
    }, timeoutMs);
    p.stdout?.on("data", (d) => {
      if (out.length < 2_000_000) out += String(d);
    });
    p.stderr?.on("data", (d) => {
      err += String(d);
      if (err.length > 60_000) err = err.slice(-30_000);
    });
    p.on("error", (e) => { clearTimeout(killer); resolve({ code: -1, err: String(e), out }); });
    p.on("close", (code) => { clearTimeout(killer); resolve({ code: code ?? -1, err, out }); });
  });
}

export interface FilmSound {
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  sampleRate: number;
  channels: number;
}

/**
 * `input` — here and below — are the arguments that pin how a LIBRARY VIDEO is
 * opened (st-media.ts clipInputArgs: as MP4, from the local disk only). The
 * caller passes them for the film; files this module made itself need none.
 */
export async function probeFilm(abs: string, input: readonly string[] = []): Promise<FilmSound | null> {
  const r = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", ...input, abs], 60_000);
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out) as { streams?: Record<string, unknown>[]; format?: { duration?: string } };
    const v = (j.streams ?? []).find((s) => s.codec_type === "video");
    const a = (j.streams ?? []).find((s) => s.codec_type === "audio");
    const duration = Number(j.format?.duration) || Number(v?.duration) || 0;
    return { duration, hasVideo: !!v, hasAudio: !!a, sampleRate: Number(a?.sample_rate) || 48000, channels: Number(a?.channels) || 2 };
  } catch {
    return null;
  }
}

export interface Loud {
  /** Integrated loudness, LUFS (null: nothing loud enough to measure). */
  i: number | null;
  /** True peak, dBTP. */
  tp: number | null;
}
export function parseLoud(log: string): Loud {
  const at = log.lastIndexOf("Summary:");
  const s = at >= 0 ? log.slice(at) : "";
  const pick = (re: RegExp) => {
    const m = re.exec(s);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const i = pick(/\bI:\s*(-?[\d.]+)\s*LUFS/);
  return { i: i !== null && i <= -69.9 ? null : i, tp: pick(/\bPeak:\s*(-?[\d.]+)\s*dBFS/) };
}

/** Integrated loudness and true peak of a file's sound (optionally of one stretch of it). */
export async function measureLoud(abs: string, from?: number, to?: number, input: readonly string[] = []): Promise<Loud> {
  const cut = from !== undefined && to !== undefined ? ["-ss", from.toFixed(3), "-t", (to - from).toFixed(3)] : [];
  const r = await run(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-nostats", "-threads", "2", ...cut, ...input, "-i", abs, "-vn", "-sn", "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"],
    15 * 60_000
  );
  return r.code === 0 ? parseLoud(r.err) : { i: null, tp: null };
}

/** The dry tune through the room, trimmed and faded to the moment: a WAV ready to lay in, and how loud it is. */
export async function roomWav(dryWav: string, outWav: string, window: number): Promise<Loud | null> {
  const fadeAt = Math.max(0, window - FADE_OUT_S).toFixed(3);
  const r = await run(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-nostats", "-y", "-threads", "2", "-i", dryWav,
     "-af", `${ROOM_CHAIN},apad,atrim=0:${window.toFixed(3)},afade=t=in:d=${FADE_IN_S},afade=t=out:st=${fadeAt}:d=${FADE_OUT_S},ebur128=peak=true:framelog=verbose`,
     "-ar", "48000", "-c:a", "pcm_s16le", outWav],
    5 * 60_000
  );
  return r.code === 0 && fs.existsSync(outWav) ? parseLoud(r.err) : null;
}

export interface MixSpec {
  film: string;
  /** The tune already through the room, trimmed to the window. */
  tune: string;
  out: string;
  /** Where the tune starts in the film, seconds. */
  from: number;
  /** Gain on the tune, dB. */
  gainDb: number;
  sound: FilmSound;
  /** The film level (linear, 0–1) above which the tune gives way; omit for no give (a film with no sound). */
  duckAt?: number;
  /** How the film is opened (st-media.ts clipInputArgs). */
  input?: readonly string[];
}

/** A film at this many dB under its own loudness is "talking": above it the tune gives way. */
export const DUCK_UNDER_DB = 6;
/** For every 2 dB the film rises above that point the tune drops 1 — a lean back, not a mute. */
const DUCK = "ratio=2:attack=10:release=600:makeup=1:detection=peak:link=maximum";

const soundFormat = (s: FilmSound) => {
  const sr = s.sampleRate >= 44100 ? s.sampleRate : 48000;
  const layout = s.hasAudio && s.channels === 1 ? "mono" : "stereo";
  return { sr, layout, fmt: `aresample=${sr},aformat=sample_fmts=fltp:channel_layouts=${layout}` };
};

/**
 * The sound graph of the mix. The film's sound is split: one copy goes to the
 * output through amix at unity (normalize=0) and is never processed; the other
 * only steers a gentle compressor on the TUNE, so the tune leans back when the
 * film is loud and comes forward in its pauses. `delayMs`/`padTo` place the
 * tune in the whole film; without them the graph is the moment alone.
 */
function mixGraph(s: FilmSound, gainDb: number, duckAt: number | undefined, place: { delayMs: number; padSamples: number } | null, tail: string): string {
  const { sr, layout, fmt } = soundFormat(s);
  const tune = `[1:a]volume=${gainDb.toFixed(2)}dB,${fmt}` + (place ? `,adelay=${place.delayMs}:all=1` : "");
  const mix = `amix=inputs=2:duration=first:dropout_transition=0:normalize=0${tail}`;
  if (!s.hasAudio) return `anullsrc=r=${sr}:cl=${layout},atrim=0:${s.duration.toFixed(3)}[f];${tune}[m];[f][m]${mix}[a]`;
  if (duckAt === undefined) return `[0:a:0]${fmt}[f];${tune}[m];[f][m]${mix}[a]`;
  const thr = Math.min(0.5, Math.max(0.01, duckAt)).toFixed(4);
  return (
    `[0:a:0]${fmt},asplit=2[f][k];` +
    `${tune}${place ? `,apad=whole_len=${place.padSamples}` : ""}[t];` +
    `[t][k]sidechaincompress=threshold=${thr}:${DUCK}[m];` +
    `[f][m]${mix}[a]`
  );
}

/**
 * The one ffmpeg run of the mix (pure: the arguments only). The picture is
 * stream-copied; the film's own sound is never processed, so outside the
 * window nothing but the single re-encode touches it.
 */
export function mixArgs(m: MixSpec): string[] {
  const { sr } = soundFormat(m.sound);
  const place = { delayMs: Math.max(0, Math.round(m.from * 1000)), padSamples: Math.ceil(m.sound.duration * sr) };
  return [
    "-nostdin", "-hide_banner", "-nostats", "-y", "-threads", "2",
    ...(m.input ?? []), "-i", m.film, "-i", m.tune,
    "-filter_complex", mixGraph(m.sound, m.gainDb, m.duckAt, place, ""),
    "-map", "0:v:0", "-map", "[a]",
    // 256k: at 192k the encoder's own overshoot lifted a -1.0 dBTP film to -0.2 (measured on a real master).
    "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", String(sr),
    "-map_metadata", "0", "-movflags", "+faststart",
    m.out,
  ];
}

/**
 * True peak of the moment as it would be mixed, measured in floating point
 * before any encoder sees it: the film's sound from `from` for `window`
 * seconds with the tune on top at `gainDb`. Null when it cannot be measured.
 */
export async function windowPeak(film: string, tune: string, from: number, window: number, gainDb: number, sound: FilmSound, duckAt?: number, input: readonly string[] = []): Promise<number | null> {
  const r = await run(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-nostats", "-threads", "2", "-ss", from.toFixed(3), "-t", window.toFixed(3), ...input, "-i", film, "-i", tune,
     "-filter_complex", mixGraph(sound, gainDb, duckAt, null, ",ebur128=peak=true:framelog=verbose"),
     "-map", "[a]", "-f", "null", "-"],
    5 * 60_000
  );
  return r.code === 0 ? parseLoud(r.err).tp : null;
}

export interface MixResult {
  fit: Fit;
  gainDb: number;
  /** Whole-film loudness before and after. */
  before: Loud;
  after: Loud;
  /** The tune's own loudness inside the window as mixed, LUFS. */
  tuneLufs: number;
  /** True when the first mix peaked too high and the tune was taken down and mixed again. */
  lowered: boolean;
}

export interface MixJob {
  film: string;
  out: string;
  workDir: string;
  tune: string;
  from: number;
  to: number;
  level: Level;
  /** How the film is opened (st-media.ts clipInputArgs). */
  input?: readonly string[];
  progress?: (done: number, total: number, note: string) => void;
}

/**
 * The whole job on files: fit, synthesize, room, mix, re-check. Writes
 * `out` (a NEW file; the film is only read). Errors are written for the
 * customer.
 */
export async function mixMelody(j: MixJob): Promise<MixResult> {
  const say = (n: number, note: string) => j.progress?.(n, 5, note);
  const pin = j.input ?? [];
  if (!isTune(j.tune)) throw new CustomerError("That tune is not in the catalogue.");
  say(0, "reading the film");
  const sound = await probeFilm(j.film, pin);
  if (!sound || !sound.hasVideo || !(sound.duration > 0)) throw new CustomerError("This video could not be read. Check that it still plays, then try again.");
  if (sound.duration > MAX_FILM_S) throw new CustomerError("This video is longer than 30 minutes; a melody can only be added to videos up to 30 minutes.");
  const from = Math.max(0, j.from);
  const to = Math.min(sound.duration, j.to);
  const window = to - from;
  if (!(window >= MIN_WINDOW_S)) throw new CustomerError(`The moment must be at least ${MIN_WINDOW_S} seconds long and lie inside the video.`);
  if (window > MAX_WINDOW_S) throw new CustomerError(`The moment can be at most ${MAX_WINDOW_S / 60} minutes long.`);

  const before: Loud = sound.hasAudio ? await measureLoud(j.film, undefined, undefined, pin) : { i: null, tp: null };

  say(1, "playing the tune");
  const fit = fitTune(j.tune, window);
  const dry = await renderTuneAsync(fit);
  const dryWav = `${j.workDir}/dry.wav`;
  const wetWav = `${j.workDir}/wet.wav`;
  fs.writeFileSync(dryWav, encodeWav(dry.L, dry.R));

  say(2, "adding the room");
  const wet = await roomWav(dryWav, wetWav, window);
  if (!wet || wet.i === null) throw new CustomerError("The tune could not be prepared. Nothing was changed; please try again.");

  // The tune sits a set distance under the film's own loudness; a silent film
  // (or one with no sound at all) gets it at a gentle fixed level.
  const target = before.i === null ? -22 + (LEVEL_UNDER.soft - LEVEL_UNDER[j.level]) : before.i - LEVEL_UNDER[j.level];
  let gainDb = target - wet.i;

  // Headroom, checked BEFORE anything is encoded and on the moment alone (an
  // encoder flattens whatever goes over full scale, so the finished file
  // cannot show it): the mix may not push this moment's peaks past -1 dBTP,
  // nor — where the film is already at its ceiling here, as a mastered film
  // is — more than a hair past where the film already was. Two things keep it
  // there: the tune leans back while the film is loud (mixGraph), and if the
  // measured peak is still over, the tune comes down until it is not.
  const winBefore: Loud = sound.hasAudio ? await measureLoud(j.film, from, to, pin) : { i: null, tp: null };
  const ceiling = Math.max(-1, (winBefore.tp ?? -120) + 0.2);
  const duckAt = sound.hasAudio ? 10 ** (((before.i ?? -16) - DUCK_UNDER_DB) / 20) : undefined;
  const asked = gainDb;
  let lowered = false;
  for (let tries = 0; ; tries++) {
    const tp = sound.hasAudio ? await windowPeak(j.film, wetWav, from, window, gainDb, sound, duckAt, pin) : (wet.tp ?? -120) + gainDb;
    if (tp === null || tp <= ceiling + 0.05) break;
    if (tries >= 8 || asked - gainDb >= 12) {
      throw new CustomerError(
        "Your video's sound is already as loud as it can go at this moment, so there is no room to lay a melody under it without distortion. Choose a quieter moment, or lower the video's sound first."
      );
    }
    // A measured step, not a worst case: the further over, the bigger the step.
    gainDb -= Math.min(4, Math.max(1.5, (tp - ceiling) * 5));
    lowered = true;
  }

  say(3, "mixing");
  const r = await run("ffmpeg", mixArgs({ film: j.film, tune: wetWav, out: j.out, from, gainDb, sound, duckAt, input: pin }), 20 * 60_000);
  if (r.code !== 0 || !fs.existsSync(j.out) || fs.statSync(j.out).size < 1000) {
    console.error(`[melody] mix failed: ${r.err.slice(-400)}`);
    try { fs.rmSync(j.out, { force: true }); } catch { /* nothing to remove */ }
    throw new CustomerError("The mix did not finish. Your original video is untouched; please try again.");
  }

  say(4, "checking the loudness");
  const after = await measureLoud(j.out);
  const made = await probeFilm(j.out);
  if (!made || Math.abs(made.duration - sound.duration) > 1.5) {
    try { fs.rmSync(j.out, { force: true }); } catch { /* nothing to remove */ }
    throw new CustomerError("The new video did not come out the right length, so it was discarded. Your original is untouched; please try again.");
  }
  say(5, "done");
  return { fit, gainDb: Math.round(gainDb * 10) / 10, before, after, tuneLufs: Math.round((wet.i + gainDb) * 10) / 10, lowered };
}
