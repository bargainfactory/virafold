// The refrain of the traditional French carol tune "Gloria" (Les anges dans nos campagnes,
// public domain): "Gloria in excelsis Deo", entered note by note and played by a wordless
// choir with harp. Writes gloria-dry.wav (44.1 kHz stereo, 16-bit). Reverb is added by ffmpeg.
import { writeFileSync } from "node:fs";

const SR = 44100;
const BPM = Number(process.argv[2] || 92);
const OUT = process.argv[3] || "gloria-dry.wav";
const Q = 60 / BPM; // one quarter note, seconds

const N = { C3: 48, F2: 41, G2: 43, A2: 45, Bb2: 46, C4: 60, D4: 62, E4: 64, F4: 65, G4: 67, A4: 69, Bb4: 70, C5: 72, D5: 74, F3: 53, G3: 55, A3: 57, Bb3: 58, E3: 52, D3: 50 };
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// [note, length in quarters]
const phraseA = [
  ["C5", 2], ["D5", 0.5], ["C5", 0.5], ["Bb4", 0.5], ["A4", 0.5],
  ["Bb4", 2], ["C5", 0.5], ["Bb4", 0.5], ["A4", 0.5], ["G4", 0.5],
  ["A4", 2], ["Bb4", 0.5], ["A4", 0.5], ["G4", 0.5], ["F4", 0.5],
  ["G4", 1.5], ["C4", 0.5], ["C4", 2],
  ["F4", 1], ["G4", 1], ["A4", 1], ["Bb4", 1],
  ["A4", 2], ["G4", 2],
];
const SHORT = process.argv[4] === "short";
const melody = SHORT ? [...phraseA, ["F4", 4]] : [...phraseA, ...phraseA, ["F4", 4]];

// one chord per half bar (2 quarters): [bass, third/alto, tenor]
const barsA = [
  ["F3", "A3", "C4"], ["F3", "A3", "C4"],
  ["G3", "Bb3", "D4"], ["G3", "Bb3", "D4"],
  ["F3", "A3", "C4"], ["D3", "A3", "D4"],
  ["C3", "G3", "C4"], ["C3", "G3", "E4"],
  ["F3", "A3", "C4"], ["Bb2", "Bb3", "D4"],
  ["C3", "A3", "C4"], ["C3", "G3", "E4"],
];
const chords = SHORT ? [...barsA, ["F2", "A3", "C4"], ["F2", "A3", "C4"]] : [...barsA, ...barsA, ["F2", "A3", "C4"], ["F2", "A3", "C4"]];

const total = melody.reduce((s, n) => s + n[1], 0) * Q + 3.5;
const L = new Float32Array(Math.ceil(total * SR));
const R = new Float32Array(L.length);

// A sung "ah": harmonics shaped by three vowel formants.
function formant(f) {
  const g = (c, w, a) => a * Math.exp(-(((f - c) / w) ** 2));
  return g(750, 260, 1) + g(1180, 300, 0.55) + g(2850, 500, 0.22) + 0.03;
}
function voice(freq, t0, dur, amp, pan, seed, attack = 0.09, release = 0.22) {
  const vibHz = 4.6 + (seed % 7) * 0.13;
  const vibDepth = 0.0045 + (seed % 5) * 0.0006;
  const det = 1 + ((seed % 11) - 5) * 0.0011;
  const nh = Math.min(24, Math.floor(9000 / freq));
  const gains = [];
  for (let h = 1; h <= nh; h++) gains.push(formant(freq * h) / h ** 0.6);
  const s0 = Math.floor(t0 * SR);
  const n = Math.floor((dur + release) * SR);
  let ph = seed * 1.7;
  const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
  for (let i = 0; i < n && s0 + i < L.length; i++) {
    const t = i / SR;
    const vibOn = Math.min(1, t / 0.35);
    const f = freq * det * (1 + vibOn * vibDepth * Math.sin(2 * Math.PI * vibHz * t + seed));
    ph += (2 * Math.PI * f) / SR;
    let v = 0;
    for (let h = 1; h <= nh; h++) v += gains[h - 1] * Math.sin(ph * h);
    let env = Math.min(1, t / attack);
    if (t > dur) env *= Math.max(0, 1 - (t - dur) / release);
    env *= 0.85 + 0.15 * Math.sin(Math.PI * Math.min(1, t / dur)); // gentle swell
    v *= env * amp;
    L[s0 + i] += v * lg;
    R[s0 + i] += v * rg;
  }
}
function harp(freq, t0, amp, pan) {
  const s0 = Math.floor(t0 * SR);
  const n = Math.floor(2.4 * SR);
  const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
  for (let i = 0; i < n && s0 + i < L.length; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += (Math.sin(2 * Math.PI * freq * h * t) / h ** 1.5) * Math.exp(-t * (1.6 + h * 0.9));
    v *= Math.min(1, t / 0.004) * amp;
    L[s0 + i] += v * lg;
    R[s0 + i] += v * rg;
  }
}

// Melody: sopranos (four voices), doubled an octave down by tenors, with a harp on each note.
let t = 0.3;
melody.forEach(([name, len], k) => {
  const f = hz(N[name]);
  const d = len * Q;
  const legato = len <= 0.5 ? 0.05 : 0.09;
  for (let v = 0; v < 4; v++) voice(f, t, d * 0.98, 0.05, 0.2 + v * 0.2, k * 4 + v + 1, legato);
  for (let v = 0; v < 2; v++) voice(f / 2, t, d * 0.98, 0.035, 0.35 + v * 0.3, k * 3 + v + 50, legato);
  harp(f, t, 0.11, 0.5);
  t += d;
});
// Harmony: held chords under the tune, with a soft harp roll at each change.
let tc = 0.3;
chords.forEach((ch, k) => {
  const d = 2 * Q;
  ch.forEach((name, j) => {
    const f = hz(N[name]);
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
console.log(`${OUT}: ${(L.length / SR).toFixed(2)} s at ${BPM} bpm, melody ends at ${(t).toFixed(2)} s`);
