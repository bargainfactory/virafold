// A soft bell shimmer ("jingle") for glad moments: a handful of small tuned bells, struck a few at a
// time, swelling in gently and ringing away. Not a tune and not sleigh bells.
//   node bells.mjs <root> <out.wav> [--seconds=3.2] [--strikes=14] [--seed=1]
// <root> is the key of the carol or score beside it (C, D, Eb, F, F#, G ...): the bells play only
// the five notes of that key's major pentatonic scale (1 2 3 5 6), C6 to E7, so they cannot sour it.
// For a minor key give its relative major (E minor -> G).
// Nothing in it is sudden: the first strikes are the quietest (a 0.9 s swell) and each bell has a
// 6 ms attack. Writes 44.1 kHz stereo, 16-bit, peak at half scale.
// Finish: ffmpeg -i dry.wav -af "highpass=f=400,lowpass=f=9000,aecho=0.8:0.6:90|170:0.3|0.2,
//   afade=t=out:st=<duration-1.2>:d=1.2,volume=<to a true peak of -16 dB>" -ar 48000 out.wav
import { writeFileSync } from "node:fs";

const SR = 44100;
const opt = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? Number(a.split("=")[1]) : d; };
const m = /^([A-G])([#b]?)$/.exec(process.argv[2] || "");
const OUT = process.argv[3];
if (!m || !OUT) { console.error("usage: node bells.mjs <root> <out.wav> [--seconds=3.2] [--strikes=14] [--seed=1]"); process.exit(1); }
const root = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
const SECONDS = opt("seconds", 3.2), STRIKES = opt("strikes", 14);
let seed = opt("seed", 1) * 2654435761 % 4294967296;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

const pitches = [];
for (let n = 84; n <= 100; n++) if ([0, 2, 4, 7, 9].includes(((n - root) % 12 + 12) % 12)) pitches.push(n);
const total = SECONDS + 2.0;
const L = new Float32Array(Math.ceil(total * SR)), R = new Float32Array(L.length);
const PART = [[1, 1, 0.7], [2.76, 0.35, 0.25], [5.4, 0.12, 0.1]]; // ratio, level, decay (s): a small struck bar
const span = SECONDS * 0.7;
const strikes = [];
for (let k = 0; k < STRIKES; k++) {
  const t0 = 0.05 + ((k + rnd() * 0.8) / STRIKES) * span;
  const swell = Math.sin((Math.PI / 2) * Math.min(1, t0 / 0.9)) ** 2 * (1 - 0.6 * Math.max(0, (t0 - 0.9) / (span - 0.9)));
  const note = pitches[Math.floor(rnd() * pitches.length)];
  const amp = (0.35 + 0.65 * rnd()) * Math.max(0.08, swell), pan = 0.2 + 0.6 * rnd();
  strikes.push({ t: +t0.toFixed(3), midi: note });
  const f = 440 * 2 ** ((note - 69) / 12), s0 = Math.floor(t0 * SR), n = Math.floor(1.9 * SR);
  const lg = Math.cos((pan * Math.PI) / 2), rg = Math.sin((pan * Math.PI) / 2);
  for (let i = 0; i < n && s0 + i < L.length; i++) {
    const t = i / SR;
    let v = 0;
    for (const [r, a, tau] of PART) if (f * r < 9000) v += a * Math.sin(2 * Math.PI * f * r * t) * Math.exp(-t / tau);
    v *= Math.min(1, t / 0.006) * amp;
    L[s0 + i] += v * lg; R[s0 + i] += v * rg;
  }
}
let peak = 0;
for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 0.5 / peak;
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
console.log(`bells in ${process.argv[2]}: ${total.toFixed(2)} s, ${STRIKES} strikes from ${strikes[0].t} to ${strikes[STRIKES - 1].t} s, notes ${[...new Set(strikes.map((s) => s.midi))].sort().join(" ")}`);
