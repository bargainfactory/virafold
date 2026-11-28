// Tests for build 45's Sharpen: helper tokens and the per-user job claim
// (src/lib/server/finish/sharpen-core.ts, against a scratch database built
// from the real table definitions in db.ts), the helper's own logic
// (public/helper/virafold-sharpen.mjs), and the helper run end to end on small
// synthetic videos against a pretend site, with a stand-in upscaler that
// copies frames (scripts/sharpen-stub-upscaler.mjs) — no graphics card needed.
// Run: node --test scripts/sharpen.test.mjs   (needs ffmpeg and ffprobe on PATH)
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const C = await import(pathToFileURL(path.join(ROOT, "src/lib/server/finish/sharpen-core.ts")).href);
const SJ = await import(pathToFileURL(path.join(ROOT, "src/lib/server/side-jobs-core.ts")).href);
const H = await import(pathToFileURL(path.join(ROOT, "public/helper/virafold-sharpen.mjs")).href);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sharpen-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ── a scratch database with the app's own table definitions ──
function scratchDb() {
  const src = fs.readFileSync(path.join(ROOT, "src/lib/server/db.ts"), "utf8");
  const ddl = (name) => {
    const m = new RegExp("`(CREATE TABLE IF NOT EXISTS " + name + " \\([^`]*\\))`").exec(src);
    assert.ok(m, `db.ts defines ${name}`);
    return m[1];
  };
  const db = new DatabaseSync(":memory:");
  db.exec(ddl("side_jobs"));
  db.exec(ddl("sharpen_tokens"));
  return db;
}
let seq = 0;
function addJob(db, email, kind, { status = "queued", at = Date.now() } = {}) {
  const id = `sj-${++seq}`;
  const iso = new Date(at).toISOString();
  db.prepare("INSERT INTO side_jobs (id, user_email, kind, clip_id, status, input, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?)")
    .run(id, email, kind, `clip-${seq}`, status, iso, iso);
  return id;
}
const statusOf = (db, id) => db.prepare("SELECT status FROM side_jobs WHERE id = ?").get(id).status;
const bearer = (t) => `Bearer ${t}`;

// ─────────────────────────── tokens ───────────────────────────

test("token: 32 random bytes, shown once, stored only as a hash", () => {
  const db = scratchDb();
  const t = C.mintToken();
  assert.match(t.token, /^vfs_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(t.token.split("_").slice(2).join("_"), "base64url").length, 32);
  assert.notEqual(C.mintToken().token, t.token);
  C.saveToken(db, "Ana@Example.com", t.id, t.hash, new Date().toISOString());
  const row = db.prepare("SELECT * FROM sharpen_tokens").get();
  assert.equal(row.user_email, "ana@example.com");
  const secret = t.token.slice(`vfs_${t.id}_`.length);
  assert.ok(!JSON.stringify(row).includes(secret), "the secret is not in the database");
  assert.equal(row.token_hash, C.hashSecret(secret));
  assert.deepEqual(Object.keys(C.tokenInfo(db, "ana@example.com")), ["createdAt", "lastUsedAt"]);
});

test("token: only the current token signs in, and only as its own user", () => {
  const db = scratchDb();
  const a = C.mintToken();
  const b = C.mintToken();
  C.saveToken(db, "ana@example.com", a.id, a.hash, new Date().toISOString());
  C.saveToken(db, "ben@example.com", b.id, b.hash, new Date().toISOString());
  const now = Date.now();
  assert.deepEqual(C.authenticate(db, bearer(a.token), now), { email: "ana@example.com", tokenId: a.id });
  assert.equal(C.authenticate(db, bearer(b.token), now).email, "ben@example.com");
  // wrong, mixed and malformed tokens
  const aSecret = a.token.split("_").slice(2).join("_");
  for (const bad of [
    null, "", "Bearer", "Basic abc", a.token, // no Bearer
    bearer(`vfs_${b.id}_${aSecret}`), // ben's id, ana's secret
    bearer(a.token.slice(0, -1) + (a.token.endsWith("A") ? "B" : "A")), // one character off
    bearer(`vfs_${"0".repeat(16)}_${aSecret}`), // unknown id
    bearer(a.token + "x"), bearer(a.token.toUpperCase()), bearer("vfs_x_y"),
  ]) {
    assert.equal(C.authenticate(db, bad, now), null, String(bad));
  }
  assert.equal(C.sameHash("ab", "ab"), false, "only whole SHA-256 digests compare");
  assert.equal(C.sameHash(a.hash, a.hash), true);
  assert.equal(C.sameHash(a.hash, b.hash), false);
});

test("token: making a new one replaces the old; revoking shuts the helper out", () => {
  const db = scratchDb();
  const old = C.mintToken();
  C.saveToken(db, "ana@example.com", old.id, old.hash, new Date().toISOString());
  const now = Date.now();
  assert.ok(C.authenticate(db, bearer(old.token), now));
  assert.ok(C.tokenInfo(db, "ana@example.com").lastUsedAt, "last use is recorded");
  const fresh = C.mintToken();
  C.saveToken(db, "ana@example.com", fresh.id, fresh.hash, new Date().toISOString());
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sharpen_tokens").get().n, 1);
  assert.equal(C.tokenInfo(db, "ana@example.com").lastUsedAt, null);
  assert.equal(C.authenticate(db, bearer(old.token), now), null);
  assert.ok(C.authenticate(db, bearer(fresh.token), now));
  assert.equal(C.revokeToken(db, "ana@example.com"), true);
  assert.equal(C.authenticate(db, bearer(fresh.token), now), null);
  assert.equal(C.tokenInfo(db, "ana@example.com"), null);
  assert.equal(C.revokeToken(db, "ana@example.com"), false);
});

// ─────────────────────────── claiming jobs ───────────────────────────

test("claim: a helper gets its own user's oldest waiting sharpen job and nobody else's", () => {
  const db = scratchDb();
  const t = Date.now();
  const bens = addJob(db, "ben@example.com", "sharpen", { at: t - 9000 }); // oldest of all, not ana's
  const shorts = addJob(db, "ana@example.com", "shorts", { at: t - 8000 }); // ana's, another kind
  const second = addJob(db, "ana@example.com", "sharpen", { at: t - 1000 });
  const first = addJob(db, "ana@example.com", "sharpen", { at: t - 5000 });
  const done = addJob(db, "ana@example.com", "sharpen", { status: "done", at: t - 7000 });
  assert.equal(C.claimForUser(db, "Ana@Example.com", t), first);
  assert.equal(statusOf(db, first), "running");
  assert.equal(C.claimForUser(db, "ana@example.com", t), second);
  assert.equal(C.claimForUser(db, "ana@example.com", t), null, "nothing left for ana");
  assert.equal(statusOf(db, bens), "queued");
  assert.equal(statusOf(db, shorts), "queued");
  assert.equal(statusOf(db, done), "done");
  assert.equal(C.claimForUser(db, "nobody@example.com", t), null);
});

test("hold: a helper can keep or take back its own open job, never another user's or a closed one", () => {
  const db = scratchDb();
  const t = Date.now();
  const mine = addJob(db, "ana@example.com", "sharpen", { status: "running", at: t - 60000 });
  const requeued = addJob(db, "ana@example.com", "sharpen", { status: "queued" });
  const bens = addJob(db, "ben@example.com", "sharpen", { status: "running" });
  const failed = addJob(db, "ana@example.com", "sharpen", { status: "failed" });
  const other = addJob(db, "ana@example.com", "dub-draft", { status: "running" });
  assert.equal(C.holdForUser(db, "ana@example.com", mine, t), true);
  assert.equal(db.prepare("SELECT updated_at u FROM side_jobs WHERE id = ?").get(mine).u, new Date(t).toISOString(), "its clock restarts");
  assert.equal(C.holdForUser(db, "ana@example.com", requeued, t), true);
  assert.equal(statusOf(db, requeued), "running");
  assert.equal(C.holdForUser(db, "ana@example.com", bens, t), false);
  assert.equal(C.holdForUser(db, "ana@example.com", failed, t), false);
  assert.equal(statusOf(db, failed), "failed");
  assert.equal(C.holdForUser(db, "ana@example.com", other, t), false);
  assert.equal(C.holdForUser(db, "ana@example.com", "sj-nope", t), false);
});

test("stale: a sharpen job silent for six hours goes back to waiting; others are left alone", () => {
  const db = scratchDb();
  const t = Date.now();
  const H6 = 6 * 60 * 60 * 1000;
  assert.equal(C.SHARPEN_STALE_MS, H6);
  const silent = addJob(db, "ana@example.com", "sharpen", { status: "running", at: t - H6 - 1000 });
  const busy = addJob(db, "ana@example.com", "sharpen", { status: "running", at: t - H6 + 60000 });
  const otherKind = addJob(db, "ana@example.com", "shorts", { status: "running", at: t - 2 * H6 });
  const finished = addJob(db, "ana@example.com", "sharpen", { status: "done", at: t - 2 * H6 });
  assert.equal(C.requeueStale(db, t), 1);
  assert.equal(statusOf(db, silent), "queued");
  assert.equal(statusOf(db, busy), "running");
  assert.equal(statusOf(db, otherKind), "running");
  assert.equal(statusOf(db, finished), "done");
  assert.equal(C.claimForUser(db, "ana@example.com", t), silent, "and the next poll picks it up");
});

test("server checks: what can be sharpened, and what counts as a sharpened copy", () => {
  const v = (width, height, durationSec = 60, hasVideo = true) => ({ width, height, durationSec, hasVideo });
  assert.equal(C.sourceProblem(v(1280, 720)), null);
  assert.equal(C.sourceProblem(v(1920, 1080)), null);
  assert.equal(C.sourceProblem(v(1080, 1920)), null);
  assert.match(C.sourceProblem(v(3840, 2160)), /already larger than Full HD/);
  assert.match(C.sourceProblem(v(1440, 1440)), /already larger/);
  assert.match(C.sourceProblem(v(0, 0, 60, false)), /no picture/);
  assert.deepEqual(C.targetSize(v(640, 360)), { width: 1920, height: 1080 });
  assert.deepEqual(C.targetSize(v(720, 1280)), { width: 1080, height: 1920 });
  const src = v(1280, 720, 61.2);
  assert.equal(C.resultProblem(src, v(1920, 1080, 61.2)), null);
  assert.equal(C.resultProblem(src, v(1920, 1080, 61.69)), null, "half a second of slack");
  assert.match(C.resultProblem(src, v(1920, 1080, 61.8)), /must match/);
  assert.match(C.resultProblem(src, v(1920, 1080, 30)), /must match/);
  assert.match(C.resultProblem(src, v(1280, 720, 61.2)), /must be 1920x1080/);
  assert.match(C.resultProblem(src, v(1080, 1920, 61.2)), /must be 1920x1080/, "wrong orientation");
  assert.equal(C.resultProblem(v(720, 1280, 10), v(1080, 1920, 10)), null);
  assert.match(C.resultProblem(src, v(0, 0, 61.2, false)), /no picture/);
  assert.match(C.resultProblem(src, v(1920, 1080, NaN)), /must match/);
  assert.equal(C.SHARPEN_MAX_BYTES, 4 * 1024 ** 3);
});

// ─────────────────────────── helper: pure logic ───────────────────────────

test("helper: settings come from flags or the environment", () => {
  const o = H.parseArgs(["--token", " vfs_x ", "--site", "https://example.test/", "--once"], {});
  assert.deepEqual([o.token, o.site, o.once, o.check], ["vfs_x", "https://example.test", true, false]);
  const e = H.parseArgs([], { VIRAFOLD_TOKEN: "vfs_env", VIRAFOLD_SITE: "https://env.test" });
  assert.deepEqual([e.token, e.site], ["vfs_env", "https://env.test"]);
  assert.equal(H.parseArgs([], {}).site, "https://virafold.ai");
  assert.deepEqual(H.parseArgs(["--frobnicate"], {}).unknown, ["--frobnicate"]);
  assert.equal(H.siteProblem("https://virafold.ai"), null);
  assert.equal(H.siteProblem("http://127.0.0.1:3000"), null);
  assert.match(H.siteProblem("http://virafold.ai"), /https/, "the token never travels in the clear");
  assert.match(H.siteProblem("virafold"), /not a web address/);
});

test("helper: 540p round trip or direct x2?", () => {
  const d = (width, height) => H.decideMethod({ width, height });
  assert.deepEqual(d(1280, 720), { method: "direct", target: { width: 1920, height: 1080 }, pre: null });
  assert.equal(d(640, 360).method, "direct");
  assert.equal(d(854, 480).method, "direct");
  assert.deepEqual(d(720, 1280), { method: "direct", target: { width: 1080, height: 1920 }, pre: null });
  assert.deepEqual(d(1920, 1080), { method: "roundtrip", target: { width: 1920, height: 1080 }, pre: { width: 960, height: 540 } });
  assert.deepEqual(d(1080, 1920), { method: "roundtrip", target: { width: 1080, height: 1920 }, pre: { width: 540, height: 960 } });
  assert.equal(d(1600, 900).method, "roundtrip", "between 720p and 1080p is treated like 1080p");
  assert.equal(d(1440, 1080).method, "roundtrip");
  assert.equal(d(3840, 2160).method, "refuse");
  assert.equal(d(1080, 2400).method, "refuse");
  assert.equal(d(0, 0).method, "refuse");
  assert.equal(H.detailVerdict(0.995), "soft");
  assert.equal(H.detailVerdict(H.SOFT_SSIM), "soft");
  assert.equal(H.detailVerdict(0.9), "sharp");
});

test("helper: chunk planning covers every frame exactly once", () => {
  assert.deepEqual(H.planChunks(0), []);
  assert.deepEqual(H.planChunks(5, 240), [{ index: 0, start: 0, count: 5 }]);
  assert.deepEqual(H.planChunks(480, 240), [{ index: 0, start: 0, count: 240 }, { index: 1, start: 240, count: 240 }]);
  assert.deepEqual(H.planChunks(75, 20).map((c) => [c.start, c.count]), [[0, 20], [20, 20], [40, 20], [60, 15]]);
  for (const [n, size] of [[1, 1], [999, 240], [36000, 240], [241, 240]]) {
    const ch = H.planChunks(n, size);
    assert.equal(ch.reduce((s, c) => s + c.count, 0), n);
    ch.forEach((c, i) => {
      assert.equal(c.index, i);
      assert.equal(c.start, i * size);
      assert.ok(c.count >= 1 && c.count <= size);
    });
  }
});

test("helper: frame rates, probe reading and colour handling", () => {
  assert.deepEqual(H.parseRate("30000/1001"), { num: 30000, den: 1001, fps: 30000 / 1001, text: "30000/1001" });
  assert.equal(H.parseRate("25/1").text, "25");
  assert.equal(H.parseRate("0/0"), null);
  const info = H.readProbe({
    streams: [
      { codec_type: "audio" },
      { codec_type: "video", width: 1920, height: 1080, r_frame_rate: "30/1", avg_frame_rate: "30/1", nb_read_packets: "900", color_space: "bt709", color_range: "tv" },
    ],
    format: { duration: "30.000000" },
  });
  assert.deepEqual([info.width, info.height, info.frames, info.duration, info.hasAudio, info.constantRate, info.rate.text], [1920, 1080, 900, 30, true, true, "30"]);
  assert.equal(H.readProbe({ streams: [{ codec_type: "audio" }] }), null);
  const vfr = H.readProbe({ streams: [{ codec_type: "video", width: 640, height: 360, r_frame_rate: "60/1", avg_frame_rate: "24/1", nb_read_packets: "10" }], format: {} });
  assert.equal(vfr.constantRate, false);
  assert.equal(vfr.rate.text, "24", "a variable-rate video is rebuilt at its average rate");
  assert.equal(H.sourceMatrix({ width: 1920, height: 1080 }), "bt709");
  assert.equal(H.sourceMatrix({ width: 640, height: 360 }), "bt601");
  assert.equal(H.sourceMatrix({ width: 640, height: 360, colorSpace: "bt709" }), "bt709");
  assert.equal(H.sourceMatrix({ width: 1920, height: 1080, colorSpace: "smpte170m" }), "bt601");
  assert.equal(H.parseSsim("[Parsed_ssim_4 @ 000] SSIM Y:0.987654 (19.08) U:0.99 (20.1) V:0.99 (20.2) All:0.989 (19.6)"), 0.987654);
  assert.equal(H.parseSsim("nothing here"), null);
  assert.deepEqual(H.samplePoints(100), [10, 30, 50, 70, 90]);
  assert.deepEqual(H.samplePoints(1), [0]);
});

test("helper: ffmpeg and upscaler arguments", () => {
  const info = { width: 1920, height: 1080, rate: H.parseRate("30000/1001"), colorSpace: "bt709", colorRange: "tv" };
  const plan = H.decideMethod(info);
  const first = H.extractArgs({ source: "in.mp4", info, plan, chunk: { index: 0, start: 0, count: 240 }, outDir: "d" });
  assert.ok(!first.includes("-ss"), "the first chunk starts at the beginning");
  const later = H.extractArgs({ source: "in.mp4", info, plan, chunk: { index: 2, start: 480, count: 240 }, outDir: "d" });
  // half a frame before frame 480, so rounding can never land on 479 or 481
  assert.equal(later[later.indexOf("-ss") + 1], ((479.5 * 1001) / 30000).toFixed(6));
  assert.ok(later.indexOf("-ss") < later.indexOf("-i"), "seek before the input");
  assert.equal(later[later.indexOf("-frames:v") + 1], "240");
  assert.equal(later[later.indexOf("-fps_mode") + 1], "passthrough", "no frame is duplicated or dropped");
  const vf = later[later.indexOf("-vf") + 1];
  assert.match(vf, /^scale=960:540:/, "1080p is shrunk to 960x540 before upscaling");
  assert.match(vf, /in_color_matrix=bt709:out_color_matrix=bt601:in_range=tv:out_range=pc/, "limited-range video → full-range JPEG, on purpose");
  assert.match(vf, /format=yuvj444p$/);
  const exact = H.extractArgs({ source: "in.mp4", info, plan, chunk: { index: 2, start: 480, count: 240 }, outDir: "d", exact: true });
  assert.ok(!exact.includes("-ss"));
  assert.match(exact[exact.indexOf("-vf") + 1], /^select='between\(n\\,480\\,719\)',/);

  const small = { width: 1280, height: 720, rate: H.parseRate("25"), colorSpace: "", colorRange: "" };
  const direct = H.decideMethod(small);
  assert.match(H.extractFilter(small, direct), /^scale=iw:ih:in_color_matrix=bt709/, "720p is upscaled as it is");

  const up = H.upscaleArgs({ inDir: "a", outDir: "b", modelsDir: "m" });
  assert.deepEqual(up, ["-i", "a", "-o", "b", "-n", "realesr-animevideov3", "-s", "2", "-f", "jpg", "-m", "m"]);
  assert.deepEqual(H.upscaleArgs({ inDir: "a", outDir: "b", modelsDir: "", gpu: "1" }).slice(-2), ["-g", "1"]);
  assert.ok(!H.upscaleArgs({ inDir: "a", outDir: "b", gpu: "1; rm -rf /" }).includes("-g"));

  const enc = H.encodeArgs({ inDir: "o", info, plan, out: "p.mp4" });
  assert.equal(enc[enc.indexOf("-framerate") + 1], "30000/1001", "same frame rate, exactly");
  const evf = enc[enc.indexOf("-vf") + 1];
  assert.match(evf, /^scale=1920:1080:.*in_color_matrix=bt601:out_color_matrix=bt709:in_range=pc:out_range=tv/, "full-range JPEG → limited-range video");
  assert.match(evf, /pad=1920:1080/);
  assert.match(evf, /format=yuv420p$/);
  for (const [k, v] of [["-pix_fmt", "yuv420p"], ["-color_range", "tv"], ["-colorspace", "bt709"], ["-c:v", "libx264"]]) assert.equal(enc[enc.indexOf(k) + 1], v);
  assert.ok(enc.includes("-an"));

  const mux = H.muxArgs({ list: "l.txt", source: "in.mp4", out: "r.mp4" });
  assert.deepEqual(mux.slice(mux.indexOf("-map")), ["-map", "0:v:0", "-map", "1:a?", "-c", "copy", "-movflags", "+faststart", "r.mp4"], "sound is copied, not re-encoded");
  assert.equal(H.concatList(["piece-00000.mp4", "it's.mp4"]), "file 'piece-00000.mp4'\nfile 'it'\\''s.mp4'\n");
});

test("helper: it can only ever delete inside its own work folder", () => {
  const root = path.join(tmp, "work-root");
  assert.equal(H.isInside(root, path.join(root, "sj-1")), true);
  assert.equal(H.isInside(root, root), false);
  assert.equal(H.isInside(root, path.join(root, "..", "elsewhere")), false);
  assert.equal(H.isInside(root, `${root}-sibling`), false);
  assert.equal(H.safeName("sj-0b69382e-b17d"), "sj-0b69382e-b17d");
  assert.equal(H.safeName("../../etc/passwd"), "etcpasswd");
  assert.equal(H.safeName(".."), null);
  assert.equal(H.safeName(""), null);
});

test("helper: missing programs are named with their official download pages, and nothing is fetched", () => {
  const empty = path.join(tmp, "empty-bin");
  fs.mkdirSync(empty, { recursive: true });
  const { tools, missing } = H.locateTools({ beside: empty, env: { PATH: empty } });
  assert.equal(tools.ffmpeg, null);
  assert.equal(tools.upscaler, null);
  const text = missing.join("\n");
  assert.match(text, /https:\/\/ffmpeg\.org\/download\.html/);
  assert.match(text, /https:\/\/github\.com\/xinntao\/Real-ESRGAN\/releases/);
  // found beside the helper, one folder down, with its models
  const exe = process.platform === "win32" ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan";
  const sub = path.join(empty, "realesrgan-ncnn-vulkan-20220424-windows");
  fs.mkdirSync(path.join(sub, "models"), { recursive: true });
  fs.writeFileSync(path.join(sub, exe), "");
  assert.match(H.locateTools({ beside: empty, env: { PATH: empty } }).missing.join("\n"), /its model "realesr-animevideov3-x2" is not beside it/);
  fs.writeFileSync(path.join(sub, "models", "realesr-animevideov3-x2.param"), "");
  const found = H.locateTools({ beside: empty, env: { PATH: empty } });
  assert.equal(found.tools.upscaler.cmd, path.join(sub, exe));
  assert.equal(found.tools.upscaler.modelsDir, path.join(sub, "models"));
  // the helper's source has no way to fetch a program
  const src = fs.readFileSync(path.join(ROOT, "public/helper/virafold-sharpen.mjs"), "utf8");
  assert.ok(!/from "node:(?!fs|http|https|path|child_process|url)/.test(src), "only built-in modules it needs");
  assert.ok(!/^import .* from "(?!node:)/m.test(src), "no dependencies");
});

// ─────────────────────────── helper: end to end ───────────────────────────

const ff = (args) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};
const probeFile = (file) => {
  const r = spawnSync("ffprobe", H.probeArgs(file), { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return H.readProbe(JSON.parse(r.stdout));
};
const streamOf = (file, sel, entries) =>
  spawnSync("ffprobe", ["-v", "error", "-select_streams", sel, "-show_entries", `stream=${entries}`, "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim();
const audioMd5 = (file) =>
  spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" }).stdout.trim();

/** The picture's average colour as a screen shows it (R, G, B) — whatever matrix the file is tagged with. */
const meanRgb = (file) => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-vf", "scale=16:16:flags=area,format=rgb24", "-f", "rawvideo", "-"], { maxBuffer: 1 << 20 });
  assert.equal(r.status, 0, String(r.stderr));
  const sum = [0, 0, 0];
  r.stdout.forEach((v, i) => (sum[i % 3] += v));
  return sum.map((v) => v / (r.stdout.length / 3));
};
const sameColour = (a, b, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 3, `${what}: average colour moved from ${b.map((x) => x.toFixed(1))} to ${a.map((x) => x.toFixed(1))}`));

/**
 * A pretend Virafold: the five worker routes, one user, one token, jobs in
 * memory. `cutFirstDownloadAt` breaks the first download off after that many
 * bytes so the helper has to resume.
 *
 * The upload is the real one's protocol — GET (how much is held), PUT (one
 * part at an offset), POST (complete) — and it decides with the server's own
 * rules (sharpen-core chunkProblem / partFile), so the helper is tested
 * against what the site really answers.
 *   cutUpload: {onPut, afterBytes}  the connection drops during that PUT, after
 *                                   that many of its bytes reached the disk
 *   losePartAfterPut: n             after the n-th PUT is acknowledged the site
 *                                   loses its copy (a restart, a sweep)
 */
async function pretendSite({ token, jobs, cutFirstDownloadAt = 0, cutUpload = null, losePartAfterPut = 0 }) {
  const log = { requests: [], ranges: [], progress: [], failed: {}, uploaded: {}, authFailures: 0, puts: [], statusAsked: 0 };
  let cut = cutFirstDownloadAt;
  let putCount = 0;
  const partsDir = fs.mkdtempSync(path.join(tmp, "site-parts-"));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      log.authFailures++;
      req.resume();
      return send(401, { error: "This helper token is not valid." });
    }
    log.requests.push(`${req.method} ${url.pathname}${url.search}`);
    const m = /^\/api\/sharpen\/worker\/jobs\/([^/]+)\/(source|progress|result|fail)$/.exec(url.pathname);
    if (url.pathname === "/api/sharpen/worker/next") {
      const resume = url.searchParams.get("resume");
      if (resume) {
        const j = jobs.find((x) => x.id === resume && (x.status === "queued" || x.status === "running"));
        if (j) j.status = "running";
        return send(200, { job: j ? j.view : null, gone: !j });
      }
      const j = jobs.find((x) => x.status === "queued");
      if (j) j.status = "running";
      return send(200, { job: j ? j.view : null, gone: false });
    }
    const job = m && jobs.find((x) => x.id === decodeURIComponent(m[1]));
    if (!job || (job.status !== "running" && job.status !== "queued")) {
      req.resume();
      return send(410, { error: "This job is no longer open.", code: "gone" });
    }
    if (m[2] === "source") {
      const size = fs.statSync(job.file).size;
      const etag = `"${size}-v1"`;
      const r = /bytes=(\d+)-/.exec(req.headers.range ?? "");
      const start = r && req.headers["if-range"] === etag ? Number(r[1]) : 0;
      log.ranges.push(req.headers.range ?? "none");
      const head = { "Content-Type": "video/mp4", ETag: etag, "Accept-Ranges": "bytes", "Content-Length": String(size - start) };
      if (start > 0) head["Content-Range"] = `bytes ${start}-${size - 1}/${size}`;
      res.writeHead(start > 0 ? 206 : 200, head);
      if (cut > 0) {
        const part = fs.readFileSync(job.file).subarray(start, start + cut);
        cut = 0;
        res.write(part, () => res.destroy()); // the connection drops mid-file
        return;
      }
      return fs.createReadStream(job.file, { start }).pipe(res);
    }
    if (m[2] === "progress" || m[2] === "fail") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const b = JSON.parse(body || "{}");
        if (m[2] === "progress") log.progress.push({ id: job.id, ...b });
        else {
          job.status = "failed";
          log.failed[job.id] = b.message;
        }
        send(200, { ok: true });
      });
      return;
    }
    // result: in parts, like the real route
    if (req.method === "GET") {
      log.statusAsked++;
      const file = C.partFile(partsDir, job.id, url.searchParams.get("key") ?? "");
      if (!file) return send(400, { error: "no key", code: "bad_request" });
      return send(200, { received: C.partSize(file), chunkBytes: C.SHARPEN_CHUNK_BYTES });
    }
    if (req.method === "PUT") {
      const file = C.partFile(partsDir, job.id, url.searchParams.get("key") ?? "");
      if (!file) {
        req.resume();
        return send(400, { error: "no key", code: "bad_request" });
      }
      const offset = Number(url.searchParams.get("offset") ?? NaN);
      const total = Number(url.searchParams.get("total") ?? NaN);
      const length = Number(req.headers["content-length"] ?? NaN);
      const size = C.partSize(file);
      const problem = C.chunkProblem({ offset, total, length, size });
      log.puts.push({ offset, length, size, refused: problem?.code ?? null });
      if (problem) {
        req.resume();
        const { status, ...body } = problem;
        return send(status, body);
      }
      const n = ++putCount;
      const bufs = [];
      let got = 0;
      let dropped = false;
      req.on("data", (d) => {
        if (dropped) return;
        bufs.push(d);
        got += d.length;
        if (cutUpload && cutUpload.onPut === n && got >= cutUpload.afterBytes) {
          dropped = true;
          fs.appendFileSync(file, Buffer.concat(bufs).subarray(0, cutUpload.afterBytes)); // what arrived is kept
          req.socket.destroy(); // and the connection is gone
        }
      });
      req.on("end", () => {
        if (dropped) return;
        fs.appendFileSync(file, Buffer.concat(bufs));
        const received = C.partSize(file);
        if (losePartAfterPut === n) fs.rmSync(file, { force: true });
        send(200, { received, total });
      });
      return;
    }
    // POST: "that was all of it"
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      const b = JSON.parse(text || "{}");
      const file = C.partFile(partsDir, job.id, String(b.key ?? ""));
      if (!file) return send(400, { error: "no key", code: "bad_request" });
      const have = C.partSize(file);
      if (have !== b.total) return send(409, { error: "incomplete", code: "incomplete", received: have });
      const dest = path.join(tmp, `uploaded-${job.id}.mp4`);
      fs.rmSync(dest, { force: true });
      fs.renameSync(file, dest);
      job.status = "done";
      log.uploaded[job.id] = dest;
      send(201, { ok: true, clipId: "sh-new", title: `${job.view.title} (sharpened)` });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { site: `http://127.0.0.1:${server.address().port}`, log, partsDir, close: () => new Promise((r) => server.close(r)) };
}

function ctxFor(site, token, workRoot, extra = {}, real = "", clientOpts = {}) {
  const lines = [];
  const { tools, missing } = H.locateTools(
    real
      ? { beside: real, env: { PATH: process.env.PATH } }
      : { beside: path.join(tmp, "nothing-here"), env: { PATH: process.env.PATH, VIRAFOLD_SHARPEN_UPSCALER: path.join(ROOT, "scripts/sharpen-stub-upscaler.mjs") } }
  );
  assert.deepEqual(missing, [], "ffmpeg and ffprobe are needed for this test");
  return { ctx: { client: H.createHttpClient({ site, token, ...clientOpts }), tools, workRoot, log: (s) => lines.push(s), chunkFrames: 20, ...extra }, lines };
}

const FONT = path.join(ROOT, "public/fonts/Anton-Regular.ttf").replace(/\\/g, "/").replace(":", "\\:");

test("end to end: a 360p video is downloaded (resuming a broken download), sharpened in chunks and uploaded", { timeout: 300000 }, async () => {
  const src = path.join(tmp, "small.mp4");
  // 3 s, 25 frames a second, a frame counter burnt in, stereo tone
  ff(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-vf", `drawtext=fontfile='${FONT}':text='%{n}':x=40:y=40:fontsize=120:fontcolor=white:box=1:boxcolor=black`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", src]);
  const srcInfo = probeFile(src);
  assert.equal(srcInfo.frames, 75);
  const token = "vfs_0123456789abcdef_" + "A".repeat(43);
  const jobs = [{ id: "sj-e2e-1", status: "queued", file: src, view: { id: "sj-e2e-1", title: "Small film", bytes: fs.statSync(src).size, durationSec: 3, width: 640, height: 360, force: false } }];
  const site = await pretendSite({ token, jobs, cutFirstDownloadAt: 20000 });
  const workRoot = path.join(tmp, "work-a");
  const keep = path.join(tmp, "must-survive.txt");
  fs.writeFileSync(keep, "not the helper's file");
  try {
    const { ctx, lines } = ctxFor(site.site, token, workRoot, {}, "", { chunkBytes: 64 * 1024 });
    await H.runLoop(ctx, { once: true, pollMs: 10 });
    const said = lines.join("\n");

    // the download broke once and carried on from where it stopped
    assert.equal(site.log.ranges.length, 2, said);
    assert.equal(site.log.ranges[0], "none");
    assert.equal(site.log.ranges[1], "bytes=20000-");
    assert.match(said, /carrying on in/);

    // the result: Full HD, same frames, same rate, same length, limited-range yuv420p, tagged BT.709
    const up = site.log.uploaded["sj-e2e-1"];
    assert.ok(up, said);
    // it went up in parts, each starting exactly where the one before ended, after asking what the site had
    assert.equal(site.log.statusAsked, 1);
    assert.ok(site.log.puts.length >= 2, `sent in ${site.log.puts.length} part(s)`);
    site.log.puts.forEach((p, i) => {
      assert.equal(p.refused, null);
      assert.equal(p.offset, i === 0 ? 0 : site.log.puts[i - 1].offset + site.log.puts[i - 1].length);
      assert.ok(p.length <= 64 * 1024);
    });
    assert.equal(site.log.puts.reduce((n, p) => n + p.length, 0), fs.statSync(up).size);
    const out = probeFile(up);
    assert.deepEqual([out.width, out.height, out.frames, out.rate.text], [1920, 1080, 75, "25"]);
    assert.ok(Math.abs(out.duration - srcInfo.duration) < 0.05);
    assert.equal(streamOf(up, "v:0", "pix_fmt,color_range,color_space"), "yuv420p,tv,bt709");
    // the sound is the original's, bit for bit
    assert.equal(audioMd5(up), audioMd5(src));
    assert.ok(audioMd5(src).startsWith("MD5="));

    // every frame is the right frame: compare each against the source frame of the same number
    const r = spawnSync("ffmpeg", ["-hide_banner", "-i", up, "-i", src, "-filter_complex",
      "[1:v]scale=1920:1080:flags=lanczos[s];[0:v][s]psnr=stats_file=-", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 26 });
    const perFrame = [...r.stdout.matchAll(/psnr_avg:([0-9.]+|inf)/g)].map((x) => (x[1] === "inf" ? 99 : Number(x[1])));
    assert.equal(perFrame.length, 75);
    assert.ok(Math.min(...perFrame) > 28, `lowest frame PSNR ${Math.min(...perFrame)} — a frame is out of place or the colours shifted`);

    // and the colours are the source's (an untagged small video is BT.601; the result is BT.709)
    sameColour(meanRgb(up), meanRgb(src), "360p");

    // progress was reported chunk by chunk, then uploading
    const notes = site.log.progress.map((p) => `${p.note}:${p.done ?? ""}/${p.total ?? ""}`);
    assert.deepEqual(notes, ["downloading:/", "sharpening:1/4", "sharpening:2/4", "sharpening:3/4", "sharpening:4/4", "uploading:4/4"]);
    assert.match(said, /Method: upscale x2, then fit to 1920x1080/);
    assert.match(said, /Done: "Small film \(sharpened\)" is in your library/);

    // it cleaned up after itself and touched nothing else
    assert.deepEqual(fs.readdirSync(workRoot), []);
    assert.equal(fs.readFileSync(keep, "utf8"), "not the helper's file");
    assert.ok(!said.includes(token) && !said.includes("A".repeat(43)), "the token is never printed");
  } finally {
    await site.close();
  }
});

test("end to end: stopped half way, the helper carries on with the pieces it already made", { timeout: 300000 }, async () => {
  const src = path.join(tmp, "small.mp4");
  const token = "vfs_0123456789abcdef_" + "B".repeat(43);
  const jobs = [{ id: "sj-e2e-2", status: "queued", file: src, view: { id: "sj-e2e-2", title: "Resumed film", bytes: fs.statSync(src).size, durationSec: 3, width: 640, height: 360, force: false } }];
  const site = await pretendSite({ token, jobs });
  const workRoot = path.join(tmp, "work-b");
  const marker = path.join(tmp, "stub-failed-once");
  process.env.STUB_FAIL_ONCE = marker;
  try {
    const { ctx, lines } = ctxFor(site.site, token, workRoot);
    // first run: the upscaler dies on the third chunk
    assert.equal(await H.handleJob(jobs[0].view, ctx), "later");
    assert.ok(fs.existsSync(marker));
    const dir = path.join(workRoot, "sj-e2e-2");
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /^piece-\d+\.mp4$/.test(f)), ["piece-00000.mp4", "piece-00001.mp4"]);
    assert.notEqual(jobs[0].status, "failed", "the job is not failed for one stumble");
    assert.deepEqual(site.log.failed, {});
    const made = fs.statSync(path.join(dir, "piece-00000.mp4")).mtimeMs;

    // second run, as after a restart: it asks to resume, and finishes
    await H.runLoop(ctx, { once: true, pollMs: 10 });
    const said = lines.join("\n");
    assert.match(said, /Carrying on with "Resumed film"/);
    assert.ok(site.log.requests.includes("GET /api/sharpen/worker/next?resume=sj-e2e-2"));
    assert.equal(site.log.requests.filter((r) => r.endsWith("/source")).length, 1, "the video was not downloaded twice");
    const out = probeFile(site.log.uploaded["sj-e2e-2"]);
    assert.deepEqual([out.width, out.height, out.frames], [1920, 1080, 75]);
    assert.equal(jobs[0].status, "done");
    assert.deepEqual(fs.readdirSync(workRoot), []);
    assert.ok(made > 0);

    // a job cancelled on the site: its leftovers are cleared, nothing else
    fs.mkdirSync(path.join(workRoot, "sj-cancelled"), { recursive: true });
    fs.writeFileSync(path.join(workRoot, "sj-cancelled", "job.json"), JSON.stringify({ id: "sj-cancelled", title: "Old one" }));
    fs.mkdirSync(path.join(workRoot, "my-own-folder"), { recursive: true });
    fs.writeFileSync(path.join(workRoot, "my-own-folder", "notes.txt"), "mine");
    await H.runLoop(ctx, { once: true, pollMs: 10 });
    assert.deepEqual(fs.readdirSync(workRoot), ["my-own-folder"], "only its own job folders are removed");
  } finally {
    delete process.env.STUB_FAIL_ONCE;
    await site.close();
  }
});

test("end to end: 1080p — soft footage takes the 540p round trip; sharp footage is left alone unless forced", { timeout: 300000 }, async () => {
  // soft: 960x540 footage stretched to 1920x1080 (the case sharpening is for)
  const soft = path.join(tmp, "soft1080.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=size=960x540:rate=30:duration=1", "-vf", "scale=1920:1080:flags=bicubic", "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", soft]);
  // sharp: real 1080p detail (fine noise over a test card)
  const sharp = path.join(tmp, "sharp1080.mp4");
  ff(["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=1", "-vf", "noise=alls=40:allf=t", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", sharp]);
  const token = "vfs_0123456789abcdef_" + "C".repeat(43);
  const view = (id, title, file, force = false) => ({ id, status: "queued", file, view: { id, title, bytes: fs.statSync(file).size, durationSec: 1, width: 1920, height: 1080, force } });
  const jobs = [view("sj-soft", "Soft film", soft), view("sj-sharp", "Sharp film", sharp), view("sj-forced", "Sharp film, forced", sharp, true)];
  const site = await pretendSite({ token, jobs });
  const workRoot = path.join(tmp, "work-c");
  try {
    const { ctx, lines } = ctxFor(site.site, token, workRoot, { chunkFrames: 16 });
    await H.runLoop(ctx, { once: true, pollMs: 10 });
    const said = lines.join("\n");
    const out = probeFile(site.log.uploaded["sj-soft"]);
    assert.deepEqual([out.width, out.height, out.frames, out.rate.text], [1920, 1080, 30, "30"], said);
    assert.match(said, /Method: shrink to 960x540, then upscale x2 to 1920x1080/);
    assert.equal(jobs[1].status, "failed", said);
    assert.match(site.log.failed["sj-sharp"], /already sharp at 1920x1080/);
    assert.match(site.log.failed["sj-sharp"], /Sharpen even if it is already sharp/);
    assert.ok(!site.log.uploaded["sj-sharp"]);
    assert.equal(jobs[2].status, "done", "forcing it does the round trip anyway");
    assert.deepEqual(fs.readdirSync(workRoot), []);
  } finally {
    await site.close();
  }
});

test("end to end: a wrong token stops the helper with a plain message; a refused upload is reported", { timeout: 120000 }, async () => {
  const src = path.join(tmp, "small.mp4");
  const token = "vfs_0123456789abcdef_" + "D".repeat(43);
  const site = await pretendSite({ token, jobs: [] });
  try {
    const { ctx } = ctxFor(site.site, "vfs_0123456789abcdef_" + "X".repeat(43), path.join(tmp, "work-d"));
    await assert.rejects(H.runLoop(ctx, { once: true, pollMs: 10 }), (e) => e instanceof H.HelperError && e.kind === "auth" && /not valid/.test(e.message));
    assert.equal(site.log.authFailures, 1);
  } finally {
    await site.close();
  }
  // a client whose upload is refused by the site's own check
  const calls = [];
  const fake = {
    next: async () => ({ job: null, gone: false }),
    progress: async () => ({}),
    fail: async (id, message) => { calls.push(["fail", id, message]); return {}; },
    download: async (_id, dest) => { fs.copyFileSync(src, dest); },
    upload: async () => { throw new H.HelperError("rejected", "The uploaded file is 30.0 s long and the original is 3.0 s — they must match."); },
  };
  const workRoot = path.join(tmp, "work-e");
  const { ctx, lines } = ctxFor("http://127.0.0.1:1", token, workRoot);
  ctx.client = fake;
  assert.equal(await H.handleJob({ id: "sj-refused", title: "Refused film", bytes: 1 }, ctx), "dropped");
  assert.equal(calls.length, 1);
  assert.match(calls[0][2], /must match\. Nothing was added to your library/);
  assert.match(lines.join("\n"), /The site did not accept "Refused film"/);
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

// The one step a machine without a graphics card cannot run. On a machine that
// has Real-ESRGAN, point REAL_ESRGAN_DIR at its folder (and REAL_ESRGAN_GPU at
// the card number, if it needs one) to run the helper with the real upscaler.
const REAL = process.env.REAL_ESRGAN_DIR ?? "";
test("end to end with the REAL upscaler (only when REAL_ESRGAN_DIR is set)", { skip: !REAL, timeout: 600000 }, async () => {
  const soft = path.join(tmp, "soft1080-real.mp4");
  ff(["-f", "lavfi", "-i", "smptehdbars=size=960x540:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=330:duration=1",
    "-vf", "scale=1920:1080:flags=bicubic", "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_range", "tv", "-c:a", "aac", "-shortest", soft]);
  const small = path.join(tmp, "small720-real.mp4");
  ff(["-f", "lavfi", "-i", "smptehdbars=size=1280x720:rate=24:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", small]);
  const token = "vfs_0123456789abcdef_" + "E".repeat(43);
  const mk = (id, title, file, width, height) => ({ id, status: "queued", file, view: { id, title, bytes: fs.statSync(file).size, durationSec: 1, width, height, force: false } });
  const jobs = [mk("sj-real-1080", "Real 1080", soft, 1920, 1080), mk("sj-real-720", "Real 720", small, 1280, 720)];
  const site = await pretendSite({ token, jobs });
  const workRoot = path.join(tmp, "work-real");
  try {
    const { ctx, lines } = ctxFor(site.site, token, workRoot, { chunkFrames: 16, gpu: process.env.REAL_ESRGAN_GPU ?? "" }, REAL);
    assert.match(ctx.tools.upscaler.cmd, /realesrgan-ncnn-vulkan/);
    await H.runLoop(ctx, { once: true, pollMs: 10 });
    const said = lines.join("\n");
    const a = probeFile(site.log.uploaded["sj-real-1080"] ?? "missing");
    assert.deepEqual([a.width, a.height, a.frames, a.rate.text], [1920, 1080, 30, "30"], said);
    assert.equal(audioMd5(site.log.uploaded["sj-real-1080"]), audioMd5(soft));
    const b = probeFile(site.log.uploaded["sj-real-720"] ?? "missing");
    assert.deepEqual([b.width, b.height, b.frames, b.rate.text], [1920, 1080, 24, "24"], said);
    // The colours came through the JPEG round trip unshifted. An upscaler repaints
    // edges, so frames are not compared dot for dot: on colour bars the picture's
    // average colour must be the source's (a wrong range moves brightness, a
    // wrong matrix moves the colours).
    sameColour(meanRgb(site.log.uploaded["sj-real-1080"]), meanRgb(soft), "1080p round trip");
    sameColour(meanRgb(site.log.uploaded["sj-real-720"]), meanRgb(small), "720p direct");
    console.log("real upscaler: average colour (R G B) " + meanRgb(soft).map((x) => x.toFixed(1)).join(" ") + " → " + meanRgb(site.log.uploaded["sj-real-1080"]).map((x) => x.toFixed(1)).join(" "));
    assert.deepEqual(fs.readdirSync(workRoot), []);
  } finally {
    await site.close();
  }
});

// ─────────────────────────── review fixes: the upload in parts ───────────────────────────

const MB = 1024 * 1024;
const GB = 1024 * MB;

test("upload parts: a part is taken only at the exact end of what the server holds", () => {
  const ok = { offset: 32 * MB, total: 100 * MB, length: 16 * MB, size: 32 * MB };
  assert.equal(C.chunkProblem(ok), null);
  // behind or ahead of the server: refused, WITH how much the server has — that is what the helper resumes from
  for (const offset of [16 * MB, 48 * MB, 0]) {
    const p = C.chunkProblem({ ...ok, offset });
    assert.deepEqual([p.status, p.code, p.received], [409, "offset", 32 * MB]);
  }
  // a part that does not say how large it is is refused, never assumed small
  for (const length of [NaN, 0, -1, 1.5]) assert.equal(C.chunkProblem({ ...ok, length }).status, 411, String(length));
  // one part is at most 32 MB
  assert.equal(C.SHARPEN_CHUNK_MAX, 32 * MB);
  assert.equal(C.chunkProblem({ ...ok, length: 32 * MB }), null);
  assert.deepEqual([C.chunkProblem({ ...ok, length: 32 * MB + 1 }).status, C.chunkProblem({ ...ok, length: 32 * MB + 1 }).code], [413, "chunk_too_large"]);
  // the 4 GB cap holds for the file as a whole, whatever the parts say
  assert.equal(C.chunkProblem({ offset: 0, total: 4 * GB, length: 16 * MB, size: 0 }), null);
  assert.deepEqual([C.chunkProblem({ offset: 0, total: 4 * GB + 1, length: 16 * MB, size: 0 }).status, C.chunkProblem({ offset: 0, total: 4 * GB + 1, length: 16 * MB, size: 0 }).code], [413, "too_large"]);
  // a part may not run past the end of the file it belongs to; the last part may reach it exactly
  assert.equal(C.chunkProblem({ offset: 96 * MB, total: 100 * MB, length: 4 * MB, size: 96 * MB }), null);
  assert.equal(C.chunkProblem({ offset: 96 * MB, total: 100 * MB, length: 4 * MB + 1, size: 96 * MB }).status, 400);
  // nonsense
  for (const bad of [{ offset: NaN }, { offset: -1 }, { offset: 1.5 }, { total: 0 }, { total: NaN }, { total: 10.5 }]) {
    assert.equal(C.chunkProblem({ ...ok, ...bad }).status, 400, JSON.stringify(bad));
  }
  assert.equal(C.SHARPEN_CHUNK_BYTES, 16 * MB, "the helper is told 16 MB parts");
});

test("upload parts: a half-uploaded file is named for its job and its file, and nothing else", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "parts-"));
  const key = "ab".repeat(16);
  assert.equal(C.partFile(dir, "sj-1", key), path.join(dir, `sj-1.${key}.part`));
  for (const [job, k] of [["../x", key], ["sj/1", key], ["", key], ["sj-1", "../../etc"], ["sj-1", "XYZ"], ["sj-1", ""], ["sj-1", "abc"]]) {
    assert.equal(C.partFile(dir, job, k), null, `${job} / ${k}`);
  }
  assert.equal(C.partJobId(`sj-1.${key}.part`), "sj-1");
  assert.equal(C.partJobId("sj-1-0b69382e.part"), null, "not one of these");
  assert.equal(C.partJobId("notes.txt"), null);
  // a new file replaces the parts of an older one; another job's are left alone
  const other = "cd".repeat(16);
  fs.writeFileSync(C.partFile(dir, "sj-1", key), "old file");
  fs.writeFileSync(C.partFile(dir, "sj-1", other), "new file");
  fs.writeFileSync(C.partFile(dir, "sj-2", key), "someone else");
  assert.equal(C.partSize(C.partFile(dir, "sj-1", key)), 8);
  assert.equal(C.partSize(path.join(dir, "nope.part")), 0);
  assert.equal(C.removeParts(dir, "sj-1", other), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`sj-1.${other}.part`, `sj-2.${key}.part`]);
  assert.equal(C.removeParts(dir, "sj-1"), 1);
  assert.deepEqual(fs.readdirSync(dir), [`sj-2.${key}.part`]);
  assert.equal(C.removeParts(path.join(dir, "missing"), "sj-1"), 0);
});

test("upload ledger: room promised to uploads in progress counts against the free disk; one upload per user", () => {
  const L = new C.UploadLedger();
  const t = Date.now();
  const free = 10 * GB;
  assert.equal(C.SHARPEN_SPACE_MARGIN, 2 * GB);
  // each of these alone fits (4 GB + the 2 GB margin < 10 GB) — the old per-request check said yes to all three
  assert.equal(L.admit("job-a", "Ana@Example.com", 4 * GB, free, t), null);
  assert.equal(L.admit("job-b", "ben@example.com", 4 * GB, free, t), null);
  assert.equal(L.reservedByOthers("job-c"), 8 * GB);
  assert.equal(L.admit("job-c", "cy@example.com", 4 * GB, free, t), "no_space", "8 GB are already promised");
  assert.equal(L.slots.has("job-c"), false, "a refused upload holds nothing");
  // a second upload for the same user waits, however much room there is
  assert.equal(L.admit("job-a2", "ana@example.com", 1 * MB, 1000 * GB, t), "busy_user");
  // the same job carries on (its own promise is not counted against it), and what it has written is no longer promised
  assert.equal(L.admit("job-a", "ana@example.com", 3 * GB, free - 1 * GB, t + 1000), null);
  L.advance("job-a", 1 * GB, t + 2000);
  assert.equal(L.reservedByOthers("job-c"), 5 * GB);
  // free space falling under the promises while it writes: the next part is refused
  assert.equal(L.admit("job-b", "ben@example.com", 4 * GB, 6 * GB, t + 3000), "no_space");
  assert.equal(L.slots.has("job-b"), true, "its place is kept for when there is room again");
  // an upload that went quiet, and one whose job is closed, give their room back
  L.prune(t + C.SHARPEN_UPLOAD_IDLE_MS - 1, () => true);
  assert.equal(L.slots.size, 2);
  L.prune(t + C.SHARPEN_UPLOAD_IDLE_MS - 1, (id) => id !== "job-b");
  assert.deepEqual([...L.slots.keys()], ["job-a"], "job-b's job was cancelled");
  L.prune(t + 2000 + C.SHARPEN_UPLOAD_IDLE_MS + 1, () => true);
  assert.equal(L.slots.size, 0);
  assert.equal(L.admit("job-c", "cy@example.com", 4 * GB, free, t), null);
  L.release("job-c");
  assert.equal(L.reservedByOthers("x"), 0);
  // where free space cannot be read, only the one-per-user rule applies
  assert.equal(L.admit("job-d", "di@example.com", 4 * GB, null, t), null);
  assert.equal(L.admit("job-d2", "di@example.com", 4 * GB, null, t), "busy_user");
});

test("stale parts: a half-uploaded file a day old goes, unless its job is running", () => {
  const db = scratchDb();
  const dir = fs.mkdtempSync(path.join(tmp, "sweep-"));
  const now = Date.now();
  const key = "ef".repeat(16);
  const running = addJob(db, "ana@example.com", "sharpen", { status: "running" });
  const queued = addJob(db, "ana@example.com", "sharpen", { status: "queued" });
  const failed = addJob(db, "ana@example.com", "sharpen", { status: "failed" });
  const fresh = addJob(db, "ben@example.com", "sharpen", { status: "queued" });
  const put = (name, ageMs) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, "x");
    const at = new Date(now - ageMs);
    fs.utimesSync(f, at, at);
  };
  const DAY = 24 * 60 * 60 * 1000;
  assert.equal(C.SHARPEN_PART_STALE_MS, DAY);
  put(`${running}.${key}.part`, 3 * DAY); // old, but a helper is on it
  put(`${queued}.${key}.part`, DAY + 60000);
  put(`${failed}.${key}.part`, DAY + 60000);
  put(`sj-unknown.${key}.part`, DAY + 60000);
  put("sj-old-style-0b69382e.part", DAY + 60000); // a name from before the parts had keys
  put(`${fresh}.${key}.part`, DAY - 60000); // not a day old yet
  put("readme.txt", 9 * DAY); // not a part
  assert.equal(C.sweepStaleParts(db, dir, now), 4);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${fresh}.${key}.part`, `${running}.${key}.part`, "readme.txt"].sort());
  assert.equal(C.sweepStaleParts(db, dir, now), 0);
  assert.equal(C.sweepStaleParts(db, path.join(dir, "missing"), now), 0);
});

test("starting a sharpen: one job a video, three open at most, and no sharpening a sharpened copy unless forced", () => {
  const db = scratchDb();
  const open = (email, clipId, status = "queued") => {
    const id = `sj-r${++seq}`;
    const iso = new Date().toISOString();
    db.prepare("INSERT INTO side_jobs (id, user_email, kind, clip_id, status, input, created_at, updated_at) VALUES (?, ?, 'sharpen', ?, ?, '{}', ?, ?)").run(id, email, clipId, status, iso, iso);
    return id;
  };
  const ana = "ana@example.com";
  assert.equal(C.sharpenRefusal(db, "Ana@Example.com", "sv-1", false), null);
  // two requests that both passed the first look: the second look, taken with nothing awaited before the insert, stops the second
  const first = open(ana, "sv-1");
  assert.deepEqual(C.sharpenRefusal(db, ana, "sv-1", false), { code: "open", jobId: first });
  assert.deepEqual(C.sharpenRefusal(db, ana, "sv-1", true), { code: "open", jobId: first }, "forcing does not make a second job");
  assert.equal(C.sharpenRefusal(db, "ben@example.com", "sv-1", false), null, "another user's jobs are not counted");
  // a sharpened copy
  assert.equal(C.isSharpenedCopy("sh-0b69382e-b17d"), true);
  assert.equal(C.isSharpenedCopy("sv-0b69382e"), false);
  assert.equal(C.isSharpenedCopy("short-1"), false);
  assert.deepEqual(C.sharpenRefusal(db, ana, "sh-abc", false), { code: "copy" });
  assert.equal(C.sharpenRefusal(db, ana, "sh-abc", true), null, "the same override that sharpens an already-sharp video");
  // three open at most; finished ones do not count
  assert.equal(C.SHARPEN_MAX_OPEN, 3);
  open(ana, "sv-2", "running");
  open(ana, "sv-old", "done");
  open(ana, "sv-older", "failed");
  assert.equal(C.sharpenRefusal(db, ana, "sv-3", false), null);
  open(ana, "sv-3");
  assert.deepEqual(C.sharpenRefusal(db, ana, "sv-4", false), { code: "too_many" });
  assert.deepEqual(C.sharpenRefusal(db, ana, "sh-abc", true), { code: "too_many" }, "forcing does not lift the cap");
});

// ─────────────────────────── review fixes: the helper's upload ───────────────────────────

const noiseFile = (name, bytes) => {
  const f = path.join(tmp, name);
  const b = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) b[i] = (i * 7919 + (i >> 8) * 31 + 13) & 255;
  fs.writeFileSync(f, b);
  return f;
};
const openJob = (id) => ({ id, status: "running", file: "", view: { id, title: `Film ${id}` } });

test("helper upload: a part cut off mid-way is not lost — the upload carries on from the byte the site reached", { timeout: 60000 }, async () => {
  const file = noiseFile("up-a.bin", 300 * 1024 + 123);
  const token = "vfs_0123456789abcdef_" + "F".repeat(43);
  const site = await pretendSite({ token, jobs: [openJob("sj-up-a")], cutUpload: { onPut: 2, afterBytes: 10000 } });
  try {
    const client = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, retryWaitMs: 5 });
    const seen = [];
    const res = await client.upload("sj-up-a", file, (sent, total) => seen.push([sent, total]), { key: "a1".repeat(16) });
    assert.equal(res.clipId, "sh-new");
    assert.ok(fs.readFileSync(site.log.uploaded["sj-up-a"]).equals(fs.readFileSync(file)), "the file arrived whole and in order");
    const offsets = site.log.puts.map((p) => p.offset);
    assert.deepEqual(offsets.slice(0, 3), [0, 65536, 65536 + 10000], "the third part starts where the broken one stopped");
    assert.equal(site.log.statusAsked, 2, "asked at the start, and again after the break");
    assert.ok(site.log.puts.every((p) => p.refused === null));
    // progress never goes backwards and ends at the whole file
    const size = fs.statSync(file).size;
    seen.forEach(([sent, total], i) => {
      assert.equal(total, size);
      assert.ok(i === 0 || sent >= seen[i - 1][0]);
    });
    assert.deepEqual(seen.at(-1), [size, size]);
  } finally {
    await site.close();
  }
});

test("helper upload: a wrong offset is answered with what the site holds, and the helper goes on from there", { timeout: 60000 }, async () => {
  const file = noiseFile("up-b.bin", 300 * 1024);
  const size = fs.statSync(file).size;
  const token = "vfs_0123456789abcdef_" + "G".repeat(43);
  const key = "b2".repeat(16);

  // the site's answer itself
  const site = await pretendSite({ token, jobs: [openJob("sj-up-b"), openJob("sj-up-c"), openJob("sj-up-d")], losePartAfterPut: 2 });
  try {
    const put = (job, offset, body) =>
      fetch(`${site.site}/api/sharpen/worker/jobs/${job}/result?key=${key}&offset=${offset}&total=${size}`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body });
    const wrong = await put("sj-up-d", 5, Buffer.alloc(100));
    assert.equal(wrong.status, 409);
    assert.deepEqual(await wrong.json().then((j) => [j.code, j.received]), ["offset", 0]);
    site.log.puts.length = 0;

    // the site loses its copy after the second part (a restart there): the third part is refused
    // with "I hold nothing", and the helper sends the file again from the start
    const client = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, retryWaitMs: 5 });
    await client.upload("sj-up-b", file, () => {}, { key });
    assert.ok(fs.readFileSync(site.log.uploaded["sj-up-b"]).equals(fs.readFileSync(file)));
    const refused = site.log.puts.filter((p) => p.refused);
    assert.deepEqual(refused.map((p) => [p.offset, p.size, p.refused]), [[131072, 0, "offset"]]);
    const after = site.log.puts.slice(site.log.puts.indexOf(refused[0]) + 1);
    assert.equal(after[0].offset, 0, "it starts again from what the site holds — nothing");
    assert.equal(after.reduce((n, p) => n + p.length, 0), size);

    // a restarted helper asks first, and sends only what is missing
    const half = 100000;
    fs.writeFileSync(C.partFile(site.partsDir, "sj-up-c", key), fs.readFileSync(file).subarray(0, half));
    site.log.puts.length = 0;
    site.log.statusAsked = 0;
    const fresh = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, retryWaitMs: 5 });
    await fresh.upload("sj-up-c", file, () => {}, { key });
    assert.equal(site.log.statusAsked, 1);
    assert.equal(site.log.puts[0].offset, half);
    assert.equal(site.log.puts.reduce((n, p) => n + p.length, 0), size - half, "the first 100000 bytes were not sent twice");
    assert.ok(fs.readFileSync(site.log.uploaded["sj-up-c"]).equals(fs.readFileSync(file)));

    // the site holding MORE than the file has means it is not this file: the helper must rebuild and rename it
    fs.writeFileSync(C.partFile(site.partsDir, "sj-up-d", key), Buffer.alloc(size + 1));
    await assert.rejects(fresh.upload("sj-up-d", file, () => {}, { key }), (e) => e instanceof H.HelperError && e.kind === "restart");
    // and a file with no upload name is never sent
    await assert.rejects(fresh.upload("sj-up-d", file, () => {}, {}), (e) => e instanceof H.HelperError && e.kind === "fatal");
    await assert.rejects(fresh.upload("sj-up-d", file, () => {}, { key: "../../x" }), (e) => e.kind === "fatal");
  } finally {
    await site.close();
  }
});

test("helper upload: a line that keeps breaking ends as 'carry on later', not as a failed video", { timeout: 60000 }, async () => {
  const file = noiseFile("up-e.bin", 200 * 1024);
  const token = "vfs_0123456789abcdef_" + "H".repeat(43);
  const site = await pretendSite({ token, jobs: [openJob("sj-up-e")] });
  try {
    let puts = 0;
    const flaky = async (u, init) => {
      if (init?.method === "PUT" && ++puts > 1) throw new TypeError("fetch failed");
      return fetch(u, init);
    };
    const client = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, retryWaitMs: 1, fetchImpl: flaky });
    await assert.rejects(client.upload("sj-up-e", file, () => {}, { key: "e5".repeat(16) }), (e) => e instanceof H.HelperError && e.kind === "retry" && /broke off at/.test(e.message));
    assert.equal(C.partSize(C.partFile(site.partsDir, "sj-up-e", "e5".repeat(16))), 65536, "what arrived is kept for the next try");
  } finally {
    await site.close();
  }
});

test("helper upload: parts get smaller when something in between will not take them whole", { timeout: 60000 }, async () => {
  const file = noiseFile("up-f.bin", 200 * 1024);
  const token = "vfs_0123456789abcdef_" + "L".repeat(43);
  const site = await pretendSite({ token, jobs: [openJob("sj-up-f"), openJob("sj-up-g")] });
  try {
    // a proxy in front of the site that refuses any request body over 20 KB, in its own words (not the site's JSON)
    const sizes = [];
    const narrow = async (u, init) => {
      if (init?.method === "PUT") {
        sizes.push(init.body.length);
        if (init.body.length > 20 * 1024) return new Response("<html>413 Request Entity Too Large</html>", { status: 413 });
      }
      return fetch(u, init);
    };
    const client = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, minChunkBytes: 4 * 1024, retryWaitMs: 1, fetchImpl: narrow });
    await client.upload("sj-up-f", file, () => {}, { key: "f6".repeat(16) });
    assert.deepEqual(sizes.slice(0, 3), [65536, 32768, 16384], "halved until it went through");
    assert.ok(fs.readFileSync(site.log.uploaded["sj-up-f"]).equals(fs.readFileSync(file)));
    // but the site's own "too large" is final, and a part cannot shrink below its floor
    const stubborn = async (u, init) => (init?.method === "PUT" ? new Response("no", { status: 413 }) : fetch(u, init));
    const c2 = H.createHttpClient({ site: site.site, token, chunkBytes: 64 * 1024, minChunkBytes: 16 * 1024, retryWaitMs: 1, fetchImpl: stubborn });
    await assert.rejects(c2.upload("sj-up-g", file, () => {}, { key: "a7".repeat(16) }), (e) => e instanceof H.HelperError && e.kind === "rejected");
    assert.equal(H.UPLOAD_CHUNK_BYTES, 16 * 1024 * 1024);
    assert.equal(H.UPLOAD_MIN_CHUNK_BYTES, 1024 * 1024);
  } finally {
    await site.close();
  }
});

test("helper: no request follows a redirect, so the token never goes to another address", { timeout: 60000 }, async () => {
  const token = "vfs_0123456789abcdef_" + "J".repeat(43);
  // every call the helper makes says redirect: "error"
  const asked = [];
  const spy = async (u, init) => {
    asked.push({ url: String(u), method: init?.method ?? "GET", redirect: init?.redirect, auth: init?.headers?.Authorization });
    return new Response(JSON.stringify({ received: 0, job: null }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const file = noiseFile("up-r.bin", 1000);
  const client = H.createHttpClient({ site: "http://127.0.0.1:9", token, fetchImpl: spy, chunkBytes: 4096, retryWaitMs: 1 });
  await client.next();
  await client.next("sj-1");
  await client.progress("sj-1", { note: "x" });
  await client.fail("sj-1", "y");
  await client.download("sj-1", path.join(tmp, "redirect-dl.mp4")).catch(() => {});
  await client.upload("sj-1", file, () => {}, { key: "c3".repeat(16) }).catch(() => {});
  assert.ok(asked.length >= 6);
  const kinds = new Set(asked.map((a) => `${a.method} ${new URL(a.url).pathname.split("/").pop()}`));
  for (const k of ["GET next", "POST progress", "POST fail", "GET source", "GET result", "PUT result"]) assert.ok(kinds.has(k), `${k} was made (${[...kinds]})`);
  for (const a of asked) {
    assert.equal(a.redirect, "error", `${a.method} ${a.url}`);
    assert.equal(a.auth, `Bearer ${token}`);
  }
  const src = fs.readFileSync(path.join(ROOT, "public/helper/virafold-sharpen.mjs"), "utf8");
  assert.equal((src.match(/fetchImpl\(/g) ?? []).length, (src.match(/redirect: "error"/g) ?? []).length - 1, "every fetch call carries it (one more mention is the comment)");

  // and for real: a site that answers with a redirect gets no second request, and the other address never sees the token
  let stolen = 0;
  const thief = http.createServer((req, res) => {
    if (req.headers.authorization) stolen++;
    res.end("{}");
  });
  await new Promise((r) => thief.listen(0, "127.0.0.1", r));
  const bouncer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(307, { Location: `http://127.0.0.1:${thief.address().port}${req.url}` });
    res.end();
  });
  await new Promise((r) => bouncer.listen(0, "127.0.0.1", r));
  try {
    const real = H.createHttpClient({ site: `http://127.0.0.1:${bouncer.address().port}`, token, chunkBytes: 4096, retryWaitMs: 1 });
    await assert.rejects(real.next(), (e) => e instanceof H.HelperError && e.kind === "retry");
    await assert.rejects(real.upload("sj-1", file, () => {}, { key: "c3".repeat(16) }), (e) => e instanceof H.HelperError);
    await assert.rejects(real.download("sj-1", path.join(tmp, "redirect-dl2.mp4")), (e) => e instanceof H.HelperError);
    assert.equal(stolen, 0);
  } finally {
    await new Promise((r) => bouncer.close(r));
    await new Promise((r) => thief.close(r));
  }
});

test("end to end: stopped during the upload, the helper does not sharpen again — it carries on with the same file", { timeout: 300000 }, async () => {
  const src = path.join(tmp, "small.mp4");
  const token = "vfs_0123456789abcdef_" + "K".repeat(43);
  const jobs = [{ id: "sj-e2e-up", status: "queued", file: src, view: { id: "sj-e2e-up", title: "Upload film", bytes: fs.statSync(src).size, durationSec: 3, width: 640, height: 360, force: false } }];
  const site = await pretendSite({ token, jobs });
  const workRoot = path.join(tmp, "work-up");
  try {
    // first run: the line dies for good after two parts
    let puts = 0;
    let dead = false;
    const dying = async (u, init) => {
      if (dead) throw new TypeError("fetch failed");
      const r = await fetch(u, init);
      if (init?.method === "PUT" && ++puts === 2) dead = true;
      return r;
    };
    const first = ctxFor(site.site, token, workRoot, { uploadTries: 1 }, "", { chunkBytes: 64 * 1024, retryWaitMs: 1, fetchImpl: dying });
    assert.equal(await H.handleJob(jobs[0].view, first.ctx), "later", first.lines.join("\n"));
    const dir = path.join(workRoot, "sj-e2e-up");
    const note = H.readResultNote(path.join(dir, "result.json"), path.join(dir, "result.mp4"));
    assert.ok(note && /^[a-f0-9]{32}$/.test(note.key), "the finished file and its upload name are kept");
    assert.equal(C.partSize(C.partFile(site.partsDir, "sj-e2e-up", note.key)), 2 * 64 * 1024);
    assert.notEqual(jobs[0].status, "failed");
    const madeAt = fs.statSync(path.join(dir, "result.mp4")).mtimeMs;
    const sourcesBefore = site.log.requests.filter((r) => r.endsWith("/source")).length;

    // second run, as after a restart
    site.log.puts.length = 0;
    const second = ctxFor(site.site, token, workRoot, {}, "", { chunkBytes: 64 * 1024, retryWaitMs: 1 });
    await H.runLoop(second.ctx, { once: true, pollMs: 10 });
    const said = second.lines.join("\n");
    assert.match(said, /already sharpened on an earlier run/);
    assert.ok(!/Method:/.test(said), "nothing was sharpened a second time");
    assert.equal(site.log.requests.filter((r) => r.endsWith("/source")).length, sourcesBefore, "nor downloaded again");
    assert.equal(site.log.puts[0].offset, 2 * 64 * 1024, "the upload carried on where it stopped");
    assert.equal(jobs[0].status, "done");
    const out = probeFile(site.log.uploaded["sj-e2e-up"]);
    assert.deepEqual([out.width, out.height, out.frames], [1920, 1080, 75]);
    assert.ok(fs.statSync(site.log.uploaded["sj-e2e-up"]).size === note.size && madeAt > 0);
    assert.deepEqual(fs.readdirSync(workRoot), []);
    // a note that does not describe the file beside it is not trusted
    const stray = path.join(tmp, "stray");
    fs.mkdirSync(stray, { recursive: true });
    fs.writeFileSync(path.join(stray, "result.mp4"), "12345");
    fs.writeFileSync(path.join(stray, "result.json"), JSON.stringify({ key: "d4".repeat(16), size: 4 }));
    assert.equal(H.readResultNote(path.join(stray, "result.json"), path.join(stray, "result.mp4")), null);
    fs.writeFileSync(path.join(stray, "result.json"), JSON.stringify({ key: "nope", size: 5 }));
    assert.equal(H.readResultNote(path.join(stray, "result.json"), path.join(stray, "result.mp4")), null);
    assert.notEqual(H.newUploadKey(), H.newUploadKey());
  } finally {
    await site.close();
  }
});

// ─────────────────────────── review fixes: side jobs ───────────────────────────

test("side jobs: a job the server has started twice is failed at the next boot, not started a third time", () => {
  const db = scratchDb();
  const t = Date.now();
  const attemptsOf = (id) => db.prepare("SELECT attempts FROM side_jobs WHERE id = ?").get(id).attempts;
  const killer = addJob(db, "ana@example.com", "quality", { at: t - 5000 });
  const draft = addJob(db, "ana@example.com", "dub-draft", { at: t - 4000 });
  const helper = addJob(db, "ana@example.com", "sharpen", { status: "running", at: t - 3000 }); // a helper's job: never counted here
  assert.equal(attemptsOf(killer), 0);
  assert.equal(SJ.SIDE_JOB_MAX_ATTEMPTS, 2);

  // start 1 → the process dies → boot
  assert.equal(SJ.claimNextSideJobId(db, ["quality", "melody"], new Date(t).toISOString()), killer);
  assert.deepEqual([statusOf(db, killer), attemptsOf(killer)], ["running", 1]);
  assert.equal(SJ.claimNextSideJobId(db, ["quality", "melody"], new Date(t).toISOString()), null, "nothing else of those kinds");
  assert.deepEqual(SJ.requeueStuckSideJobRows(db, t + 1000), { requeued: 2, failed: 0 });
  assert.equal(statusOf(db, killer), "queued");
  // start 2 → dies again → boot: this time it is failed, with words for the customer
  assert.equal(SJ.claimNextSideJobId(db, ["quality"], new Date(t + 2000).toISOString()), killer);
  assert.equal(attemptsOf(killer), 2);
  assert.equal(C.holdForUser(db, "ana@example.com", helper, t + 2000), true, "the helper took its job up again");
  assert.deepEqual(SJ.requeueStuckSideJobRows(db, t + 3000), { requeued: 1, failed: 1 });
  const row = db.prepare("SELECT status, error FROM side_jobs WHERE id = ?").get(killer);
  assert.equal(row.status, "failed");
  assert.equal(row.error, SJ.SIDE_JOB_GAVE_UP);
  assert.ok(!/[\\/]|ffmpeg|Error:/.test(row.error), "nothing of the server in it");
  assert.equal(SJ.claimNextSideJobId(db, ["quality"], new Date(t + 4000).toISOString()), null, "and it is never started again");
  // the helper's job went back to waiting both times
  assert.deepEqual([statusOf(db, helper), attemptsOf(helper)], ["queued", 0]);

  // the dub-draft runner claims with the same call, so it counts the same way
  for (const boot of [5000, 7000]) {
    assert.equal(SJ.claimNextSideJobId(db, ["dub-draft"], new Date(t + boot).toISOString()), draft);
    SJ.requeueStuckSideJobRows(db, t + boot + 1000);
  }
  assert.equal(statusOf(db, draft), "failed");
  assert.equal(SJ.claimNextSideJobId(db, [], new Date().toISOString()), null);

  // a database whose side_jobs table was made before the column existed gets it from the migration list
  const src = fs.readFileSync(path.join(ROOT, "src/lib/server/db.ts"), "utf8");
  const alter = /"(ALTER TABLE side_jobs ADD COLUMN attempts [^"]+)"/.exec(src);
  assert.ok(alter, "db.ts adds the column to an existing table");
  const old = new DatabaseSync(":memory:");
  old.exec("CREATE TABLE side_jobs (id TEXT PRIMARY KEY, user_email TEXT NOT NULL, kind TEXT NOT NULL, clip_id TEXT, status TEXT NOT NULL DEFAULT 'queued', progress TEXT, input TEXT, result TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
  old.exec("INSERT INTO side_jobs (id, user_email, kind, status, created_at, updated_at) VALUES ('sj-old', 'a@b.c', 'quality', 'queued', '2026-01-01', '2026-01-01')");
  old.exec(alter[1]);
  assert.equal(old.prepare("SELECT attempts FROM side_jobs WHERE id = 'sj-old'").get().attempts, 0);
  assert.throws(() => old.exec(alter[1]), /duplicate column/i, "run again it only says the column is there — db.ts steps over that");
  assert.equal(SJ.claimNextSideJobId(old, ["quality"], new Date().toISOString()), "sj-old");
  // and the table as db.ts makes it today already has the column
  assert.ok(src.indexOf("attempts    INTEGER NOT NULL DEFAULT 0") < src.indexOf(alter[1]));
});

test("side jobs: only an error written for the customer is shown to them", () => {
  const e = new SJ.CustomerError("This video is already vertical. Shorts are cut from landscape (wide) videos.");
  assert.ok(e instanceof Error);
  assert.equal(SJ.customerMessage(e), e.message);
  // anything else — and these are the ones that carry server paths — becomes the one generic sentence
  const leaks = [
    new Error("ENOENT: no such file or directory, stat '/srv/virafold/data/renders/sv-1.mp4'"),
    Object.assign(new Error("EACCES: permission denied, open '/srv/virafold/data/x'"), { code: "EACCES" }),
    new TypeError("Cannot read properties of undefined (reading 'duration')"),
    "ffmpeg: /srv/virafold/data/renders/tmp-melody-sj-1/out.mp4: No space left on device",
    null,
    undefined,
    { message: "I am not an Error", customerFacing: true },
    new SJ.CustomerError("   "),
  ];
  for (const x of leaks) {
    const shown = SJ.customerMessage(x);
    assert.equal(shown, SJ.GENERIC_JOB_ERROR, String(x));
    assert.ok(!/srv|renders|ENOENT|undefined/.test(shown));
  }
  assert.match(SJ.GENERIC_JOB_ERROR, /^Something went wrong on our side\. Please try again; if it keeps happening, contact support\.$/);
  assert.equal(SJ.customerMessage(new SJ.CustomerError("x".repeat(900))).length, 500);
  // the mark, not the class, is what counts (the measuring modules have no imports and mark their own)
  class Local extends Error { customerFacing = true; }
  assert.equal(SJ.customerMessage(new Local("Choose a tune from the list.")), "Choose a tune from the list.");
  assert.equal(SJ.isCustomerError(new Error("x")), false);
  // every build-45 handler throws CustomerError for what it means the customer to read
  for (const f of ["shorts.ts", "melody.ts", "quality.ts", "dub.ts", "melody-core.ts", "quality-core.ts"]) {
    const text = fs.readFileSync(path.join(ROOT, "src/lib/server/finish", f), "utf8");
    assert.match(text, /new CustomerError\(/, f);
    const plain = [...text.matchAll(/throw new Error\(([^\n]*)/g)].map((m) => m[1]);
    for (const p of plain) assert.match(p, /Unknown tune|bad note|melody \$\{mu\}/, `${f}: a plain Error is for our own mistakes only — ${p}`);
  }
  const runner = fs.readFileSync(path.join(ROOT, "src/lib/server/side-jobs.ts"), "utf8");
  assert.match(runner, /error: customerMessage\(e\)/);
  assert.ok(!/error: msg/.test(runner));
});

test("side jobs: ?limit= reaches SQLite as a whole number from 1 to 200", () => {
  const db = scratchDb();
  for (let i = 0; i < 5; i++) addJob(db, "ana@example.com", "quality");
  const list = (limit) => db.prepare("SELECT id FROM side_jobs WHERE user_email = ? ORDER BY created_at DESC LIMIT ?").all("ana@example.com", limit);
  assert.throws(() => list(2.5), /datatype mismatch/i, "what the route used to hand over");
  assert.equal(SJ.clampLimit("2.5"), 2);
  assert.equal(list(SJ.clampLimit("2.5")).length, 2);
  for (const [raw, want] of [["2.5", 2], ["2", 2], [7.9, 7], ["0", 30], ["-3", 30], ["abc", 30], [null, 30], [undefined, 30], ["", 30], ["1e9", 200], [201, 200], ["Infinity", 30], ["NaN", 30], ["0.5", 30], ["1", 1]]) {
    const got = SJ.clampLimit(raw);
    assert.equal(got, want, String(raw));
    assert.ok(Number.isInteger(got) && got >= 1 && got <= 200);
  }
  assert.equal(SJ.clampLimit("999", 10, 50), 50);
});

test("a finished copy takes its own copy of the poster, so it keeps it when the original is deleted", () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "poster-"));
  const renders = path.join(cwd, "data", "renders");
  fs.mkdirSync(renders, { recursive: true });
  const orig = path.join("data", "renders", "sv-orig-thumb.jpg");
  fs.writeFileSync(path.join(cwd, orig), "JPEGDATA");
  const rel = SJ.copyPoster(cwd, orig, "mel-123");
  assert.equal(rel, path.join("data", "renders", "mel-123-thumb.jpg"), "named the way the sweep in maintenance.ts keeps while the video exists");
  assert.notEqual(rel, orig);
  // the original and its poster go; the copy's poster stays
  fs.rmSync(path.join(cwd, orig));
  assert.equal(fs.readFileSync(path.join(cwd, rel), "utf8"), "JPEGDATA");
  // no poster to copy, or an id that is no file name: no poster, and nothing written
  assert.equal(SJ.copyPoster(cwd, null, "mel-124"), null);
  assert.equal(SJ.copyPoster(cwd, path.join("data", "renders", "gone-thumb.jpg"), "mel-125"), null);
  assert.equal(SJ.copyPoster(cwd, rel, "../../evil"), null);
  assert.deepEqual(fs.readdirSync(renders), ["mel-123-thumb.jpg"]);
  // both places that make a copy use it
  const dbSrc = fs.readFileSync(path.join(ROOT, "src/lib/server/db.ts"), "utf8");
  assert.match(dbSrc, /copyPoster\(process\.cwd\(\), src\.thumbPath, v\.id\)/);
  const shSrc = fs.readFileSync(path.join(ROOT, "src/lib/server/finish/sharpen.ts"), "utf8");
  assert.match(shSrc, /copyPoster\(process\.cwd\(\), src\.thumbPath, newId\)/);
  assert.ok(!/orient, thumb_path, \?\s+FROM clips/.test(shSrc), "the sharpened row no longer copies the original's thumb_path column");
});
