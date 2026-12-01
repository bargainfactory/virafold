// Tests for build 47's native 720p animation and the clip gate
// (src/lib/server/clip-gate-core.ts): the resolution rule and its single
// re-request, expectations read from a beat's direction (never from guard
// boilerplate), the deterministic checks, the reading of the vision answer,
// the verdict and the gate's flow with stubbed checks, and the ffmpeg
// measuring run on small synthetic clips — no paid call anywhere.
// Run: node --test scripts/clip-gate.test.mjs   (needs ffmpeg and ffprobe on PATH)
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const G = await import(pathToFileURL(path.join(ROOT, "src/lib/server/clip-gate-core.ts")).href);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clip-gate-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ─────────────────────────── 720p ───────────────────────────

test("720p: the rule is at least 1280x720 in either orientation", () => {
  assert.equal(G.ANIM_RESOLUTION, "720p");
  assert.equal(G.meetsHd(1280, 720), true);
  assert.equal(G.meetsHd(720, 1280), true);
  assert.equal(G.meetsHd(1920, 1080), true);
  assert.equal(G.meetsHd(736, 400), false);
  assert.equal(G.meetsHd(848, 480), false);
  assert.equal(G.meetsHd(1280, 719), false);
});

function stubGen(sizes) {
  let calls = 0;
  return {
    gen: async () => {
      const s = sizes[calls++];
      return s === null ? null : { id: calls, ...s };
    },
    dims: async (v) => (v.width ? { width: v.width, height: v.height } : null),
    calls: () => calls,
  };
}

test("720p: an HD clip is taken at once", async () => {
  const s = stubGen([{ width: 1280, height: 720 }]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.attempts, r.low, r.value.id, s.calls()], [1, false, 1, 1]);
});

test("720p: a small clip is asked for once more, and the HD second is taken", async () => {
  const s = stubGen([{ width: 736, height: 400 }, { width: 1280, height: 720 }]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.attempts, r.low, r.value.id, s.calls()], [2, false, 2, 2]);
});

test("720p: small twice is accepted with low=true — never a third request", async () => {
  const s = stubGen([{ width: 736, height: 400 }, { width: 736, height: 400 }, { width: 1280, height: 720 }]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.attempts, r.low, s.calls()], [2, true, 2]);
});

test("720p: a failed second request keeps the first (paid) clip", async () => {
  const s = stubGen([{ width: 736, height: 400 }, null]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.attempts, r.low, r.value.id], [2, true, 1]);
});

test("720p: a first failure is not retried here (the router and moderation retry own that)", async () => {
  const s = stubGen([null, { width: 1280, height: 720 }]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.value, r.attempts, s.calls()], [null, 1, 1]);
});

test("720p: an unreadable size is accepted as is", async () => {
  const s = stubGen([{ width: 0, height: 0 }]);
  const r = await G.requestAtResolution(s.gen, s.dims);
  assert.deepEqual([r.attempts, r.low, s.calls()], [1, false, 1]);
});

test("720p: video-gen sends the resolution and render.ts asks it for non-lip beats only", () => {
  const vg = fs.readFileSync(path.join(ROOT, "src/lib/server/video-gen.ts"), "utf8");
  assert.match(vg, /\.\.\.\(opts\.resolution \? \{ resolution: opts\.resolution \} : \{\}\)/);
  // The lip clip request body carries no resolution (848x480 is not proven at 720p).
  const speak = vg.slice(vg.indexOf("export async function generateSpeakClip"));
  assert.doesNotMatch(speak, /resolution/);
  const render = fs.readFileSync(path.join(ROOT, "src/lib/server/render.ts"), "utf8");
  assert.ok((render.match(/resolution: "720p"/g) ?? []).length >= 2, "story beats and UGC beats ask 720p");
});

// ─────────────────────────── expectations ───────────────────────────

// The guard sentences render.ts appends to motion prompts — they must never
// become expectations (commit 19a0791's lesson).
const KEEP_GUARD =
  "Nobody enters the picture and nobody leaves it: the number of people and animals stays exactly as in the image from the first frame to the last. Every face, skin tone, hairstyle, garment and covering stays exactly as painted; nothing is added, removed, uncovered or redrawn, and no wings, lanterns or other new things appear.";

test("expectations: guard boilerplate yields nothing", () => {
  for (const text of [KEEP_GUARD, "do NOT add any person", "No one in the scene is talking: every mouth stays gently closed", "no wings, no halos, no text"]) {
    const e = G.expectationsFrom(text);
    assert.deepEqual(e.counts, [], text);
    assert.equal(e.allowWings, false, text);
    assert.equal(e.allowRain, false, text);
  }
});

test("expectations: stated counts from the direction's positive clauses", () => {
  assert.deepEqual(G.statedCounts("Exactly seven sheep graze beside the ark"), [{ n: 7, what: "sheep" }]);
  assert.deepEqual(G.statedCounts("three wise men kneel by the manger"), [{ n: 3, what: "wise men" }]);
  assert.deepEqual(G.statedCounts("2 camels and two angels stand at the gate"), [
    { n: 2, what: "camels" },
    { n: 2, what: "angels" },
  ]);
  // Times and measures, crowds, and "one" are not counts of things.
  assert.deepEqual(G.statedCounts("after forty days and three nights the door, two cubits wide"), []);
  assert.deepEqual(G.statedCounts("one lamb by the fire"), []);
  assert.deepEqual(G.statedCounts("five thousand people sit on the grass"), []);
  // A denied clause is dropped whole.
  assert.deepEqual(G.expectationsFrom("Noah at the door. Do not show two lions").counts, []);
});

test("expectations: rain and wings only when the words put them there", () => {
  assert.equal(G.expectationsFrom("Manna falls like frost on the camp").allowRain, true);
  assert.equal(G.expectationsFrom("A dove flies over the water").allowRain, true);
  assert.equal(G.expectationsFrom("The angel spreads his wings over the shepherds").allowWings, true);
  assert.equal(G.expectationsFrom("The angel stands in the field").allowWings, false);
  const e = G.expectationsFrom("An empty hillside at dawn", { empty: true, bloom: true });
  assert.equal(e.empty, true);
  assert.equal(e.bloom, true);
});

// ─────────────────────────── deterministic checks ───────────────────────────

const base = { width: 1280, height: 720, clipDur: 6, beatDur: 6, requestedDur: 6, firstSsim: 0.82, chainSsim: [0.8, 0.75, 0.7, 0.72] };
const plain = G.expectationsFrom("Noah stands by the ark");
const byId = (checks, id) => checks.find((c) => c.id === id);

test("deterministic: a good clip passes", () => {
  const c = G.deterministicChecks(base, plain);
  assert.equal(G.gateVerdict(c).pass, true);
  assert.deepEqual(c.map((x) => x.id), ["firstFrame", "cut", "resolution", "duration"]);
});

test("deterministic: first frame under 0.6 SSIM fails, except on a bloom shot", () => {
  const bad = { ...base, firstSsim: 0.45 };
  assert.deepEqual(G.gateVerdict(G.deterministicChecks(bad, plain)).failing.map((c) => c.id), ["firstFrame"]);
  const bloom = G.deterministicChecks(bad, { ...plain, bloom: true });
  assert.equal(G.gateVerdict(bloom).pass, true);
  assert.equal(byId(bloom, "firstFrame").ok, false);
  assert.equal(byId(bloom, "firstFrame").severity, "warn");
});

test("deterministic: a collapse between sampled frames is a hard cut", () => {
  const c = G.deterministicChecks({ ...base, chainSsim: [0.8, 0.2, 0.75, 0.7] }, plain);
  assert.deepEqual(G.gateVerdict(c).failing.map((x) => x.id), ["cut"]);
});

test("deterministic: a small clip is recorded, not failed (video-gen already asked twice)", () => {
  const c = G.deterministicChecks({ ...base, width: 736, height: 400 }, plain);
  assert.equal(byId(c, "resolution").ok, false);
  assert.equal(G.gateVerdict(c).pass, true);
});

test("deterministic: duration covers the beat with a 1.45x slow-down", () => {
  assert.equal(byId(G.deterministicChecks({ ...base, clipDur: 5, beatDur: 7 }, plain), "duration").ok, true); // 5 × 1.45 = 7.25
  // The animator returned less than was asked: a re-roll can fix it.
  const short = G.deterministicChecks({ ...base, clipDur: 3, beatDur: 6, requestedDur: 6 }, plain);
  assert.deepEqual(G.gateVerdict(short).failing.map((c) => c.id), ["duration"]);
  // A 25 s beat with a full 15 s clip: no re-roll can cover it — recorded only.
  const long = G.deterministicChecks({ ...base, clipDur: 15, beatDur: 25, requestedDur: 15 }, plain);
  assert.equal(byId(long, "duration").ok, false);
  assert.equal(G.gateVerdict(long).pass, true);
});

// ─────────────────────────── vision answer ───────────────────────────

const clean = {
  people: [2, 2, 2, 2, 2, 2],
  counts: [],
  passThrough: false,
  faceInLight: false,
  wingsAppear: false,
  faceCovered: false,
  objectsRaining: false,
  propShapeChange: false,
};

test("vision: a clean answer passes", () => {
  assert.equal(G.gateVerdict(G.visionChecks(clean, plain)).pass, true);
});

test("vision: no answer is not a fault (best-effort)", () => {
  const c = G.visionChecks(null, plain);
  assert.equal(G.gateVerdict(c).pass, true);
  assert.equal(c[0].id, "vision");
});

test("vision: a person added mid-clip fails; a crowd is not counted", () => {
  assert.deepEqual(G.gateVerdict(G.visionChecks({ ...clean, people: [2, 2, 3, 3, 3, 3] }, plain)).failing.map((c) => c.id), ["people"]);
  // ±1 slack from four people up (vision counting noise).
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, people: [5, 5, 4, 5, 6, 5] }, plain)).pass, true);
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, people: [9, 9, 12, 7, 9, 9] }, plain)).pass, true);
});

test("vision: any person in an empty picture fails", () => {
  const e = G.expectationsFrom("The empty shore at dusk", { empty: true });
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, people: [0, 0, 0, 1, 0, 0] }, e)).pass, false);
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, people: [0, 0, 0, 0, 0, 0] }, e)).pass, true);
});

test("vision: stated counts must hold in every frame; a wrong still is the still's fault", () => {
  const e = G.expectationsFrom("Seven sheep graze by the ark");
  const ok = { ...clean, counts: [{ what: "sheep", n: [7, 7, 7, 7, 7, 7] }] };
  assert.equal(G.gateVerdict(G.visionChecks(ok, e)).pass, true);
  const grew = { ...clean, counts: [{ what: "sheep", n: [7, 7, 8, 9, 9, 9] }] };
  assert.deepEqual(G.gateVerdict(G.visionChecks(grew, e)).failing.map((c) => c.id), ["counts"]);
  const stillWrong = { ...clean, counts: [{ what: "sheep", n: [6, 6, 6, 6, 6, 6] }] };
  const c = G.visionChecks(stillWrong, e);
  assert.equal(G.gateVerdict(c).pass, true);
  assert.equal(byId(c, "counts").severity, "warn");
});

test("vision: each fault flag fails, rain and wings pass only when the words allow them", () => {
  for (const [key, id] of [
    ["passThrough", "passThrough"],
    ["faceInLight", "faceInLight"],
    ["wingsAppear", "wings"],
    ["faceCovered", "faceCovered"],
    ["objectsRaining", "raining"],
    ["propShapeChange", "propShape"],
  ]) {
    assert.deepEqual(G.gateVerdict(G.visionChecks({ ...clean, [key]: true }, plain)).failing.map((c) => c.id), [id], key);
  }
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, objectsRaining: true }, G.expectationsFrom("Manna falls on the camp"))).pass, true);
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, wingsAppear: true }, G.expectationsFrom("The angel's wings unfold"))).pass, true);
  // A light figure with a face is never allowed, whatever the words.
  assert.equal(G.gateVerdict(G.visionChecks({ ...clean, faceInLight: true }, G.expectationsFrom("A figure of light stands in the door"))).pass, false);
});

test("vision: the prompt lists what to count from the words, and never the guard sentences", () => {
  const p = G.visionPrompt(G.expectationsFrom("Seven sheep graze. Nobody enters the picture"));
  assert.match(p, /"sheep"/);
  assert.doesNotMatch(p, /Nobody enters/);
  assert.match(p, /Do not judge art style/);
});

// ─────────────────────────── fix sentences ───────────────────────────

test("fix: failing items are written as what must hold", () => {
  const e = G.expectationsFrom("Seven sheep graze by the ark");
  const f = G.fixSentence([{ id: "counts", ok: false, severity: "fail" }, { id: "passThrough", ok: false, severity: "fail" }], e);
  assert.match(f, /Exactly 7 sheep the whole time\./);
  assert.match(f, /nothing passes through/);
});

test("fix: a person in an empty picture goes straight to the still (no people words in a prompt)", () => {
  const e = G.expectationsFrom("The empty shore", { empty: true });
  assert.equal(G.fixSentence([{ id: "people", ok: false, severity: "fail" }], e), null);
});

// ─────────────────────────── the gate's flow (stubbed checks) ───────────────────────────

const PASS = [{ id: "firstFrame", ok: true, severity: "fail" }];
const FAIL_SSIM = [{ id: "firstFrame", ok: false, severity: "fail", detail: "ssim 0.4" }];

function deps({ measure = {}, look = {}, reroll = "anim_g2.mp4", regionLock } = {}) {
  const calls = { measure: [], look: [], reroll: [], regionLock: 0 };
  return {
    calls,
    d: {
      measure: async (f) => {
        calls.measure.push(f);
        return measure[f] ?? PASS;
      },
      look: async (f) => {
        calls.look.push(f);
        return f in look ? look[f] : clean;
      },
      reroll:
        reroll === false
          ? null
          : async (fix) => {
              calls.reroll.push(fix);
              return reroll;
            },
      ...(regionLock ? { regionLock: async () => (calls.regionLock++, regionLock) } : {}),
    },
  };
}

test("gate: a clean clip passes with one vision call and no re-roll", async () => {
  const { d, calls } = deps();
  const r = await G.runClipGate("anim1.mp4", plain, d);
  assert.equal(r.file, "anim1.mp4");
  assert.deepEqual([r.record.verdict, r.record.attempts, r.record.visionCalls], ["pass", 1, 1]);
  assert.deepEqual(calls.reroll, []);
});

test("gate: a deterministic failure skips the vision call, re-rolls with the fault named, and the re-roll passes", async () => {
  const { d, calls } = deps({ measure: { "anim1.mp4": FAIL_SSIM } });
  const r = await G.runClipGate("anim1.mp4", plain, d);
  assert.equal(r.file, "anim_g2.mp4");
  assert.deepEqual([r.record.verdict, r.record.attempts, r.record.visionCalls], ["reroll-pass", 2, 1]);
  assert.deepEqual(calls.look, ["anim_g2.mp4"]);
  assert.deepEqual(r.record.failed, ["firstFrame"]);
  assert.match(calls.reroll[0], /first frame is exactly the painted image/);
  assert.equal(r.record.fix, calls.reroll[0]);
});

test("gate: a vision fault re-rolls once; failing again falls back to the still", async () => {
  const bad = { ...clean, people: [2, 3, 3, 3, 3, 3] };
  const { d, calls } = deps({ look: { "anim1.mp4": bad, "anim_g2.mp4": bad } });
  const r = await G.runClipGate("anim1.mp4", plain, d);
  assert.equal(r.file, null);
  assert.deepEqual([r.record.verdict, r.record.attempts, r.record.visionCalls], ["still", 2, 2]);
  assert.equal(calls.reroll.length, 1);
  assert.match(r.record.why, /people/);
});

test("gate: no re-roll allowed (allowance spent) or a failed re-roll → the still", async () => {
  const one = deps({ measure: { "anim1.mp4": FAIL_SSIM }, reroll: false });
  const a = await G.runClipGate("anim1.mp4", plain, one.d);
  assert.deepEqual([a.file, a.record.verdict, a.record.attempts], [null, "still", 1]);
  const two = deps({ measure: { "anim1.mp4": FAIL_SSIM }, reroll: null });
  const b = await G.runClipGate("anim1.mp4", plain, two.d);
  assert.deepEqual([b.file, b.record.verdict, b.record.why], [null, "still", "the re-roll failed"]);
});

test("gate: a person in an empty picture goes to the still without a paid re-roll", async () => {
  const e = G.expectationsFrom("The empty shore", { empty: true });
  const { d, calls } = deps({ look: { "anim1.mp4": { ...clean, people: [0, 0, 1, 1, 0, 0] } } });
  const r = await G.runClipGate("anim1.mp4", e, d);
  assert.deepEqual([r.file, r.record.verdict], [null, "still"]);
  assert.deepEqual(calls.reroll, []);
});

test("gate: the later region-lock hook is used only for a prop fault alone", async () => {
  const prop = { ...clean, propShapeChange: true };
  const a = deps({ look: { "anim1.mp4": prop }, regionLock: "anim1_locked.mp4" });
  const r = await G.runClipGate("anim1.mp4", plain, a.d);
  assert.deepEqual([r.file, r.record.verdict, r.record.why, a.calls.regionLock, a.calls.reroll.length], ["anim1_locked.mp4", "pass", "region lock", 1, 0]);
  const b = deps({ look: { "anim1.mp4": { ...prop, passThrough: true } }, regionLock: "x.mp4" });
  await G.runClipGate("anim1.mp4", plain, b.d);
  assert.deepEqual([b.calls.regionLock, b.calls.reroll.length], [0, 1]);
});

test("gate: the film's cost line counts clips, re-rolls, stills and vision calls", () => {
  const s = G.gateStats([
    { verdict: "pass", attempts: 1, visionCalls: 1, checks: [] },
    { verdict: "reroll-pass", attempts: 2, visionCalls: 2, fix: "x", checks: [] },
    { verdict: "still", attempts: 2, visionCalls: 1, fix: "y", checks: [] },
    { verdict: "still", attempts: 1, visionCalls: 1, checks: [] },
  ]);
  assert.deepEqual(s, { clips: 4, passed: 1, rerolls: 2, rerollPassed: 1, stills: 2, visionCalls: 5 });
});

test("gate: render.ts wires it behind the per-film setting and stores plan.beats[i].gate", () => {
  const render = fs.readFileSync(path.join(ROOT, "src/lib/server/render.ts"), "utf8");
  assert.match(render, /clip\.clipGate !== 0/);
  assert.match(render, /gateRecords\.has\(i\) \? \{ gate: gateRecords\.get\(i\) \}/);
  // Expectations come from the direction (beatDir), never the motion prompt.
  assert.match(render, /direction: beatDir,/);
  assert.match(render, /G\.expectationsFrom\(gb\.direction/);
  const db = fs.readFileSync(path.join(ROOT, "src/lib/server/db.ts"), "utf8");
  assert.match(db, /ADD COLUMN clip_gate INTEGER NOT NULL DEFAULT 1/);
});

// ─────────────────────────── ffmpeg measuring ───────────────────────────

const ff = (args) => {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

test("measure: SSIM summary parsing", () => {
  assert.equal(G.parseSsim("[Parsed_ssim_4 @ 0x] SSIM Y:0.912 (10.5) All:0.912345 (10.592)"), 0.912345);
  assert.equal(G.parseSsim("nothing here"), null);
  assert.deepEqual(G.sampleTimes(4).map((t) => +t.toFixed(2)), [0, 1, 2, 3, 3.9]);
});

test("measure: a clip that moves gently from its still passes; a spliced clip shows the cut", async () => {
  const still = path.join(tmp, "still.png");
  ff(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=1", "-frames:v", "1", still]);
  // Gentle push-in on the still: continuous, first frame = the still.
  const good = path.join(tmp, "good.mp4");
  ff(["-loop", "1", "-i", still, "-t", "4", "-vf", "zoompan=z='1+0.0008*on':d=1:s=1280x720:fps=24,format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", good]);
  const m = await G.measureClip({ clipAbs: good, stillAbs: still, workDir: path.join(tmp, "qa"), tag: "g", beatDur: 4, requestedDur: 4 });
  assert.ok(m, "measured");
  assert.equal(m.frames.length, 5);
  assert.ok(m.measure.firstSsim >= 0.9, `first ssim ${m.measure.firstSsim}`);
  assert.equal(m.measure.width, 1280);
  const det = G.deterministicChecks(m.measure, plain);
  assert.equal(G.gateVerdict(det).pass, true, JSON.stringify(det));
  const sheet = await G.contactSheet(m.stillSmall, m.frames, path.join(tmp, "qa", "sheet.png"));
  assert.ok(sheet && fs.statSync(sheet).size > 1000);
  const dims = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", sheet], { encoding: "utf8" }).stdout.trim();
  assert.equal(dims, "1440,540");

  // The same first half, then a hard cut to something else.
  const other = path.join(tmp, "other.mp4");
  ff(["-f", "lavfi", "-i", "mandelbrot=size=1280x720:rate=24", "-t", "2", "-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", other]);
  const half = path.join(tmp, "half.mp4");
  ff(["-i", good, "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", half]);
  const list = path.join(tmp, "list.txt");
  fs.writeFileSync(list, `file '${half.replace(/\\/g, "/")}'\nfile '${other.replace(/\\/g, "/")}'\n`);
  const cut = path.join(tmp, "cut.mp4");
  ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", cut]);
  const mc = await G.measureClip({ clipAbs: cut, stillAbs: still, workDir: path.join(tmp, "qa"), tag: "c", beatDur: 4, requestedDur: 4 });
  const dc = G.deterministicChecks(mc.measure, plain);
  assert.deepEqual(G.gateVerdict(dc).failing.map((c) => c.id), ["cut"], JSON.stringify(mc.measure));

  // A small clip is measured as small.
  const small = path.join(tmp, "small.mp4");
  ff(["-i", good, "-vf", "scale=736:400", "-c:v", "libx264", "-preset", "ultrafast", small]);
  const p = await G.probeClip(small);
  assert.deepEqual([p.width, p.height, G.meetsHd(p.width, p.height)], [736, 400, false]);
});
