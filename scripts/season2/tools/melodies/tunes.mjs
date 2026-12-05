// Public-domain melodies for The Lamp & The Thread, entered note by note and played by a
// wordless choir with harp.
//   node tunes.mjs <tune> <out.wav> [--bpm=N] [--transpose=N] [--melody-only] [--notes]
// Melody: [note, length in units]. Chords: [[bass, alto, tenor], length in units].
//   --bpm=N        units per minute (overrides the tune's `unit`; for 4/4 tunes a unit is a quarter)
//   --transpose=N  semitones (overrides the tune's `transpose`; notes are entered in the source's key)
//   --melody-only  sopranos and harp only: no chords, no octave-down doubling (a stem for pitch detection)
//   --notes        also write <out>.notes.json: every melody note with its start time in the file
// Finish (the S2E01 treatment, used for every tune since):
//   ffmpeg -i dry.wav -af "highpass=f=90,lowpass=f=7500,aecho=0.8:0.7:70|140|260|410:0.35|0.28|0.2|0.14,
//     aecho=0.8:0.6:900:0.18,afade=t=out:st=<duration-2.6>:d=2.4,loudnorm=I=-18:TP=-2" -ar 48000 out.wav
import { writeFileSync } from "node:fs";

const SR = 44100;
const midi = (n) => {
  const m = /^([A-G])([#b]?)(\d)$/.exec(n);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
  return 12 * (Number(m[3]) + 1) + base + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
};
const opt = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}`)); return a === undefined ? undefined : a.includes("=") ? a.split("=")[1] : true; };
let SHIFT = 0; // set below from the tune or --transpose
const hz = (n) => 440 * 2 ** ((midi(n) + SHIFT - 69) / 12);
const rep = (ch, n, len) => Array.from({ length: n }, () => [ch, len]);

const C = ["C3", "G3", "E4"], G7 = ["G2", "G3", "D4"], F = ["F2", "A3", "C4"];
const Em = ["E3", "G3", "B3"], B7 = ["B2", "F#3", "B3"], G = ["G2", "B3", "D4"], D = ["D3", "F#3", "A3"], Am = ["A2", "A3", "C4"], Cg = ["C3", "G3", "C4"];

// ALL THINGS BRIGHT AND BEAUTIFUL, William Henry Monk (1823-1889), tune of 1887 (dated 1885 in
// the 1906 book). Melody entered from two scans of hymnals printed before 1929:
//   The Riverdale Hymn Book (1912) no. 417, "W. H. Monk, 1887" (hymnary.org/hymn/RHB1912/417), and
//   The Sunday School Hymnary (4th ed., 1906) no. 68a, "W. H. Monk, Mus. Doc., 1885" (hymnary.org/hymn/SSH1905/68a).
// Both in D major, 4/4; the verse moves to A major (G sharps; the 1906 book changes key signature).
// Unit = one quarter. Harmony: simple chords on the bass line of the 1906 setting.
// Refrain ("All things bright and beautiful, all creatures great and small, all things wise and
// wonderful, the Lord God made them all"), bars 1-7; bar 8's last note is added by the version.
const ATB_REFRAIN = [
  ["D5", 1], ["F#4", 1], ["G4", 1], ["B4", 1], ["A4", 1.5], ["F#4", 0.5], ["D4", 1], ["F#4", 1],
  ["E4", 1], ["C#5", 1], ["C#5", 1], ["B4", 1], ["A4", 4],
  ["D5", 1], ["F#4", 1], ["G4", 1], ["B4", 1], ["A4", 1.5], ["F#4", 0.5], ["D4", 1], ["B4", 1],
  ["A4", 1], ["D5", 1], ["F#4", 1.5], ["E4", 0.5],
];
const D_ = ["D3", "F#3", "A3"], D6 = ["F#3", "A3", "D4"], GB = ["B2", "G3", "D4"], Em6 = ["E3", "G3", "C#4"], EmT = ["E3", "G3", "B3"];
const Bm = ["B2", "F#3", "B3"], AC = ["C#3", "E3", "A3"], A_ = ["A2", "E3", "A3"], AE = ["E3", "A3", "C#4"], E_ = ["E3", "G#3", "B3"];
const AM = ["A2", "E3", "C#4"], A7 = ["A2", "G3", "C#4"], A7E = ["E3", "G3", "C#4"], A7G = ["G2", "A3", "C#4"], DA = ["A2", "F#3", "D4"];
const ATB_REFRAIN_CH = [
  [D_, 2], [GB, 1], [Em6, 1], [D6, 2], [GB, 1], [Bm, 1],
  [AC, 1], [A_, 1], [AE, 1], [E_, 1], [AM,3], [A7, 1],
  [D6, 1], [D_, 1], [A7E, 1], [A7G, 1], [D6, 2], [GB, 1], [EmT, 1],
  [D6, 1], [GB, 1], [DA, 1.5], [A7, 0.5],
];
// Verse 1 ("Each little flower that opens, each little bird that sings, He made their glowing
// colours, He made their tiny wings"), after its upbeat "Each" (F#4).
const ATB_VERSE = [
  ["E4", 1], ["A4", 1], ["A4", 1.5], ["G#4", 0.5], ["A4", 2], ["A4", 1], ["F#4", 1],
  ["E4", 1], ["A4", 1], ["A4", 1.5], ["G#4", 0.5], ["A4", 3], ["A#4", 1],
  ["B4", 1.5], ["C#5", 0.5], ["D5", 1], ["B4", 1], ["G#4", 2], ["A4", 1], ["F#4", 1],
  ["E4", 1.5], ["F#4", 0.5], ["G#4", 1], ["B4", 1], ["A4", 4],
];
const DD = ["D3", "A3", "D4"], Bm7 = ["B2", "F#3", "D4"], EG = ["G#2", "E3", "B3"], Fm = ["F#2", "F#3", "C#4"], E7 = ["E3", "B3", "D4"];
const F7 = ["F#3", "C#4", "E4"], BmD = ["D3", "F#3", "B3"], E7b = ["E3", "G#3", "D4"];
const ATB_VERSE_CH = [
  [AC, 1], [AM,1], [Bm7, 1.5], [EG, 0.5], [AM,3], [DD, 1],
  [AC, 1], [Fm, 1], [AE, 1.5], [E7, 0.5], [AM,3], [F7, 1],
  [Bm7, 2], [Bm, 1], [BmD, 1], [E7, 2], [Fm, 1], [DD, 1],
  [AE, 2], [E7, 1], [E7b, 1], [AM,3], [A7, 1],
];

// DIX, Conrad Kocher (1786-1872), "Treuer Heiland, wir sind hier" (Stimmen aus dem Reiche Gottes,
// 1838), abridged by W. H. Monk (1823-1889) for Hymns Ancient and Modern (1861): the tune of
// "As with gladness men of old" and "For the beauty of the earth". Melody and parts entered from
// The English Hymnal (1906) no. 39 as transcribed by the Open Hymnal Project (openhymnal.org,
// public domain), checked note by note against the scan of Services for Congregational Worship
// (1914) no. 13 (hymnary.org/hymn/SCWI1914/13, printed in A). G major, 4/4. Unit = one quarter.
// Chords are the 1906 bass, alto and tenor, beat by beat.
const DIX_A = [
  ["G4", 1], ["F#4", 0.5], ["G4", 0.5], ["A4", 1], ["G4", 1], ["C5", 1], ["C5", 1], ["B4", 2],
  ["E4", 1], ["F#4", 1], ["G4", 1], ["E4", 1], ["D4", 1], ["D4", 1], ["D4", 2],
];
const DIX_A_CH = [
  [["G3", "D4", "B3"], 1], [["A3", "D4", "C4"], 0.5], [["G3", "D4", "B3"], 0.5], [["F#3", "D4", "A3"], 1], [["G3", "D4", "B3"], 1],
  [["E3", "C4", "G3"], 1], [["F#3", "D4", "A3"], 1], [["G3", "D4", "G3"], 2],
  [["C3", "E4", "G3"], 1], [["C3", "D4", "A3"], 1], [["B2", "D4", "G3"], 1], [["C3", "C4", "G3"], 1],
  [["D3", "B3", "G3"], 1], [["D3", "A3", "F#3"], 1], [["G2", "B3", "G3"], 2],
];
// Last phrase pair ("Lord of all, to Thee we raise / This our hymn of grateful praise"); the final
// G4 is added by the version.
const DIX_B = [
  ["B4", 1], ["A4", 1], ["G4", 1], ["B4", 1], ["D5", 1.5], ["C5", 0.5], ["B4", 2],
  ["E4", 1], ["F#4", 1], ["G4", 1], ["C5", 1], ["B4", 1], ["A4", 1],
];
const DIX_B_CH = [
  [["G3", "D4", "G3"], 1], [["F#3", "D4", "D4"], 0.5], [["F#3", "D4", "C4"], 0.5], [["G3", "D4", "B3"], 1], [["G3", "D4", "G3"], 1],
  [["F#3", "D4", "A3"], 1], [["D3", "D4", "F#3"], 1], [["G3", "D4", "G3"], 2],
  [["C3", "E4", "G3"], 1], [["C3", "D4", "A3"], 1], [["B2", "D4", "G3"], 1], [["E3", "C4", "G3"], 1],
  [["D3", "D4", "G3"], 1], [["D3", "D4", "F#3"], 0.5], [["D3", "C4", "F#3"], 0.5],
];

// ---- S2E01 Christmas carols (2026-11-28). Melodies entered from the Open Hymnal Project's ABC
// transcriptions (openhymnal.org, public domain; the hymnal each was taken from is named below) and
// checked against a second source where one is named. The chords are plain triads written for this
// tool on the source's bass line; they are not a copy of any hymnal's four-part setting.
const K = {
  F: ["F2", "A3", "C4"], Fo: ["F2", "F3", "C4"], Fc: ["C3", "F3", "A3"], C: ["C3", "G3", "E4"], C7: ["C3", "G3", "Bb3"],
  Bb: ["Bb2", "F3", "D4"], Gm: ["G2", "Bb3", "D4"], Dmaj: ["D3", "F#3", "A3"],
  Em: ["E3", "G3", "B3"], G: ["G2", "B3", "D4"], Cmaj: ["C3", "G3", "E4"], Am: ["A2", "A3", "C4"], Bm: ["B2", "F#3", "D4"],
  D: ["D3", "F#3", "A3"], D6: ["F#3", "A3", "D4"], DA: ["A2", "F#3", "D4"], Gb: ["B2", "G3", "D4"], A: ["A2", "E3", "C#4"], A7: ["A2", "G3", "C#4"],
};
// MUELLER ("Away in a Manger"), James R. Murray, 1887 (Dainty Songs for Little Lads and Lasses,
// Cincinnati 1887). From Hymnal for American Youth (1919) no. 84 via openhymnal.org; the same notes
// as the score in Wikipedia's "Away in a Manger". F major, 3/4. Unit = one quarter.
// Bars 1-4 ("Away in a manger, no crib for a bed") and bars 9-12 are the same notes.
const MUE_A = [["C5", 1.5], ["Bb4", 0.5], ["A4", 1], ["A4", 1.5], ["G4", 0.5], ["F4", 1], ["F4", 1], ["E4", 1], ["D4", 1], ["C4", 2]];
const MUE_B = [["C4", 1], ["C4", 1.5], ["D4", 0.5], ["C4", 1], ["C4", 1], ["G4", 1], ["E4", 1], ["D4", 1], ["C4", 1], ["F4", 1], ["A4", 2]];
const MUE_C = [["C4", 1], ["Bb4", 1.5], ["A4", 0.5], ["G4", 1], ["A4", 1], ["G4", 1], ["F4", 1], ["G4", 1], ["D4", 1], ["E4", 1]];
const MUE_A_CH = [[K.F, 3], [K.F, 3], [K.Bb, 3], [K.F, 2]];
const MUE_B_CH = [[K.F, 1], [K.C7, 3], [K.C, 3], [K.F, 3], [K.F, 2]];
const MUE_C_CH = [[K.F, 1], [K.C7, 3], [K.F, 3], [K.Bb, 2], [K.C, 1]];
// IN DULCI JUBILO ("Good Christian Men, Rejoice"), German, 14th century (Leipzig University ms. 1305,
// c. 1400; printed by Klug, 1533). Melody read from the page scan of the Psalter Hymnal (1987) no. 355
// (hymnary.org page PsH/458), which agrees with hymnary.org's incipit for the tune (11134 56551 13456)
// and with the outline of Bach's BWV 368 soprano. F major, 6/8. Unit = one eighth.
const IDJ_1 = [["F4", 1], ["F4", 2], ["F4", 1], ["A4", 2], ["Bb4", 1], ["C5", 2], ["D5", 1], ["C5", 2], ["C5", 1], ["F4", 2], ["F4", 1], ["A4", 2], ["Bb4", 1], ["C5", 2], ["D5", 1], ["C5", 3]];
const IDJ_2 = [["C5", 2], ["D5", 1], ["C5", 2], ["Bb4", 1], ["A4", 2], ["G4", 1], ["F4", 3], ["G4", 2], ["G4", 1], ["A4", 2], ["G4", 1], ["F4", 2], ["G4", 1], ["A4", 3]];
const IDJ_3 = [["C5", 2], ["D5", 1], ["C5", 2], ["Bb4", 1], ["A4", 2], ["G4", 1], ["F4", 2], ["F4", 1], ["G4", 2], ["G4", 1], ["A4", 2], ["G4", 1], ["F4", 2], ["G4", 1], ["A4", 3]];
const IDJ_4 = [["D4", 2], ["D4", 1], ["E4", 2], ["E4", 1], ["F4", 3], ["C5", 3], ["A4", 2], ["A4", 1], ["G4", 2], ["G4", 1], ["F4", 6]];
const IDJ_1_CH = [[K.F, 1], [K.F, 6], [K.F, 3], [K.C, 3], [K.F, 6], [K.F, 3], [K.C, 3]];
const IDJ_2_CH = [[K.F, 3], [K.C7, 3], [K.F, 6], [K.C, 6], [K.F, 6]];
const IDJ_4_CH = [[K.Bb, 3], [K.C, 3], [K.F, 6], [K.F, 3], [K.C, 3], [K.F, 6]];
// VENI EMMANUEL ("O Come, O Come, Emmanuel"), 15th-century French processional, published by
// Thomas Helmore in The Hymnal Noted (1851-54). From the Common Service Book (1917) no. 1 via
// openhymnal.org; the same pitches as the score in Wikipedia's "O Come, O Come, Emmanuel".
// E minor, 4/4. Unit = one quarter.
const VEN_1 = [["E4", 1], ["G4", 1], ["B4", 1], ["B4", 1], ["B4", 1], ["A4", 1], ["C5", 1], ["B4", 1], ["A4", 1], ["G4", 3]];
const VEN_2 = [["A4", 1], ["B4", 1], ["G4", 1], ["E4", 1], ["G4", 1], ["A4", 1], ["F#4", 1], ["E4", 1], ["D4", 1], ["E4", 3]];
const VEN_R = [["D5", 1], ["D5", 3], ["B4", 1], ["B4", 3], ["B4", 1], ["A4", 1], ["C5", 1], ["B4", 1], ["A4", 1], ["G4", 3], ["A4", 1],
  ["B4", 1], ["G4", 1], ["E4", 1], ["G4", 1], ["A4", 1], ["F#4", 1], ["E4", 1], ["D4", 1], ["E4", 4]];
const VEN_1_CH = [[K.Em, 1], [K.Em, 2], [K.G, 2], [K.Cmaj, 1], [K.Am, 1], [K.G, 1], [K.D, 1], [K.G, 3]];
const VEN_2_CH = [[K.D, 1], [K.G, 2], [K.Cmaj, 1], [K.G, 1], [K.Am, 2], [K.Em, 1], [K.Bm, 1], [K.Em, 3]];
const VEN_R_CH = [[K.G, 1], [K.D, 3], [K.Em, 1], [K.Bm, 3], [K.G, 1], [K.Cmaj, 1], [K.Am, 1], [K.G, 1], [K.D, 1], [K.G, 3], [K.D, 1],
  [K.G, 2], [K.Cmaj, 1], [K.G, 1], [K.Am, 2], [K.Em, 1], [K.Bm, 1], [K.Em, 4]];
// ST. LOUIS ("O Little Town of Bethlehem"), Lewis H. Redner, 1868. From The Chapel Hymnal (1898)
// no. 76 via openhymnal.org; the same notes as the score in Wikipedia's "O Little Town of Bethlehem".
// F major, 4/4. Unit = one quarter. Lines 1 and 2 of four.
const STL_1 = [["A4", 1], ["A4", 1], ["A4", 1], ["G#4", 1], ["A4", 1], ["C5", 1], ["Bb4", 1], ["D4", 1], ["G4", 1], ["F4", 1], ["E4", 0.5], ["F4", 0.5], ["G4", 1], ["C4", 1]];
const STL_2 = [["A4", 1], ["A4", 1], ["A4", 1], ["D5", 1], ["C5", 1], ["C5", 1], ["Bb4", 1], ["D4", 1], ["G4", 1], ["F4", 1], ["E4", 0.5], ["F4", 0.5], ["A4", 1], ["G4", 1], ["F4", 4]];
const STL_1_CH = [[K.F, 1], [K.Fo, 4], [K.F, 1], [K.Bb, 3], [K.Fc, 2], [K.C7, 2]];
const STL_2_CH = [[K.F, 1], [K.Fo, 2], [K.Dmaj, 2], [K.Gm, 4], [K.Fc, 2], [K.C7, 2], [K.F, 4]];
// THE FIRST NOEL, English traditional (Sandys, Christmas Carols Ancient and Modern, 1833). From The
// Methodist Sunday School Hymnal (1911) no. 66 via openhymnal.org. D major, 3/4. Unit = one quarter.
// First line of the verse ("The first Noel the angel did say was to certain poor shepherds in
// fields as they lay"); like every line of this tune it ends on the third of the key.
const FNO_1 = [["F#4", 0.5], ["E4", 0.5], ["D4", 1.5], ["E4", 0.5], ["F#4", 0.5], ["G4", 0.5], ["A4", 2], ["B4", 0.5], ["C#5", 0.5],
  ["D5", 1], ["C#5", 1], ["B4", 1], ["A4", 2], ["B4", 0.5], ["C#5", 0.5], ["D5", 1], ["C#5", 1], ["B4", 1],
  ["A4", 1], ["B4", 1], ["C#5", 1], ["D5", 1], ["A4", 1], ["G4", 1], ["F#4", 3]];
const FNO_1_CH = [[K.D, 1], [K.D, 2], [K.Bm, 1], [K.A, 3], [K.D6, 2], [K.Gb, 1], [K.D, 2], [K.G, 1], [K.D6, 2], [K.Em, 1],
  [K.D6, 1], [K.G, 1], [K.A, 1], [K.D, 1], [K.DA, 1], [K.A7, 1], [K.D, 3]];
// ANTIOCH ("Joy to the World"), arranged by Lowell Mason, 1836 ("from Handel"). From Lutheran
// Worship (1982) no. 53 via openhymnal.org; the same pitches as Mason's Modern Psalmist (1839) no. 144
// as given in Wikipedia's "Joy to the World", except that "King" is one bar shorter (the usual hymnal
// form) and the first note of the last "and heaven" is the low D, not F sharp. D major, 2/4.
// Unit = one quarter.
const ANT_1 = [["D5", 1], ["C#5", 0.75], ["B4", 0.25], ["A4", 1.5], ["G4", 0.5], ["F#4", 1], ["E4", 1], ["D4", 1.5], ["A4", 0.5],
  ["B4", 1.5], ["B4", 0.5], ["C#5", 1.5], ["C#5", 0.5]];
const ANT_2 = [["D5", 1.5], ["D5", 0.5], ["D5", 0.5], ["C#5", 0.5], ["B4", 0.5], ["A4", 0.5], ["A4", 0.75], ["G4", 0.25], ["F#4", 0.5], ["D5", 0.5],
  ["D5", 0.5], ["C#5", 0.5], ["B4", 0.5], ["A4", 0.5], ["A4", 0.75], ["G4", 0.25], ["F#4", 0.5], ["F#4", 0.5],
  ["F#4", 0.5], ["F#4", 0.5], ["F#4", 0.5], ["F#4", 0.25], ["G4", 0.25], ["A4", 1.5], ["G4", 0.25], ["F#4", 0.25],
  ["E4", 0.5], ["E4", 0.5], ["E4", 0.5], ["E4", 0.25], ["F#4", 0.25], ["G4", 1.5], ["F#4", 0.25], ["E4", 0.25],
  ["D4", 0.5], ["D5", 1], ["B4", 0.5], ["A4", 0.75], ["G4", 0.25], ["F#4", 0.5], ["G4", 0.5], ["F#4", 1], ["E4", 1], ["D4", 3]];
const ANT_1_CH = [[K.D, 2], [K.D, 1.5], [K.G, 0.5], [K.DA, 1], [K.A, 1], [K.D, 2], [K.G, 2], [K.A, 2]];
const ANT_2_CH = [...rep(K.D, 7, 2), [K.A, 2], [K.A7, 2], [K.D, 1.5], [K.G, 0.5], [K.D, 1.5], [K.G, 0.5], [K.DA, 1], [K.A7, 1], [K.D, 3]];

const TUNES = {
  // Stille Nacht (Franz Gruber, 1818), C major, 6/8. Unit = one eighth note.
  // "Silent night, holy night, all is calm, all is bright ... sleep in heavenly peace."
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
  // "O come, let us adore Him (x3), Christ the Lord."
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
  // S1E05 defaults: F major (+3 from the printed D) on the GATHERING score (A minor with B flat
  // and G sharp; F major holds all of it but the G sharp), locked to its 128 bpm march.
  // Every note as printed except the last, held one beat longer.
  // Full: refrain, verse 1, refrain (as the 1894/1906 books direct: refrain after the verse).
  "all-things-bright": {
    unit: 60 / 128, transpose: 3,
    melody: [...ATB_REFRAIN, ["D4", 3], ["F#4", 1], ...ATB_VERSE, ...ATB_REFRAIN, ["D4", 4]],
    chords: [...ATB_REFRAIN_CH, [D_, 3], [DD, 1], ...ATB_VERSE_CH, ...ATB_REFRAIN_CH, [D_, 4]],
  },
  // Short: the refrain alone ("All things bright and beautiful ... the Lord God made them all").
  "all-things-bright-refrain": {
    unit: 60 / 128, transpose: 3,
    melody: [...ATB_REFRAIN, ["D4", 4]],
    chords: [...ATB_REFRAIN_CH, [D_, 4]],
  },
  // S1E05 defaults: G major as printed (the PROMISE score is an A-E drone with C, B, G, D: the
  // notes of G major). Every note as printed except the last, held one beat longer.
  // Full: all six lines (A A B), 80 bpm (two beats to the score's three at 120).
  "dix": {
    unit: 60 / 80, transpose: 0,
    melody: [...DIX_A, ...DIX_A, ...DIX_B, ["G4", 3]],
    chords: [...DIX_A_CH, ...DIX_A_CH, ...DIX_B_CH, [["G2", "B3", "G3"], 3]],
  },
  // Short: first and last line pairs (A B), 96 bpm, so it fits from the bow to the CLOSE cue.
  "dix-short": {
    unit: 60 / 96, transpose: 0,
    melody: [...DIX_A, ...DIX_B, ["G4", 3]],
    chords: [...DIX_A_CH, ...DIX_B_CH, [["G2", "B3", "G3"], 3]],
  },
  // ---- S2E01 Christmas carols (2026-11-28); sources and dates with the note lists above.
  // Away in a Manger: all sixteen bars; the last note is held one beat longer than printed.
  "away-in-a-manger": {
    unit: 60 / 96,
    melody: [["C5", 1], ...MUE_A, ...MUE_B, ["C5", 1], ...MUE_A, ...MUE_C, ["F4", 3]],
    chords: [[K.F, 1], ...MUE_A_CH, ...MUE_B_CH, [K.F, 1], ...MUE_A_CH, ...MUE_C_CH, [K.F, 3]],
  },
  // Short: bars 9-16 as printed ("[The stars in the sky...] the little Lord Jesus asleep on the hay");
  // bars 9-12 are the same notes as "Away in a manger, no crib for a bed".
  "away-in-a-manger-short": {
    unit: 60 / 96,
    melody: [["C5", 1], ...MUE_A, ...MUE_C, ["F4", 3]],
    chords: [[K.F, 1], ...MUE_A_CH, ...MUE_C_CH, [K.F, 3]],
  },
  // Incipit: the first line alone ("Away in a manger, no crib for a bed"), left open on its low C.
  "away-in-a-manger-incipit": {
    unit: 60 / 96,
    melody: [["C5", 1], ...MUE_A.slice(0, -1), ["C4", 3]],
    chords: [[K.F, 1], [K.F, 3], [K.F, 3], [K.Bb, 3], [K.F, 3]],
  },
  // In dulci jubilo: all sixteen bars, dotted quarter = 66.
  "in-dulci-jubilo": {
    unit: 60 / 198,
    melody: [...IDJ_1, ...IDJ_2, ...IDJ_3, ...IDJ_4],
    chords: [...IDJ_1_CH, ...IDJ_2_CH, ...IDJ_2_CH, ...IDJ_4_CH],
  },
  // Short: bars 1-4 and 13-16 ("Good Christian men, rejoice with heart and soul and voice ...
  // Christ is born today! Christ is born today!").
  "in-dulci-jubilo-short": {
    unit: 60 / 198,
    melody: [...IDJ_1, ...IDJ_4],
    chords: [...IDJ_1_CH, ...IDJ_4_CH],
  },
  // Veni Emmanuel for the carpenter's dream: lines 1-2 ("O come, O come, Emmanuel, and ransom captive
  // Israel"), then the refrain ("Rejoice! Rejoice! Emmanuel shall come to thee, O Israel").
  // The refrain's first note is 24 units in.
  "veni-emmanuel": {
    unit: 60 / 96,
    melody: [...VEN_1, ...VEN_2, ...VEN_R],
    chords: [...VEN_1_CH, ...VEN_2_CH, ...VEN_R_CH],
  },
  // O Little Town of Bethlehem: lines 1-2 ("... how still we see thee lie; above thy deep and
  // dreamless sleep the silent stars go by"), which end on the keynote.
  "o-little-town": {
    unit: 60 / 92,
    melody: [...STL_1, ["A4", 3], ...STL_2],
    chords: [...STL_1_CH, [K.F, 3], ...STL_2_CH],
  },
  // Line 1 alone, if the road pictures are too short for two lines.
  "o-little-town-line1": {
    unit: 60 / 92,
    melody: [...STL_1, ["A4", 4]],
    chords: [...STL_1_CH, [K.F, 4]],
  },
  "first-noel-line1": { unit: 60 / 104, melody: FNO_1, chords: FNO_1_CH },
  // Joy to the World: the whole tune; the last note is held one beat longer than printed.
  "joy-to-the-world": {
    unit: 60 / 100,
    melody: [...ANT_1, ...ANT_2],
    chords: [...ANT_1_CH, ...ANT_2_CH],
  },
  // Short: "Joy to the world, the Lord is come! Let earth receive her King", ending on the high keynote.
  "joy-to-the-world-short": {
    unit: 60 / 100,
    melody: [...ANT_1, ["D5", 3]],
    chords: [...ANT_1_CH, [K.D, 3]],
  },
};

const name = process.argv[2];
const OUT = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : `${name}-dry.wav`;
const T = TUNES[name];
if (!T) { console.error("tunes: " + Object.keys(TUNES).join(", ")); process.exit(1); }
const U = opt("bpm") ? 60 / Number(opt("bpm")) : T.unit;
SHIFT = opt("transpose") !== undefined ? Number(opt("transpose")) : T.transpose || 0;
const MELODY_ONLY = !!opt("melody-only");
const mu = T.melody.reduce((s, n) => s + n[1], 0), cu = T.chords.reduce((s, n) => s + n[1], 0);
if (Math.abs(mu - cu) > 1e-6) { console.error(`melody ${mu} units, chords ${cu} units — they must match`); process.exit(1); }

const total = mu * U + 3.8;
const L = new Float32Array(Math.ceil(total * SR));
const R = new Float32Array(L.length);

function formant(f) {
  const g = (c, w, a) => a * Math.exp(-(((f - c) / w) ** 2));
  return g(750, 260, 1) + g(1180, 300, 0.55) + g(2850, 500, 0.22) + 0.03;
}
function voice(freq, t0, dur, amp, pan, seed, attack = 0.09, release = 0.22) {
  const vibHz = 4.6 + (seed % 7) * 0.13, vibDepth = 0.0045 + (seed % 5) * 0.0006, det = 1 + ((seed % 11) - 5) * 0.0011;
  const nh = Math.min(24, Math.floor(9000 / freq));
  const gains = [];
  for (let h = 1; h <= nh; h++) gains.push(formant(freq * h) / h ** 0.6);
  const s0 = Math.floor(t0 * SR), n = Math.floor((dur + release) * SR);
  let ph = seed * 1.7;
  const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
  for (let i = 0; i < n && s0 + i < L.length; i++) {
    const t = i / SR;
    const f = freq * det * (1 + Math.min(1, t / 0.35) * vibDepth * Math.sin(2 * Math.PI * vibHz * t + seed));
    ph += (2 * Math.PI * f) / SR;
    let v = 0;
    for (let h = 1; h <= nh; h++) v += gains[h - 1] * Math.sin(ph * h);
    let env = Math.min(1, t / attack);
    if (t > dur) env *= Math.max(0, 1 - (t - dur) / release);
    env *= 0.85 + 0.15 * Math.sin(Math.PI * Math.min(1, t / dur));
    v *= env * amp;
    L[s0 + i] += v * lg; R[s0 + i] += v * rg;
  }
}
function harp(freq, t0, amp, pan) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(2.4 * SR);
  const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
  for (let i = 0; i < n && s0 + i < L.length; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += (Math.sin(2 * Math.PI * freq * h * t) / h ** 1.5) * Math.exp(-t * (1.6 + h * 0.9));
    v *= Math.min(1, t / 0.004) * amp;
    L[s0 + i] += v * lg; R[s0 + i] += v * rg;
  }
}

let t = 0.3;
const notes = [];
T.melody.forEach(([n, len], k) => {
  const f = hz(n), d = len * U, att = d < 0.4 ? 0.05 : 0.09;
  notes.push({ t: +t.toFixed(4), dur: +d.toFixed(4), note: n, midi: midi(n) + SHIFT, units: len });
  for (let v = 0; v < 4; v++) voice(f, t, d * 0.98, 0.05, 0.2 + v * 0.2, k * 4 + v + 1, att);
  if (!MELODY_ONLY) for (let v = 0; v < 2; v++) voice(f / 2, t, d * 0.98, 0.035, 0.35 + v * 0.3, k * 3 + v + 50, att);
  harp(f, t, 0.11, 0.5);
  t += d;
});
let tc = 0.3;
if (!MELODY_ONLY) T.chords.forEach(([ch, len], k) => {
  const d = len * U;
  ch.forEach((n, j) => {
    const f = hz(n);
    for (let v = 0; v < 2; v++) voice(f, tc, d * 0.99, j === 0 ? 0.04 : 0.028, 0.15 + j * 0.3 + v * 0.1, k * 5 + j * 2 + v + 200, 0.14, 0.3);
    harp(f, tc + j * 0.045, 0.05, 0.25 + j * 0.25);
  });
  tc += d;
});

let peak = 0;
for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 0.8 / peak;
const pcm = Buffer.alloc(44 + L.length * 4);
pcm.write("RIFF", 0); pcm.writeUInt32LE(36 + L.length * 4, 4); pcm.write("WAVEfmt ", 8);
pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22);
pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 4, 28); pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34);
pcm.write("data", 36); pcm.writeUInt32LE(L.length * 4, 40);
for (let i = 0; i < L.length; i++) {
  pcm.writeInt16LE(Math.round(L[i] * g * 32767), 44 + i * 4);
  pcm.writeInt16LE(Math.round(R[i] * g * 32767), 46 + i * 4);
}
writeFileSync(OUT, pcm);
if (opt("notes")) writeFileSync(OUT.replace(/\.wav$/i, "") + ".notes.json", JSON.stringify({ tune: name, unit: U, transpose: SHIFT, notes }, null, 1));
console.log(`${name}: ${(L.length / SR).toFixed(2)} s, melody ends at ${t.toFixed(2)} s` + (SHIFT ? `, transposed ${SHIFT > 0 ? "+" : ""}${SHIFT}` : "") + `, ${(60 / U).toFixed(1)} units/min`);
