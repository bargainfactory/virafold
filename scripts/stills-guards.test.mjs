// Unit tests for build 44's still guards: the letterbox detector and its
// repair (letterbox.ts), the gallery and hero refusals, the structural
// empty-picture rule and the positive-only motion prompt (opening.ts), the
// cast read from the script when the LLM pass fails (story-forms.ts) and the
// scene-plan reply cap (scenes.ts sceneCapFor is checked by value only).
// Run: node --test scripts/stills-guards.test.mjs   (ffmpeg on PATH for the file tests)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SRV = path.resolve(import.meta.dirname, "../src/lib/server");
const L = await import(pathToFileURL(path.join(SRV, "letterbox.ts")).href);
const O = await import(pathToFileURL(path.join(SRV, "opening.ts")).href);
const SF = await import(pathToFileURL(path.join(SRV, "story-forms.ts")).href);
const PC = await import(pathToFileURL(path.join(SRV, "picture-cues.ts")).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stills-test-"));

// ---- synthetic grayscale pictures (W x H bytes)
const W = 128, H = 720;
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
function picture(fill) {
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = Math.max(0, Math.min(255, Math.round(fill(x, y))));
  return g;
}
const scene = (x, y) => 90 + 60 * Math.sin(x / 9) * Math.cos(y / 23) + 25 * rnd(); // a textured painting
const bars = (top, bottom, noise = 0) => (x, y) => (y < top || y >= H - bottom ? noise * rnd() : scene(x, y));

test("painted bars top and bottom are found, at their height", () => {
  const b = L.detectLetterbox(picture(bars(88, 88)), W, H);
  assert.equal(b.letterboxed, true);
  assert.equal(b.top, 88);
  assert.equal(b.bottom, 88);
});

test("bars with a little compression noise, and a single bar, still count", () => {
  assert.equal(L.detectLetterbox(picture(bars(87, 87, 6)), W, H).letterboxed, true);
  const one = L.detectLetterbox(picture(bars(0, 95)), W, H);
  assert.deepEqual([one.letterboxed, one.top, one.bottom], [true, 0, 95]);
});

test("a picture without bars is clean", () => {
  assert.equal(L.detectLetterbox(picture(scene), W, H).letterboxed, false);
});

test("dark night scenes are NOT letterboxed", () => {
  // a deep night sky with stars over a dark ground
  const starry = picture((x, y) => (y < 400 ? 12 + (rnd() < 0.02 ? 200 : 0) + y / 80 : 20 + 10 * rnd()));
  assert.equal(L.detectLetterbox(starry, W, H).letterboxed, false, "stars");
  // a vignette that darkens gradually to black at the top and bottom edges
  const vignette = picture((x, y) => {
    const e = Math.min(y, H - 1 - y);
    return e < 140 ? (e / 140) * 70 + 1.5 * rnd() : 70 + 20 * rnd();
  });
  assert.equal(L.detectLetterbox(vignette, W, H).letterboxed, false, "gradual vignette");
  // a near-black picture all over (a cave at night)
  assert.equal(L.detectLetterbox(picture(() => 6 + 3 * rnd()), W, H).letterboxed, false, "all dark");
  // a thin natural dark edge (11-14 px in S1E05's clean stills)
  assert.equal(L.detectLetterbox(picture(bars(13, 0)), W, H).letterboxed, false, "thin edge");
});

test("the centre crop keeps the picture between the bars at the frame's shape", () => {
  const box = L.cropBoxFor({ top: 88, bottom: 88, width: 1280, height: 720, letterboxed: true });
  assert.deepEqual(box, { x: 160, y: 90, w: 960, h: 540, W: 1280, H: 720 });
  assert.ok(Math.abs(box.w / box.h - 16 / 9) < 0.01);
});

const ffmpegOk = spawnSync("ffmpeg", ["-version"]).status === 0;
// A 1280x720 test picture, optionally with painted bars (black boxes over its top and bottom).
function png(name, barPx = 0, src = "testsrc2=size=1280x720:rate=1") {
  const f = path.join(tmp, name);
  const vf = barPx ? `drawbox=x=0:y=0:w=iw:h=${barPx}:color=black:t=fill,drawbox=x=0:y=ih-${barPx}:w=iw:h=${barPx}:color=black:t=fill` : "null";
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", src, "-frames:v", "1", "-vf", vf, f]);
  assert.equal(r.status, 0, String(r.stderr));
  return f;
}

test("files: a barred still is found, a clean one is not, and the answer is cached", { skip: !ffmpegOk && "no ffmpeg" }, () => {
  const barred = png("barred.png", 88);
  const clean = png("clean.png");
  const b = L.letterboxOf(barred);
  assert.equal(b.letterboxed, true);
  assert.ok(Math.abs(b.top - 88) <= 1 && Math.abs(b.bottom - 88) <= 1, JSON.stringify(b));
  assert.equal(b.width, 1280);
  assert.equal(L.isLetterboxed(clean), false);
  assert.equal(L.isLetterboxed(path.join(tmp, "missing.png")), false, "unreadable is not barred");
});

test("repair: a faithful extension is kept", { skip: !ffmpegOk && "no ffmpeg" }, async () => {
  const f = png("ext.png", 88);
  const full = fs.readFileSync(png("ext-full.png")); // the scene as it would be without bars
  let calls = 0;
  const r = await L.fixLetterbox(f, { edit: async (_png, prompt) => { calls++; assert.match(prompt, /Extend the picture into the black bands/); return full; } });
  assert.equal(r.status, "extended", r.note);
  assert.equal(calls, 1);
  assert.equal(L.isLetterboxed(f), false);
  assert.ok(fs.existsSync(path.join(tmp, "ext.letterboxed.png")), "the original is kept beside it");
});

test("repair: an extension that changes the picture falls back to the crop when no head is cut", { skip: !ffmpegOk && "no ffmpeg" }, async () => {
  const f = png("crop.png", 88);
  const other = fs.readFileSync(png("other.png", 0, "mandelbrot=size=1280x720:rate=1"));
  let seen = null;
  const r = await L.fixLetterbox(f, { edit: async () => other, headsCut: async (marked, box) => { seen = { bytes: marked.length, w: box.w }; return false; } });
  assert.equal(r.status, "cropped", r.note);
  assert.ok(seen && seen.bytes > 1000 && seen.w === 960, JSON.stringify(seen));
  assert.equal(L.isLetterboxed(f), false);
  const sz = L.mediaSize(f);
  assert.deepEqual([sz.w, sz.h], [1280, 720]);
});

test("repair: when the crop would cut a head, a bar-free extension is kept after all", { skip: !ffmpegOk && "no ffmpeg" }, async () => {
  const f = png("head.png", 88);
  const other = fs.readFileSync(png("other2.png", 0, "mandelbrot=size=1280x720:rate=1"));
  const r = await L.fixLetterbox(f, { edit: async () => other, headsCut: async () => true });
  assert.equal(r.status, "extended", r.note);
});

test("repair: no usable extension and a crop that cuts a head → flagged, the still left as it was", { skip: !ffmpegOk && "no ffmpeg" }, async () => {
  const f = png("flag.png", 88);
  const before = fs.readFileSync(f);
  const r = await L.fixLetterbox(f, { edit: async () => null, headsCut: async () => true });
  assert.equal(r.status, "flagged", r.note);
  assert.ok(fs.readFileSync(f).equals(before));
  assert.equal(L.isLetterboxed(f), true);
});

test("the gallery never keeps a letterboxed picture", { skip: !ffmpegOk && "no ffmpeg" }, () => {
  PC.setGalleryLetterboxCheck(L.isLetterboxed);
  const root = path.join(tmp, "gallery");
  const entry = { key: "s1e05/the-door", kind: "keep", direction: "THE ARK: the door", clipId: "sv-test", beat: 3 };
  assert.equal(PC.galleryPut("a@b.c", entry, png("g-barred.png", 88), root), false);
  assert.equal(PC.galleryGet("a@b.c", entry.key, root), null);
  assert.equal(PC.galleryPut("a@b.c", entry, png("g-clean.png"), root), true);
});

test("the hero of the thumbnail and the cold open is never a letterboxed still", { skip: !ffmpegOk && "no ffmpeg" }, () => {
  const dir = path.join(tmp, "plan-hero");
  fs.mkdirSync(dir, { recursive: true });
  const beat = (i, barPx) => {
    fs.copyFileSync(png(`h${i}.png`, barPx), path.join(dir, `beat${i}.png`));
    return { i, text: `[[THE ARK: wide: NOAH at the door.]] Beat ${i}.`, start: i * 5, dur: 5, kind: "image", file: `beat${i}.png` };
  };
  const plan = { wide: true, beats: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => beat(i, i === 6 || i === 7 ? 88 : 0)) };
  fs.writeFileSync(path.join(dir, "hero.txt"), "6"); // the owner's pick is a barred still
  O.setLetterboxCheck(L.isLetterboxed);
  const ranked = O.heroRanking(dir, plan, true);
  assert.notEqual(ranked[0].b.i, 6);
  assert.notEqual(ranked[0].b.i, 7);
  assert.deepEqual(ranked.slice(-2).map((x) => x.b.i).sort(), [6, 7], "the barred ones go to the back");
  O.setLetterboxCheck(() => false);
});

// ---- empty pictures (opening.ts) — used only for the motion prompt and the clip check
const castNames = ["NOAH", "SHEM", "HAM", "THE WEDDING GUESTS", "THE GUARDS"];

test("an empty picture: a direction that names nobody, and nothing else", () => {
  const empty = (t, o = {}) => O.isEmptyPicture(t, { names: castNames, ...o });
  assert.equal(empty("[[THE ARK: medium: the long dark chest seen through heavy slanting grey rain, its great door shut flush, water at its foot.]] And the rain fell."), true);
  assert.equal(empty("[[THE ARK AFLOAT: wide: nothing but grey water to every horizon, not a living thing in sight.]] Alone."), true, "a widened denial");
  assert.equal(empty("[[THE ARK: the door swinging shut by itself — only light, no figure; nothing else appears; no hand.]] Shut."), true);
  assert.equal(empty("[[THE ARK: wide: the great door. No Noah in this scene.]] The door waited."), true, "a cast name only in a denial");
  assert.equal(empty("[[THE ARK AFLOAT: the face of the deep, dark and still, waves forty feet high.]] And the waters covered all."), true, "the face of the deep is water");
  assert.equal(empty("[[End card grammar: the lamp close and warm.]] Like and follow!", { endCard: true }), true);
});

test("pictures with people are never empty (the reviewer's cases)", () => {
  const empty = (t, o = {}) => O.isEmptyPicture(t, { names: castNames, places: ["THE TEMPLE COURTS"], ...o });
  for (const t of [
    "[[THE TEMPLE COURTS: wide: three anxious leaders in white turbans hurrying across the pavement.]]",
    "[[GOSHEN: Egyptian herders standing still by their cattle.]]",
    "[[THE MOUNTAIN: the whole multitude in a hushed ring.]]",
    "[[NAZARETH: close on the carpenter's knuckles rapping on the door.]]",
    "[[THE WALL: wide: THE GUARDS small and far off on the ramparts.]]",
    "[[THE TABERNACLE: Oholiab and the weavers at the great loom.]]",
    "[[THE PLAIN: ten thousand foreheads bowed to the ground.]]",
    "[[THE HILL: a shepherd boy with no sandals alone on the hill.]]",
    "[[THE TENT: the golden chest carried in on its poles.]]",
    "[[THE SHORE: robes and tent flaps streaming in the wind.]]",
    "[[THE WALL: they wait in silence.]]",
    "[[THE COURT: row after row of gleaming chariots.]]",
    "[[THE STREET: the wedding guests laughing.]]",
  ]) assert.equal(empty(t), false, t);
  // a customer screenplay with no [[direction]] is never judged on its spoken words
  assert.equal(empty("The customers line up outside the shop at dawn."), false);
  assert.equal(empty("The sea at dawn, calm and empty."), false, "no direction: never empty");
  assert.equal(empty("[[THE ARK: wide: the ramp at dawn.]] Noah waited.", { castPresent: true }), false, "the renderer cast someone into it");
  assert.equal(empty("[[LAMP ROOM: the lamp glowing.]] Hello.", { frame: true }), false, "the lamp room never is");
});

test("an empty picture moves only with a positive-only prompt, or holds", () => {
  const rain = O.emptyMotionOf("[[THE ARK: medium: the long dark chest seen through heavy slanting grey rain, its great door shut flush. No people anywhere.]]");
  assert.match(rain, /the rain falling/);
  for (const w of ["people", "person", "figure", "face", "hand", "silhouette", "character", "nobody", "no one", "mouth"]) {
    assert.ok(!new RegExp(`\\b${w}\\b`, "i").test(rain), `"${w}" in: ${rain}`);
  }
  assert.match(O.emptyMotionOf("[[KEEP s1e05/the-door-swings-shut: THE ARK: medium: the ONE great plank door swinging shut in the dark wall.]]"), /the door swinging slowly/);
  assert.match(O.emptyMotionOf("[[THE ARK: the closed door. Motion: a thin thread of light creeps under the door.]]"), /a thin thread of light creeps under the door/);
  assert.equal(O.emptyMotionOf("[[End card grammar: the lamp close and warm, the night deep behind it.]]"), null, "nothing moves: an eased still");
});

// ---- the cast without the LLM (story-forms.ts)
const SCRIPT = [
  "# CAST — NOAH: Physical — a very old man of about 90, still strong, a long white beard, an oatmeal-brown robe. Personality — patient.",
  "# CAST — ISAAC: Physical — a boy of about ten, curly hair, a short brown tunic. Personality — curious.",
  "# CAST — THE GREY-HAIRED MOTHER: Physical — an old woman, sturdy and warm, a grey braid. Personality — steady.",
  "# CAST — THE SPICE SELLER: Physical — a thin man in a striped robe. Personality — loud.",
  "# CAST — JESUS: Physical — a man of about 33, cream robes. Personality — kind.",
  "# GROUP — THE WEDDING GUESTS: townspeople at a wedding feast in bright clothes.",
  "NARRATOR: [[THE ARK: wide.]] Noah built the ark.",
].join("\n");
const BEATS = [
  "[[THE ARK: wide: NOAH and THE GREY-HAIRED MOTHER at the door.]] Noah smiled.",
  "[[THE HILL: ISAAC running.]] Isaac ran.",
  "[[THE ARK: THE GREY-HAIRED MOTHER waving.]] Isaac waved back.",
  "[[THE MARKET: THE SPICE SELLER shouting.]] Spices!",
  "[[THE FEAST: THE WEDDING GUESTS dancing.]] The wedding guests danced.",
];

test("the script cast: registry matched by name AND age, unregistered only if seen twice", () => {
  const reg = [
    { charname: "NOAH", design: "REGISTERED NOAH, a man of about 95", aliases: ["the old man"] },
    { charname: "ISAAC", design: "REGISTERED ISAAC, a grown man of about forty", aliases: ["the son"] },
  ];
  const cast = SF.castFromScript(SCRIPT, reg, { beats: BEATS });
  const by = Object.fromEntries(cast.map((c) => [c.name, c]));
  assert.deepEqual(cast.map((c) => c.name), ["NOAH", "ISAAC", "THE GREY-HAIRED MOTHER"], "the seller and the guests (one picture each) and JESUS (no line) are left out");
  assert.equal(by.NOAH.design, "REGISTERED NOAH, a man of about 95", "within ten years: the registered look");
  assert.equal(by.NOAH.registered, true);
  assert.deepEqual(by.NOAH.aliases, ["the old man"]);
  assert.match(by.ISAAC.design, /a boy of about ten/, "boy Isaac never gets grown Isaac's sheet");
  assert.equal(by.ISAAC.registered, false);
  assert.equal(by["THE GREY-HAIRED MOTHER"].design, "an old woman, sturdy and warm, a grey braid.", "the physical part of the profile");
  assert.equal(SF.ageOfDesign("a teenager of about fifteen"), 15);
  assert.equal(SF.sameAge(15, 85), false);
  assert.ok(SF.castFromScript(`${SCRIPT}\nJESUS: Come to me.`, []).some((c) => c.name === "JESUS"), "JESUS where He speaks");
  assert.deepEqual(SF.castFromScript("NARRATOR: no cast lines here.", reg), []);
});

// ---- letterbox: a dark sky over a head is not a bar; a bloom clip is not refused
test("a single dark band that is not painted black is a picture, not a bar", () => {
  // sv-0f1c5074 beat 0: a night sky (mean 8.6) above a head, ending on its hairline
  const sky = picture((x, y) => (y < 52 ? 5 + 7 * rnd() : scene(x, y)));
  assert.equal(L.detectLetterbox(sky, W, H).letterboxed, false);
  // a real single bar is pure black
  assert.equal(L.detectLetterbox(picture(bars(87, 0)), W, H).letterboxed, true);
  // a matched pair may be a little lighter (compression)
  assert.equal(L.detectLetterbox(picture((x, y) => (y < 88 || y >= H - 88 ? 6 + 4 * rnd() : scene(x, y))), W, H).letterboxed, true);
});

test("a clip is judged by its middle frame; the cold open never refuses a bloom shot for its clip", { skip: !ffmpegOk && "no ffmpeg" }, () => {
  const dir = path.join(tmp, "plan-cold");
  fs.mkdirSync(dir, { recursive: true });
  const clip = (name, barsFrom, barsTo) => {
    const f = path.join(dir, name);
    const en = `enable=between(t\\,${barsFrom}\\,${barsTo})`;
    const box = `drawbox=x=0:y=0:w=iw:h=88:color=black:t=fill:${en},drawbox=x=0:y=ih-88:w=iw:h=88:color=black:t=fill:${en}`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=5", "-vf", box, "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
    assert.equal(r.status, 0, String(r.stderr));
    return name;
  };
  clip("dark-start.mp4", 0, 1.2);
  clip("barred.mp4", 0, 5);
  assert.equal(L.isLetterboxed(path.join(dir, "dark-start.mp4")), false, "middle frame clean");
  assert.equal(L.isLetterboxed(path.join(dir, "barred.mp4")), true);
  const beats = [0, 4, 8, 12].map((i) => {
    fs.copyFileSync(png(`c${i}.png`), path.join(dir, `beat${i}.png`));
    const file = `anim${i}.mp4`;
    fs.copyFileSync(path.join(dir, i === 4 || i === 8 ? "barred.mp4" : "dark-start.mp4"), path.join(dir, file));
    return { i, text: `[[THE HILL: wide: a shepherd on the hill ${i}.]] Beat.`, start: i * 5, dur: 5, kind: "anim", file, ...(i === 4 ? { motion: "bloom" } : {}) };
  });
  O.setLetterboxCheck(L.isLetterboxed);
  const shots = O.pickColdOpenShots(dir, { wide: true, beats }, 12);
  O.setLetterboxCheck(() => false);
  const picked = (shots ?? []).map((s) => s.i);
  assert.ok(!picked.includes(8), `the barred clip is refused: ${picked}`);
  assert.ok(picked.includes(4), `the bloom shot is not refused for its clip: ${picked}`);
});
