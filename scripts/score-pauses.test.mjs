// Unit tests for build 44's score rules (src/lib/server/music.ts): pause scenes
// are decided by their OWN words, the music plays under them with a gentle
// dip, and music holes are filled over the whole film — including where two
// composed movements meet — while asked-for rests are kept.
// Run: node --test scripts/score-pauses.test.mjs   (needs ffmpeg on PATH for the last test)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// music.ts keeps its cue library under process.cwd()/data/music: work in a scratch folder.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "score-test-"));
process.chdir(tmp);
const M = await import(pathToFileURL(path.resolve(import.meta.dirname, "../src/lib/server/music.ts")).href);

const SR = 8000;

test("a pause scene is one whose own spoken words ask for the answer", () => {
  assert.equal(M.isPauseLine("[curious] Who has to DUCK to fit through the door? Shout it out!"), true);
  assert.equal(M.isPauseLine("Every kind, two by two! Say it with me: two by two!"), true);
  assert.equal(M.isPauseLine("Quiz time! How many? I'll wait."), true);
  assert.equal(M.isPauseLine("[giggles] Penguins! And behind them, polar bears from the snow!"), false);
  assert.equal(M.isPauseLine("[excited] EIGHT! Two, four, six, eight!"), false);
  // a direction is never heard: its words make no pause
  assert.equal(M.isPauseLine("[[THE ARK: the children shout it out together.]] The door waited."), false);
});

test("answer pauses: the long gap of each pause scene, never its neighbour's", () => {
  // S1E05 #43 / #44: "Black and white... waddle, waddle... who is it? Shout it out!" then "Penguins!"
  const beats = [
    { text: "Black and white... waddle, waddle... who is it? Shout it out!", start: 0, dur: 9.7 },
    { text: "[giggles] Penguins! And behind them, polar bears!", start: 9.7, dur: 6.0 },
    { text: "Sing it!", start: 15.7, dur: 3, song: true },
  ];
  const words = [
    { s: 0.2, e: 1.0 }, { s: 1.1, e: 2.8 }, // black and white…
    { s: 4.1, e: 4.9 }, // waddle (1.3 s dramatic pause before)
    { s: 6.2, e: 6.9 }, { s: 6.9, e: 7.0 }, // who is it? shout it out! (1.3 s pause before)
    { s: 10.0, e: 10.8 }, { s: 11.0, e: 14.9 }, // the neighbour, its own 0.8 s tail
  ];
  const p = M.answerPauses(beats, words);
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.equal(p[0].beat, 0);
  assert.ok(Math.abs(p[0].start - 7.0) < 1e-9 && Math.abs(p[0].end - 9.7) < 1e-9);
  // dramatic pauses (< 1.8 s) keep their music; no words → the scene's last 2.5 s
  const q = M.answerPauses([{ text: "Got it? Shout it out!", start: 10, dur: 7 }], null);
  assert.deepEqual(q.map((x) => [x.start, x.end]), [[14.5, 17]]);
  // a sung call never holds
  assert.equal(M.answerPauses([{ text: "Say it with me!", start: 0, dur: 4, song: true }], []).length, 0);
});

test("the dip is gentle (-9 dB), ramps in and out, and is never silence", () => {
  const n = SR * 10;
  const pcm = new Int16Array(n * 2).fill(10000);
  const merged = M.dipPcm(pcm, SR, 2, [{ start: 4, end: 7 }, { start: 6.5, end: 7.5 }]);
  assert.equal(merged.length, 1, "overlapping windows dip once");
  const at = (t) => pcm[Math.round(t * SR) * 2];
  assert.equal(at(3.9), 10000);
  assert.ok(Math.abs(20 * Math.log10(at(5.5) / 10000) - M.PAUSE_DIP_DB) < 0.05, `centre ${at(5.5)}`);
  assert.ok(at(4.2) > at(5.5) && at(4.2) < 10000, "a ramp, not a step");
  assert.equal(at(7.6), 10000);
  assert.ok(Math.min(...pcm.subarray(4 * SR * 2, 8 * SR * 2)) > 3000, "never silence");
});

test("written hushes are where the score plan put them", () => {
  const h = M.writtenHush([
    { styles: ["near silence", "one clear high harp note", "then the melody rising"], start: 100, end: 130 },
    { styles: ["lively wedding dance", "hand drums"], start: 130, end: 200 },
    { styles: ["a warm tune", "then a hush over a sleeping baby"], start: 200, end: 240 },
  ]);
  assert.deepEqual(h, [{ start: 100, end: 112 }, { start: 218, end: 240 }]);
});

// Levels in 0.5 s windows: the score at -29 dBFS, with holes.
const levelsWith = (len, holes, fades = []) => {
  const L = Array.from({ length: len * 2 }, () => -29);
  for (const [a, b, db] of fades) for (let k = a * 2; k < b * 2; k++) L[k] = db;
  for (const [a, b] of holes) for (let k = a * 2; k < b * 2; k++) L[k] = -110;
  return L;
};

test("a hole straddling the join of two movements is filled from the movement it starts in", () => {
  // movement 0 dies at 212 (a fade 210-212, silence to its end at 217); movement 1 starts at 217 but is silent to 218
  const levels = levelsWith(400, [[212, 218]], [[210, 212, -48]]);
  const r = M.planHoleFills(levels, 0.5, { asked: [], spans: [{ start: 0, end: 217 }, { start: 217, end: 400 }], total: 400 });
  assert.equal(r.holes.length, 1);
  assert.equal(r.fills.length, 1, JSON.stringify(r));
  const f = r.fills[0];
  assert.equal(f.start, 210, "widened over the fade that dies into it");
  assert.equal(f.end, 218);
  assert.ok(f.from >= 0 && f.from + f.srcLen <= 217, "borrowed from movement 0 itself");
  assert.ok(f.from + f.srcLen <= f.start - 0.4 + 1e-9, "the music just before it");
});

test("a short gap is left alone; a 1.5 s one is filled; asked rests, the entry and the ending are kept", () => {
  const levels = levelsWith(300, [[0, 1.5], [50, 51], [80, 81.5], [120, 124], [296, 300]]);
  const r = M.planHoleFills(levels, 0.5, {
    asked: [{ start: 118, end: 126 }], // a pre-climax rest with its fades
    spans: [{ start: 0, end: 300 }],
    total: 300,
  });
  assert.deepEqual(r.fills.map((f) => [f.start, f.end]), [[80, 81.5]]);
  assert.deepEqual(r.skipped.map((s) => s.why).sort(), ["the music's ending", "the music's entry"]);
});

test("a hole whose movement has no stretch long enough loops the nearest clean run", () => {
  // span 100-130: clean 100-104, hole 104-126, clean 126-130
  const levels = levelsWith(200, [[104, 126]]);
  const r = M.planHoleFills(levels, 0.5, { asked: [], spans: [{ start: 0, end: 100 }, { start: 100, end: 130 }, { start: 130, end: 200 }], total: 200 });
  assert.equal(r.fills.length, 1, JSON.stringify(r));
  const f = r.fills[0];
  assert.ok(f.srcLen < f.end - f.start, "looped");
  assert.ok(f.from >= 100 && f.from + f.srcLen <= 104 + 1e-9, "from its own movement, just before");
});

test("applied fills cross-fade the borrowed music in at full level", () => {
  const n = SR * 20;
  const pcm = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) pcm[i * 2] = pcm[i * 2 + 1] = Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / SR));
  for (let i = 12 * SR; i < 15 * SR; i++) pcm[i * 2] = pcm[i * 2 + 1] = 0; // a 3 s hole
  const levels = M.pcmLevels(pcm, SR, 2, 0.5);
  const r = M.planHoleFills(levels, 0.5, { asked: [], spans: [{ start: 0, end: 20 }], total: 20 });
  assert.equal(r.fills.length, 1);
  M.applyHoleFills(pcm, SR, 2, r.fills);
  const after = M.pcmLevels(pcm, SR, 2, 0.5);
  const median = [...after].sort((a, b) => a - b)[after.length >> 1];
  for (let k = 22; k < 32; k++) assert.ok(after[k] > median - 3, `window ${k * 0.5}s at ${after[k].toFixed(1)} dB`);
});

const ffmpegOk = spawnSync("ffmpeg", ["-version"]).status === 0;

test("buildScore: music under the pause scene and its neighbour, the join gap filled", { skip: !ffmpegOk && "no ffmpeg" }, async () => {
  // Two composed movements: ONE+TWO (0-220 s) and THREE (220-330 s); the first dies 5 s before its end.
  const dir = path.join(tmp, "plan");
  fs.mkdirSync(path.join(dir, "songs"), { recursive: true });
  const plan = { global: ["lyre"], negative: [], sections: { ONE: ["a warm tune"], TWO: ["a bright tune"], THREE: ["a calm tune"] } };
  fs.writeFileSync(path.join(dir, "songs", "score-plan.json"), JSON.stringify(plan));
  const mk = (k, secs, freq, silentTail) => {
    const start = secs[0][1], end = secs[secs.length - 1][2], len = end - start;
    const wav = path.join(dir, "songs", `scored_${k}.wav`);
    const af = `volume=0.06${silentTail ? `,volume=enable='gte(t,${len - silentTail})':volume=0` : ""}`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=44100:duration=${len}`, "-af", af, "-ac", "2", "-c:a", "pcm_s16le", wav]);
    assert.equal(r.status, 0, String(r.stderr));
    const sections = secs.map(([name, s0, e0]) => ({ name, styles: plan.sections[name], start: s0, end: e0 }));
    const sig = sections.map((x) => `${x.name}|${x.styles.join(",")}`).join(";") + "#" + plan.global.join(",");
    fs.writeFileSync(path.join(dir, "songs", `scored_${k}.json`), JSON.stringify({ sig, len, start, end, sections }));
  };
  mk(0, [["ONE", 0, 110], ["TWO", 110, 220]], 330, 5);
  mk(1, [["THREE", 220, 330]], 440, 0);
  const beats = [
    { text: "[[THE HILL: wide. Music: ONE.]] Once upon a time.", start: 0, dur: 100 },
    { text: "[curious] Who is it? Shout it out!", start: 100, dur: 6 },
    { text: "[giggles] Penguins!", start: 106, dur: 4 },
    { text: "[[THE VALLEY: wide. Music: TWO.]] And on they went.", start: 110, dur: 110 },
    { text: "[[THE SEA: wide. Music: THREE.]] The sea.", start: 220, dur: 110 },
  ];
  const words = [{ s: 100.2, e: 102.9 }, { s: 106.2, e: 107.5 }];
  const out = await M.buildScore(dir, beats, 330, 0, 0, [], null, { fillHoles: true, words });
  assert.equal(out, "score.wav");
  const buf = fs.readFileSync(path.join(dir, "score.wav"));
  let o = 12;
  while (buf.toString("ascii", o, o + 4) !== "data") o += 8 + buf.readUInt32LE(o + 4);
  const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + o + 8, buf.byteOffset + buf.length - ((buf.length - o - 8) % 2)));
  const lv = M.pcmLevels(pcm, 44100, 2, 0.5);
  const at = (t) => lv[Math.floor(t * 2)];
  const full = at(50);
  assert.ok(full > -60, `the score plays (a sine at 1/8 x 0.06) (${full.toFixed(1)} dB)`);
  assert.ok(Math.abs(at(101.5) - full) < 1, "music under the call itself");
  const dip = at(104.5) - full;
  assert.ok(dip < -7 && dip > -11, `a gentle dip across the answer pause (${dip.toFixed(1)} dB)`);
  assert.ok(Math.abs(at(108) - full) < 1, "the neighbour scene keeps its music");
  for (const t of [215.5, 217, 218.5, 219.5]) assert.ok(at(t) > full - 6, `the join gap is filled at ${t}s (${at(t).toFixed(1)} dB)`);
});
