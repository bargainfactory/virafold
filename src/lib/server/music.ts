import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Score engine: public-domain and original cues composed as MIDI (flute
 * melody, string pad, harp arpeggios), rendered once through FluidSynth into
 * a cue library, then assembled into a per-film score that follows the
 * narration's moods — tension under the storm, a lullaby under the lamp
 * moment. Everything here is best-effort: any missing tool or failure returns
 * null and the film renders exactly as before, without music.
 *
 * Licensing: melodies marked "after ..." are adaptations of public-domain
 * compositions (Brahms d. 1897, Grieg d. 1907, Crimond 1872, Simple Gifts
 * 1848, Pachelbel d. 1706); the rest are original. All recordings are
 * rendered in-house, so no third-party recording rights are involved.
 */

// --- Tiny MIDI writer (format 1) ---

type NoteEv = [start: number, dur: number, pitch: number, vel?: number];
interface CueTrack {
  prog: number; // GM program
  ch: number;
  notes: NoteEv[];
}
interface Cue {
  bpm: number;
  tracks: CueTrack[];
}

const TPB = 480; // ticks per beat

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}

function midiBytes(cue: Cue): Buffer {
  const chunks: Buffer[] = [];
  const header = Buffer.alloc(14);
  header.write("MThd");
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);
  header.writeUInt16BE(cue.tracks.length + 1, 10);
  header.writeUInt16BE(TPB, 12);
  chunks.push(header);

  const track = (events: number[][]) => {
    // events: [absTick, ...bytes] — sort, convert to deltas, wrap in MTrk.
    events.sort((a, b) => a[0] - b[0]);
    const body: number[] = [];
    let t = 0;
    for (const e of events) {
      body.push(...vlq(e[0] - t), ...e.slice(1));
      t = e[0];
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    const buf = Buffer.alloc(8 + body.length);
    buf.write("MTrk");
    buf.writeUInt32BE(body.length, 4);
    Buffer.from(body).copy(buf, 8);
    return buf;
  };

  // Tempo track.
  const uspq = Math.round(60_000_000 / cue.bpm);
  chunks.push(track([[0, 0xff, 0x51, 0x03, (uspq >> 16) & 0xff, (uspq >> 8) & 0xff, uspq & 0xff]]));

  for (const tr of cue.tracks) {
    const evs: number[][] = [[0, 0xc0 | tr.ch, tr.prog]];
    for (const [start, dur, pitch, vel = 70] of tr.notes) {
      evs.push([Math.round(start * TPB), 0x90 | tr.ch, pitch, vel]);
      evs.push([Math.round((start + dur) * TPB), 0x80 | tr.ch, pitch, 64]);
    }
    chunks.push(track(evs));
  }
  return Buffer.concat(chunks);
}

// --- Note helpers ---

const P: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** "C4" → 60; "Bb3" → 58; "F#4" → 66. */
function n(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  return 12 * (Number(m[3]) + 1) + P[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}

/** Sustained triad pad: one chord per entry [startBeat, durBeats, rootName, minor?]. */
function pad(chords: [number, number, string, boolean?][], vel = 46): NoteEv[] {
  const out: NoteEv[] = [];
  for (const [s, d, root, minor] of chords) {
    const r = n(root);
    out.push([s, d, r - 12, vel], [s, d, r, vel], [s, d, r + (minor ? 3 : 4), vel], [s, d, r + 7, vel]);
  }
  return out;
}

/** Harp arpeggio eighths over a chord window. */
function arp(chords: [number, number, string, boolean?][], vel = 52): NoteEv[] {
  const out: NoteEv[] = [];
  for (const [s, d, root, minor] of chords) {
    const r = n(root);
    const tones = [r, r + (minor ? 3 : 4), r + 7, r + 12];
    for (let b = 0; b + 0.5 <= d; b += 0.5) {
      out.push([s + b, 0.5, tones[Math.round(b * 2) % 4], vel]);
    }
  }
  return out;
}

function mel(seq: [number, number, string][], vel = 76): NoteEv[] {
  return seq.map(([s, d, name]) => [s, d, n(name), vel]);
}

// GM programs: 73 flute, 48 string ensemble, 46 harp, 42 cello,
// 47 timpani, 115 woodblock.
const FLUTE = 73, STRINGS = 48, HARP = 46, CELLO = 42, TIMPANI = 47, WOODBLOCK = 115;

// --- The cue library ---

const CUES: Record<string, Cue> = {
  // Evening lamp — after Brahms' Lullaby (3/4). The series' goodnight.
  theme: {
    bpm: 76,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 1, "E4"], [1, 1, "E4"], [2, 4, "G4"],
          [6, 1, "E4"], [7, 1, "E4"], [8, 4, "G4"],
          [12, 1, "E4"], [13, 1, "G4"], [14, 2, "C5"], [16, 2, "B4"], [18, 3, "A4"],
          [21, 1, "A4"], [22, 2, "G4"],
          [24, 1, "D4"], [25, 1, "E4"], [26, 2, "F4"], [28, 1, "D4"],
          [29, 1, "D4"], [30, 1, "E4"], [31, 3, "F4"],
          [34, 1, "F4"], [35, 1, "D4"], [36, 3, "G4"],
          [39, 1, "E4"], [40, 2, "D4"], [42, 6, "C4"],
        ]),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([
          [0, 6, "C3"], [6, 6, "C3"], [12, 3, "C3"], [15, 3, "G3"], [18, 3, "F3"], [21, 3, "G3"],
          [24, 6, "G3"], [30, 4, "F3"], [34, 2, "D3", true], [36, 3, "G3"], [39, 3, "G3"], [42, 6, "C3"],
        ]),
      },
      {
        prog: HARP, ch: 2,
        notes: arp([[0, 6, "C4"], [6, 6, "C4"], [24, 6, "G3"], [42, 6, "C4"]]),
      },
    ],
  },

  // Dawn — after Grieg's "Morning Mood" (6/8 feel).
  morning: {
    bpm: 72,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 0.5, "G4"], [0.5, 0.5, "E4"], [1, 0.5, "D4"], [1.5, 0.5, "C4"], [2, 0.5, "D4"], [2.5, 0.5, "E4"],
          [3, 0.5, "G4"], [3.5, 0.5, "E4"], [4, 0.5, "D4"], [4.5, 0.5, "C4"], [5, 0.5, "D4"], [5.5, 0.5, "E4"],
          [6, 0.5, "G4"], [6.5, 0.5, "E4"], [7, 0.5, "G4"], [7.5, 0.5, "A4"], [8, 0.5, "E4"], [8.5, 0.5, "A4"],
          [9, 0.5, "G4"], [9.5, 0.5, "E4"], [10, 0.5, "D4"], [10.5, 0.5, "C4"], [11, 0.5, "D4"], [11.5, 0.5, "E4"],
          [12, 0.5, "G5"], [12.5, 0.5, "E5"], [13, 0.5, "D5"], [13.5, 0.5, "C5"], [14, 0.5, "D5"], [14.5, 0.5, "E5"],
          [15, 0.5, "G5"], [15.5, 0.5, "E5"], [16, 0.5, "G5"], [16.5, 0.5, "A5"], [17, 0.5, "E5"], [17.5, 0.5, "A5"],
          [18, 0.5, "G5"], [18.5, 0.5, "E5"], [19, 0.5, "D5"], [19.5, 0.5, "C5"], [20, 0.5, "D5"], [20.5, 0.5, "E5"],
          [21, 3, "C5"],
        ]),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([[0, 6, "C3"], [6, 3, "F3"], [9, 3, "C3"], [12, 6, "C3"], [18, 3, "F3"], [21, 3, "C3"]], 40),
      },
    ],
  },

  // Psalm — after the Crimond tune (Psalm 23), 3/4.
  shepherd: {
    bpm: 66,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 1, "G4"], [1, 1, "C5"], [2, 1, "B4"], [3, 1, "C5"], [4, 1, "E5"], [5, 2, "D5"],
          [7, 1, "E5"], [8, 1, "D5"], [9, 1, "C5"], [10, 1, "A4"], [11, 2, "G4"],
          [13, 1, "G4"], [14, 1, "C5"], [15, 1, "D5"], [16, 1, "E5"], [17, 1, "G5"], [18, 2, "E5"],
          [20, 1, "D5"], [21, 1, "C5"], [22, 1, "D5"], [23, 1, "B4"], [24, 3, "C5"],
        ]),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([
          [0, 4, "C3"], [4, 3, "G3"], [7, 3, "A3", true], [10, 3, "F3"],
          [13, 4, "C3"], [17, 3, "C3"], [20, 2, "F3"], [22, 2, "G3"], [24, 3, "C3"],
        ]),
      },
      { prog: HARP, ch: 2, notes: arp([[0, 4, "C4"], [13, 4, "C4"], [24, 3, "C4"]]) },
    ],
  },

  // Celebration — after "Simple Gifts" (1848), 2/4.
  joy: {
    bpm: 104,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 0.5, "G4"], [0.5, 0.5, "G4"], [1, 0.5, "C5"], [1.5, 0.5, "C5"], [2, 0.5, "D5"], [2.5, 0.5, "E5"],
          [3, 0.5, "C5"], [3.5, 0.5, "E5"], [4, 1, "D5"], [5, 0.5, "D5"], [5.5, 0.5, "E5"],
          [6, 0.5, "F5"], [6.5, 0.5, "E5"], [7, 0.5, "D5"], [7.5, 0.5, "C5"], [8, 1, "D5"],
          [9, 0.5, "C5"], [9.5, 0.5, "C5"], [10, 0.5, "G4"], [10.5, 0.5, "A4"], [11, 0.5, "C5"], [11.5, 0.5, "C5"],
          [12, 0.5, "B4"], [12.5, 0.5, "A4"], [13, 0.5, "G4"], [13.5, 0.5, "A4"], [14, 2, "C5"],
        ]),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([[0, 2, "C3"], [2, 2, "C3"], [4, 2, "G3"], [6, 2, "F3"], [8, 2, "G3"], [10, 2, "C3"], [12, 2, "G3"], [14, 2, "C3"]], 44),
      },
      { prog: HARP, ch: 2, notes: arp([[0, 2, "C4"], [4, 2, "G3"], [8, 2, "G3"], [12, 2, "G3"], [14, 2, "C4"]], 48) },
    ],
  },

  // Night watch — original, A minor, sparse.
  night: {
    bpm: 60,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [2, 3, "E5"], [6, 2, "C5"], [8, 2, "B4"], [10, 4, "A4"],
          [16, 3, "C5"], [20, 2, "B4"], [22, 2, "G4"], [24, 4, "A4"],
        ], 58),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([[0, 8, "A2", true], [8, 6, "F2"], [14, 8, "A2", true], [22, 6, "E3", true]], 36),
      },
      { prog: HARP, ch: 2, notes: arp([[0, 4, "A3", true], [14, 4, "A3", true]], 40) },
    ],
  },

  // Trouble — original, D minor ostinato with a worried flute sigh. Pitched
  // in the tenor register (cello D4/Bb3/A3, pad on D3) so it still reads on a
  // phone or TV speaker under the narrator: an octave lower, at velocities
  // 50-62 over a D2 pad, it measured -36.5 LUFS above 250 Hz and vanished.
  tension: {
    bpm: 92,
    tracks: [
      {
        prog: CELLO, ch: 1,
        notes: ([] as NoteEv[]).concat(
          ...Array.from({ length: 8 }, (_, bar) => {
            const s = bar * 4;
            const step = bar % 2 === 0 ? "D4" : bar % 4 === 1 ? "Bb3" : "A3";
            return [
              [s, 1, n(step), 84], [s + 1, 1, n(step), 66], [s + 2, 1, n(step), 76], [s + 3, 1, n(step), 66],
            ] as NoteEv[];
          })
        ),
      },
      { prog: FLUTE, ch: 0, notes: mel([[4, 3, "A4"], [7, 1, "Bb4"], [8, 4, "A4"], [20, 3, "F4"], [23, 1, "E4"], [24, 6, "D4"]], 60) },
      { prog: STRINGS, ch: 2, notes: pad([[0, 16, "D3", true], [16, 16, "D3", true]], 42) },
    ],
  },

  // Lament — original, D minor, a slow falling flute line over low strings.
  sorrow: {
    bpm: 54,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [2, 3, "D5"], [5, 2, "C5"], [7, 2, "A4"], [9, 4, "F4"],
          [14, 3, "G4"], [17, 2, "A4"], [19, 5, "D4"],
        ], 56),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([[0, 8, "D3", true], [8, 6, "Bb2"], [14, 6, "G2", true], [20, 6, "D3", true]], 34),
      },
      { prog: CELLO, ch: 2, notes: mel([[0, 8, "D2"], [8, 6, "Bb1"], [14, 6, "G1"], [20, 6, "D2"]], 30) },
    ],
  },

  // Majesty — original processional: stately block chords, a fanfare-like
  // flute on long tones, for glory, praise and decree moments.
  majesty: {
    bpm: 84,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 2, "C5"], [2, 2, "G5"], [4, 3, "E5"], [7, 1, "F5"], [8, 4, "G5"],
          [12, 2, "A5"], [14, 2, "G5"], [16, 2, "E5"], [18, 2, "D5"], [20, 4, "C5"],
        ], 70),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([
          [0, 4, "C3"], [4, 4, "F3"], [8, 4, "C3"], [12, 4, "F3"], [16, 2, "G3"], [18, 2, "G3"], [20, 4, "C3"],
        ], 52),
      },
      { prog: CELLO, ch: 2, notes: mel([[0, 4, "C2"], [4, 4, "F2"], [8, 4, "C2"], [12, 4, "F2"], [16, 4, "G2"], [20, 4, "C2"]], 46) },
    ],
  },

  // On the road — original walking figure: light harp pulse and a simple
  // stepping flute motif for journeys and crossings.
  travel: {
    bpm: 100,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 1, "G4"], [1, 1, "A4"], [2, 1, "B4"], [3, 1, "G4"],
          [4, 1, "C5"], [5, 1, "B4"], [6, 2, "A4"],
          [8, 1, "G4"], [9, 1, "A4"], [10, 1, "B4"], [11, 1, "D5"], [12, 2, "C5"], [14, 2, "G4"],
        ], 62),
      },
      { prog: HARP, ch: 2, notes: arp([[0, 4, "C4"], [4, 4, "G3"], [8, 4, "A3", true], [12, 4, "C4"]], 54) },
      { prog: STRINGS, ch: 1, notes: pad([[0, 8, "C3"], [8, 4, "A2", true], [12, 4, "C3"]], 32) },
    ],
  },

  // Wonder — strings and harp over the Pachelbel progression.
  wonder: {
    bpm: 68,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 2, "E5"], [2, 2, "D5"], [4, 2, "C5"], [6, 2, "B4"],
          [8, 2, "A4"], [10, 2, "G4"], [12, 2, "A4"], [14, 2, "B4"],
          [16, 2, "C5"], [18, 2, "G4"], [20, 2, "A4"], [22, 2, "E4"],
          [24, 2, "F4"], [26, 2, "E4"], [28, 2, "F4"], [30, 2, "G4"],
        ], 68),
      },
      {
        prog: STRINGS, ch: 1,
        notes: pad([
          [0, 2, "C3"], [2, 2, "G3"], [4, 2, "A3", true], [6, 2, "E3", true],
          [8, 2, "F3"], [10, 2, "C3"], [12, 2, "F3"], [14, 2, "G3"],
          [16, 2, "C3"], [18, 2, "G3"], [20, 2, "A3", true], [22, 2, "E3", true],
          [24, 2, "F3"], [26, 2, "C3"], [28, 2, "F3"], [30, 2, "G3"],
        ], 42),
      },
      {
        prog: HARP, ch: 2,
        notes: arp([
          [0, 2, "C4"], [2, 2, "G3"], [4, 2, "A3", true], [6, 2, "E3", true],
          [8, 2, "F3"], [10, 2, "C4"], [12, 2, "F3"], [14, 2, "G3"],
        ], 50),
      },
    ],
  },
  // Storm — timpani heartbeat under trembling low strings; swells with the
  // thunder one-shots instead of borrowing the generic tension cue.
  storm: {
    bpm: 92,
    tracks: [
      {
        prog: TIMPANI, ch: 0,
        notes: Array.from({ length: 16 }, (_, b) => [b, 0.6, n("D2"), b % 4 === 0 ? 92 : 68] as NoteEv),
      },
      {
        prog: CELLO, ch: 1,
        notes: Array.from({ length: 64 }, (_, i) => [i * 0.25, 0.25, n(i % 8 < 4 ? "D3" : "C3"), 52] as NoteEv),
      },
      {
        prog: STRINGS, ch: 2,
        notes: pad([[0, 4, "D3", true], [4, 4, "Bb2"], [8, 4, "G2", true], [12, 4, "A2"]], 56),
      },
    ],
  },
  // Sing-along pulse — a clap-friendly woodblock tick with a light harp vamp;
  // the orchestra steps back so the chant leads and kids have a beat to clap.
  song: {
    bpm: 104,
    tracks: [
      {
        prog: WOODBLOCK, ch: 0,
        notes: ([0, 4, 8, 12] as number[]).flatMap((bar) => [
          [bar, 0.3, n("C5"), 88], [bar + 1, 0.3, n("C5"), 58], [bar + 1.75, 0.2, n("G4"), 48],
          [bar + 2, 0.3, n("C5"), 82], [bar + 3, 0.3, n("C5"), 58],
        ] as NoteEv[]),
      },
      {
        prog: HARP, ch: 1,
        notes: arp([[0, 4, "F3"], [4, 4, "C3"], [8, 4, "Bb3"], [12, 4, "C3"]], 48),
      },
    ],
  },
  // Miracle stinger (one-shot ~3.5s): harp rush up into a string-and-flute
  // bloom — overlaid exactly where light breaks and wonders happen.
  stinger: {
    bpm: 100,
    tracks: [
      {
        prog: HARP, ch: 0,
        notes: ["C4", "E4", "G4", "C5", "E5", "G5", "C6", "E6"].map(
          (p, i) => [i * 0.25, 0.3, n(p), 72] as NoteEv
        ),
      },
      { prog: STRINGS, ch: 1, notes: pad([[1, 4.5, "C4"]], 58) },
      { prog: FLUTE, ch: 2, notes: mel([[2, 1, "G5"], [3, 2.5, "C6"]], 66) },
    ],
  },
  // Character entrance motifs (one-shots): Pip's two-note flute hop, Eli's
  // gentle string dyad, Naomi's harp strum — played at each one's first line.
  motif_pip: {
    bpm: 120,
    tracks: [{ prog: FLUTE, ch: 0, notes: mel([[0, 0.4, "G5"], [0.5, 1.2, "C6"]], 84) }],
  },
  motif_eli: {
    bpm: 100,
    tracks: [{ prog: STRINGS, ch: 0, notes: [[0, 2, n("E4"), 54], [0, 2, n("G4"), 54]] as NoteEv[] }],
  },
  motif_naomi: {
    bpm: 110,
    tracks: [
      {
        prog: HARP, ch: 0,
        notes: [[0, 0.2, n("C4"), 70], [0.2, 0.2, n("E4"), 70], [0.4, 0.2, n("G4"), 70], [0.6, 1.4, n("C5"), 74]] as NoteEv[],
      },
    ],
  },
  // The lamp-lighting jingle — the series' signature tune. The SAME bouncy
  // melody opens every episode under the chanted jingle, so kids learn it by
  // heart: a bright sol-mi nursery hook with the clap-pulse underneath.
  jingle: {
    bpm: 108,
    tracks: [
      {
        prog: FLUTE, ch: 0,
        notes: mel([
          [0, 0.5, "G4"], [0.5, 0.5, "E4"], [1, 0.5, "G4"], [1.5, 0.5, "E4"],
          [2, 0.5, "A4"], [2.5, 0.5, "G4"], [3, 1, "E4"],
          [4, 0.5, "C5"], [4.5, 0.5, "B4"], [5, 0.5, "A4"], [5.5, 0.5, "G4"], [6, 2, "G4"],
          [8, 0.5, "E4"], [8.5, 0.5, "G4"], [9, 0.5, "A4"], [9.5, 0.5, "C5"],
          [10, 0.5, "B4"], [10.5, 0.5, "A4"], [11, 1, "G4"],
          [12, 0.5, "A4"], [12.5, 0.5, "G4"], [13, 0.5, "E4"], [13.5, 0.5, "D4"], [14, 2, "C4"],
        ], 82),
      },
      {
        prog: WOODBLOCK, ch: 1,
        notes: ([0, 4, 8, 12] as number[]).flatMap((bar) => [
          [bar, 0.3, n("C5"), 80], [bar + 1, 0.3, n("C5"), 54], [bar + 1.75, 0.2, n("G4"), 44],
          [bar + 2, 0.3, n("C5"), 76], [bar + 3, 0.3, n("C5"), 54],
        ] as NoteEv[]),
      },
      {
        prog: HARP, ch: 2,
        notes: arp([[0, 4, "C3"], [4, 4, "F3"], [8, 4, "C3"], [12, 4, "G3"]], 46),
      },
    ],
  },
};

// --- Rendering & assembly ---

const MUSIC_DIR = path.join(process.cwd(), "data", "music");
const SOUNDFONTS = [
  "/usr/share/sounds/sf2/FluidR3_GM.sf2",
  "/usr/share/sounds/sf2/default-GM.sf2",
  "/usr/share/soundfonts/default.sf2",
];

function sh(cmd: string, args: string[], cwd?: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, stdio: "ignore" });
    // Hard timeout: a hung child here once burned 5.5 CPU-hours (a fluidsynth
    // that never reached end-of-input) AND wedged the awaiting render, since
    // this promise only settled on 'close'. No cue or synth pass has any
    // business running two minutes.
    const killer = setTimeout(() => {
      try { p.kill("SIGKILL"); } catch { /* already gone */ }
    }, 120_000);
    p.on("error", () => { clearTimeout(killer); resolve(-1); });
    p.on("close", (code) => { clearTimeout(killer); resolve(code ?? -1); });
  });
}

// --- Composed cue library (ElevenLabs Music) ---
//
// The synthesized cues are General-MIDI flute/strings/harp. The composed
// library gives the same moods real period colour — lyre, wooden flute, oud,
// frame drum — plus three cues the synth set never had: a lamp-room lullaby,
// a wordless choir for heaven, and the golden-thread motif. Each is composed
// ONCE (composeElCues), cached as cue_el_<name>.wav beside the synth cues and
// preferred from then on; a missing file simply means the synth cue plays.
// Dropping an empty file named cue_el_off into the music dir switches the
// whole library off.
const EL_STYLE =
  " Ancient Near East folk instruments only: lyre, small harp, wooden flute, oud, frame drum, soft hand percussion. " +
  "Gentle underscore that sits quietly beneath a storyteller's voice, for children aged 3 to 7. " +
  "INSTRUMENTAL ONLY, no vocals, no singing, no modern drums, no synthesizers. " +
  "Even energy from start to finish with no big ending, so it loops cleanly.";
export const EL_CUE_PROMPTS: Record<string, { ms: number; prompt: string }> = {
  theme: { ms: 60_000, prompt: "A warm, hopeful opening theme for a bedtime Bible story series: a simple singable melody on wooden flute over rolling lyre arpeggios, soft frame drum heartbeat, major key, lamplight and starlight." + EL_STYLE },
  shepherd: { ms: 60_000, prompt: "A calm pastoral storytelling bed: a slow lyre pattern with a few long wooden-flute notes, open hillside at dusk, unhurried, major key, very sparse." + EL_STYLE },
  joy: { ms: 60_000, prompt: "A bright dancing celebration: quick plucked oud and lyre, a skipping wooden flute tune, light frame drum and hand claps, village feast, major key, moderate tempo." + EL_STYLE },
  night: { ms: 60_000, prompt: "A hushed night-time bed: very slow single harp notes with long silences between them and one soft low flute, still and safe, starlit, almost a lullaby." + EL_STYLE },
  // Mid-range on purpose: the first tension cue (a "low sustained drone") came
  // back 95% below 150 Hz and could not be heard on a phone under the narrator.
  tension: { ms: 60_000, prompt: "Tiptoeing suspense for a children's story: a muted plucked oud and a small harp trade a slow, hesitant four-note figure in the middle register, each phrase ending on a worried half-step sigh; a soft frame drum heartbeat, a light finger tap on the skin, two beats then a pause; now and then a breathy wooden flute plays one long questioning note. Clear and light, mid-range, almost no sub-bass, no drone. Worried, never frightening, no loud hits." + EL_STYLE },
  wonder: { ms: 60_000, prompt: "Awe and wonder: shimmering harp glissandi and high lyre harmonics, a slow rising wooden-flute phrase, wide open and luminous, major key." + EL_STYLE },
  sorrow: { ms: 60_000, prompt: "Tender sadness: a slow solo wooden flute lament over two soft lyre chords, minor key, lots of space, comforting rather than bleak." + EL_STYLE },
  majesty: { ms: 60_000, prompt: "Quiet majesty: stately slow lyre chords, a noble flute melody, deep frame drum on every fourth beat, reverent, a king's hall at night, major key." + EL_STYLE },
  travel: { ms: 60_000, prompt: "A walking-pace journey tune: steady plucked oud in an easy two-step rhythm like footsteps on a road, light hand percussion, a wandering flute line, onward and hopeful." + EL_STYLE },
  storm: { ms: 60_000, prompt: "A storm at sea told for children: rolling low frame drums like waves, urgent plucked oud tremolo, a swirling flute, minor key, exciting but not scary, no thunder sound effects." + EL_STYLE },
  lullaby: { ms: 60_000, prompt: "A cozy fireside lullaby for the storyteller's lamp room: one small harp playing a slow rocking pattern with a few soft high bell-like notes, extremely quiet and warm, major key, a grandmother humming distance away." + EL_STYLE },
  heaven: { ms: 60_000, prompt: "Heaven opening: a soft wordless choir of women and children singing long open 'ah' vowels in slow glowing major chords, with distant harp shimmer. Serene and radiant, no lyrics, no words, no drums. Even energy with no big ending, so it loops cleanly." },
  thread: { ms: 10_000, prompt: "A ten-second musical signature: one clear five-note rising melody on lyre, answered once by a wooden flute, then a soft harp shimmer that rings out to silence. Tender and luminous, like a golden thread of light. Instrumental only, no vocals." },
};

const elCuePath = (name: string) => path.join(MUSIC_DIR, `cue_el_${name}.wav`);

/** The composed cue for this name, if the library holds one and is switched on. */
function elCue(name: string): string | null {
  try {
    if (fs.existsSync(path.join(MUSIC_DIR, "cue_el_off"))) return null;
    const p = elCuePath(name);
    return fs.existsSync(p) && fs.statSync(p).size > 100_000 ? p : null;
  } catch {
    return null;
  }
}

/**
 * Compose every missing library cue (one-off; a few minutes and a few music
 * credits). Levelled to sit where the synthesized cues sit (about -27 LUFS)
 * with soft edges so the loop point never clicks. Returns the names written.
 */
export async function composeElCues(key: string, only?: string[], log: (s: string) => void = () => {}): Promise<string[]> {
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  const done: string[] = [];
  for (const [name, def] of Object.entries(EL_CUE_PROMPTS)) {
    if (only && !only.includes(name)) continue;
    const out = elCuePath(name);
    if (fs.existsSync(out) && fs.statSync(out).size > 100_000) { log(`${name}: already composed`); continue; }
    const buf = await elCompose(key, def.prompt, def.ms);
    if (!buf) { log(`${name}: composition failed`); continue; }
    const raw = path.join(MUSIC_DIR, `cue_el_${name}.src.mp3`);
    fs.writeFileSync(raw, buf);
    const secs = def.ms / 1000;
    const tmp = path.join(MUSIC_DIR, `cue_el_${name}.tmp.wav`);
    const code = await sh("ffmpeg", ["-y", "-i", raw, "-t", secs.toFixed(2),
      "-af", `loudnorm=I=-27:TP=-6:LRA=9,afade=t=in:d=0.4,afade=t=out:st=${(secs - 1).toFixed(2)}:d=1,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo`,
      tmp]);
    if (code !== 0 || !fs.existsSync(tmp) || fs.statSync(tmp).size < 100_000) { log(`${name}: convert failed`); fs.rmSync(tmp, { force: true }); continue; }
    fs.renameSync(tmp, out);
    done.push(name);
    log(`${name}: composed`);
  }
  return done;
}

/** Render (and cache) one cue to a wav; null when FluidSynth is unavailable. */
async function ensureCue(name: string): Promise<string | null> {
  const composed = elCue(name);
  if (composed) return composed;
  const cue = CUES[name];
  if (!cue) return null;
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  const wav = path.join(MUSIC_DIR, `${name}.wav`);
  if (fs.existsSync(wav) && fs.statSync(wav).size > 100_000) return wav;
  const sf = SOUNDFONTS.find((f) => fs.existsSync(f));
  if (!sf) return null;
  const mid = path.join(MUSIC_DIR, `${name}.mid`);
  fs.writeFileSync(mid, midiBytes(cue));
  const code = await sh("fluidsynth", ["-ni", "-g", "0.6", sf, mid, "-F", wav, "-r", "44100"]);
  if (code !== 0 || !fs.existsSync(wav) || fs.statSync(wav).size < 100_000) return null;
  return wav;
}

type Mood =
  | "theme" | "morning" | "shepherd" | "joy" | "night" | "tension" | "wonder"
  | "sorrow" | "majesty" | "travel" | "storm";

const TENSION_RE =
  /\b(storm|wind|waves?|thunder|afraid|fear|lions?|giant|robbers?|danger|pit|prison|flood|trouble|enem|sink|dark)\b/i;
const SORROW_RE =
  /\b(wept|weeping|cried|tears|sad(ness)?|sorrow|alone|lonely|missed|mourn|grie(f|ved)|heart (sank|broke)|half alive)\b/i;
const JOY_RE =
  /\b(rejoice|celebrat|party|laugh|found|healed|home|rainbow|feast|joy|glad|danced|sang|sing|thank|hooray|welcome)\b/i;
const MAJESTY_RE =
  /\b(glory|praise|holy|worship|altar|decree|throne|king of|heavens? declare|salvation belongs)\b/i;
const WONDER_RE =
  /\b(let there be|creat|heavens?|miracle|spoke|light broke|amazed|wonder|obey|stars? (came|declare)|very good)\b/i;
const NIGHT_RE = /\b(night|sleep|asleep|lamp down|bed(time)?|quiet|still|hush|moonlit|evening)\b/i;
const TRAVEL_RE =
  /\b(road|journey|set out|sailed|traveled|walked (all|for|down)|miles|path wound|caravan|marched)\b/i;

/** Shared scene-mood read — the score and the camera breathe together. */
export function sceneMood(text: string): Mood {
  return moodFor(text);
}

const STORM_MOOD_RE = /\b(storm|thunder|tempest|gale|howl(ing|ed)?|waves? (rose|broke|towered)|wall of (black )?water|sky collapsed)\b/i;

function moodFor(text: string): Mood {
  if (STORM_MOOD_RE.test(text)) return "storm";
  if (TENSION_RE.test(text)) return "tension";
  if (SORROW_RE.test(text)) return "sorrow";
  if (JOY_RE.test(text)) return "joy";
  if (MAJESTY_RE.test(text)) return "majesty";
  if (WONDER_RE.test(text)) return "wonder";
  if (NIGHT_RE.test(text)) return "night";
  if (TRAVEL_RE.test(text)) return "travel";
  return "shepherd";
}

// --- Ambience / foley layer ---
//
// Synthesized soundscapes (fully owned, no asset licensing): fireside crackle
// with night crickets under the storytelling frame, wind and low thunder under
// storms, waves for the sea, light wind for journeys. Rendered once to cached
// 30s loops, then windowed over the film exactly like the score.

type Amb = "fireside" | "storm" | "waves" | "wind" | "crickets" | "rain";

// Noise-colour beds read as HISS under close dialogue (heard as "white noise
// when Naomi talks"), so the fireside and crickets beds are built from sparse
// velvet-noise pops and tonal chirps instead — crackle and crickets, not static.
const AMB_GRAPHS: Record<Amb, { inputs: string[]; fc: string }> = {
  fireside: {
    inputs: ["anoisesrc=colour=brown:r=44100:d=30", "anoisesrc=colour=velvet:r=44100:seed=7:density=0.0005:d=30"],
    fc: "[0:a]lowpass=f=380,tremolo=f=0.4:d=0.5,volume=0.45[f];[1:a]bandpass=f=1700:width_type=q:w=4,aecho=0.6:0.4:35|90:0.35|0.18,volume=7[p];[f][p]amix=inputs=2:normalize=0[a]",
  },
  storm: {
    inputs: ["anoisesrc=colour=brown:r=44100:d=30", "anoisesrc=colour=pink:r=44100:d=30"],
    fc: "[0:a]lowpass=f=150,tremolo=f=0.13:d=0.95,volume=0.9[r];[1:a]lowpass=f=1000,tremolo=f=0.3:d=0.7,volume=0.7[w];[r][w]amix=inputs=2:normalize=0[a]",
  },
  waves: {
    inputs: ["anoisesrc=colour=pink:r=44100:d=30"],
    fc: "[0:a]lowpass=f=500,tremolo=f=0.12:d=0.85,volume=0.8[a]",
  },
  wind: {
    inputs: ["anoisesrc=colour=pink:r=44100:d=30"],
    fc: "[0:a]lowpass=f=800,tremolo=f=0.22:d=0.6,volume=0.55[a]",
  },
  crickets: {
    inputs: ["sine=frequency=4150:r=44100:d=30", "sine=frequency=3650:r=44100:d=30"],
    fc: "[0:a]tremolo=f=27:d=0.97,tremolo=f=1.3:d=0.94,volume=0.14[c0];[1:a]tremolo=f=22:d=0.97,tremolo=f=0.8:d=0.94,adelay=400:all=1,volume=0.1[c1];[c0][c1]amix=inputs=2:normalize=0[a]",
  },
  // Gentle rain (vs. the storm bed's heavy rumble). v2: crisp, realistic —
  // a quiet wash under tick-sharp high droplets (barely filtered, so the
  // transients stay crisp) and sparse lower "plips" with one short bounce.
  rain: {
    inputs: [
      "anoisesrc=colour=pink:r=44100:d=30",
      "anoisesrc=colour=velvet:r=44100:seed=23:density=0.0007:d=30",
      "anoisesrc=colour=velvet:r=44100:seed=47:density=0.00016:d=30",
    ],
    fc: "[0:a]highpass=f=400,lowpass=f=5500,volume=0.13[w];[1:a]highpass=f=2800,lowpass=f=9500,volume=4.2[t];[2:a]bandpass=f=1300:width_type=q:w=2.2,aecho=0.5:0.25:22:0.22,volume=5.5[p];[w][t][p]amix=inputs=3:normalize=0[a]",
  },
};

async function ensureAmb(kind: Amb): Promise<string | null> {
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  // Recorded-quality override: a generated/curated loop dropped into the
  // music cache (e.g. ElevenLabs SFX) beats the synthesized bed.
  const override = path.join(MUSIC_DIR, `el_${kind}.wav`);
  if (fs.existsSync(override) && fs.statSync(override).size > 100_000) return override;
  // amb2_: the v1 noise-bed cache must not serve the reworked graphs.
  const wav = path.join(MUSIC_DIR, `amb2_${kind}.wav`);
  if (fs.existsSync(wav) && fs.statSync(wav).size > 100_000) return wav;
  const g = AMB_GRAPHS[kind];
  const args = ["-y", ...g.inputs.flatMap((i) => ["-f", "lavfi", "-i", i]), "-filter_complex",
    `${g.fc.slice(0, -3)},aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo[a]`,
    "-map", "[a]", wav];
  const code = await sh("ffmpeg", args);
  return code === 0 && fs.existsSync(wav) ? wav : null;
}

// --- One-shot foley ---
//
// Discrete, slightly exaggerated cartoon SFX fired by story keywords at the
// beat where they happen — the clink when the Samaritan pays, the crack of
// thunder, the splash when Jonah goes in. Synthesized (no licensing), cached
// like the beds, overlaid onto the ambience track so one mix carries both.

type Sfx = "thunder" | "splash" | "coins" | "knock" | "whoosh" | "sparkle";

const SFX_GRAPHS: Record<Sfx, { inputs: string[]; fc: string }> = {
  thunder: {
    inputs: ["anoisesrc=colour=brown:r=44100:d=2.6"],
    fc: "[0:a]lowpass=f=220,volume='2.6*exp(-2.0*t)':eval=frame,afade=t=in:d=0.04[a]",
  },
  splash: {
    inputs: ["anoisesrc=colour=white:r=44100:d=1.1"],
    fc: "[0:a]highpass=f=400,lowpass=f=3200,volume='2.0*exp(-3.5*t)':eval=frame,afade=t=in:d=0.02[a]",
  },
  coins: {
    inputs: ["sine=frequency=2473:r=44100:d=0.6", "sine=frequency=3089:r=44100:d=0.5"],
    fc: "[0:a]volume='0.8*exp(-9*t)':eval=frame[c0];[1:a]volume='0.7*exp(-9*t)':eval=frame,adelay=140:all=1[c1];[c0][c1]amix=inputs=2:normalize=0[a]",
  },
  knock: {
    inputs: ["sine=frequency=85:r=44100:d=0.45", "sine=frequency=82:r=44100:d=0.45"],
    fc: "[0:a]volume='1.7*exp(-16*t)':eval=frame[k0];[1:a]volume='1.5*exp(-16*t)':eval=frame,adelay=230:all=1[k1];[k0][k1]amix=inputs=2:normalize=0[a]",
  },
  whoosh: {
    inputs: ["anoisesrc=colour=pink:r=44100:d=0.9"],
    fc: "[0:a]bandpass=f=900:width_type=q:w=1.2,afade=t=in:d=0.25,afade=t=out:st=0.45:d=0.45,volume=1.7[a]",
  },
  sparkle: {
    inputs: ["sine=frequency=1568:r=44100:d=0.8", "sine=frequency=1976:r=44100:d=0.7", "sine=frequency=2637:r=44100:d=0.9"],
    fc: "[0:a]volume='0.55*exp(-5*t)':eval=frame[s0];[1:a]volume='0.55*exp(-5*t)':eval=frame,adelay=130:all=1[s1];[2:a]volume='0.6*exp(-4*t)':eval=frame,adelay=260:all=1[s2];[s0][s1][s2]amix=inputs=3:normalize=0[a]",
  },
};

async function ensureSfx(kind: Sfx): Promise<string | null> {
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  const override = path.join(MUSIC_DIR, `el_sfx_${kind}.wav`);
  if (fs.existsSync(override) && fs.statSync(override).size > 10_000) return override;
  const wav = path.join(MUSIC_DIR, `sfx_${kind}.wav`);
  if (fs.existsSync(wav) && fs.statSync(wav).size > 10_000) return wav;
  const g = SFX_GRAPHS[kind];
  const args = ["-y", ...g.inputs.flatMap((i) => ["-f", "lavfi", "-i", i]), "-filter_complex",
    `${g.fc.slice(0, -3)},aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo[a]`,
    "-map", "[a]", wav];
  const code = await sh("ffmpeg", args);
  return code === 0 && fs.existsSync(wav) ? wav : null;
}

// Keyword → foley. Scripts direct their own sound by using these words at the
// moment the thing happens (the kit documents the palette).
const SFX_TRIGGERS: { kind: Sfx; re: RegExp }[] = [
  { kind: "thunder", re: /\b(thunder|lightning|crack(ed)? across the sky)\b/i },
  { kind: "splash", re: /\b(splash(ed)?|overboard|into the (sea|waves|water)|plunged)\b/i },
  { kind: "coins", re: /\b(coins?|denari(us|i)|silver pieces|pieces of silver|gold pieces|clink(ed)?)\b/i },
  { kind: "knock", re: /\b(knock(ed)?|pounded on|hammer-blow|hammered|thudded)\b/i },
  { kind: "whoosh", re: /\b(sling (sang|whirled)|whirled|whoosh(ed)?|swooped|rushed past)\b/i },
  { kind: "sparkle", re: /\b(let there be light|light broke|shone|glowed to life|healed|rainbow|miracle)\b/i },
];

const SEA_RE = /\b(sea|waves?|boat|shore|harbor|sail|deep dark sea|fish)\b/i;
const STORMY_RE = /\b(storm|thunder|tempest|howl|gale)\b/i;
const RAIN_RE = /\b(rain(ed|ing|drops)?|drizzle|downpour|drummed on the (great )?roof)\b/i;

function ambFor(text: string, frame: boolean | undefined): Amb | null {
  if (frame) return "fireside";
  if (STORMY_RE.test(text)) return "storm";
  if (RAIN_RE.test(text)) return "rain";
  if (SEA_RE.test(text)) return "waves";
  const m = moodFor(text);
  if (m === "night") return "crickets";
  if (m === "travel" || m === "tension") return "wind";
  return null;
}

/**
 * Build the film's ambience track: windowed soundscapes under the scenes
 * (silence where none applies), concatenated to ambience.wav in the plan dir.
 */
export async function buildAmbience(
  planDir: string,
  beats: { text: string; start: number; dur: number; frame?: boolean; song?: boolean }[],
  duration: number,
  lead: number,
  tail: number
): Promise<string | null> {
  try {
    const total = lead + duration + tail;
    // One-shot foley hits: scan the beats for trigger words. One hit per
    // beat, never during a song, 8s cooldown per kind so nothing spams.
    const hits: { kind: Sfx; at: number }[] = [];
    const lastAt: Partial<Record<Sfx, number>> = {};
    for (const b of beats) {
      if (b.song) continue;
      for (const t of SFX_TRIGGERS) {
        if (!t.re.test(b.text)) continue;
        const at = lead + b.start + 0.3;
        if (lastAt[t.kind] !== undefined && at - lastAt[t.kind]! < 8) continue;
        lastAt[t.kind] = at;
        hits.push({ kind: t.kind, at });
        break;
      }
      if (hits.length >= 14) break;
    }
    const raw: { amb: Amb | null; start: number; end: number }[] = [
      { amb: null, start: 0, end: lead },
    ];
    for (const b of beats) {
      const amb = ambFor(b.text, b.frame);
      const start = lead + b.start;
      const end = start + b.dur;
      const prev = raw[raw.length - 1];
      if (prev && (prev.amb === amb || end - start < 5)) prev.end = end;
      else raw.push({ amb, start, end });
    }
    raw[raw.length - 1].end = total;
    // Merge sub-9s slivers into their neighbor so beds don't flicker.
    const windows: { amb: Amb | null; start: number; end: number }[] = [];
    for (const w of raw) {
      const prev = windows[windows.length - 1];
      if (prev && w.end - w.start < 9) prev.end = w.end;
      else windows.push({ ...w });
    }
    if (!windows.some((w) => w.amb) && !hits.length) return null;
    const parts: string[] = [];
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i];
      const len = w.end - w.start;
      if (len <= 0.2) continue;
      const part = `amb_part${i}.wav`;
      if (w.amb) {
        const src = await ensureAmb(w.amb);
        if (!src) return null;
        const fadeOut = Math.max(0.1, len - 1.5);
        const code = await sh("ffmpeg", ["-y", "-stream_loop", "-1", "-i", src, "-t", len.toFixed(3),
          "-af", `afade=t=in:d=1.5,afade=t=out:st=${fadeOut.toFixed(2)}:d=1.5,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo`,
          part], planDir);
        if (code !== 0) return null;
      } else {
        const code = await sh("ffmpeg", ["-y", "-f", "lavfi", "-i",
          `anullsrc=r=44100:cl=stereo`, "-t", len.toFixed(3),
          "-af", "aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo", part], planDir);
        if (code !== 0) return null;
      }
      parts.push(part);
    }
    if (!parts.length) return null;
    fs.writeFileSync(path.join(planDir, "amb_list.txt"), parts.map((p) => `file '${p}'`).join("\n"), "utf8");
    const bedName = hits.length ? "amb_bed.wav" : "ambience.wav";
    const code = await sh("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", "amb_list.txt", "-c", "copy", bedName], planDir);
    for (const p of parts) fs.rmSync(path.join(planDir, p), { force: true });
    fs.rmSync(path.join(planDir, "amb_list.txt"), { force: true });
    if (code !== 0 || !fs.existsSync(path.join(planDir, bedName))) return null;
    // Overlay the one-shots onto the bed at their timestamps. They're boosted
    // well above the bed (the whole track is mixed low under the voice), with
    // a limiter so stacked hits never wrap-clip the 16-bit WAV.
    if (hits.length) {
      const srcs = new Map<Sfx, string>();
      const usable: { src: string; at: number }[] = [];
      for (const h of hits) {
        if (!srcs.has(h.kind)) {
          const s = await ensureSfx(h.kind);
          if (s) srcs.set(h.kind, s);
        }
        const s = srcs.get(h.kind);
        if (s) usable.push({ src: s, at: h.at });
      }
      if (usable.length) {
        const args = ["-y", "-i", "amb_bed.wav"];
        for (const u of usable) args.push("-i", u.src);
        const fc =
          usable.map((u, i) => `[${i + 1}:a]volume=2.4,adelay=${Math.round(u.at * 1000)}:all=1[s${i}]`).join(";") +
          `;[0:a]${usable.map((_, i) => `[s${i}]`).join("")}amix=inputs=${usable.length + 1}:duration=first:normalize=0,alimiter=limit=0.95[a]`;
        const mix = await sh("ffmpeg", ["-y", ...args, "-filter_complex", fc, "-map", "[a]",
          "-c:a", "pcm_s16le", "ambience.wav"], planDir);
        fs.rmSync(path.join(planDir, "amb_bed.wav"), { force: true });
        if (mix !== 0 || !fs.existsSync(path.join(planDir, "ambience.wav"))) return null;
      } else {
        fs.renameSync(path.join(planDir, "amb_bed.wav"), path.join(planDir, "ambience.wav"));
      }
    }
    return "ambience.wav";
  } catch {
    return null;
  }
}

/**
 * Build the film's score: mood windows from the beats (in film time, i.e.
 * including the title-card lead), theme over the open and close, cues looped,
 * faded and concatenated into score.wav inside the plan dir.
 */
// Score v2 cue labels: moods plus the sing-along pulse and musical rests.
type ScoreCue = Mood | "song" | "quiet" | "jingle" | "lullaby" | "heaven" | "scored";

// Heaven speaks or sings: the wordless choir (composed library only).
const HEAVEN_RE = /\b(angels?|heavenly host|glory to god|glory of the lord|heavens? (was |were )?opened|hosanna)\b/i;
// The golden thread: Naomi's "watch the lamp" look-backs, and a promise kept.
const THREAD_RE =
  /watch the lamp|came true|promise kept|kept his (word|promise)|just as (the angel|he|it) had (told|said)|no word from god will ever fail/i;

/** The score cue for one spoken beat. The two library-only cues are chosen
 *  only when the library holds them — otherwise the mood cue plays as before. */
function scoreCueFor(b: { text: string; frame?: boolean }): ScoreCue {
  const spoken = b.text.replace(/\[\[[\s\S]*?\]\]/g, " ");
  if (HEAVEN_RE.test(spoken) && elCue("heaven")) return "heaven";
  const mood = moodFor(b.text);
  // The lamp room has its own quiet lullaby whenever nothing dramatic is
  // being said there — the fireside is home, and should sound like it.
  if (b.frame === true && (mood === "shepherd" || mood === "night" || mood === "wonder") && elCue("lullaby")) return "lullaby";
  return mood;
}

// Call-and-response lines ("Shout it out!", "Say it with me", "I'll wait"…):
// the renderer holds 2.5 s after one for the child's answer (render.ts). Up to
// build 43 the score fell SILENT over every scene that held one — S1E05's
// re-render: 9 of 9 answer pauses at -114..-123 dBFS — and editors put the
// music back by hand in every film. The owner wants it to play (said twice):
// since build 44 the score runs through these scenes, ducked under the voice
// like any other line, with only a gentle dip across the answer pause itself.
// A scene is a pause scene only when its OWN spoken words carry the phrase
// (build 43 pulled short neighbours into the silence: "Penguins!", "EIGHT!").
export const PAUSE_PHRASE_RE =
  /say it (out loud|with me)|i'?ll wait|we'?ll wait|shout it|got it\?|do you have (it|them) in your mind/i;
/** The words a line speaks: [[directions]] are never heard. */
const spokenWords = (text: string) => text.replace(/\[\[[\s\S]*?\]\]/g, " ");
/** Does this line (or scene) ask the child to answer? Its own spoken words only. */
export function isPauseLine(text: string): boolean {
  return PAUSE_PHRASE_RE.test(spokenWords(text));
}
/** Score rules a plan was scored with (plan.scoreV): 44 = music under the answer pauses. */
export const SCORE_RULES = 44;
/** The dip across an answer pause: gentle, never silence. */
export const PAUSE_DIP_DB = -9;
const PAUSE_DIP_FADE = 0.4;
// The film's biggest lines get two seconds of silence first, then a bloom —
// nothing makes a miracle land like the music holding its breath.
const CLIMAX_RE =
  /the light came down|the word became flesh|it is finished|he is not here|he has risen|lazarus,? come out|this is my beloved son|\bpeace\.?,? be still\b|let there be light|your faith has made you|today,? salvation|and he answered me|it is very good|rise,? and go your way|the battle is the lord'?s|god himself will provide|the lord has made room|i am with you wherever you go/i;

/** The series' signature jingle, composed ONCE via ElevenLabs Music and reused
 *  by every film — repetition is what turns a jingle into a ritual. */
const EL_JINGLE_PROMPT =
  "A playful, instantly memorable 25-second children's storytime TV jingle. " +
  "Lead melody: a bright wooden flute playing a simple singable two-note call hook " +
  "(a cheerful sol-mi 'come along!' motif) answered by warm folk harp arpeggios. " +
  "Rhythm: woodblock taps and soft hand-claps on the beat, gentle and bouncy, moderate tempo. " +
  "Cozy fireside lamplight feel, major key, warm acoustic folk, suitable for ages 3-7. " +
  "INSTRUMENTAL ONLY, no vocals, no singing. Consistent energy start to finish so it loops cleanly.";

async function elCompose(key: string, prompt: string, ms: number): Promise<Buffer | null> {
  // Routed (model-router.ts task music.cue): logged and priced; the model
  // field is sent only when the owner pins one.
  const { routeCall, ok, fail, httpFail } = await import("./model-router");
  const res = await routeCall<Buffer>(
    "music.cue",
    {
      elevenlabs: async (m) => {
        const r = await fetch("https://api.elevenlabs.io/v1/music", {
          method: "POST",
          headers: { "xi-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify({ prompt, music_length_ms: ms, ...(m.model ? { model_id: m.model } : {}) }),
          signal: AbortSignal.timeout(180_000),
        });
        if (!r.ok) return httpFail(r.status, (await r.text().catch(() => "")).split(key).join("[key]"), r.headers);
        if (!(r.headers.get("content-type") || "").includes("audio")) return fail("bad_output", { note: "not audio" });
        const buf = Buffer.from(await r.arrayBuffer());
        return buf.length > 50_000 ? ok(buf, { units: { seconds: ms / 1000 } }) : fail("bad_output", { note: `${buf.length} bytes` });
      },
    },
    { purpose: "song", seconds: ms / 1000, units: { seconds: ms / 1000 } }
  );
  return res.ok ? res.value : null;
}

/**
 * Auto-fill the film's song slot: the shared signature jingle for the
 * lamp-lighting, and a freshly composed instrumental for each later song run,
 * written into planDir/songs/ where buildScore's override picks them up.
 * Every failure is silent — the synthesized cues remain the fallback, so a
 * music-API hiccup can never block a render. Manually dropped files win:
 * nothing is overwritten.
 */
export async function ensureFilmSongs(
  planDir: string,
  beats: { text: string; start: number; dur: number; song?: boolean }[],
  lead: number
): Promise<void> {
  let key: string | null = null;
  try {
    const { resolveField } = await import("./integrations");
    key = resolveField("voiceover", "elevenlabsApiKey") ?? null;
  } catch {
    return; // standalone tooling context without the app's module graph
  }
  if (!key) return;
  const songsDir = path.join(planDir, "songs");
  fs.mkdirSync(songsDir, { recursive: true });
  const has = (base: string) =>
    ["wav", "mp3", "m4a"].some((ext) => {
      const p = path.join(songsDir, `${base}.${ext}`);
      return fs.existsSync(p) && fs.statSync(p).size > 50_000;
    });
  // Song runs, same walk as buildScore's cue pass.
  const runs: { jingle: boolean; start: number; len: number; text: string }[] = [];
  let jingleDone = false;
  let cur: (typeof runs)[number] | null = null;
  for (const b of beats) {
    if (b.song) {
      if (!cur) {
        cur = { jingle: !jingleDone && lead + b.start < 120, start: lead + b.start, len: 0, text: "" };
        runs.push(cur);
      }
      cur.len += b.dur;
      cur.text += ` ${b.text}`;
    } else if (cur) {
      jingleDone = true;
      cur = null;
    }
  }
  let songNo = 0;
  for (const run of runs) {
    if (run.jingle) {
      if (has("jingle")) continue;
      // Shared jingle: composed once into the music cache, copied per film.
      fs.mkdirSync(MUSIC_DIR, { recursive: true });
      const shared = path.join(MUSIC_DIR, "el_jingle.mp3");
      if (!fs.existsSync(shared) || fs.statSync(shared).size < 50_000) {
        const buf = await elCompose(key, EL_JINGLE_PROMPT, 25_000);
        if (!buf) continue;
        fs.writeFileSync(shared, buf);
      }
      fs.copyFileSync(shared, path.join(songsDir, "jingle.mp3"));
    } else {
      songNo++;
      if (has(`song${songNo}`)) continue;
      // Per-episode song: an instrumental composed to the run's own lyrics and
      // length (the chanted vocals ride on top, so instrumental only). The
      // slot loops the track, so longer runs than the composition are fine.
      const ms = Math.round(Math.min(90, Math.max(12, run.len)) * 1000);
      const prompt =
        `A joyful children's folk song instrumental to accompany these sung story lyrics: "${run.text.trim().slice(0, 240)}". ` +
        "Bouncy nursery-rhyme meter a child can clap to, bright flute and warm folk harp lead, " +
        "hand-clap and woodblock rhythm, major key, warm acoustic storybook feel. " +
        "INSTRUMENTAL ONLY, no vocals, no singing. Consistent energy so it loops cleanly.";
      const buf = await elCompose(key, prompt, ms);
      if (buf) fs.writeFileSync(path.join(songsDir, `song${songNo}.mp3`), buf);
    }
  }
}

// --- Through-composed score ---
//
// The cue library plays a stock loop per guessed mood. A film can instead
// carry its own score plan — written by the scriptwriter, who knows what each
// scene should FEEL like — and have ONE piece of music composed for it, in
// sections whose lengths are the film's own acts:
//
//   # SCORE — GLOBAL: lyre, wooden flute, oud, frame drum, one recurring five-note rising melody
//   # SCORE — NEVER: vocals, lyrics, modern drums, synthesizer
//   # SCORE — ANNUNCIATION: stillness, shimmering harp as the angel appears, awe, ends in brave quiet resolve
//   NARRATOR: [[THE NAZARETH ROOM: wide: … Music: ANNUNCIATION.]] One ordinary afternoon…
//
// A `Music: NAME` marker in a direction starts that section; it runs to the
// next marker. Sections become the composer's sections, so the music turns
// exactly where the story turns. Songs and the pre-climax silences still cut
// in over it, and it resumes in time; it plays on under the shout-it-out
// pauses, dipped a little (build 44).
export interface ScorePlan {
  global: string[];
  negative: string[];
  sections: Record<string, string[]>;
}

const scoreStyles = (s: string) => s.split(/[,;]/).map((x) => x.trim()).filter(Boolean).slice(0, 12);

/** The film's own score plan from its `# SCORE —` production notes, if any. */
export function parseScorePlan(script: string): ScorePlan | null {
  const sections: Record<string, string[]> = {};
  let global: string[] = [];
  let negative: string[] = [];
  for (const m of script.matchAll(/^#\s*SCORE\s*[—–-]+\s*([^:]{2,40}):\s*(.+)$/gim)) {
    const name = m[1].trim().toUpperCase();
    const styles = scoreStyles(m[2]);
    if (name === "GLOBAL") global = styles;
    else if (name === "NEVER") negative = styles;
    else sections[name] = styles;
  }
  return global.length && Object.keys(sections).length ? { global, negative, sections } : null;
}

/** The section a beat's direction starts (`Music: NAME`), upper-cased. */
export function musicMarkOf(text: string): string | null {
  for (const d of text.matchAll(/\[\[([^\]]*)\]\]/g)) {
    const m = d[1].match(/\bMusic:\s*([A-Za-z][A-Za-z' -]{1,38}?)\s*(?:[.;]|$)/);
    if (m) return m[1].trim().toUpperCase();
  }
  return null;
}

type Movement = {
  file: string;
  start: number;
  end: number;
  /** The score plan's sections this movement was composed from (film time). */
  sections?: { name: string; styles: string[]; start: number; end: number }[];
};
const SECTION_MAX = 115; // the composer accepts sections of 3–120 s
const MOVEMENT_MAX = 285;

/** Sections (film time) from the markers: the first reaches back to 0. */
export function scoreSections(
  beats: { text: string; start: number }[],
  lead: number,
  total: number,
  plan: ScorePlan
): { name: string; styles: string[]; start: number; end: number }[] {
  const marks: { name: string; at: number }[] = [];
  for (const b of beats) {
    const name = musicMarkOf(b.text);
    if (name && plan.sections[name]) marks.push({ name, at: lead + b.start });
  }
  if (!marks.length) return [];
  marks[0].at = 0;
  const out: { name: string; styles: string[]; start: number; end: number }[] = [];
  marks.forEach((mk, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].at : total;
    const len = end - mk.at;
    const prev = out[out.length - 1];
    if (len < 4 && prev) { prev.end = end; return; } // too short to compose: the previous section runs on
    const parts = Math.max(1, Math.ceil(len / SECTION_MAX));
    for (let k = 0; k < parts; k++) {
      out.push({
        name: parts > 1 ? `${mk.name} (part ${k + 1} of ${parts})` : mk.name,
        styles: plan.sections[mk.name],
        start: mk.at + (len * k) / parts,
        end: mk.at + (len * (k + 1)) / parts,
      });
    }
  });
  return out;
}

async function elComposePlan(key: string, body: Record<string, unknown>): Promise<Buffer | null> {
  // Routed (model-router.ts task music.score): the routed model fills
  // model_id (default music_v1, the score's own model since build 34).
  const { routeCall, ok, fail, httpFail } = await import("./model-router");
  const plan = body.composition_plan as { sections?: { duration_ms?: number }[] } | undefined;
  const seconds = (plan?.sections ?? []).reduce((t, s) => t + (s.duration_ms ?? 0), 0) / 1000;
  const res = await routeCall<Buffer>(
    "music.score",
    {
      elevenlabs: async (m) => {
        try {
          const r = await fetch("https://api.elevenlabs.io/v1/music", {
            method: "POST",
            headers: { "xi-api-key": key, "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, ...(m.model ? { model_id: m.model } : {}) }),
            signal: AbortSignal.timeout(600_000),
          });
          if (!r.ok || !(r.headers.get("content-type") || "").includes("audio")) {
            // S1E03 (build 34) lost its whole composed score to one refused
            // movement and nothing recorded why: say it.
            const why = (await r.text().catch(() => "")).split(key).join("[key]").replace(/\s+/g, " ").slice(0, 400);
            console.warn(`[score] composition refused (${r.status}): ${why}`);
            return r.ok ? fail("bad_output", { note: "not audio" }) : httpFail(r.status, why, r.headers);
          }
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length <= 50_000) {
            console.warn(`[score] composition came back too small (${buf.length} bytes)`);
            return fail("bad_output", { note: `${buf.length} bytes` });
          }
          return ok(buf, { units: { seconds } });
        } catch (e) {
          console.warn(`[score] composition failed: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
          throw e;
        }
      },
    },
    { purpose: "score", units: { seconds } }
  );
  return res.ok ? res.value : null;
}

/**
 * Compose (or reuse) the film's own score as one or more movements covering
 * the whole film. Null whenever the film has no plan or no markers, or any
 * movement fails — the cue library then scores the film as before.
 */
async function composeThrough(
  planDir: string,
  beats: { text: string; start: number }[],
  lead: number,
  total: number,
  given?: ScorePlan | null
): Promise<Movement[] | null> {
  const songsDir = path.join(planDir, "songs");
  const planFile = path.join(songsDir, "score-plan.json");
  let plan = given ?? null;
  if (plan) {
    fs.mkdirSync(songsDir, { recursive: true });
    fs.writeFileSync(planFile, JSON.stringify(plan), "utf8");
  } else {
    try { plan = JSON.parse(fs.readFileSync(planFile, "utf8")) as ScorePlan; } catch { return null; }
  }
  if (!plan) return null;
  const sections = scoreSections(beats, lead, total, plan);
  if (!sections.length) return null;
  // Movements: as many whole sections as fit one composition.
  const groups: (typeof sections)[] = [];
  for (const s of sections) {
    const g = groups[groups.length - 1];
    if (g && s.end - g[0].start <= MOVEMENT_MAX) g.push(s);
    else groups.push([s]);
  }
  let key: string | null = null;
  const movements: Movement[] = [];
  for (let k = 0; k < groups.length; k++) {
    const g = groups[k];
    const start = g[0].start;
    const end = g[g.length - 1].end;
    const wav = path.join(songsDir, `scored_${k}.wav`);
    const metaFile = path.join(songsDir, `scored_${k}.json`);
    const sig = g.map((s) => `${s.name}|${s.styles.join(",")}`).join(";") + "#" + plan.global.join(",");
    // A re-timed film (captions, a re-voiced line) keeps its music: the same
    // sections within a few seconds are the same composition.
    let reuse = false;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as { sig: string; len: number };
      reuse = meta.sig === sig && Math.abs(meta.len - (end - start)) < 6 && fs.statSync(wav).size > 100_000;
    } catch { /* not composed yet */ }
    if (!reuse) {
      if (!key) {
        try {
          const { resolveField } = await import("./integrations");
          key = resolveField("voiceover", "elevenlabsApiKey") ?? null;
        } catch { return null; }
        if (!key) return null;
      }
      const composeBody = {
        model_id: "music_v1",
        respect_sections_durations: true,
        composition_plan: {
          positive_global_styles: [...plan.global, "instrumental film underscore beneath a storyteller's voice", "for children aged 3 to 7"],
          negative_global_styles: plan.negative.length ? plan.negative : ["vocals", "lyrics", "singing words", "modern drum kit", "synthesizer", "electric guitar"],
          sections: g.map((s) => ({
            section_name: s.name.slice(0, 100),
            positive_local_styles: s.styles,
            negative_local_styles: [],
            duration_ms: Math.round(Math.min(120, Math.max(3, s.end - s.start)) * 1000),
            lines: [],
          })),
        },
      };
      // One more try before the whole score is given up for library cues.
      let buf = await elComposePlan(key, composeBody);
      if (!buf) {
        await new Promise((z) => setTimeout(z, 20_000));
        buf = await elComposePlan(key, composeBody);
      }
      if (!buf) {
        console.warn(`[score] movement ${k} (${Math.round(start)}-${Math.round(end)} s) could not be composed - library cues score this film`);
        return null;
      }
      const raw = path.join(songsDir, `scored_${k}.src.mp3`);
      fs.writeFileSync(raw, buf);
      // Levelled where the library cues sit, padded or cut to its exact span.
      const code = await sh("ffmpeg", ["-y", "-i", raw,
        "-af", "loudnorm=I=-27:TP=-6:LRA=11,apad,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo",
        "-t", (end - start).toFixed(3), wav]);
      if (code !== 0 || !fs.existsSync(wav) || fs.statSync(wav).size < 100_000) return null;
      fs.writeFileSync(metaFile, JSON.stringify({ sig, len: end - start, start, end, sections: g }), "utf8");
    }
    movements.push({ file: wav, start, end, sections: g });
  }
  return movements;
}

// --- The finished bed: music holes filled, answer pauses dipped (build 44) ---
//
// Pure helpers over interleaved PCM (16-bit or float), so the unit tests and
// the dubbing tool (tools/reuse-dub.mjs) run the very same rules.

export type Span = { start: number; end: number };
type Samples = Int16Array | Float32Array;
const isInt16 = (a: Samples): a is Int16Array => a instanceof Int16Array;
const put = (a: Samples, i: number, v: number) => {
  a[i] = isInt16(a) ? Math.max(-32768, Math.min(32767, Math.round(v))) : v;
};

/**
 * The answer pauses of a film, in VOICE time (add the lead for film time):
 * the voice gaps of 1.8 s or more inside each pause scene — the renderer's
 * 2.5 s hold after the call, wherever it falls in the scene — else its
 * longest gap of 0.8 s or more, else (no word timings) the scene's last 2.5 s.
 * A dramatic pause of the narrator ("waddle, waddle… who is it?") is shorter
 * and keeps its music at full level. Sung scenes never hold.
 */
export function answerPauses(
  beats: { text: string; start: number; dur: number; song?: boolean }[],
  words?: { s: number; e: number }[] | null
): (Span & { beat: number })[] {
  const out: (Span & { beat: number })[] = [];
  beats.forEach((b, k) => {
    if (b.song || !isPauseLine(b.text)) return;
    const bs = b.start;
    const be = b.start + b.dur;
    const ws = (words ?? []).filter((w) => w.s >= bs - 0.05 && w.e <= be + 0.05).sort((x, y) => x.s - y.s);
    if (ws.length) {
      const gaps: Span[] = [];
      for (let j = 0; j + 1 < ws.length; j++) gaps.push({ start: ws[j].e, end: ws[j + 1].s });
      gaps.push({ start: ws[ws.length - 1].e, end: be });
      const long = gaps.filter((g) => g.end - g.start >= 1.8);
      if (long.length) {
        for (const g of long) out.push({ ...g, beat: k });
        return;
      }
      const best = gaps.reduce((a, g) => (g.end - g.start > a.end - a.start ? g : a));
      if (best.end - best.start >= 0.8) {
        out.push({ ...best, beat: k });
        return;
      }
    }
    out.push({ start: be - Math.min(2.5, b.dur * 0.4), end: be, beat: k });
  });
  return out;
}

/** RMS level (dBFS, mono mix, floor -120) of each `step` seconds. */
export function pcmLevels(pcm: Samples, sr: number, ch: number, step = 0.5, until = Infinity): number[] {
  const fs1 = isInt16(pcm) ? 32768 : 1;
  const frames = Math.min(Math.floor(pcm.length / ch), Math.floor(until * sr));
  const per = Math.max(1, Math.round(sr * step));
  const out: number[] = [];
  for (let a = 0; a + per <= frames; a += per) {
    let s = 0;
    for (let i = a; i < a + per; i++) {
      let m = 0;
      for (let c = 0; c < ch; c++) m += pcm[i * ch + c];
      m /= ch * fs1;
      s += m * m;
    }
    out.push(s > 0 ? Math.max(-120, 10 * Math.log10(s / per)) : -120);
  }
  return out;
}

/**
 * The script's written hushes: a `# SCORE —` section style that asks for
 * near silence, a hush, a held breath, stillness, a rest or a stop is a rest
 * the composer was ASKED for — at that style's place in the section (styles
 * are written in playing order), with 2 s either side.
 */
const HUSH_RE =
  /\b(?:near[- ]silen(?:ce|t)|silen(?:ce|t)|hush(?:ed)?|held breath|hold(?:s|ing)? (?:its|a|the|their) breath|stillness|rests?|pauses?|stops?|falls? (?:quiet|silent)|dies? away)\b/i;
export function writtenHush(sections: { styles: string[]; start: number; end: number }[]): Span[] {
  const out: Span[] = [];
  for (const s of sections) {
    const n = s.styles.length;
    const len = s.end - s.start;
    s.styles.forEach((st, k) => {
      if (!HUSH_RE.test(st)) return;
      out.push({ start: Math.max(s.start, s.start + (len * k) / n - 2), end: Math.min(s.end, s.start + (len * (k + 1)) / n + 2) });
    });
  }
  return out;
}

export interface HoleFill {
  /** The stretch replaced (the hole, widened over the fade into and out of it). */
  start: number;
  end: number;
  /** Where the borrowed music starts, and how much of it (looped when shorter than the patch). */
  from: number;
  srcLen: number;
}

/**
 * Where the score has dead air nobody asked for, and what covers it. A hole =
 * at least `minHole` s of `step` windows more than 30 dB under the score's
 * median, outside the asked-for rests (`asked`: the pre-climax silences and
 * the written hushes), not running into the film's end (the music's ending)
 * and not just its first 2 s (its entry). A hole is widened over the fade that dies into it (up to
 * 4 s back) and out of it (2 s on), and covered by the full-level music of
 * the SAME span (`spans`: one cue window cut to one composed movement — the
 * span the hole starts in, so a movement that dies early before the next one
 * starts is continued by itself): the stretch just before it, else just
 * after it, else the nearest clean stretch, else the nearest clean run of 2 s
 * or more looped. Every join is an equal-power cross-fade of `xfade` s.
 */
export function planHoleFills(
  levels: number[],
  step: number,
  o: { asked: Span[]; spans: Span[]; total: number; minHole?: number; xfade?: number }
): { median: number; holes: Span[]; fills: HoleFill[]; skipped: (Span & { why: string })[] } {
  const X = o.xfade ?? 0.4;
  const minHole = o.minHole ?? 1.5;
  const tOf = (k: number) => k * step;
  const askedAt = (a: number, b: number) => o.asked.some((q) => a < q.end && b > q.start);
  const sorted = levels.filter((_, k) => !askedAt(tOf(k), tOf(k) + step)).sort((a, b) => a - b);
  if (levels.length < 10 || !sorted.length) return { median: -120, holes: [], fills: [], skipped: [] };
  const median = sorted[Math.floor(sorted.length / 2)];
  const HOLE = median - 30;
  const CLEAN = median - 12;
  const low = (k: number) => levels[k] < HOLE && !askedAt(tOf(k), tOf(k) + step);
  const runs: { a: number; b: number }[] = []; // window indexes [a, b)
  for (let k = 0; k < levels.length; k++) {
    if (!low(k)) continue;
    const r = runs[runs.length - 1];
    if (r && r.b === k) r.b = k + 1;
    else runs.push({ a: k, b: k + 1 });
  }
  const lastT = Math.min(o.total, tOf(levels.length));
  const skipped: (Span & { why: string })[] = [];
  const holes: Span[] = [];
  for (const r of runs) {
    if (tOf(r.b - r.a) < minHole - 1e-6) continue;
    // A quiet run that reaches the end of the film is the music's ending.
    if (tOf(r.b) >= lastT - step - 1e-6) {
      skipped.push({ start: tOf(r.a), end: tOf(r.b), why: "the music's ending" });
      continue;
    }
    // Up to 2 s before the first note is the music's own entry (the opening
    // sting plays over it); a longer silence there is dead air.
    if (r.a === 0 && tOf(r.b) <= 2 + 1e-6) {
      skipped.push({ start: 0, end: tOf(r.b), why: "the music's entry" });
      continue;
    }
    let a = r.a;
    while (a > 0 && levels[a - 1] < CLEAN && !askedAt(tOf(a - 1), tOf(a)) && tOf(r.a - (a - 1)) <= 4 + 1e-6) a--;
    let b = r.b;
    while (b < levels.length && levels[b] < CLEAN && !askedAt(tOf(b), tOf(b + 1)) && tOf(b + 1 - r.b) <= 2 + 1e-6) b++;
    const prev = holes[holes.length - 1];
    if (prev && tOf(a) - prev.end < 2 * X + 1e-6) prev.end = tOf(b);
    else holes.push({ start: tOf(a), end: tOf(b) });
  }
  // Borrowed music never comes from another hole, its cross-fades or a rest.
  const forbidden: Span[] = [...holes.map((h) => ({ start: h.start - X, end: h.end + X })), ...o.asked];
  const fills: HoleFill[] = [];
  for (const h of holes) {
    const span =
      o.spans.find((s) => s.start <= h.start + 1e-3 && h.start < s.end) ??
      o.spans.find((s) => s.start < h.end && h.end <= s.end + 1e-3) ??
      o.spans.find((s) => s.start < h.end && s.end > h.start);
    if (!span) {
      skipped.push({ ...h, why: "in no music window" });
      continue;
    }
    const need = h.end - h.start + 2 * X;
    const clean = (a: number, b: number) => {
      if (a < span.start - 1e-6 || b > span.end + 1e-6 || a < 0) return false;
      if (forbidden.some((f) => a < f.end && b > f.start)) return false;
      for (let k = Math.floor(a / step + 1e-6); k < Math.ceil(b / step - 1e-6); k++) {
        if (k >= levels.length || levels[k] < CLEAN) return false;
      }
      return true;
    };
    const before = h.start - X - need;
    const after = h.end + X;
    const tries = [before, after];
    for (let s = before - step; s >= span.start - 1e-6; s -= step) tries.push(s);
    for (let s = after + step; s + need <= span.end + 1e-6; s += step) tries.push(s);
    const from = tries.find((s) => clean(s, s + need));
    if (from !== undefined) {
      fills.push({ start: h.start, end: h.end, from: Math.max(0, from), srcLen: need });
      continue;
    }
    // No stretch long enough: loop the nearest clean run of 2 s or more.
    const cleanRuns: Span[] = [];
    for (let k = Math.max(0, Math.floor(span.start / step)); k < levels.length && tOf(k) < span.end; k++) {
      const ok = clean(tOf(k), tOf(k + 1));
      const r = cleanRuns[cleanRuns.length - 1];
      if (ok && r && Math.abs(r.end - tOf(k)) < 1e-6) r.end = tOf(k + 1);
      else if (ok) cleanRuns.push({ start: tOf(k), end: tOf(k + 1) });
    }
    const usable = cleanRuns.filter((r) => r.end - r.start >= 2);
    const near = (r: Span) => (r.end <= h.start ? h.start - r.end : r.start - h.end + 0.001);
    const run = usable.sort((p, q) => near(p) - near(q))[0];
    if (!run) {
      skipped.push({ ...h, why: "no clean music in its movement" });
      continue;
    }
    const srcLen = Math.min(need, run.end - run.start);
    fills.push({ start: h.start, end: h.end, from: run.end <= h.start ? run.end - srcLen : run.start, srcLen });
  }
  return { median, holes, fills, skipped };
}

/** Lay the planned fills into the bed (in place): borrowed music, equal-power cross-faded in and out. */
export function applyHoleFills(pcm: Samples, sr: number, ch: number, fills: HoleFill[], xfade = 0.4): void {
  const frames = Math.floor(pcm.length / ch);
  const xs = Math.max(1, Math.round(xfade * sr));
  // Copy every source first: no fill ever reads music another fill wrote.
  const srcs = fills.map((f) => {
    const a = Math.max(0, Math.round(f.from * sr));
    return pcm.slice(a * ch, Math.min(frames, a + Math.round(f.srcLen * sr)) * ch);
  });
  fills.forEach((f, k) => {
    const src = srcs[k];
    const L = Math.floor(src.length / ch);
    if (L < 2) return;
    const a = Math.round((f.start - xfade) * sr);
    const N = Math.round((f.end - f.start + 2 * xfade) * sr);
    const lx = Math.min(Math.round(0.5 * sr), Math.floor(L / 4));
    const P = L >= N ? L : L - lx; // loop period when the source is shorter than the patch
    for (let j = 0; j < N; j++) {
      const t = a + j;
      if (t < 0 || t >= frames) continue;
      const q = L >= N ? j : j % P;
      const pass = L >= N ? 0 : Math.floor(j / P);
      const th = (Math.PI / 2) * Math.min(1, j / xs, (N - j) / xs);
      const gb = Math.cos(th);
      const gp = Math.sin(th);
      for (let c = 0; c < ch; c++) {
        let v = src[q * ch + c];
        if (pass > 0 && q < lx) {
          const g = (Math.PI / 2) * (q / lx);
          v = v * Math.sin(g) + src[(q + P) * ch + c] * Math.cos(g);
        }
        put(pcm, t * ch + c, pcm[t * ch + c] * gb + v * gp);
      }
    }
  });
}

/** The answer-pause dip (in place): `db` across each window, `fade` s ramps inside it; overlaps dip once. */
export function dipPcm(pcm: Samples, sr: number, ch: number, windows: Span[], db = PAUSE_DIP_DB, fade = PAUSE_DIP_FADE): Span[] {
  const frames = Math.floor(pcm.length / ch);
  const merged: Span[] = [];
  for (const w of [...windows].filter((x) => x.end - x.start > 0.05).sort((x, y) => x.start - y.start)) {
    const m = merged[merged.length - 1];
    if (m && w.start <= m.end) m.end = Math.max(m.end, w.end);
    else merged.push({ ...w });
  }
  const G = 10 ** (db / 20);
  for (const w of merged) {
    const a = Math.max(0, Math.round(w.start * sr));
    const b = Math.min(frames, Math.round(w.end * sr));
    const F = Math.max(1, Math.min(Math.round(fade * sr), Math.floor((b - a) / 2)));
    for (let i = a; i < b; i++) {
      const r = Math.min(1, (i - a) / F, (b - i) / F);
      const g = 1 + (G - 1) * r;
      for (let c = 0; c < ch; c++) put(pcm, i * ch + c, pcm[i * ch + c] * g);
    }
  }
  return merged;
}

/** A 16-bit PCM WAV's samples, viewed in place in its file buffer (write `buf` back to save). */
function pcmWav(buf: Buffer, abs: string): { buf: Buffer; pcm: Int16Array; sr: number; ch: number; save: () => Promise<void> } | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let o = 12;
  let sr = 0;
  let ch = 0;
  let bits = 0;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const n = buf.readUInt32LE(o + 4);
    if (id === "fmt ") {
      ch = buf.readUInt16LE(o + 10);
      sr = buf.readUInt32LE(o + 12);
      bits = buf.readUInt16LE(o + 22);
    } else if (id === "data") {
      if (bits !== 16 || !ch || !sr) return null;
      const start = o + 8;
      const len = Math.floor(Math.min(n, buf.length - start) / 2);
      if ((buf.byteOffset + start) % 2 === 0) {
        const pcm = new Int16Array(buf.buffer, buf.byteOffset + start, len);
        return { buf, pcm, sr, ch, save: () => fs.promises.writeFile(abs, buf) };
      }
      const pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) pcm[i] = buf.readInt16LE(start + i * 2);
      return {
        buf, pcm, sr, ch,
        save: () => {
          for (let i = 0; i < len; i++) buf.writeInt16LE(pcm[i], start + i * 2);
          return fs.promises.writeFile(abs, buf);
        },
      };
    }
    o += 8 + n + (n & 1);
  }
  return null;
}

/**
 * Finish the score bed in place: fill the music holes nobody asked for (when
 * `fill` is given — a series film, the whole film since build 44: S1E05's
 * re-render had 3, 5 and 7 s of silence where composed movements met, and
 * build 42's five-minute filler skipped the first because it straddled the
 * join), then dip the answer pauses. Best-effort: a bed it cannot read is
 * left as it is.
 */
export async function finishScoreBed(
  abs: string,
  o: { fill?: { asked: Span[]; spans: Span[]; until: number; total: number } | null; dips: Span[] }
): Promise<{ fills: HoleFill[]; skipped: (Span & { why: string })[]; dips: Span[] } | null> {
  // The 150 MB read and write are asynchronous; the sample pass itself (about a
  // second for a 14-minute film) still runs on this thread, between yields.
  const w = pcmWav(await fs.promises.readFile(abs), abs);
  if (!w) return null;
  let fills: HoleFill[] = [];
  let skipped: (Span & { why: string })[] = [];
  if (o.fill) {
    const STEP = 0.5;
    const levels = pcmLevels(w.pcm, w.sr, w.ch, STEP, o.fill.until);
    await new Promise<void>((z) => setImmediate(z));
    const plan = planHoleFills(levels, STEP, { asked: o.fill.asked, spans: o.fill.spans, total: Math.min(o.fill.total, o.fill.until) });
    fills = plan.fills;
    skipped = plan.skipped;
    applyHoleFills(w.pcm, w.sr, w.ch, fills);
    await new Promise<void>((z) => setImmediate(z));
  }
  const dips = dipPcm(w.pcm, w.sr, w.ch, o.dips);
  if (fills.length || dips.length) await w.save();
  return { fills, skipped, dips };
}

export async function buildScore(
  planDir: string,
  beats: { text: string; start: number; dur: number; frame?: boolean; song?: boolean }[],
  duration: number,
  lead: number,
  tail: number,
  motifs?: { at: number; who: string }[],
  scorePlan?: ScorePlan | null,
  opts?: {
    /** Fill unasked music holes over the whole film (a series film). */
    fillHoles?: boolean;
    /** Build 42's limit (film time); `fillHoles` supersedes it. */
    fillHolesUntil?: number;
    /** The film's word timings (voice time): where its answer pauses fall. */
    words?: { s: number; e: number }[] | null;
  }
): Promise<string | null> {
  try {
    const total = lead + duration + tail;
    // The film's own composed score, when its script carries a plan.
    const through = await composeThrough(planDir, beats, lead, total, scorePlan).catch(() => null);
    // Cue windows from beats: song runs get the clap pulse, everything else
    // its mood (or the composed score); blips join neighbors. A scene that
    // asks the child to answer is scored like any other (build 44): the dip
    // across its answer pause comes after the bed is assembled.
    const raw: { cue: ScoreCue; start: number; end: number }[] = [];
    // The FIRST song run of the film is the lamp-lighting jingle — it gets
    // the series' signature tune; later songs get the clap-pulse vamp.
    let jingleDone = false;
    let inSong = false;
    for (const b of beats) {
      let cue: ScoreCue;
      if (b.song) {
        cue = !jingleDone && lead + b.start < 120 ? ("jingle" as ScoreCue) : "song";
        inSong = true;
      } else {
        if (inSong) jingleDone = true;
        inSong = false;
        cue = through ? "scored" : scoreCueFor(b);
      }
      const start = lead + b.start;
      const end = start + b.dur;
      const prev = raw[raw.length - 1];
      if (prev && (prev.cue === cue || end - start < 6)) prev.end = end;
      else raw.push({ cue, start, end });
    }
    // Short blips merge into the neighbor. (No window is "quiet" here any
    // more: the only rests left are the pre-climax silences carved below.)
    const windows: { cue: ScoreCue; start: number; end: number }[] = [];
    for (const w of raw) {
      const prev = windows[windows.length - 1];
      if (prev && w.end - w.start < 12) prev.end = w.end;
      else windows.push({ ...w });
    }
    // Theme bookends.
    const openEnd = Math.min(lead + 35, total);
    const closeStart = Math.max(openEnd, total - 30);
    const mids = windows
      .map((w) => ({ ...w, start: Math.max(w.start, openEnd), end: Math.min(w.end, closeStart) }))
      .filter((w) => w.end - w.start >= 8);
    // A composed score has its own opening and close: no theme bookends.
    const final: { cue: ScoreCue; start: number; end: number }[] = through
      ? windows.filter((w) => w.end - w.start >= 3).map((w) => ({ ...w }))
      : [
          { cue: "theme", start: 0, end: openEnd },
          ...mids,
          { cue: "theme", start: closeStart, end: total },
        ];
    if (!final.length) return null;
    final[0].start = 0;
    // Close gaps so parts concat into a continuous track.
    for (let i = 1; i < final.length; i++) final[i].start = final[i - 1].end;
    final[final.length - 1].end = total;

    // Pre-climax silence: carve a 2s rest right before each climax beat
    // (max two per film, min 60s apart), splitting whatever window holds it.
    const climaxAts: number[] = [];
    for (const b of beats) {
      if (!CLIMAX_RE.test(b.text)) continue;
      const at = lead + b.start;
      if (climaxAts.length >= 2 || (climaxAts.length && at - climaxAts[climaxAts.length - 1] < 60)) continue;
      climaxAts.push(at);
    }
    let carved = final;
    for (const at of climaxAts) {
      const s = Math.max(0, at - 2);
      const next: typeof final = [];
      for (const w of carved) {
        if (w.end <= s || w.start >= at) { next.push(w); continue; }
        if (w.start < s) next.push({ ...w, end: s });
        next.push({ cue: "quiet", start: Math.max(w.start, s), end: Math.min(w.end, at) });
        if (w.end > at) next.push({ ...w, start: at });
      }
      carved = next.filter((w) => w.end - w.start > 0.05);
    }

    // The song slot: real song tracks dropped into planDir/songs/ override the
    // synthesized song cues — jingle.* for the lamp-lighting jingle, then
    // song1.*, song2.* for each later song run in order. Works for manually
    // produced tracks (Suno) and API-composed ones (ElevenLabs Music) alike;
    // instrumental mixes sit correctly under the chanted vocals.
    const songsDir = path.join(planDir, "songs");
    const songFile = (base: string): string | null => {
      for (const ext of ["wav", "mp3", "m4a"]) {
        const p = path.join(songsDir, `${base}.${ext}`);
        if (fs.existsSync(p) && fs.statSync(p).size > 50_000) return p;
      }
      return null;
    };
    let songNo = 0;
    const parts: string[] = [];
    for (let i = 0; i < carved.length; i++) {
      const w = carved[i];
      const len = w.end - w.start;
      if (len <= 0.5 && w.cue !== "quiet") continue;
      const part = `score_part${i}.wav`;
      let override: string | null = null;
      if (w.cue === "jingle") override = songFile("jingle");
      else if (w.cue === "song") {
        songNo++;
        override = songFile(`song${songNo}`);
      }
      if (override) {
        const fadeOut = Math.max(0.1, len - 1.5);
        const code = await sh("ffmpeg", ["-y", "-stream_loop", "-1", "-i", override, "-t", len.toFixed(3),
          "-af", `volume=1.4,afade=t=in:d=0.6,afade=t=out:st=${fadeOut.toFixed(2)}:d=1.5,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo`,
          part], planDir);
        if (code !== 0) return null;
        parts.push(part);
        continue;
      }
      if (w.cue === "scored" && through) {
        // Cut this window out of the composed movement(s) at its own film
        // time, so the music is always where the story is — also after a
        // song or a silence has cut in over it.
        const before = carved[i - 1]?.cue === "scored";
        const afterIt = carved[i + 1]?.cue === "scored";
        const pieces = through
          .map((mv) => ({ mv, s: Math.max(w.start, mv.start), e: Math.min(w.end, mv.end) }))
          .filter((p) => p.e - p.s > 0.05);
        let covered = 0;
        for (let j = 0; j < pieces.length; j++) {
          const p = pieces[j];
          const plen = p.e - p.s;
          const fi = j === 0 && !before ? 0.5 : 0.03;
          const fo = j === pieces.length - 1 && !afterIt ? 0.8 : 0.03;
          const piece = `score_part${i}_${j}.wav`;
          const code = await sh("ffmpeg", ["-y", "-ss", (p.s - p.mv.start).toFixed(3), "-i", p.mv.file,
            "-af", `apad,afade=t=in:d=${fi},afade=t=out:st=${Math.max(0, plen - fo).toFixed(3)}:d=${fo},aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo`,
            "-t", plen.toFixed(3), piece], planDir);
          if (code !== 0) return null;
          parts.push(piece);
          covered += plen;
        }
        // (rounding at the film's very end: hold silence rather than drift)
        if (len - covered > 0.05) {
          const piece = `score_part${i}_pad.wav`;
          const code = await sh("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
            "-t", (len - covered).toFixed(3), "-af", "aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo", piece], planDir);
          if (code !== 0) return null;
          parts.push(piece);
        }
        continue;
      }
      if (w.cue === "quiet") {
        const code = await sh("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
          "-t", len.toFixed(3), "-af", "aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo", part], planDir);
        if (code !== 0) return null;
      } else {
        const cueWav = (await ensureCue(w.cue)) ?? (await ensureCue("shepherd"));
        if (!cueWav) return null;
        const fadeOut = Math.max(0.1, len - 1.5);
        const code = await sh(
          "ffmpeg",
          ["-y", "-stream_loop", "-1", "-i", cueWav, "-t", len.toFixed(3),
           "-af", `afade=t=in:d=1.0,afade=t=out:st=${fadeOut.toFixed(2)}:d=1.5,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo`,
           part],
          planDir
        );
        if (code !== 0) return null;
      }
      parts.push(part);
    }
    if (!parts.length) return null;
    fs.writeFileSync(path.join(planDir, "score_list.txt"), parts.map((p) => `file '${p}'`).join("\n"), "utf8");
    const bedName = "score_bed.wav";
    const code = await sh(
      "ffmpeg",
      ["-y", "-f", "concat", "-safe", "0", "-i", "score_list.txt", "-c", "copy", bedName],
      planDir
    );
    for (const p of parts) fs.rmSync(path.join(planDir, p), { force: true });
    fs.rmSync(path.join(planDir, "score_list.txt"), { force: true });
    if (code !== 0 || !fs.existsSync(path.join(planDir, bedName))) return null;

    // A series film never has dead air the script did not ask for (whole
    // film since build 44), and every film's answer pauses get their gentle
    // dip — music under the child's answer, never silence.
    {
      const until = opts?.fillHoles ? total : opts?.fillHolesUntil ? Math.min(total, opts.fillHolesUntil) : 0;
      // The "same movement" a hole may borrow from: its cue window, cut to
      // one composed movement where the score was through-composed.
      const spans: Span[] = [];
      for (const w of carved) {
        if (w.cue === "quiet") continue;
        if (w.cue === "scored" && through) {
          for (const mv of through) {
            const s = Math.max(w.start, mv.start), e = Math.min(w.end, mv.end);
            if (e - s > 0.5) spans.push({ start: s, end: e });
          }
        } else spans.push({ start: w.start, end: w.end });
      }
      // The rests that are asked for: the pre-climax silences (with the fades
      // into and out of them) and the score plan's written hushes.
      const asked: Span[] = [
        ...carved.filter((w) => w.cue === "quiet").map((q) => ({ start: q.start - 1.6, end: q.end + 1.0 })),
        ...writtenHush((through ?? []).flatMap((mv) => mv.sections ?? [])),
      ];
      const dips = answerPauses(beats, opts?.words).map((p) => ({ start: lead + p.start, end: lead + p.end }));
      let done: Awaited<ReturnType<typeof finishScoreBed>> = null;
      try {
        done = await finishScoreBed(path.join(planDir, bedName), { fill: until ? { asked, spans, until, total } : null, dips });
      } catch (e) {
        console.warn(`[score] bed finishing skipped: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
      }
      if (done?.fills.length) {
        console.log(`[score] filled ${done.fills.length} music hole(s): ${done.fills.map((f) => `${f.start.toFixed(1)}-${f.end.toFixed(1)}s from ${f.from.toFixed(1)}s`).join(", ")}`);
      }
      for (const s of done?.skipped ?? []) console.log(`[score] left ${s.start.toFixed(1)}-${s.end.toFixed(1)}s quiet: ${s.why}`);
      if (done?.dips.length) {
        console.log(`[score] music under ${done.dips.length} answer pause(s), dipped ${PAUSE_DIP_DB} dB: ${done.dips.map((d) => `${d.start.toFixed(1)}-${d.end.toFixed(1)}s`).join(", ")}`);
      }
    }

    // Overlays: miracle stingers where light breaks (and at each climax, right
    // ON the line after its silence), and character motifs at first lines.
    const hits: { wav: string; at: number; vol: number }[] = [];
    // Opening sting: every episode begins with the harp-rush bloom over the
    // title card — a tiny "the lamp is lighting" moment before the story.
    {
      const w = await ensureCue("stinger");
      if (w) hits.push({ wav: w, at: 0.4, vol: 0.75 });
    }
    const sparkleRe = SFX_TRIGGERS.find((t) => t.kind === "sparkle")!.re;
    let lastSting = -999;
    for (const b of beats) {
      if (b.song) continue;
      const at = lead + b.start;
      if ((sparkleRe.test(b.text) || climaxAts.includes(at)) && at - lastSting >= 20) {
        lastSting = at;
        const w = await ensureCue("stinger");
        if (w) hits.push({ wav: w, at, vol: 0.9 });
        if (hits.length >= 6) break;
      }
    }
    // The golden-thread motif: the same five notes every time Naomi looks back
    // ("watch the lamp") and, a little louder, when a promise is kept — so the
    // children learn to hear the thread before they can explain it.
    {
      const w = elCue("thread");
      let lastThread = -999, count = 0;
      for (const b of w ? beats : []) {
        if (b.song) continue;
        const spoken = b.text.replace(/\[\[[\s\S]*?\]\]/g, " ");
        const at = lead + b.start;
        if (!THREAD_RE.test(spoken) || at - lastThread < 40) continue;
        lastThread = at;
        hits.push({ wav: w!, at: at + 0.3, vol: /watch the lamp/i.test(spoken) ? 1.1 : 1.4 });
        if (++count >= 8) break;
      }
    }
    for (const m of motifs ?? []) {
      const w = await ensureCue(`motif_${m.who}`);
      if (w) hits.push({ wav: w, at: lead + m.at, vol: 0.8 });
    }
    if (!hits.length) {
      fs.renameSync(path.join(planDir, bedName), path.join(planDir, "score.wav"));
      return "score.wav";
    }
    const args = ["-y", "-i", bedName];
    for (const h of hits) args.push("-i", h.wav);
    const fc =
      hits.map((h, i) => `[${i + 1}:a]volume=${h.vol},adelay=${Math.round(h.at * 1000)}:all=1[s${i}]`).join(";") +
      `;[0:a]${hits.map((_, i) => `[s${i}]`).join("")}amix=inputs=${hits.length + 1}:duration=first:normalize=0,alimiter=limit=0.95[a]`;
    const mix = await sh("ffmpeg", ["-y", ...args, "-filter_complex", fc, "-map", "[a]", "-c:a", "pcm_s16le", "score.wav"], planDir);
    fs.rmSync(path.join(planDir, bedName), { force: true });
    if (mix !== 0 || !fs.existsSync(path.join(planDir, "score.wav"))) return null;
    return "score.wav";
  } catch {
    return null;
  }
}
