// Tests for build 45's quality check (src/lib/server/finish/quality-core.ts):
// the parsing and thresholds on canned ffmpeg/ffprobe output, then the whole
// job on small synthetic videos — one clean, one with a silent gap, one with
// black bars drawn into the picture, and one each for the other faults.
// Run: node --test scripts/finish-quality.test.mjs   (the second half needs ffmpeg/ffprobe on PATH)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const load = (rel) => import(pathToFileURL(path.resolve(import.meta.dirname, rel)).href);
const Q = await load("../src/lib/server/finish/quality-core.ts");
const LB = await load("../src/lib/server/letterbox.ts");

const byId = (checks, id) => checks.find((c) => c.id === id);

// ───────────────────────────── parsing ─────────────────────────────

test("blackdetect, freezedetect and silencedetect lines become time ranges", () => {
  const log = [
    "[Parsed_blackdetect_3 @ 000001] black_start:8 black_end:10 black_duration:2",
    "[Parsed_freezedetect_4 @ 000002] lavfi.freezedetect.freeze_start: 22.8",
    "[Parsed_freezedetect_4 @ 000002] lavfi.freezedetect.freeze_duration: 5.4",
    "[Parsed_freezedetect_4 @ 000002] lavfi.freezedetect.freeze_end: 28.2",
    "[Parsed_blackdetect_3 @ 000001] black_start:31.5 black_end:33.25 black_duration:1.75",
    "[Parsed_freezedetect_4 @ 000002] lavfi.freezedetect.freeze_start: 50",
    "[Parsed_silencedetect_0 @ 000003] silence_start: 4.019161",
    "[Parsed_silencedetect_0 @ 000003] silence_end: 7.499932 | silence_duration: 3.480771",
    "[Parsed_silencedetect_0 @ 000003] silence_start: 58.5",
  ].join("\n");
  assert.deepEqual(Q.parseBlackdetect(log), [{ from: 8, to: 10 }, { from: 31.5, to: 33.25 }]);
  // a freeze (or a silence) still running when the film ends runs to the end
  assert.deepEqual(Q.parseFreezedetect(log, 60), [{ from: 22.8, to: 28.2 }, { from: 50, to: 60 }]);
  assert.deepEqual(Q.parseSilencedetect(log, 60), [{ from: 4.019161, to: 7.499932 }, { from: 58.5, to: 60 }]);
  assert.deepEqual(Q.parseBlackdetect("nothing here"), []);
});

const EBU = `[Parsed_ebur128_1 @ 000001314aac17c0] Summary:

  Integrated loudness:
    I:         -16.0 LUFS
    Threshold: -26.4 LUFS

  Loudness range:
    LRA:         4.7 LU
    Threshold: -36.4 LUFS
    LRA low:   -19.1 LUFS
    LRA high:  -14.4 LUFS

  True peak:
    Peak:       -1.0 dBFS
`;
const ASTATS = `[Parsed_astats_2 @ 01] Channel: 1
[Parsed_astats_2 @ 01] Peak level dB: -9.000000
[Parsed_astats_2 @ 01] Overall
[Parsed_astats_2 @ 01] DC offset: 0.000002
[Parsed_astats_2 @ 01] Peak level dB: -1.042307
[Parsed_astats_2 @ 01] RMS level dB: -34.371573
[Parsed_astats_2 @ 01] Flat factor: 0.000000
[Parsed_astats_2 @ 01] Peak count: 2.000000
`;

test("the loudness summary and the sample statistics are read from the end of the log", () => {
  assert.deepEqual(Q.parseEbur128("I: -3.0 LUFS (a per-frame line)\n" + EBU), { i: -16, lra: 4.7, tp: -1 });
  // digital silence: the meter sits on its floor and the peak is -inf
  const silent = EBU.replace("-16.0 LUFS", "-70.0 LUFS").replace("-1.0 dBFS", "-inf dBFS");
  assert.deepEqual(Q.parseEbur128(silent), { i: null, lra: 4.7, tp: null });
  assert.deepEqual(Q.parseEbur128(""), { i: null, lra: null, tp: null });
  assert.deepEqual(Q.parseAstats(ASTATS), { peakDb: -1.042307, flat: 0 });
});

test("blur readings, keyframes, the probe and the sampled frame formats", () => {
  const blur = [
    "[Parsed_metadata_7 @ 01] frame:0    pts:0       pts_time:0",
    "[Parsed_metadata_7 @ 01] lavfi.blur=4.551353",
    "[Parsed_metadata_7 @ 01] frame:8    pts:8       pts_time:8",
    "[Parsed_metadata_7 @ 01] lavfi.blur=nan",
    "[Parsed_metadata_7 @ 01] frame:11   pts:11      pts_time:11.5",
    "[Parsed_metadata_7 @ 01] lavfi.blur=35.845684",
  ].join("\r\n");
  assert.deepEqual(Q.parseBlur(blur), [{ t: 0, blur: 4.551353 }, { t: 11.5, blur: 35.845684 }]); // a flat frame has no reading

  const kf = Q.parseKeyframes("0.000000,K__\n0.033333,___\n8.333333,K__\n4.166667,K_D\n\n");
  assert.deepEqual(kf, { keyframes: [0, 4.166667, 8.333333], packets: 4 });

  const info = Q.parseProbe(
    JSON.stringify({
      streams: [
        { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, r_frame_rate: "30/1", avg_frame_rate: "30000/1001", pix_fmt: "yuv420p", sample_aspect_ratio: "1:1", duration: "537.100000" },
        { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, duration: "537.173" },
      ],
      format: { duration: "537.173000" },
    })
  );
  assert.equal(info.video.width, 1920);
  assert.equal(info.video.fps, 30);
  assert.ok(Math.abs(info.video.avgFps - 29.97) < 0.001);
  assert.equal(info.audio.sampleRate, 48000);
  assert.equal(info.duration, 537.173);
  assert.deepEqual(Q.parseProbe("not json"), { duration: 0, video: null, audio: null });

  const frames = Q.parseFrameFormats(
    JSON.stringify({
      frames: [
        { pts_time: "8.3", width: 1920, height: 1080, pix_fmt: "yuvj420p", color_range: "pc", color_space: "bt470bg" },
        { pts_time: "0.0", width: 1920, height: 1080, pix_fmt: "yuv420p", color_range: "tv", color_space: "bt709" },
        { pts_time: "0.0", width: 1920, height: 1080, pix_fmt: "yuv420p", color_range: "tv", color_space: "bt709" },
        { pts_time: "16.6", width: 1920, height: 1080, pix_fmt: "yuv420p" },
      ],
    })
  );
  assert.deepEqual(frames.map((f) => [f.t, f.pixFmt, f.range]), [[0, "yuv420p", "tv"], [8.3, "yuvj420p", "pc"], [16.6, "yuv420p", "unknown"]]);
});

// ───────────────────────────── thresholds ─────────────────────────────

const video = (o = {}) => ({ width: 1920, height: 1080, fps: 30, avgFps: 30, pixFmt: "yuv420p", sar: "1:1", duration: 60, codec: "h264", rotation: 0, ...o });
const audio = (o = {}) => ({ sampleRate: 48000, channels: 2, duration: 60, codec: "aac", ...o });

test("size, shape and frame rate against 1920x1080 / 1080x1920", () => {
  const st = (v) => Object.fromEntries(Q.formatChecks({ duration: 60, video: v, audio: audio() }).map((c) => [c.id, c.status]));
  assert.deepEqual(st(video()), { size: "pass", fps: "pass" });
  assert.deepEqual(st(video({ width: 1080, height: 1920 })), { size: "pass", fps: "pass" });
  assert.deepEqual(st(video({ width: 3840, height: 2160 })), { size: "pass", fps: "pass" });
  // a phone video stored sideways with a rotation flag is a vertical video
  assert.deepEqual(st(video({ rotation: 90 })), { size: "pass", fps: "pass" });
  assert.equal(st(video({ width: 1280, height: 720 })).size, "warn");
  assert.equal(st(video({ width: 640, height: 360 })).size, "fail");
  assert.equal(st(video({ width: 1080, height: 1080 })).size, "warn"); // square: platforms add bars
  assert.equal(st(video({ width: 1440, height: 1080, sar: "4:3" })).size, "warn"); // stretched pixels
  assert.equal(st(video({ fps: 12, avgFps: 12 })).fps, "fail");
  assert.equal(st(video({ fps: 20, avgFps: 20 })).fps, "warn");
  assert.equal(st(video({ fps: 120, avgFps: 120 })).fps, "warn");
  assert.equal(st(video({ fps: 30, avgFps: 24.1 })).fps, "warn"); // variable rate
  assert.equal(st(video({ fps: 30, avgFps: 29.97 })).fps, "pass");
  // the small one points at the Sharpen tool
  const small = byId(Q.formatChecks({ duration: 60, video: video({ width: 1280, height: 720 }), audio: null }), "size");
  assert.equal(small.fix.tool, "sharpen");
  assert.equal(Q.formatChecks({ duration: 60, video: null, audio: audio() })[0].status, "fail");
});

test("black: fades at the ends and dips between scenes are not holes", () => {
  assert.equal(Q.blackCheck([], 60).status, "pass");
  assert.equal(Q.blackCheck([{ from: 0, to: 1.2 }, { from: 58.4, to: 60 }], 60).status, "pass"); // fade in, fade out
  assert.equal(Q.blackCheck([{ from: 30, to: 30.6 }], 60).status, "pass"); // a dip to black
  const hole = Q.blackCheck([{ from: 0, to: 1 }, { from: 20, to: 22 }], 60);
  assert.equal(hole.status, "warn");
  assert.deepEqual(hole.times, [{ from: 20, to: 22 }]);
  assert.equal(Q.blackCheck([{ from: 20, to: 24 }], 60).status, "fail");
  assert.equal(Q.blackCheck([{ from: 0, to: 6 }], 60).status, "warn"); // six black seconds before anything happens
  assert.equal(Q.blackCheck([{ from: 0, to: 60 }], 60).detail, "finish.quality.d.blackAll");
});

test("frozen picture: long holds only, and never the black stretches", () => {
  assert.equal(Q.freezeCheck([{ from: 10, to: 14 }], [], 60).status, "pass"); // a 4 s title card
  const f = Q.freezeCheck([{ from: 10, to: 14 }, { from: 30, to: 41.5 }], [], 60);
  assert.equal(f.status, "warn");
  assert.deepEqual(f.times, [{ from: 30, to: 41.5 }]);
  assert.equal(f.params.s, 11.5);
  // black frames are also "frozen": they are reported once, as black
  assert.equal(Q.freezeCheck([{ from: 20, to: 27 }], [{ from: 20, to: 27 }], 60).status, "pass");
  assert.equal(Q.freezeCheck([{ from: 0, to: 60 }], [], 60).detail, "finish.quality.d.freezeAll");
});

test("softness: stretches with times, pointing at Sharpen; one soft sample alone is not a stretch", () => {
  const at = (vals) => vals.map((blur, k) => ({ t: k * 2, blur }));
  assert.equal(Q.softCheck(at([4, 5, 4, 6, 5]), 2, 10).status, "pass");
  assert.equal(Q.softCheck(at([4, 5, 12, 6, 5]), 2, 10).status, "pass"); // a dissolve
  const s = Q.softCheck(at([4, 5, 12, 13, 5, 4, 4, 30]), 2, 16);
  assert.equal(s.status, "warn"); // softness never fails a film by itself
  assert.deepEqual(s.times, [{ from: 3, to: 7 }, { from: 13, to: 15 }]);
  assert.deepEqual(s.fix, { key: "finish.quality.f.sharpen", tool: "sharpen" });
  const all = Q.softCheck(at([14, 15, 13, 14, 16]), 2, 10);
  assert.equal(all.detail, "finish.quality.d.softAll");
  assert.equal(all.times, undefined);
});

test("colour format: one from start to finish, or a fault with the place it changes", () => {
  const f = (t, o = {}) => ({ t, width: 1920, height: 1080, pixFmt: "yuv420p", range: "tv", space: "bt709", transfer: "bt709", primaries: "bt709", ...o });
  assert.equal(Q.colourCheck([f(0), f(10), f(20)]).status, "pass");
  const mixed = Q.colourCheck([f(0), f(10), f(20, { pixFmt: "yuvj420p", range: "pc" }), f(30, { pixFmt: "yuvj420p", range: "pc" })]);
  assert.equal(mixed.status, "fail");
  assert.deepEqual(mixed.times, [{ from: 10, to: 20 }]);
  assert.match(mixed.params.what, /pixel format/);
  assert.match(mixed.params.what, /range/);
  // a missing label beside a stated one is worth a look, not two encodings
  assert.equal(Q.colourCheck([f(0), f(10, { range: "unknown" })]).status, "warn");
  // a size that changes mid-stream is a fault too
  assert.equal(Q.colourCheck([f(0), f(10, { width: 1280, height: 720 })]).status, "fail");
});

test("bars: none, some scenes (with times), or the whole film", () => {
  const s = (t, lb) => ({ t, top: lb ? 130 : 0, bottom: lb ? 130 : 0, height: 1080, letterboxed: lb });
  assert.equal(Q.barsCheck([0, 5, 10, 15].map((t) => s(t, false)), 5, 20).status, "pass");
  const some = Q.barsCheck([s(0, false), s(5, true), s(10, true), s(15, false), s(20, false), s(25, false), s(30, false), s(35, false), s(40, false), s(45, false)], 5, 50);
  assert.equal(some.status, "warn");
  assert.deepEqual(some.times, [{ from: 2.5, to: 12.5 }]);
  assert.equal(some.params.pct, 24);
  const all = Q.barsCheck([0, 5, 10, 15].map((t) => s(t, true)), 5, 20);
  assert.equal(all.status, "fail");
  assert.equal(all.detail, "finish.quality.d.barsAll");
});

test("sound: -14 LUFS and -1 dBTP with a tolerance, clipping, silent gaps, length", () => {
  const info = { duration: 60, video: video(), audio: audio() };
  const run = (loud, extra = {}) =>
    Object.fromEntries(Q.soundChecks(extra.info ?? info, { loud, stats: extra.stats ?? { peakDb: loud.tp, flat: 0 }, silence: extra.silence ?? [] }).map((c) => [c.id, c]));
  let r = run({ i: -14.3, lra: 5, tp: -1.2 });
  assert.deepEqual(Object.values(r).map((c) => c.status), ["pass", "pass", "pass", "pass", "pass"]);
  assert.equal(run({ i: -16, lra: 5, tp: -1 }).loudness.status, "pass"); // inside the tolerance
  r = run({ i: -17.5, lra: 5, tp: -3 });
  assert.equal(r.loudness.status, "warn");
  assert.equal(r.loudness.detail, "finish.quality.d.loudQuiet");
  assert.equal(r.loudness.params.by, 3.5);
  assert.equal(run({ i: -23, lra: 5, tp: -6 }).loudness.status, "fail");
  r = run({ i: -9.8, lra: 5, tp: -0.4 });
  assert.equal(r.loudness.detail, "finish.quality.d.loudLoud");
  assert.equal(r.peak.status, "warn");
  assert.equal(r.clipping.status, "pass"); // hot, but not over
  r = run({ i: -4.1, lra: 1, tp: 6 });
  assert.equal(r.clipping.status, "fail");
  assert.equal(r.clipping.detail, "finish.quality.d.clipOver");
  assert.equal(run({ i: -12, lra: 1, tp: 0 }, { stats: { peakDb: 0, flat: 14.2 } }).clipping.detail, "finish.quality.d.clipFlat");

  r = run({ i: -14, lra: 5, tp: -1 }, { silence: [{ from: 4, to: 7.5 }, { from: 20, to: 21.2 }] });
  assert.equal(r.silence.status, "warn");
  assert.deepEqual(r.silence.times, [{ from: 4, to: 7.5 }]); // under two seconds is a breath
  assert.equal(r.silence.fix.tool, "melodies");
  assert.equal(run({ i: -14, lra: 5, tp: -1 }, { silence: [{ from: 10, to: 22 }] }).silence.status, "fail");

  r = run({ i: -14, lra: 5, tp: -1 }, { info: { duration: 61.4, video: video({ duration: 60.2 }), audio: audio({ duration: 61.4 }) } });
  assert.equal(r.length.status, "warn");
  assert.equal(r.length.detail, "finish.quality.d.lengthSoundLong");
  assert.equal(run({ i: -14, lra: 5, tp: -1 }, { info: { duration: 60, video: video(), audio: audio({ duration: 55 }) } }).length.status, "fail");

  // no sound track, and a silent one
  assert.equal(Q.soundChecks({ duration: 60, video: video(), audio: null }, null)[0].detail, "finish.quality.d.noSound");
  assert.equal(run({ i: null, lra: null, tp: null }, { stats: { peakDb: null, flat: null } }).loudness.detail, "finish.quality.d.loudSilent");
});

test("captions against the script: a count and the first differences", () => {
  const script = Q.scriptTokens([
    "[[Palette: torch-gold. A tall king walks toward us.]] A battle. A rescue in the dead of night.",
    "[excited] Little ones! The stars are out — who lights the lamp? WE light the lamp!",
    "Abram was 75, and his brand-new tent stood by the oaks.",
  ]);
  assert.equal(script[0], "A");
  assert.ok(!script.join(" ").includes("Palette") && !script.join(" ").includes("excited"));
  const words = (s) => s.split(/\s+/).map((w, k) => ({ w, s: k * 0.5 }));

  // the script's own words, however they are cased, punctuated or split
  let c = Q.compareCaptions(script, words("A BATTLE. A RESCUE IN THE DEAD OF NIGHT. LITTLE ONES! THE STARS ARE OUT WHO LIGHTS THE LAMP? WE LIGHT THE LAMP! ABRAM WAS 75, AND HIS BRAND NEW TENT STOOD BY THE OAKS."));
  assert.equal(c.missing + c.extra, 0);
  assert.equal(Q.captionCheck(c).status, "pass");
  assert.equal(c.scriptWords, 35);

  // what recognition used to do: "lamp" heard as "lamb", a number spelled out, a line dropped
  c = Q.compareCaptions(script, words("A battle. A rescue in the dead of night. Little ones! The stars are out who lights the lamb? Abram was seventy five and his brand new tent stood by the oaks."));
  assert.equal(c.compared, true);
  assert.deepEqual(c.diffs.map((d) => [d.script, d.caption]), [["lamp? WE light the lamp!", "lamb?"], ["75,", "seventy five"]]);
  assert.equal(c.missing, 6);
  assert.equal(c.extra, 3);
  const chk = Q.captionCheck(c);
  assert.equal(chk.status, "fail"); // nine words off in a 35-word script: a whole line is gone
  assert.match(chk.params.first, /“75,” → “seventy five”/);
  assert.equal(chk.times.length, 2);

  // "lamplighters" against "lamp lighters" is the same letters: not a difference
  c = Q.compareCaptions(["Gather", "close,", "lamplighters!"], words("Gather close, lamp lighters!"));
  assert.equal(c.missing + c.extra, 0);

  // far off the script fails; nothing to compare is said, not guessed
  c = Q.compareCaptions(script, words("something else entirely was captioned over this whole film by mistake"));
  assert.equal(Q.captionCheck(c).status, "fail");
  assert.equal(Q.captionCheck(Q.compareCaptions(script, [])).detail, "finish.quality.d.captionsNone");
});

test("sampling scales with the film: whole decode up to 20 minutes, keyframes beyond", () => {
  const every = (gap, D) => Array.from({ length: Math.floor(D / gap) }, (_, k) => k * gap);
  const short = Q.samplingPlan(90, every(2, 90));
  assert.equal(short.mode, "all");
  assert.equal(short.freezeMin, 5);
  assert.equal(short.softFrames, 45);
  const nine = Q.samplingPlan(540, every(8.33, 540));
  assert.equal(nine.mode, "all");
  assert.equal(nine.softFrames, 120); // capped: the work stops growing with the film
  assert.equal(nine.barFrames, 90);
  assert.equal(nine.formatPoints.length, 36);
  const long = Q.samplingPlan(3000, every(2, 3000));
  assert.equal(long.mode, "keyframes");
  assert.equal(long.step, 2);
  assert.equal(long.blackMin, 3);
  assert.equal(long.freezeMin, 6);
  assert.equal(long.formatPoints.length, 40);
  // a long file with almost no keyframes is decoded whole after all — nothing is refused
  assert.equal(Q.samplingPlan(3000, [0, 1500]).mode, "all");
  assert.equal(Q.samplingPlan(3, []).softFrames, 8);
});

test("the report: counts, verdict and a one-line summary", () => {
  const c = (id, status) => ({ id, group: "picture", label: "l", status, detail: "d" });
  const file = { size: 1, mtimeMs: 2, duration: 3 };
  const samp = { mode: "all", step: 0.2, softFrames: 8, barFrames: 8 };
  assert.equal(Q.buildReport([c("a", "pass"), c("b", "pass")], file, samp, {}).verdict, "ready");
  const look = Q.buildReport([c("a", "pass"), c("b", "warn")], file, samp, {});
  assert.equal(look.verdict, "look");
  assert.deepEqual(look.counts, { pass: 1, warn: 1, fail: 0 });
  const fix = Q.buildReport([c("a", "fail"), c("b", "warn"), c("c", "pass")], file, samp, {});
  assert.equal(fix.verdict, "fix");
  assert.match(fix.summary, /Worth fixing first: 1 problem and 1 smaller thing\./);
});

// ───────────────────────────── the whole job on synthetic videos ─────────────────────────────

const haveFf = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quality-test-"));
const ff = (args) => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};
/** A sine at this level reads about -14 LUFS with peaks near -10 dBFS. */
const TONE = "sine=f=440:r=48000";
const LEVEL = "volume=2.47";
const make = (name, { vf = "null", af = LEVEL, size = "1920x1080", d = 8, extra = [] } = {}) => {
  const out = path.join(tmp, name);
  ff(["-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=${d}`, "-f", "lavfi", "-i", `${TONE}:d=${d}`, "-vf", vf, "-af", af,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest", ...extra, out]);
  return out;
};
const analyze = (file, more = {}) => Q.analyzeFile(file, { detectBars: LB.detectLetterbox, ...more });
const statuses = (r) => Object.fromEntries(r.checks.map((c) => [c.id, c.status]));

test("a clean video passes every check and is ready to publish", { skip: !haveFf }, async () => {
  const r = await analyze(make("clean.mp4"));
  assert.deepEqual(statuses(r), {
    size: "pass", fps: "pass", colour: "pass", bars: "pass", black: "pass", freeze: "pass", soft: "pass",
    loudness: "pass", peak: "pass", clipping: "pass", silence: "pass", length: "pass",
  });
  assert.equal(r.verdict, "ready");
  assert.equal(r.sampling.mode, "all");
  assert.ok(Math.abs(r.file.duration - 8) < 0.2);
  assert.equal(r.file.size, fs.statSync(path.join(tmp, "clean.mp4")).size);
  assert.ok(Math.abs(r.measured.sound.loud.i - -14) < 2, `measured ${r.measured.sound.loud.i} LUFS`);
});

test("a silent gap is found, with its times, and nothing else is blamed", { skip: !haveFf }, async () => {
  const r = await analyze(make("gap.mp4", { d: 16, af: `${LEVEL},volume=enable='between(t,6,9.5)':volume=0` }));
  const s = statuses(r);
  assert.equal(s.silence, "fail"); // 3.5 s of a 16 s video is more than a fifth of it
  const gap = byId(r.checks, "silence");
  assert.equal(gap.times.length, 1);
  assert.ok(Math.abs(gap.times[0].from - 6) < 0.15 && Math.abs(gap.times[0].to - 9.5) < 0.15, JSON.stringify(gap.times));
  assert.equal(gap.fix.tool, "melodies");
  for (const id of ["size", "fps", "colour", "bars", "black", "freeze", "soft", "peak", "clipping", "length"]) assert.equal(s[id], "pass", id);
  assert.equal(r.verdict, "fix");
});

test("black bars drawn into the picture are found, and nothing else is blamed", { skip: !haveFf }, async () => {
  const bars = "drawbox=x=0:y=0:w=iw:h=130:c=black:t=fill,drawbox=x=0:y=ih-130:w=iw:h=130:c=black:t=fill";
  const r = await analyze(make("bars.mp4", { vf: bars }));
  const s = statuses(r);
  const b = byId(r.checks, "bars");
  assert.equal(b.status, "fail");
  assert.equal(b.detail, "finish.quality.d.barsAll");
  assert.equal(b.params.pct, 24); // 2 x 130 of 1080 rows
  for (const id of ["size", "fps", "colour", "black", "freeze", "soft", "loudness", "peak", "clipping", "silence", "length"]) assert.equal(s[id], "pass", id);
});

test("a black hole, a frozen hold and a soft stretch are each found where they are", { skip: !haveFf }, async () => {
  // 0-6 moving, 6-9 black, 9-12 moving, 12-20 one frame held, 20-26 blurred
  const vf = [
    "drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='between(t,6,9)'",
    "gblur=sigma=12:enable='gte(t,20)'",
  ].join(",");
  const moving = path.join(tmp, "moving.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=26", "-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", moving]);
  const out = path.join(tmp, "faults.mp4");
  // hold the frame at 12 s for eight seconds: loop one frame 240 times
  ff(["-i", moving, "-f", "lavfi", "-i", `${TONE}:d=26`, "-filter_complex",
      "[0:v]trim=0:12,setpts=PTS-STARTPTS[a];[0:v]trim=12:12.04,setpts=PTS-STARTPTS,loop=loop=239:size=1:start=0,setpts=N/30/TB[h];[0:v]trim=20:26,setpts=PTS-STARTPTS[c];[a][h][c]concat=n=3:v=1:a=0[v]",
      "-map", "[v]", "-map", "1:a", "-af", LEVEL, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out]);
  const r = await analyze(out);
  const black = byId(r.checks, "black");
  assert.equal(black.status, "fail"); // three seconds, in the middle
  assert.ok(Math.abs(black.times[0].from - 6) < 0.3 && Math.abs(black.times[0].to - 9) < 0.4, JSON.stringify(black.times));
  const freeze = byId(r.checks, "freeze");
  assert.equal(freeze.status, "warn");
  assert.equal(freeze.times.length, 1, JSON.stringify(freeze.times)); // the black is not reported again as a freeze
  assert.ok(Math.abs(freeze.times[0].from - 12) < 0.5 && Math.abs(freeze.times[0].to - 20) < 0.5, JSON.stringify(freeze.times));
  const soft = byId(r.checks, "soft");
  assert.equal(soft.status, "warn");
  assert.ok(soft.times.at(-1).from > 18 && soft.times.at(-1).from < 21.5 && soft.times.at(-1).to > 24.5, JSON.stringify(soft.times));
  assert.equal(soft.fix.tool, "sharpen");
});

test("two colour formats joined without re-encoding are a fault, with the place it changes", { skip: !haveFf }, async () => {
  const a = make("tv.mp4", { d: 5, extra: ["-color_range", "tv", "-colorspace", "bt709"] });
  const b = path.join(tmp, "pc.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=5", "-f", "lavfi", "-i", `${TONE}:d=5`, "-af", LEVEL,
      "-vf", "scale=out_range=pc,format=yuvj420p", "-c:v", "libx264", "-preset", "ultrafast", "-color_range", "pc", "-colorspace", "bt470bg",
      "-c:a", "aac", "-b:a", "128k", "-shortest", b]);
  const list = path.join(tmp, "list.txt");
  fs.writeFileSync(list, `file '${a.replace(/\\/g, "/")}'\nfile '${b.replace(/\\/g, "/")}'\n`);
  const out = path.join(tmp, "mixed.mp4");
  ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", out]);
  const r = await analyze(out);
  const c = byId(r.checks, "colour");
  assert.equal(c.status, "fail", JSON.stringify(r.measured.colour));
  assert.match(c.params.what, /range/);
  assert.equal(c.times.length, 1);
  assert.ok(c.times[0].to >= 4.9 && c.times[0].to <= 5.2, JSON.stringify(c.times));
});

test("sound over the top of the scale is clipping; a small quiet 720p file says so too", { skip: !haveFf }, async () => {
  const hot = await analyze(make("hot.mp4", { size: "1280x720", af: "volume=16" }));
  const s = statuses(hot);
  assert.equal(s.clipping, "fail");
  assert.equal(s.peak, "warn");
  assert.equal(s.loudness, "fail"); // about -4 LUFS
  assert.equal(s.size, "warn");
  const quiet = await analyze(make("quiet.mp4", { size: "1280x720", af: "volume=0.5" }));
  assert.equal(byId(quiet.checks, "loudness").detail, "finish.quality.d.loudQuiet");
});

test("a script film's plan adds the caption line, and the render's own note is shown as its own line", { skip: !haveFf }, async () => {
  const plan = {
    lead: 3.5,
    beats: [{ text: "[[A lamp on a table.]] Who lights the lamp? We light the lamp!" }, { text: "[whispers] Watch it glow." }],
    words: "WHO LIGHTS THE LAMB? WE LIGHT THE LAMP! WATCH IT GLOW.".split(" ").map((w, k) => ({ w, s: k * 0.4, e: k * 0.4 + 0.3 })),
  };
  const r = await analyze(path.join(tmp, "clean.mp4"), { plan, qaNote: "frame 2: garbled text on the sign" });
  const cap = byId(r.checks, "captions");
  assert.equal(cap.group, "captions");
  assert.equal(cap.status, "warn");
  assert.deepEqual([cap.params.missing, cap.params.extra, cap.params.words], [1, 1, 11]);
  assert.match(cap.params.first, /“lamp\?” → “LAMB\?”/);
  assert.deepEqual(cap.times, [{ from: 4.7, to: 6.7 }]); // word time plus the title-card lead
  const note = byId(r.checks, "render-note");
  assert.equal(note.group, "notes");
  assert.equal(note.status, "warn");
  assert.equal(note.params.note, "frame 2: garbled text on the sign");
  assert.equal(r.verdict, "look");
  // without a plan there is no captions line at all
  assert.equal(byId((await analyze(path.join(tmp, "clean.mp4"))).checks, "captions"), undefined);
});

test("a film over twenty minutes is read at its keyframes, and still finds a black hole and a silent gap", { skip: !haveFf, timeout: 240_000 }, async () => {
  // 21 minutes, a keyframe every 2 s; black from 10:00 to 10:40, silent from 5:00 to 5:20
  const out = path.join(tmp, "long.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=1260", "-f", "lavfi", "-i", `${TONE}:d=1260`,
      "-vf", "drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='between(t,600,640)'", "-af", `${LEVEL},volume=enable='between(t,300,320)':volume=0`,
      "-c:v", "libx264", "-preset", "ultrafast", "-g", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-shortest", out]);
  const t0 = Date.now();
  const r = await analyze(out);
  const took = (Date.now() - t0) / 1000;
  assert.equal(r.sampling.mode, "keyframes");
  assert.equal(r.sampling.step, 2);
  const black = byId(r.checks, "black");
  assert.equal(black.status, "fail");
  assert.equal(black.times.length, 1);
  assert.ok(Math.abs(black.times[0].from - 600) <= 2 && Math.abs(black.times[0].to - 640) <= 2, JSON.stringify(black.times)); // to within one keyframe
  const gap = byId(r.checks, "silence");
  assert.ok(Math.abs(gap.times[0].from - 300) < 0.2 && Math.abs(gap.times[0].to - 320) < 0.2, JSON.stringify(gap.times)); // sound is always read whole
  assert.equal(byId(r.checks, "freeze").status, "pass");
  assert.equal(byId(r.checks, "bars").status, "pass");
  assert.equal(byId(r.checks, "colour").status, "pass");
  assert.ok(took < 120, `a 21-minute film took ${took.toFixed(1)} s`);
  console.log(`    21-minute film (320x180) checked in ${took.toFixed(1)} s at its keyframes`);
});

test("a file that is not a video is refused in words", { skip: !haveFf }, async () => {
  const junk = path.join(tmp, "junk.mp4");
  fs.writeFileSync(junk, "this is not a video");
  await assert.rejects(() => analyze(junk), /could not be read as a video/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ───────────────────────────── review fixes ─────────────────────────────

test("a measuring program that writes too much is stopped, and the run comes back failed with nothing kept", async () => {
  // a child that would write 200 MB and then sit there for a minute
  const flood = "const b = Buffer.alloc(1 << 20, 65); let n = 0; const go = () => { while (n++ < 200) { if (!process.stdout.write(b)) return process.stdout.once('drain', go); } setTimeout(() => {}, 60000); }; go();";
  const t0 = Date.now();
  const r = await Q.run(process.execPath, ["-e", flood], { timeoutMs: 60_000, maxOut: 4 * 1024 * 1024, raw: true });
  assert.equal(r.overflow, true);
  assert.notEqual(r.code, 0);
  assert.equal(r.out.length, 0, "none of it is held on to");
  assert.ok(Date.now() - t0 < 20_000, "it was killed, not waited for");
  // under the cap nothing changes
  const ok = await Q.run(process.execPath, ["-e", "process.stdout.write('x'.repeat(5000))"], { timeoutMs: 20_000, maxOut: 4 * 1024 * 1024, raw: true });
  assert.deepEqual([ok.code, ok.overflow, ok.out.length], [0, false, 5000]);
  assert.equal(Q.MAX_CHILD_OUT, 64 * 1024 * 1024);
  // the largest honest output — 90 strips of a 4K-tall film — fits with room to spare
  assert.ok(92 * 128 * 2160 < Q.MAX_CHILD_OUT);
});

test("the frames each picture output may take come from the plan, not from the length the file claims", () => {
  const honest = Q.samplingPlan(600, []);
  assert.deepEqual(Q.pictureFrameCaps(honest, 600, 0), { detect: Math.ceil(600 * 5 * 1.1) + 25, soft: honest.softFrames + 2, bars: honest.barFrames + 2 });
  // a two-hour file that claims to last a second: the plan is the smallest one, and so are the caps
  const liar = Q.samplingPlan(1, []);
  const caps = Q.pictureFrameCaps(liar, 1, 0);
  assert.deepEqual(caps, { detect: 31, soft: 10, bars: 10 });
  assert.ok(caps.bars * 128 * 2160 < 4 * 1024 * 1024, "megabytes, where it was gigabytes");
  // no claimed length at all is treated as a tenth of a second, never as a division by zero
  assert.ok(Number.isFinite(Q.pictureFrameCaps(Q.samplingPlan(0, []), 0, 0).detect));
  // a long film read at its keyframes: one frame a keyframe
  const kfs = Array.from({ length: 900 }, (_, i) => i * 2);
  const long = Q.samplingPlan(1800, kfs);
  assert.equal(long.mode, "keyframes");
  assert.equal(Q.pictureFrameCaps(long, 1800, kfs.length).detect, 925);
  assert.ok(Q.pictureFrameCaps(long, 1800, kfs.length).bars <= 92);
});

/** Make an MP4 claim to be a fifth of a second long (movie, track and media headers), leaving its frames alone. */
function claimShort(src, out) {
  const b = fs.readFileSync(src);
  let patched = 0;
  for (const box of ["mvhd", "tkhd", "mdhd"]) {
    let at = -1;
    while ((at = b.indexOf(box, at + 1)) >= 0) {
      if (b[at + 4] !== 0) continue; // version 0 headers only (what ffmpeg writes for short files)
      const dur = box === "tkhd" ? at + 24 : at + 20;
      const scale = box === "tkhd" ? b.readUInt32BE(b.indexOf("mvhd") + 16) : b.readUInt32BE(at + 16);
      b.writeUInt32BE(Math.max(1, Math.round(scale * 0.2)), dur);
      patched++;
    }
  }
  assert.ok(patched >= 3);
  fs.writeFileSync(out, b);
}

test("a file that lies about its length cannot make the check read frames without end", { skip: !haveFf, timeout: 120_000 }, async () => {
  const real = path.join(tmp, "forty.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=10:duration=40", "-f", "lavfi", "-i", `${TONE}:d=40`, "-af", LEVEL,
    "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", real]);
  const liar = path.join(tmp, "liar.mp4");
  claimShort(real, liar);
  const claimed = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "format=duration:stream=nb_read_frames", "-of", "json", liar], { encoding: "utf8" }).stdout);
  assert.ok(Number(claimed.format.duration) < 0.5, "it claims a fifth of a second");
  assert.equal(Number(claimed.streams[0].nb_read_frames), 400, "and holds forty seconds of frames");

  // The strips for the bars check are asked for at "8 strips over the claimed
  // length" = 40 a second. Uncapped that is 1,600 strips for this small file
  // (and 8 GB for a two-hour one); capped it is the plan's 8, plus rounding.
  const r = await analyze(liar, { input: ["-f", "mov", "-protocol_whitelist", "file"] });
  assert.equal(r.sampling.barFrames, 8);
  assert.ok(r.measured.bars.n <= 10, `${r.measured.bars.n} strips were read`);
  // (the detectors further up the graph see at most the six seconds the black/freeze output is allowed, and their
  // readings are lines of text in a log that is itself capped — only the strips are held as pictures)
  assert.ok(r.measured.blur.n < 400, String(r.measured.blur.n));
  assert.ok(["ready", "look", "fix"].includes(r.verdict), "and the check still ends with a report");
});

test("nothing of the server reaches the report or the customer when a file cannot be read", { skip: !haveFf }, async () => {
  // not there at all: this used to surface fs's own message, path and all
  const gone = path.join(tmp, "private-folder-name", "gone.mp4");
  await assert.rejects(analyze(gone), (e) => e.customerFacing === true && /could not be read as a video/.test(e.message) && !e.message.includes("private-folder-name") && !/ENOENT/.test(e.message));
  // not a video
  const txt = path.join(tmp, "private-notes.mp4");
  fs.writeFileSync(txt, "#EXTM3U\n#EXTINF:10,\nfile:///etc/passwd\n");
  await assert.rejects(analyze(txt, { input: ["-f", "mov", "-protocol_whitelist", "file"] }), (e) => e instanceof Q.CustomerError && e.customerFacing === true && !e.message.includes("private-notes"));

  // a mistake of OURS inside the check (here: the bars detector throwing, path and all) is not marked for the customer —
  // side-jobs.ts then logs it and shows the generic sentence
  const clean = path.join(tmp, "for-break.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=10:duration=4", "-f", "lavfi", "-i", `${TONE}:d=4`, "-af", LEVEL, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clean]);
  await assert.rejects(
    Q.analyzeFile(clean, { detectBars: () => { throw new Error("EACCES: /srv/virafold/data/renders/x"); } }),
    (e) => e.customerFacing !== true && !(e instanceof Q.CustomerError)
  );
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/lib/server/finish/quality-core.ts"), "utf8");
  assert.ok(!/measured\.\w+Error\s*=/.test(src), "no ffmpeg stderr is stored in the report");
  assert.ok(!/measured\.[A-Za-z]+ = \w+\.err/.test(src));
  assert.match(src, /console\.error\(`\[quality\] the picture pass failed/);
  assert.match(src, /console\.error\(`\[quality\] the sound pass failed/);
  // a clean report carries no server path anywhere in it
  const good = await analyze(clean);
  assert.ok(!JSON.stringify(good).includes(tmp.replace(/\\/g, "\\\\")) && !JSON.stringify(good).includes(path.basename(tmp)), "the report does not name where the file lives");
});
