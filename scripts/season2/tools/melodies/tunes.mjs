// Public-domain melodies for The Lamp & The Thread, entered note by note and played by a
// wordless choir with harp.   node tunes.mjs <tune> <out.wav>
// Melody: [note, length in units]. Chords: [[bass, alto, tenor], length in units].
import { writeFileSync } from "node:fs";

const SR = 44100;
const midi = (n) => {
  const m = /^([A-G])([#b]?)(\d)$/.exec(n);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
  return 12 * (Number(m[3]) + 1) + base + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
};
const hz = (n) => 440 * 2 ** ((midi(n) - 69) / 12);
const rep = (ch, n, len) => Array.from({ length: n }, () => [ch, len]);

const C = ["C3", "G3", "E4"], G7 = ["G2", "G3", "D4"], F = ["F2", "A3", "C4"];
const Em = ["E3", "G3", "B3"], B7 = ["B2", "F#3", "B3"], G = ["G2", "B3", "D4"], D = ["D3", "F#3", "A3"], Am = ["A2", "A3", "C4"], Cg = ["C3", "G3", "C4"];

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
};

const name = process.argv[2];
const OUT = process.argv[3] || `${name}-dry.wav`;
const T = TUNES[name];
if (!T) { console.error("tunes: " + Object.keys(TUNES).join(", ")); process.exit(1); }
const U = T.unit;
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
T.melody.forEach(([n, len], k) => {
  const f = hz(n), d = len * U, att = d < 0.4 ? 0.05 : 0.09;
  for (let v = 0; v < 4; v++) voice(f, t, d * 0.98, 0.05, 0.2 + v * 0.2, k * 4 + v + 1, att);
  for (let v = 0; v < 2; v++) voice(f / 2, t, d * 0.98, 0.035, 0.35 + v * 0.3, k * 3 + v + 50, att);
  harp(f, t, 0.11, 0.5);
  t += d;
});
let tc = 0.3;
T.chords.forEach(([ch, len], k) => {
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
console.log(`${name}: ${(L.length / SR).toFixed(2)} s, melody ends at ${t.toFixed(2)} s`);
