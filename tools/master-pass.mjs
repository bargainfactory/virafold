// Master Pass, local side: pull a rendered film's visual sources from the
// server, upscale them 2x on this machine's NVIDIA GPU (Real-ESRGAN), then
// ENCODE THE MASTER LOCALLY (operator-console path: segment re-encodes in a
// parallel pool across all cores, concat, full foley/hook mix) and push the
// finished master back. The old server-side encode remains behind --server.
//
//   node tools/master-pass.mjs <clipId> [--limit N] [--server] [--nvenc]
//
//   --server  push up_ files and let the server's master-encode.mjs do the
//             encode (the pre-2026-11-09 behavior; also the automatic
//             fallback if local ffmpeg lacks a needed capability)
//   --nvenc   encode segments on the GPU (h264_nvenc) instead of libx264
//
// Requires: ssh key at ~/.ssh/echoforge_vultr, ffmpeg on PATH, and the
// realesrgan-ncnn-vulkan portable build in tools/realesrgan-dl/x/.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// The renderer's own second-framing recipe (build 42, first five minutes): a
// master re-encodes every scene from its source, so without it the master
// would quietly drop the punch-ins the server cut added. Imported, not copied.
import { reframeFilter } from "../src/lib/server/opening.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = process.argv[2];
const LIMIT = process.argv.includes("--limit") ? Number(process.argv[process.argv.indexOf("--limit") + 1]) : Infinity;
const SERVER_MODE = process.argv.includes("--server");
const NVENC = process.argv.includes("--nvenc");
if (!ID) { console.error("usage: node tools/master-pass.mjs <clipId> [--limit N] [--server] [--nvenc]"); process.exit(1); }

const HOST = "root@45.76.15.204";
const KEY = path.join(os.homedir(), ".ssh", "echoforge_vultr");
const RDIR = `/home/echoforge/app/data/renders/plan-${ID}`;
const OUT_REMOTE = `/home/echoforge/app/data/renders/${ID}.mp4`;
const ESRGAN = path.join(HERE, "realesrgan-dl", "x", "realesrgan-ncnn-vulkan.exe");
const WORK = path.join(HERE, "master-work", ID);
const IN = path.join(WORK, "in");
const OUTD = path.join(WORK, "out");
const ENC = path.join(WORK, "enc");
for (const d of [IN, OUTD, ENC]) fs.mkdirSync(d, { recursive: true });

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr).slice(-300)}`);
  return r.stdout;
}
// A pull from the render box can stall mid-stream when the box is busy (a 23MB
// voice track once sat at 13MB for 20 minutes with the far side already gone):
// keep-alives make a dead link fail within a minute, and every transfer retries.
const SSH_OPTS = ["-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"];
const SSH_OPTS_STR = SSH_OPTS.join(" ");
const ssh = (remote) => sh("ssh", ["-i", KEY, ...SSH_OPTS, HOST, remote]);
// Blocking pause for the synchronous retry paths (spawnSync callers).
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// The render box resets new ssh connections in bursts when many clients connect
// at once (sshd MaxStartups) — an immediate retry lands in the same burst, so
// back off 20s, 40s, 60s… before trying again.
function retry(label, fn, tries = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= tries) throw e;
      console.log(`   ${label} failed (attempt ${attempt}/${tries}): ${String(e.message ?? e).slice(0, 140)} — retrying in ${20 * attempt}s`);
      pauseSync(20000 * attempt);
    }
  }
}
// Git Bash tar needs forward slashes, not C:\ backslashes.
const posix = (p) => p.replace(/\\/g, "/");
// Async ffmpeg for the parallel segment pool.
function ff(args, cwd) {
  return new Promise((resolve) => {
    const p = spawn("ffmpeg", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-2000); });
    p.on("close", (code) => resolve({ code, err }));
  });
}
async function pool(jobs, width) {
  const results = new Array(jobs.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= jobs.length) return;
      results[i] = await jobs[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return results;
}

// 1. The plan tells us which files the film actually shows.
console.log("1/6 reading plan…");
fs.writeFileSync(path.join(WORK, "plan.json"), retry("plan read", () => ssh(`cat ${RDIR}/plan.json`)));
const plan = JSON.parse(fs.readFileSync(path.join(WORK, "plan.json"), "utf8"));
let files = [...new Set(plan.beats.map((b) => b.file))].filter((f) => /\.(png|jpg|mp4)$/.test(f));
if (files.length > LIMIT) files = files.slice(0, LIMIT);
console.log(`   ${files.length} sources (${files.filter((f) => f.endsWith(".mp4")).length} videos)`);

// Only what changed crosses the wire. The render box's uplink collapses to
// ~50KB/s whenever its shared vCPU is being throttled, and one film's stems
// alone are ~300MB (score + ambience WAVs) that never change between passes.
// tar preserves mtimes, so a local copy with the same size and mtime IS the
// remote file — an interrupted transfer differs in size and is pulled again.
function remoteStat(names) {
  if (!names.length) return new Map();
  const out = retry("remote listing", () =>
    ssh(`cd ${RDIR} && stat -c '%n|%s|%Y' ${names.map((n) => `'${n}'`).join(" ")} 2>/dev/null; true`));
  return new Map(out.trim().split("\n").filter(Boolean).map((l) => {
    const [n, s, m] = l.split("|");
    return [n, { size: Number(s), mtime: Number(m) }];
  }));
}
function isCurrent(abs, st) {
  if (!st) return false;
  try {
    const l = fs.statSync(abs);
    return l.size === st.size && Math.abs(Math.round(l.mtimeMs / 1000) - st.mtime) <= 1;
  } catch {
    return false;
  }
}

// While the render box's vCPU is throttled it paces EVERY TCP stream down to
// ~30KB/s — per connection, not per link (measured 2026-11-14: one stream
// 30KB/s, eight streams 204KB/s). So nothing crosses in a single stream: big
// files go as parallel byte ranges, small ones as several tar streams.
const PULL_WIDTH = 10; // 16 tripped sshd's MaxStartups when audits were also connecting
const CHUNK = 4 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function run(cmd, args, stdout = "ignore") {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => { if (!settled) { settled = true; resolve(code); } };
    const p = spawn(cmd, args, { stdio: ["ignore", stdout, "ignore"] });
    p.on("error", () => finish(-1));
    p.on("close", (code) => finish(code));
  });
}
// One byte range of a remote file into a local part file; true when it landed whole.
async function pullRange(name, k, want, part) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const fd = fs.openSync(part, "w");
    const code = await run("ssh", ["-i", KEY, ...SSH_OPTS, HOST,
      `dd if='${RDIR}/${name}' bs=${CHUNK} skip=${k} count=1 iflag=fullblock status=none`], fd);
    fs.closeSync(fd);
    if (code === 0 && fs.statSync(part).size === want) return true;
    if (attempt < 4) await sleep(5000 * attempt);
  }
  return false;
}
async function pullTar(list, destDir) {
  const code = await run("bash", ["-c",
    `set -o pipefail; ssh -i "${posix(KEY)}" ${SSH_OPTS_STR} ${HOST} "tar -C ${RDIR} -cf - ${list.map((f) => `'${f}'`).join(" ")}" | tar -xf - -C "${posix(destDir)}"`]);
  return code === 0;
}

// Pull whatever of `names` differs from the local copy in `destDir` — and
// RESUME rather than restart when a stream dies: each attempt re-lists and
// asks only for what is still missing, and a byte range that already landed is
// kept, so a 100MB ambience stem is never fetched twice. Returns the names
// that exist remotely.
async function pullChanged(label, names, destDir) {
  for (let attempt = 1; ; attempt++) {
    const st = remoteStat(names);
    const present = names.filter((n) => st.has(n));
    const need = present.filter((n) => !isCurrent(path.join(destDir, n), st.get(n)));
    if (attempt === 1) console.log(`   ${need.length} of ${present.length} ${label} changed since the last pass`);
    if (!need.length) return present;
    if (attempt > 6) throw new Error(`${label}: ${need.length} files still missing after ${attempt - 1} attempts`);

    const jobs = [];
    // Big files: one job per byte range. Part names carry the remote size and
    // mtime, so parts of an older version of the file can never be reused.
    const big = need.filter((n) => st.get(n).size > CHUNK).map((n) => {
      const { size, mtime } = st.get(n);
      const stem = `${n}.${size}.${mtime}.part`;
      for (const f of fs.readdirSync(destDir)) {
        if (f.startsWith(`${n}.`) && /\.part\d+$/.test(f) && !f.startsWith(stem)) fs.rmSync(path.join(destDir, f), { force: true });
      }
      const count = Math.ceil(size / CHUNK);
      const parts = Array.from({ length: count }, (_, k) => ({
        file: path.join(destDir, `${stem}${k}`),
        want: k === count - 1 ? size - k * CHUNK : CHUNK,
      }));
      parts.forEach((p, k) => {
        let have = -1;
        try { have = fs.statSync(p.file).size; } catch { /* not pulled yet */ }
        if (have !== p.want) jobs.push(() => pullRange(n, k, p.want, p.file));
      });
      return { n, mtime, parts };
    });
    // Small files: tar streams balanced by size.
    const small = need.filter((n) => st.get(n).size <= CHUNK).sort((a, b) => st.get(b).size - st.get(a).size);
    const smallBytes = small.reduce((s, n) => s + st.get(n).size, 0);
    const buckets = Array.from({ length: Math.max(1, Math.min(PULL_WIDTH, small.length, Math.ceil(smallBytes / 4e5))) },
      () => ({ bytes: 0, list: [] }));
    for (const n of small) {
      const b = buckets.reduce((m, x) => (x.bytes < m.bytes ? x : m));
      b.list.push(n);
      b.bytes += st.get(n).size;
    }
    for (const b of buckets) if (b.list.length) jobs.push(() => pullTar(b.list, destDir));

    const mb = (need.reduce((s, n) => s + st.get(n).size, 0) / 1048576).toFixed(0);
    console.log(`   pulling ${mb}MB in ${jobs.length} stream(s), ${Math.min(PULL_WIDTH, jobs.length)} at a time${attempt > 1 ? ` (attempt ${attempt})` : ""}`);
    // Stagger the first wave: sshd drops a burst of unauthenticated connections.
    const ok = await pool(jobs.map((job, i) => async () => { if (i < PULL_WIDTH) await sleep(i * 400); return job(); }), PULL_WIDTH);
    if (ok.some((x) => !x)) {
      console.log(`   ${label}: ${ok.filter((x) => !x).length} stream(s) interrupted — resuming in ${15 * attempt}s`);
      await sleep(15000 * attempt);
    }

    // Stitch every big file whose ranges all landed; stamp the remote mtime so
    // the next pass recognises it as current.
    for (const { n, mtime, parts } of big) {
      const whole = parts.every((p) => { try { return fs.statSync(p.file).size === p.want; } catch { return false; } });
      if (!whole) continue;
      const dest = path.join(destDir, n);
      const fd = fs.openSync(`${dest}.assembling`, "w");
      for (const p of parts) fs.writeSync(fd, fs.readFileSync(p.file));
      fs.closeSync(fd);
      fs.renameSync(`${dest}.assembling`, dest);
      fs.utimesSync(dest, mtime, mtime);
      for (const p of parts) fs.rmSync(p.file, { force: true });
    }
  }
}

// 2. Pull the changed sources.
console.log("2/6 pulling sources…");
const gotSrc = await pullChanged("sources", files, IN);
if (gotSrc.length !== files.length) throw new Error(`${files.length - gotSrc.length} source files are missing on the server`);

// 3. Upscale: stills straight through; videos via frame explode → GPU → reassemble.
console.log("3/6 upscaling on GPU…");
const t0 = Date.now();
const stills = files.filter((f) => !f.endsWith(".mp4"));
if (stills.length) {
  const sdir = path.join(WORK, "stills");
  fs.mkdirSync(sdir, { recursive: true });
  for (const f of stills) fs.copyFileSync(path.join(IN, f), path.join(sdir, f));
  sh(ESRGAN, ["-i", sdir, "-o", OUTD, "-n", "realesr-animevideov3", "-s", "2", "-g", "1"]);
  for (const f of stills) fs.renameSync(path.join(OUTD, f), path.join(OUTD, `up_${f}`));
  console.log(`   ${stills.length} stills done`);
}
const vids = files.filter((f) => f.endsWith(".mp4"));
for (let i = 0; i < vids.length; i++) {
  const f = vids[i];
  { const upP = path.join(OUTD, `up_${f}`); if (fs.existsSync(upP) && fs.statSync(upP).mtimeMs > fs.statSync(path.join(IN, f)).mtimeMs + 1000 && fs.statSync(path.join(IN, f)).ctimeMs < fs.statSync(upP).mtimeMs) { console.log(`   video ${i + 1}/${vids.length} (${f}) unchanged - reused`); continue; } }
  const srcW = Number(sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", path.join(IN, f)]).trim().split(",")[0]);
  if (srcW >= 1920) { fs.copyFileSync(path.join(IN, f), path.join(OUTD, `up_${f}`)); console.log(`   video ${i + 1}/${vids.length} (${f}) already ${srcW} wide - kept as is`); continue; }
  const fdir = path.join(WORK, "frames");
  const udir = path.join(WORK, "uframes");
  fs.rmSync(fdir, { recursive: true, force: true });
  fs.rmSync(udir, { recursive: true, force: true });
  fs.mkdirSync(fdir, { recursive: true });
  fs.mkdirSync(udir, { recursive: true });
  sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(IN, f), "-fps_mode", "passthrough", path.join(fdir, "f%05d.png")]);
  sh(ESRGAN, ["-i", fdir, "-o", udir, "-n", "realesr-animevideov3", "-s", "2", "-g", "1", "-j", "4:4:4"]);
  const srcRate = sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", path.join(IN, f)]).trim().split(",")[0].trim() || "30";
  sh("ffmpeg", ["-y", "-v", "error", "-framerate", srcRate, "-i", path.join(udir, "f%05d.png"),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-an", path.join(OUTD, `up_${f}`)]);
  console.log(`   video ${i + 1}/${vids.length} (${f}) @${srcRate}`);
}
console.log(`   GPU time ${(Date.now() - t0) / 60000 | 0} min`);

// 4. Push the upscaled sources back only on request (--push-ups): the local
// GPU re-upscales from source beats on every pass, so server-side up_ copies
// only serve the legacy server-side re-encode path and cost ~200MB/episode
// on a 60GB disk.
const ups = fs.readdirSync(OUTD).filter((f) => f.startsWith("up_"));
if (process.argv.includes("--push-ups")) {
  console.log("4/6 pushing upscaled sources…");
  sh("bash", ["-c", `tar -C "${posix(OUTD)}" -czf - ${ups.map((f) => `'${f}'`).join(" ")} | ssh -i "${posix(KEY)}" ${HOST} "tar --no-same-owner -xzf - -C ${RDIR} && chown -R echoforge:echoforge ${RDIR}"`]);
} else {
  console.log("4/6 skipping up_ push (local-encode era; pass --push-ups to restore)");
}

if (SERVER_MODE) {
  // The pre-local-encode path: server re-encodes the touched segments and
  // resplices — detached, so a dropped home-connection can't kill it; then poll.
  console.log("5/6 server re-encode + resplice… (--server)");
  ssh(`cd /home/echoforge/app && sudo -u echoforge bash -c 'nohup node /home/echoforge/master-encode.mjs ${ID} > /tmp/master-${ID}.log 2>&1 & disown'`);
  for (;;) {
    await new Promise((r) => setTimeout(r, 60_000));
    try {
      const live = spawnSync("ssh", ["-i", KEY, HOST, `pgrep -f '[m]aster-encode.mjs ${ID}' > /dev/null && echo RUN || echo DONE`], { encoding: "utf8" });
      if (live.stdout.includes("DONE")) break;
      process.stdout.write(".");
    } catch { /* transient — poll again */ }
  }
  console.log("\n" + ssh(`tail -3 /tmp/master-${ID}.log`).trim());
  console.log("MASTER PASS COMPLETE");
  process.exit(0);
}

// ---- Local encode (the operator-console path) -----------------------------
// Exact replica of server master-encode.mjs, run on this machine's cores.

// 5. Pull everything the encode needs beside the stills: per-segment subtitle
// files, the cards, the hook, the audio stems, and the caption font.
console.log("5/6 local master encode…");
const wide = plan.wide === true;
const W = wide ? 1920 : 1080;
const Hh = wide ? 1080 : 1920;
const straight = plan.cuts === "straight";
const wantNames = [
  ...plan.beats.map((x) => `seg_${x.i}.ass`),
  plan.voiceFile, plan.music, plan.ambience, "sfxtrack.mp3",
  plan.hook, plan.hookAudio, plan.openCard, plan.endCard,
].filter((n) => typeof n === "string" && n.length && !n.includes("/"));
await pullChanged("encode inputs", wantNames, ENC);
const has = (n) => typeof n === "string" && fs.existsSync(path.join(ENC, n));
// libass on Windows won't find the server's DejaVu face — ship it alongside.
const FONTS = path.join(ENC, "fonts");
fs.mkdirSync(FONTS, { recursive: true });
if (!fs.existsSync(path.join(FONTS, "DejaVuSans-Bold.ttf"))) {
  retry("font pull", () =>
    sh("bash", ["-c", `scp -q -i "${posix(KEY)}" ${SSH_OPTS_STR} ${HOST}:/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf "${posix(FONTS)}/DejaVuSans-Bold.ttf"`]));
}
for (const f of ups) fs.copyFileSync(path.join(OUTD, f), path.join(ENC, f));

function beatFrames(b) {
  const pos = plan.beats.findIndex((x) => x.i === b.i);
  const startF = Math.round(b.start * 30);
  const endF = pos === plan.beats.length - 1 ? Math.round(plan.duration * 30) : Math.round((b.start + b.dur) * 30);
  return Math.max(15, endF - startF);
}
const fades = (dur) =>
  straight ? "null" : `fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0.4, dur - 0.3).toFixed(2)}:d=0.3`;
const vcodec = NVENC
  ? ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19", "-b:v", "0", "-pix_fmt", "yuv420p"]
  : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p"];

const GRADES = { warm: "eq=gamma_r=1.05:gamma_b=0.94:saturation=1.12", cool: "eq=gamma_b=1.06:gamma_r=0.95:saturation=0.95", night: "eq=brightness=-0.07:saturation=0.72,colorbalance=bs=0.12:bm=0.06", golden: "colorbalance=rs=0.10:rm=0.05:bs=-0.08,eq=saturation=1.1", dream: "gblur=sigma=1.2,eq=brightness=0.04:saturation=1.08", memory: "colorbalance=rs=0.10:rm=0.07:bs=-0.09,eq=saturation=0.88:brightness=0.03", ahead: "colorbalance=bs=0.09:bm=0.05:rh=0.03,eq=saturation=0.9:brightness=0.04" };
// Per-scene grade from the plan (b.fx.grade). Pass --no-grade for films whose colours were approved as painted (S2E01).
const NO_GRADE = process.argv.includes("--no-grade");
const gradeOf = (b) => (!NO_GRADE && b.fx?.grade && GRADES[b.fx.grade] ? GRADES[b.fx.grade] + "," : "");
const srcRateOf = (f) => { try { return sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", path.join(IN, f)]).trim().split(",")[0].trim() || "30"; } catch { return "30"; } };
const t1 = Date.now();
const jobs = [];
let done = 0, failed = 0;
const slowed = [];
for (const b of plan.beats) {
  const up = "up_" + b.file;
  if (!fs.existsSync(path.join(ENC, up))) continue;
  if (!fs.existsSync(path.join(ENC, `seg_${b.i}.ass`))) fs.writeFileSync(path.join(ENC, `seg_${b.i}.ass`), "[Script Info]\n");
  const frames = beatFrames(b);
  const dur = frames / 30;
  const assPart = `ass=seg_${b.i}.ass:fontsdir=fonts`;
  let args;
  if (up.endsWith(".mp4")) {
    // A clip is NEVER looped. One that is shorter than its scene (15 s is the animator's limit; narration can run longer) is slowed to fit, with blended in-between frames so the slow motion stays smooth; beyond 1.45x the
    // rest is a hold on the last frame. Every clip also gets a cloned tail so a rounding shortfall can never wrap.
    const rate = srcRateOf(b.file);
    const rateN = rate.includes("/") ? Number(rate.split("/")[0]) / Number(rate.split("/")[1]) : Number(rate);
    const nFrames = Number(sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path.join(ENC, up)]).trim().split(",")[0]);
    const clipDur = nFrames / rateN;
    const k = clipDur < dur - 0.04 ? Math.min(1.45, dur / clipDur) : 1;
    const timing = k > 1.001 ? `setpts=PTS*${k.toFixed(5)},framerate=fps=30:interp_start=0:interp_end=255:scene=100,setpts=N/30/TB,` : "fps=30,";
    if (k > 1.001) slowed.push(`scene ${b.i}: clip ${clipDur.toFixed(2)}s under ${dur.toFixed(2)}s -> played at ${(1 / k).toFixed(3)}x${clipDur * k < dur - 0.04 ? `, last frame held ${(dur - clipDur * k).toFixed(2)}s` : ""}`);
    const fc = `[0:v]${timing}tpad=stop_mode=clone:stop_duration=${Math.max(2, dur - clipDur * k + 2).toFixed(2)},scale=${W}:${Hh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${Hh},${reframeFilter(b, frames, W, Hh)}${gradeOf(b)}${fades(dur)},setsar=1,${assPart}[v]`;
    args = ["-y", "-r", rate, "-i", up, "-filter_complex", fc, "-map", "[v]",
      "-frames:v", String(frames), ...vcodec, "-an", `seg_${b.i}.mp4`];
  } else {
    // Supersampled Ken Burns, same recipe as the server encoder.
    const hold = Math.min(15, Math.floor(frames / 4)), span = Math.max(1, frames - 1 - hold);
    const PP = `min(1,max(0,(on-${hold})/${span}))`, EE = `(${PP}*${PP}*(3-2*${PP}))`;
    const zoom = `zoompan=z='1+0.060*${EE}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${Hh}:fps=30`;
    const fc = `[0:v]scale=${W * 2}:${Hh * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${Hh * 2},${zoom},${reframeFilter(b, frames, W, Hh)}vignette=PI/5,${gradeOf(b)}${fades(dur)},setsar=1,${assPart}[v]`;
    args = ["-y", "-i", up, "-filter_complex", fc, "-map", "[v]", "-frames:v", String(frames),
      ...vcodec, "-an", `seg_${b.i}.mp4`];
  }
  jobs.push(async () => {
    const r = await ff(args, ENC);
    if (r.code === 0) { done++; if (done % 10 === 0) console.log("   encoded", done); }
    else { failed++; console.log("   FAIL seg", b.i, r.err.slice(-160)); }
    return r.code;
  });
}
// NVENC sessions are limited; CPU x264 scales with cores.
await pool(jobs, NVENC ? 3 : 6);
console.log(`   ${done} segments encoded${failed ? `, ${failed} FAILED` : ""} in ${Math.round((Date.now() - t1) / 1000)}s`);
for (const l of slowed) console.log("   " + l);
if (!done || failed) {
  console.error("   local segment encode incomplete — falling back to --server path next run");
  process.exit(1);
}

// 6. Concat + the full mix (voice, music bed, brown noise, ambience, foley,
// hook) — byte-for-byte the server recipe — then push the one finished file.
const filesList = [plan.hook, plan.openCard, ...plan.beats.filter((x) => fs.existsSync(path.join(ENC, `seg_${x.i}.mp4`))).map((x) => `seg_${x.i}.mp4`), plan.endCard]
  .filter((n) => typeof n === "string" && fs.existsSync(path.join(ENC, n)));
fs.writeFileSync(path.join(ENC, "list.txt"), filesList.map((f) => `file '${f}'`).join("\n"));
let r = await ff(["-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "silent.mp4"], ENC);
if (r.code !== 0) { console.error("concat failed:", r.err.slice(-300)); process.exit(1); }
const total = (plan.lead ?? 0) + plan.duration + (plan.tail ?? 0);
const mix = { voice: 1, music: 0.32, amb: 0.14, duck: 6, ...(plan.mix ?? {}) };
const amb = has(plan.ambience);
const mixIns = ["[voB]", "[bed]", "[md]"];
let ambPart = "";
const margs = ["-y", "-i", "silent.mp4", "-i", plan.voiceFile,
  "-f", "lavfi", "-t", String(total), "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=300", "-i", plan.music];
let idx = 4;
if (amb) { margs.push("-i", plan.ambience); ambPart = `[${idx}:a]volume=${mix.amb.toFixed(2)},apad[am];`; idx++; mixIns.push("[am]"); }
let sfxPart = "";
if (has("sfxtrack.mp3")) { margs.push("-i", "sfxtrack.mp3"); sfxPart = `[${idx}:a]volume=0.35,apad[fx];`; idx++; mixIns.push("[fx]"); }
let hookPart = "";
if (has(plan.hookAudio)) { margs.push("-i", plan.hookAudio); hookPart = `[${idx}:a]apad[hk];`; idx++; mixIns.push("[hk]"); }
const fc2 =
  `[1:a]volume=${mix.voice.toFixed(2)},adelay=${Math.round((plan.lead ?? 0) * 1000)}:all=1,apad[vo];[vo]asplit=2[voA][voB];` +
  `[3:a]volume=${mix.music.toFixed(2)},apad[mu];[mu][voA]sidechaincompress=threshold=0.02:ratio=${mix.duck.toFixed(1)}:attack=80:release=900[md];` +
  `[2:a]volume=0.03[bed];` + ambPart + sfxPart + hookPart +
  `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},aformat=channel_layouts=stereo,loudnorm=I=-14:TP=-2.0:LRA=11,aresample=48000,afade=t=out:st=${(total - 1.5).toFixed(2)}:d=1.5[a]`;
r = await ff([...margs, "-filter_complex", fc2, "-map", "0:v", "-map", "[a]",
  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000", "-movflags", "+faststart", "master.mp4"], ENC);
if (r.code !== 0) { console.error("mux failed:", r.err.slice(-300)); process.exit(1); }

if (process.argv.includes("--no-push")) { console.log("6/6 master built locally (not pushed): " + path.join(ENC, "master.mp4")); process.exit(0); }
console.log("6/6 pushing master…");
retry("master push", () =>
  sh("bash", ["-c", `scp -q -i "${posix(KEY)}" ${SSH_OPTS_STR} "${posix(path.join(ENC, "master.mp4"))}" ${HOST}:${OUT_REMOTE}.tmp`]));
retry("master swap", () => ssh(`mv ${OUT_REMOTE}.tmp ${OUT_REMOTE} && chown echoforge:echoforge ${OUT_REMOTE}`));
console.log(`MASTERED ${ID} ${total.toFixed(1)} (local encode, ${Math.round((Date.now() - t1) / 1000)}s)`);
console.log("MASTER PASS COMPLETE");
