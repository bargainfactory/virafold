// Tests for the draft cut (src/lib/server/draft-cut.ts, docs/draft-cut.md):
// the 720p canvas, the DRAFT mark (burned by ffmpeg on a synthetic clip), the
// voice bank a draft leaves and a promoted render takes from, the timing line,
// and the cost estimate from model-router.ts's prices. No paid call anywhere.
// Run: node --test scripts/draft-cut.test.mjs   (the mark test needs ffmpeg on PATH)
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const D = await import(pathToFileURL(path.join(ROOT, "src/lib/server/draft-cut.ts")).href);
const { MODELS } = await import(pathToFileURL(path.join(ROOT, "src/lib/server/model-router.ts")).href);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "draft-cut-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("canvas: a draft is 720p in the film's own orientation", () => {
  assert.deepEqual(D.draftRes(true), { w: 1280, h: 720 });
  assert.deepEqual(D.draftRes(false), { w: 720, h: 1280 });
});

test("mark: one DRAFT event, top-right, for the whole film", () => {
  const ass = D.draftMarkAss({ w: 1280, h: 720 }, 612.4);
  assert.match(ass, /PlayResX: 1280\nPlayResY: 720/);
  const style = ass.split("\n").find((l) => l.startsWith("Style: Draft,"));
  assert.ok(style);
  // Alignment is the 19th field (numpad 9 = top-right).
  assert.equal(style.split(",")[18], "9");
  const ev = ass.split("\n").filter((l) => l.startsWith("Dialogue:"));
  assert.equal(ev.length, 1);
  assert.match(ev[0], /^Dialogue: 9,0:00:00\.00,0:10:17\.40,Draft,,0,0,0,,DRAFT$/);
});

test("mark: ffmpeg burns it into the top-right corner", (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("no ffmpeg");
  fs.writeFileSync(path.join(tmp, "draftmark.ass"), D.draftMarkAss({ w: 1280, h: 720 }, 1), "utf8");
  const ff = (args) => spawnSync("ffmpeg", ["-nostdin", "-y", ...args], { cwd: tmp, encoding: "utf8", timeout: 60_000 });
  const r = ff(["-f", "lavfi", "-t", "1", "-i", "color=c=0x202020:s=1280x720:r=30", "-vf", "ass=draftmark.ass", "-frames:v", "1", "marked.png"]);
  if (r.status !== 0 && /No such filter: 'ass'/.test(r.stderr ?? "")) return t.skip("ffmpeg built without libass");
  assert.equal(r.status, 0, String(r.stderr).slice(-400));
  const ymax = (crop, out) => {
    const m = ff(["-i", "marked.png", "-vf", `crop=${crop},signalstats,metadata=print:file=${out}`, "-f", "null", "-"]);
    assert.equal(m.status, 0, String(m.stderr).slice(-400));
    return Number(/YMAX=(\d+)/.exec(fs.readFileSync(path.join(tmp, out), "utf8"))?.[1]);
  };
  // Near-white letters in the marked (top-right) corner; the opposite corner is untouched grey.
  const corner = ymax("320:180:960:0", "corner.txt");
  const other = ymax("320:180:0:540", "other.txt");
  assert.ok(corner > 150, `corner YMAX ${corner}`);
  assert.ok(other < 60, `other YMAX ${other}`);
});

test("voice key: language, voice and exact text each make a different line", () => {
  const k = D.voiceKey("en", "eve", "In the beginning.");
  assert.match(k, /^[0-9a-f]{40}$/);
  assert.equal(k, D.voiceKey("EN", "eve", "In the beginning."));
  assert.notEqual(k, D.voiceKey("fr", "eve", "In the beginning."));
  assert.notEqual(k, D.voiceKey("en", "luna", "In the beginning."));
  assert.notEqual(k, D.voiceKey("en", "eve", "In the beginning!"));
  assert.notEqual(k, D.voiceKey("en", null, "In the beginning."));
  assert.equal(D.voiceKey("en", null, "x"), D.voiceKey("en", undefined, "x"));
});

test("voice bank: a draft banks what it paid for; a promoted render takes unchanged lines only", () => {
  const draftPlan = path.join(tmp, "plan-draft", D.VOICE_BANK_DIR);
  const speech = (n) => Buffer.alloc(4096, n);
  const draft = D.openVoiceBank(draftPlan, null);
  assert.equal(draft.active, true);
  const k1 = D.voiceKey("en", "eli", "Come and sit by the lamp.");
  const k2 = D.voiceKey("en", "pip", "Is it a long story?");
  assert.equal(draft.take(k1), null); // a draft has nothing to take from
  draft.keep({ key: k1, line: 0, speaker: "ELI", voice: "eli", provider: "elevenlabs", chars: 25 }, speech(1));
  draft.keep({ key: k2, line: 1, speaker: "PIP", voice: "pip", provider: "xai", chars: 19 }, speech(2));
  draft.flush();
  assert.deepEqual(draft.stats(), { reused: 0, paid: 2, providers: { elevenlabs: 1, xai: 1 } });
  const index = JSON.parse(fs.readFileSync(path.join(draftPlan, D.VOICE_BANK_INDEX), "utf8"));
  assert.equal(index.lines.length, 2);
  assert.equal(index.lines[1].speaker, "PIP");

  const full = D.openVoiceBank(null, draftPlan);
  assert.equal(full.active, true);
  assert.deepEqual(full.take(k1), speech(1));
  assert.deepEqual(full.take(k2), speech(2));
  // A reworded line, or the same words in another voice, is not in the bank.
  assert.equal(full.take(D.voiceKey("en", "pip", "Is it a very long story?")), null);
  assert.equal(full.take(D.voiceKey("en", "naomi", "Is it a long story?")), null);
  // A promoted render never writes into the draft's bank.
  const k3 = D.voiceKey("en", "pip", "Is it a very long story?");
  full.keep({ key: k3, line: 1, speaker: "PIP", voice: "pip", provider: "elevenlabs", chars: 24 }, speech(3));
  full.flush();
  assert.equal(fs.existsSync(path.join(draftPlan, `${k3}.mp3`)), false);
  assert.deepEqual(full.stats(), { reused: 2, paid: 1, providers: { elevenlabs: 1 } });
});

test("voice bank: junk is refused, and an ordinary render's bank is inert", () => {
  const dir = path.join(tmp, "plan-junk", D.VOICE_BANK_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const k = D.voiceKey("en", "eli", "A stub.");
  fs.writeFileSync(path.join(dir, `${k}.mp3`), Buffer.alloc(200)); // too small to be speech
  const b = D.openVoiceBank(null, dir);
  assert.equal(b.take(k), null);
  assert.equal(b.take("../../etc/passwd"), null);

  const none = D.openVoiceBank(null, null);
  assert.equal(none.active, false);
  assert.equal(none.take(k), null);
  none.flush();
  // A promote_from whose bank folder is gone: inactive, every line is voiced as usual.
  assert.equal(D.openVoiceBank(null, path.join(tmp, "no-such-plan", "voices")).active, false);
});

test("promotion line: says whether the full render landed on the draft's timing", () => {
  const draftPlan = { duration: 612.4, beats: new Array(97) };
  assert.match(D.promotionLine(draftPlan, { duration: 612.41, beats: 97 }, { reused: 140, paid: 0 }), /voices reused 140, paid 0; .*same timing/);
  assert.match(D.promotionLine(draftPlan, { duration: 618.0, beats: 98 }, { reused: 131, paid: 9 }), /TIMING DIFFERS/);
  assert.match(D.promotionLine(null, { duration: 1, beats: 1 }, { reused: 0, paid: 3 }), /not found/);
});

test("cost: a 10-minute film as a draft, a full render and a promoted render (docs/draft-cut.md)", () => {
  const usd = (id) => MODELS[id].cost.usd;
  const prices = {
    image: usd("xai:grok-imagine-image-2.0"),
    ttsKchar: usd("elevenlabs:eleven_multilingual_v2"),
    animLiteSec: usd("xai:grok-imagine-video-1.5-lite"),
    animPremiumSec: usd("xai:grok-imagine-video-1.5"),
    // Not a registry field: "+ $0.01 a request", measured, in both models' notes.
    animRequest: 0.01,
    musicMin: usd("elevenlabs:music-default"),
    sfxMin: usd("elevenlabs:sfx-default"),
    llmIn: usd("xai:grok-4.7"),
    llmOut: MODELS["xai:grok-4.7"].cost.outUsd,
    visionIn: usd("xai:grok-4.7"),
  };
  const film = D.tenMinuteFilm();
  const draft = D.estimateFilmCost(prices, film, "draft");
  const full = D.estimateFilmCost(prices, film, "full");
  const promoted = D.estimateFilmCost(prices, film, "promoted");
  console.log("draft   ", JSON.stringify(draft));
  console.log("full    ", JSON.stringify(full));
  console.log("promoted", JSON.stringify(promoted));
  // A draft pays for no motion, no gate, no inspector and no second painting.
  assert.equal(draft.animation, 0);
  assert.equal(draft.gate, 0);
  assert.equal(draft.inspector, 0);
  assert.equal(draft.stillRerolls, 0);
  // Same voices, same music, same planning as the full render.
  assert.equal(draft.voice, full.voice);
  assert.equal(draft.music, full.music);
  assert.equal(draft.planning, full.planning);
  // Promotion saves the voices and nothing else.
  assert.equal(promoted.voice, 0);
  assert.ok(Math.abs(full.total - promoted.total - full.voice) < 0.011);
  // The figures docs/draft-cut.md quotes (update the doc when prices move).
  assert.equal(draft.total, 6.53);
  assert.equal(full.total, 33.58);
  assert.equal(promoted.total, 32.82);
});
