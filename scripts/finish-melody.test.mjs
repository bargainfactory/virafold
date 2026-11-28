// Tests for build 45's melodies (src/lib/server/finish/melody-core.ts): the
// catalogue and its provenance, the synthesis port against the command-line
// tool it was ported from, the fit of a tune to a moment, and the ffmpeg mix
// on a synthetic video with a tone — picture untouched, sound outside the
// moment unchanged, the moment itself louder.
// Run: node --test scripts/finish-melody.test.mjs   (the mix tests need ffmpeg/ffprobe on PATH)
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const M = await import(pathToFileURL(path.resolve(import.meta.dirname, "../src/lib/server/finish/melody-core.ts")).href);
const TOOL = path.resolve(import.meta.dirname, "season2/tools/melodies/tunes.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "melody-test-"));
const haveFf = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const sha = (b) => crypto.createHash("sha1").update(b).digest("hex");
const rms = (a, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
const db = (x) => 20 * Math.log10(Math.max(1e-12, x));

// ───────────────────────────── the catalogue ─────────────────────────────

test("the catalogue is the tunes of tunes.mjs, each with its composer, year, source and public-domain reason", () => {
  const cat = M.catalogue();
  const src = fs.readFileSync(TOOL, "utf8");
  const inTool = [...src.slice(src.indexOf("const TUNES = {")).matchAll(/^  "([a-z-]+)": \{$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(cat.map((t) => t.id).sort(), inTool);
  assert.equal(cat.length, 7);
  for (const t of cat) {
    for (const k of ["title", "part", "composer", "year", "source", "publicDomain"]) assert.ok(String(t[k]).length > 3, `${t.id}.${k}`);
    assert.match(t.publicDomain, /public domain/);
    assert.ok(t.seconds > 10 && t.seconds < 60 && t.notes > 15, `${t.id}: ${t.seconds}s, ${t.notes} notes`);
    assert.ok(M.isTune(t.id));
    // every year the catalogue states is one the tool's own comments cite for that tune
    for (const y of t.year.match(/\d{4}/g)) assert.ok(src.includes(y), `${t.id}: ${y} is not in tunes.mjs`);
    assert.ok(Number(t.year.match(/\d{4}/)[0]) < 1929);
  }
  // composers as the tool names them
  for (const name of ["Franz Gruber", "John Henry Hopkins Jr.", "John Francis Wade", "Monk", "Conrad Kocher"]) {
    assert.ok(src.includes(name) && cat.some((t) => t.composer.includes(name)), name);
  }
  assert.equal(M.isTune("gloria"), false); // gloria.mjs is a different file: not carried
  assert.equal(M.isTune("__proto__"), false);
  assert.equal(M.tuneInfo("nope"), null);
});

test("every tune's notes are the tool's notes, one for one", async () => {
  // The tool only lists its notes when it renders, and its render is slow: run the seven side by side.
  await Promise.all(
    M.catalogue().map(
      (t) =>
        new Promise((resolve, reject) => {
          const p = spawn(process.execPath, [TOOL, t.id, path.join(tmp, `tool-${t.id}.wav`), "--notes"], { stdio: "ignore" });
          p.on("error", reject);
          p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tunes.mjs ${t.id} exited ${code}`))));
        })
    )
  );
  for (const t of M.catalogue()) {
    const wav = path.join(tmp, `tool-${t.id}.wav`);
    const tool = JSON.parse(fs.readFileSync(wav.replace(/\.wav$/, ".notes.json"), "utf8"));
    const ours = M.tuneNotes(t.id);
    assert.deepEqual(ours, tool.notes.map((n) => [n.note, n.units]), t.id);
    assert.equal(ours.length, t.notes);
    // the chords run exactly as long as the melody (the tool refuses a tune where they do not)
    assert.ok(Math.abs(M.tuneChordUnits(t.id) - ours.reduce((s, n) => s + n[1], 0)) < 1e-9, t.id);
    // …at the tool's tempo and in its key
    const fit = M.plainFit(t.id);
    assert.ok(Math.abs(fit.unit - tool.unit) < 1e-12, t.id);
    const played = M.renderTune({ ...fit, repeats: 0, extraNotes: 3, notes: 3 }); // three notes are enough to read the key
    assert.deepEqual(played.notes.map((n) => n.midi), tool.notes.slice(0, 3).map((n) => n.midi), t.id);
  }
});

// ───────────────────────────── the synthesis ─────────────────────────────

test("a rendered tune: 44.1 kHz stereo, the right length, not silent, every note played, the same every time", () => {
  const id = "silent-night";
  const fit = M.plainFit(id);
  const a = M.renderTune(fit);
  assert.equal(a.sampleRate, 44100);
  assert.equal(a.L.length, a.R.length);
  const music = M.tuneNotes(id).reduce((s, n) => s + n[1], 0) * fit.unit; // 36 eighths at 0.6 s
  assert.ok(Math.abs(music - 21.6) < 1e-9);
  assert.ok(Math.abs(a.seconds - (M.LEAD_S + music + M.RING_S)) < 0.001, `${a.seconds}`);
  assert.equal(a.notes.length, M.tuneNotes(id).length);
  assert.equal(a.notes.length, 21);
  assert.ok(Math.abs(a.musicEnd - (M.LEAD_S + music)) < 1e-6);
  // not silent, peak set to 0.8, nothing before the first note, the last chord ringing out
  let peak = 0;
  for (let i = 0; i < a.L.length; i++) peak = Math.max(peak, Math.abs(a.L[i]), Math.abs(a.R[i]));
  assert.ok(Math.abs(peak - 0.8) < 1e-6);
  assert.ok(rms(a.L) > 0.05 && rms(a.R) > 0.05);
  assert.equal(rms(a.L, 0, Math.floor(M.LEAD_S * 44100) - 1), 0);
  assert.ok(rms(a.L, a.L.length - 4410) < 0.001);
  // every note sounds: there is signal in the first tenth of a second of each
  for (const n of a.notes) {
    const s = Math.floor((n.t + 0.02) * 44100);
    assert.ok(rms(a.L, s, s + 4410) > 0.01, `note at ${n.t}s is silent`);
  }
  // deterministic: twice the same bytes
  const b = M.renderTune(fit);
  const wa = M.encodeWav(a.L, a.R);
  assert.equal(sha(wa), sha(M.encodeWav(b.L, b.R)));
  // a well-formed WAV
  assert.equal(wa.toString("latin1", 0, 4), "RIFF");
  assert.equal(wa.toString("latin1", 8, 16), "WAVEfmt ");
  assert.equal(wa.readUInt16LE(22), 2);
  assert.equal(wa.readUInt32LE(24), 44100);
  assert.equal(wa.readUInt16LE(34), 16);
  assert.equal(wa.readUInt32LE(40), a.L.length * 4);
  assert.equal(wa.length, 44 + a.L.length * 4);
  fs.writeFileSync(path.join(tmp, "port-silent-night.wav"), wa);
});

test("the port plays what the command-line tool plays", () => {
  // The tool starts its first note at 0.3 s, the port at LEAD_S: line the two up and compare the waveforms.
  const pcm = (f) => {
    const b = fs.readFileSync(f);
    return new Int16Array(b.buffer, b.byteOffset + 44, (b.length - 44) >> 1);
  };
  const tool = pcm(path.join(tmp, "tool-silent-night.wav"));
  const port = pcm(path.join(tmp, "port-silent-night.wav"));
  const off = 2 * (Math.floor(0.3 * 44100) - Math.floor(M.LEAD_S * 44100));
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i + off < tool.length && i < port.length; i++) {
    ab += tool[i + off] * port[i];
    aa += tool[i + off] ** 2;
    bb += port[i] ** 2;
  }
  const corr = ab / Math.sqrt(aa * bb);
  assert.ok(corr > 0.995, `correlation with the tool's render: ${corr.toFixed(5)}`);
  assert.ok(Math.abs(db(Math.sqrt(bb / aa))) < 0.05, "same level");
});

test("the async render gives the same audio and lets other work run", async () => {
  const fit = M.plainFit("adeste-refrain");
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  const a = await M.renderTuneAsync(fit);
  clearInterval(timer);
  assert.ok(ticks >= 3, `the event loop ran ${ticks} times during the render`);
  const b = M.renderTune(fit);
  assert.equal(sha(M.encodeWav(a.L, a.R)), sha(M.encodeWav(b.L, b.R)));
});

// ───────────────────────────── the fit ─────────────────────────────

test("a tune is fitted to the moment: tempo inside its range, ending before the moment does", () => {
  for (const t of M.catalogue()) {
    const notes = M.tuneNotes(t.id);
    for (let w = M.MIN_WINDOW_S; w <= M.MAX_WINDOW_S; w += 1.5) {
      const f = M.fitTune(t.id, w);
      const tag = `${t.id} in ${w}s: ${JSON.stringify(f)}`;
      assert.ok(f.stretch >= M.FASTEST - 1e-3 && f.stretch <= M.SLOWEST + 1e-3, tag);
      assert.equal(f.notes, f.repeats * notes.length + f.extraNotes, tag);
      assert.ok(f.notes >= 1, tag);
      if (!f.trimmed) {
        // the last note ends with room for the fade
        assert.ok(M.LEAD_S + f.seconds <= w - M.TAIL_S + 0.02, tag);
        // and the moment is filled: no more than a few seconds of nothing at the end (short moments aside)
        if (w >= 30) assert.ok(w - (M.LEAD_S + f.seconds) < 8, tag);
      }
      if (f.extraNotes) {
        // an early stop is the end of a phrase: after a long note, never mid-line
        assert.ok(notes[f.extraNotes - 1][1] >= t.phrase, tag);
        assert.equal(f.endsEarly, true);
      }
    }
  }
  // a moment the length of the tune plays it once, as written
  const once = M.fitTune("silent-night", 21.6 + M.LEAD_S + M.TAIL_S);
  assert.deepEqual([once.repeats, once.extraNotes, once.stretch], [1, 0, 1]);
  // twice as long: twice through
  const twice = M.fitTune("silent-night", 43.2 + M.LEAD_S + M.TAIL_S);
  assert.deepEqual([twice.repeats, twice.extraNotes, twice.stretch], [2, 0, 1]);
  // between the two it either stretches a little or stops at a phrase end — never a tempo outside the range
  const mid = M.fitTune("silent-night", 30);
  assert.ok(mid.repeats === 1 && mid.extraNotes > 0, JSON.stringify(mid));
  assert.throws(() => M.fitTune("nope", 30), /Unknown tune/);
});

test("a fitted render repeats the tune and stops where the fit says", () => {
  const fit = M.fitTune("all-things-bright-refrain", 40);
  const r = M.renderTune(fit);
  assert.equal(r.notes.length, fit.notes);
  assert.ok(Math.abs(r.musicEnd - (M.LEAD_S + fit.seconds)) < 0.02);
  assert.ok(Math.abs(r.seconds - (M.LEAD_S + fit.seconds + M.RING_S)) < 0.02);
  // the second time through is the first again
  const per = M.tuneNotes(fit.tune).length;
  if (fit.repeats >= 2) assert.deepEqual(r.notes.slice(per, 2 * per).map((n) => n.note), r.notes.slice(0, per).map((n) => n.note));
});

test("previews are a few opening phrases, about ten seconds, under 4 MB", async () => {
  for (const t of M.catalogue()) {
    const f = M.previewFit(t.id);
    assert.ok(f.seconds >= 8 && f.seconds <= 20, `${t.id}: ${f.seconds}`);
    assert.ok(f.notes <= t.notes);
  }
  const wav = await M.renderPreviewWav("dix-short");
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.ok(wav.length > 500_000 && wav.length < 4_000_000, `${wav.length} bytes`);
  // through the room: louder than nothing, never over full scale, faded to silence at the end
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) >> 1);
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 20000 && peak <= 32767);
  assert.ok(rms(pcm, pcm.length - 2000) < 60);
});

// ───────────────────────────── the mix ─────────────────────────────

test("the mix arguments: picture copied, film sound at unity, tune delayed to the moment", () => {
  const args = M.mixArgs({ film: "in.mp4", tune: "wet.wav", out: "out.mp4", from: 83.5, gainDb: -6.25, sound: { duration: 600, hasVideo: true, hasAudio: true, sampleRate: 48000, channels: 2 } });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at("-c:v"), "copy");
  assert.equal(at("-c:a"), "aac");
  assert.deepEqual(args.filter((a, i) => args[i - 1] === "-map"), ["0:v:0", "[a]"]);
  const g = at("-filter_complex");
  assert.match(g, /volume=-6\.25dB/);
  assert.match(g, /adelay=83500:all=1/);
  assert.match(g, /amix=inputs=2:duration=first:dropout_transition=0:normalize=0/);
  assert.ok(!/loudnorm|alimiter|acompressor|sidechain/.test(g), "nothing reshapes the film's own sound");
  // with a film level to lean back from: the film's sound is split, one copy only STEERS a compressor on the tune
  const d = M.mixArgs({ film: "in.mp4", tune: "wet.wav", out: "out.mp4", from: 83.5, gainDb: -6.25, duckAt: 0.0794, sound: { duration: 600, hasVideo: true, hasAudio: true, sampleRate: 48000, channels: 2 } });
  const dg = d[d.indexOf("-filter_complex") + 1];
  const parts = dg.split(";");
  assert.equal(parts.length, 4);
  assert.ok(parts[0].startsWith("[0:a:0]") && parts[0].endsWith(",asplit=2[f][k]"), parts[0]); // the film's copy [f] has no filter after the split
  assert.ok(parts[2].startsWith("[t][k]sidechaincompress=threshold=0.0794:ratio=2:") && parts[2].includes("makeup=1") && parts[2].endsWith("[m]"), parts[2]);
  assert.ok(parts[3].startsWith("[f][m]amix="), parts[3]);
  assert.match(dg, /apad=whole_len=28800000/); // the tune padded to the film's length, so the film is never cut short
  assert.equal(args.at(-1), "out.mp4");
  // a mono film stays mono; a film with no sound gets silence to lay the tune on
  assert.match(M.mixArgs({ film: "a", tune: "b", out: "c", from: 0, gainDb: 0, sound: { duration: 10, hasVideo: true, hasAudio: true, sampleRate: 44100, channels: 1 } }).join(" "), /channel_layouts=mono/);
  assert.match(M.mixArgs({ film: "a", tune: "b", out: "c", from: 0, gainDb: 0, sound: { duration: 10, hasVideo: true, hasAudio: false, sampleRate: 48000, channels: 2 } }).join(" "), /anullsrc=r=48000:cl=stereo,atrim=0:10\.000/);
});

const ff = (args, opts = {}) => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1 << 28, ...opts });
  assert.equal(r.status, 0, String(r.stderr));
  return r.stdout;
};
/** The film's sound as mono 48 kHz floats. */
const soundOf = (file) => {
  const b = ff(["-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
  return new Float32Array(b.buffer, b.byteOffset, b.length >> 2);
};
/** A fingerprint of the picture stream exactly as stored (packets copied, not decoded). */
const pictureHash = (file) => String(ff(["-i", file, "-map", "0:v:0", "-c", "copy", "-f", "hash", "-hash", "sha256", "-"])).trim();
const FILM_S = 30;

test("the mix on a film with a tone: picture bit-identical, sound outside the moment unchanged, the moment louder", { skip: !haveFf, timeout: 180_000 }, async () => {
  const film = path.join(tmp, "film.mp4");
  // 30 s of moving picture with a steady 440 Hz tone at about -20 LUFS
  ff(["-f", "lavfi", "-i", `testsrc2=s=640x360:r=30:d=${FILM_S}`, "-f", "lavfi", "-i", `sine=f=440:r=48000:d=${FILM_S}`,
      "-af", "volume=1.25,aformat=channel_layouts=stereo", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", film]);
  const before = fs.readFileSync(film);
  const out = path.join(tmp, "film-melody.mp4");
  const work = path.join(tmp, "work");
  fs.mkdirSync(work);
  const FROM = 8, TO = 22;
  const steps = [];
  const res = await M.mixMelody({ film, out, workDir: work, tune: "silent-night", from: FROM, to: TO, level: "medium", progress: (d, t, note) => steps.push(`${d}/${t} ${note}`) });

  // the original is only read
  assert.equal(sha(fs.readFileSync(film)), sha(before));
  assert.ok(fs.statSync(out).size > 10_000);
  assert.equal(steps.at(-1), "5/5 done");

  // 1. the picture stream is the same packets, bit for bit
  assert.equal(pictureHash(out), pictureHash(film));
  assert.match(pictureHash(film), /^SHA256=[0-9a-f]{64}$/);

  // 2. same length; sound still there
  const a = soundOf(film), b = soundOf(out);
  assert.ok(Math.abs(a.length - b.length) < 4800, `${a.length} vs ${b.length} samples`);
  const S = 48000;
  const seg = (x, from, to) => rms(x, Math.floor(from * S), Math.floor(to * S));
  const diff = new Float32Array(Math.min(a.length, b.length));
  for (let i = 0; i < diff.length; i++) diff[i] = b[i] - a[i];

  // 3. outside the moment the sound is what it was: same level to a tenth of a dB, and the
  //    difference between the two files is at least 30 dB under the film's own sound
  for (const [from, to] of [[0.5, FROM - 0.5], [TO + 0.5, FILM_S - 1]]) {
    const lvl = db(seg(b, from, to)) - db(seg(a, from, to));
    assert.ok(Math.abs(lvl) < 0.1, `level outside the moment moved by ${lvl.toFixed(3)} dB in ${from}-${to}s`);
    const resid = db(seg(diff, from, to)) - db(seg(a, from, to));
    assert.ok(resid < -30, `residual outside the moment is ${resid.toFixed(1)} dB in ${from}-${to}s`);
  }

  // 4. inside the moment there is something new, and it is louder
  const inside = db(seg(diff, FROM + 1, TO - 3)) - db(seg(a, FROM + 1, TO - 3));
  const outside = db(seg(diff, 0.5, FROM - 0.5)) - db(seg(a, 0.5, FROM - 0.5));
  assert.ok(inside > -16 && inside < 0, `the tune sits ${inside.toFixed(1)} dB against the film's sound in the moment`); // under it, and clearly there
  assert.ok(inside - outside > 20, `the moment differs ${(inside - outside).toFixed(1)} dB more than the rest`);
  const louder = db(seg(b, FROM + 1, TO - 3)) - db(seg(a, FROM + 1, TO - 3));
  assert.ok(louder > 0.2, `the moment is ${louder.toFixed(2)} dB louder`);
  // the tune fades in and out: nothing new right at the edges of the moment
  assert.ok(db(seg(diff, FROM - 0.3, FROM)) - db(seg(a, FROM - 0.3, FROM)) < -30);
  assert.ok(db(seg(diff, TO + 0.05, TO + 0.4)) - db(seg(a, TO + 0.05, TO + 0.4)) < -30);

  // 5. what the job reports: the fit, the level it chose, the loudness before and after (re-checked on the new file)
  assert.equal(res.fit.tune, "silent-night");
  assert.ok(M.LEAD_S + res.fit.seconds <= TO - FROM - M.TAIL_S + 0.02);
  assert.ok(Math.abs(res.before.i - -20) < 2.5, `film measured ${res.before.i} LUFS`);
  assert.ok(Math.abs(res.tuneLufs - (res.before.i - M.LEVEL_UNDER.medium)) < 0.2, `tune at ${res.tuneLufs} LUFS`);
  assert.ok(res.after.i !== null && res.after.i >= res.before.i - 0.1 && res.after.i < res.before.i + 1.5, `after ${res.after.i}, before ${res.before.i}`);
  assert.ok(res.after.tp < -1, `true peak after: ${res.after.tp}`);
  assert.equal(res.lowered, false);

  // "soft" sits lower than "medium"
  const out2 = path.join(tmp, "film-soft.mp4");
  const soft = await M.mixMelody({ film, out: out2, workDir: work, tune: "silent-night", from: FROM, to: TO, level: "soft" });
  assert.ok(Math.abs(soft.gainDb - res.gainDb + (M.LEVEL_UNDER.soft - M.LEVEL_UNDER.medium)) < 0.2);
  assert.equal(pictureHash(out2), pictureHash(film));
});

test("a film already at its ceiling: the tune comes down rather than the peaks going up", { skip: !haveFf, timeout: 180_000 }, async () => {
  const film = path.join(tmp, "hot.mp4");
  // a tone peaking at about -1 dBFS: any music added on top would push the peaks over
  ff(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=20", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=20",
      "-af", "volume=7.1,aformat=channel_layouts=stereo", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", film]);
  const work = path.join(tmp, "work-hot");
  fs.mkdirSync(work);
  const out = path.join(tmp, "hot-melody.mp4");
  const res = await M.mixMelody({ film, out, workDir: work, tune: "dix-short", from: 2, to: 18, level: "medium" });
  assert.equal(res.lowered, true, JSON.stringify(res));
  console.log(`    hot film: peak before ${res.before.tp} dBTP, after ${res.after.tp} dBTP; tune gain ${res.gainDb} dB`);
  assert.ok(res.after.tp <= Math.max(-1, res.before.tp + 0.3) + 0.1, `peak before ${res.before.tp}, after ${res.after.tp}`);
  assert.equal(pictureHash(out), pictureHash(film));

  // a film whose sound is at full scale from start to finish has no room at all: refused in words, nothing left behind
  const full = path.join(tmp, "full.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=20", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=20",
      "-af", "volume=10.9,aformat=channel_layouts=stereo", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", full]);
  const out3 = path.join(tmp, "full-melody.mp4");
  await assert.rejects(() => M.mixMelody({ film: full, out: out3, workDir: work, tune: "dix-short", from: 2, to: 18, level: "medium" }), /no room to lay a melody/);
  assert.equal(fs.existsSync(out3), false);
});

test("a film with no sound track gets the tune on silence; bad requests are refused in words", { skip: !haveFf, timeout: 180_000 }, async () => {
  const film = path.join(tmp, "mute.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=16", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", film]);
  const work = path.join(tmp, "work-mute");
  fs.mkdirSync(work);
  const out = path.join(tmp, "mute-melody.mp4");
  const res = await M.mixMelody({ film, out, workDir: work, tune: "we-three-kings", from: 2, to: 14, level: "soft" });
  assert.equal(res.before.i, null);
  assert.equal(pictureHash(out), pictureHash(film));
  const b = soundOf(out);
  assert.ok(rms(b, 4 * 48000, 10 * 48000) > 0.003, "the tune is audible in the moment");
  assert.ok(rms(b, 0, 1.5 * 48000) < 1e-4 && rms(b, 14.5 * 48000, 15.5 * 48000) < 1e-4, "and silent outside it");

  await assert.rejects(() => M.mixMelody({ film, out, workDir: work, tune: "gloria", from: 2, to: 14, level: "soft" }), /not in the catalogue/);
  await assert.rejects(() => M.mixMelody({ film, out, workDir: work, tune: "dix", from: 2, to: 6, level: "soft" }), /at least 8 seconds/);
  await assert.rejects(() => M.mixMelody({ film, out, workDir: work, tune: "dix", from: 14, to: 40, level: "soft" }), /at least 8 seconds/); // only 2 s of it lie inside the video
  await assert.rejects(() => M.mixMelody({ film: path.join(tmp, "nope.mp4"), out, workDir: work, tune: "dix", from: 0, to: 10, level: "soft" }), /could not be read/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ───────────────────────────── the library row ─────────────────────────────

test("the new video's row: the statement in db.ts runs against the real clips table and keeps the original's shape", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/lib/server/db.ts"), "utf8");
  const create = /CREATE TABLE IF NOT EXISTS clips \(([^;]*?)\);/.exec(src);
  assert.ok(create, "db.ts defines the clips table");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE clips (${create[1].replace(/REFERENCES users\(email\) ON DELETE CASCADE/, "")})`);
  for (const m of src.matchAll(/"(ALTER TABLE clips ADD COLUMN [^"]+)"/g)) db.exec(m[1]);
  const fn = src.slice(src.indexOf("export function insertFinishedCopy("));
  const sql = /`(INSERT INTO clips[^`]+)`/.exec(fn);
  assert.ok(sql, "insertFinishedCopy has its INSERT");
  const marks = (sql[1].match(/\?/g) ?? []).length;
  const args = /\.run\(([^;]+)\);/.exec(fn)[1].split(",").length;
  assert.equal(marks, args, "one value for every placeholder");
  db.prepare(sql[1]).run("mel-1", "a@b.c", "Film (with melody)", 0, 0, "Silent Night laid under 3:58–4:50 (soft)", "bold", "bottom", "2026-01-01T00:00:00Z", "en", "landscape", "data/renders/mel-1.mp4", null);
  const row = db.prepare("SELECT * FROM clips WHERE id = 'mel-1'").get();
  assert.equal(row.status, "ready");
  assert.equal(row.kind, "caption"); // a finished video with no edit plan: the render worker never picks it up
  assert.equal(row.orient, "landscape");
  assert.equal(row.output_path, "data/renders/mel-1.mp4");
  assert.equal(row.has_plan, 0);
  assert.equal(row.script, null);
});
