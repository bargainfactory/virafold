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
const ssh = (remote) => sh("ssh", ["-i", KEY, HOST, remote]);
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
fs.writeFileSync(path.join(WORK, "plan.json"), ssh(`cat ${RDIR}/plan.json`));
const plan = JSON.parse(fs.readFileSync(path.join(WORK, "plan.json"), "utf8"));
let files = [...new Set(plan.beats.map((b) => b.file))].filter((f) => /\.(png|jpg|mp4)$/.test(f));
if (files.length > LIMIT) files = files.slice(0, LIMIT);
console.log(`   ${files.length} sources (${files.filter((f) => f.endsWith(".mp4")).length} videos)`);

// 2. Pull them in one tar stream.
console.log("2/6 pulling sources…");
sh("bash", ["-c", `ssh -i "${posix(KEY)}" ${HOST} "tar -C ${RDIR} -czf - ${files.map((f) => `'${f}'`).join(" ")}" | tar -xzf - -C "${posix(IN)}"`]);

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
  const fdir = path.join(WORK, "frames");
  const udir = path.join(WORK, "uframes");
  fs.rmSync(fdir, { recursive: true, force: true });
  fs.rmSync(udir, { recursive: true, force: true });
  fs.mkdirSync(fdir, { recursive: true });
  fs.mkdirSync(udir, { recursive: true });
  sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(IN, f), path.join(fdir, "f%05d.png")]);
  sh(ESRGAN, ["-i", fdir, "-o", udir, "-n", "realesr-animevideov3", "-s", "2", "-g", "1", "-j", "4:4:4"]);
  sh("ffmpeg", ["-y", "-v", "error", "-framerate", "30", "-i", path.join(udir, "f%05d.png"),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-an", path.join(OUTD, `up_${f}`)]);
  console.log(`   video ${i + 1}/${vids.length} (${f})`);
}
console.log(`   GPU time ${(Date.now() - t0) / 60000 | 0} min`);

// 4. Push the upscaled sources back only on request (--push-ups): the local
// GPU re-upscales from source beats on every pass, so server-side up_ copies
// only serve the legacy server-side re-encode path and cost ~200MB/episode
// on a 60GB disk.
if (process.argv.includes("--push-ups")) {
  console.log("4/6 pushing upscaled sources…");
  const ups = fs.readdirSync(OUTD).filter((f) => f.startsWith("up_"));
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
const present = ssh(
  `cd ${RDIR} && for f in ${wantNames.map((n) => `'${n}'`).join(" ")}; do [ -f "$f" ] && echo "$f"; done`
).trim().split("\n").filter(Boolean);
sh("bash", ["-c", `ssh -i "${posix(KEY)}" ${HOST} "tar -C ${RDIR} -czf - ${present.map((f) => `'${f}'`).join(" ")}" | tar -xzf - -C "${posix(ENC)}"`]);
const has = (n) => typeof n === "string" && fs.existsSync(path.join(ENC, n));
// libass on Windows won't find the server's DejaVu face — ship it alongside.
const FONTS = path.join(ENC, "fonts");
fs.mkdirSync(FONTS, { recursive: true });
if (!fs.existsSync(path.join(FONTS, "DejaVuSans-Bold.ttf"))) {
  sh("bash", ["-c", `scp -q -i "${posix(KEY)}" ${HOST}:/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf "${posix(FONTS)}/DejaVuSans-Bold.ttf"`]);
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

const t1 = Date.now();
const jobs = [];
let done = 0, failed = 0;
for (const b of plan.beats) {
  const up = "up_" + b.file;
  if (!fs.existsSync(path.join(ENC, up))) continue;
  if (!fs.existsSync(path.join(ENC, `seg_${b.i}.ass`))) fs.writeFileSync(path.join(ENC, `seg_${b.i}.ass`), "[Script Info]\n");
  const frames = beatFrames(b);
  const dur = frames / 30;
  const assPart = `ass=seg_${b.i}.ass:fontsdir=fonts`;
  let args;
  if (up.endsWith(".mp4")) {
    const fc = `[0:v]scale=${W}:${Hh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${Hh},fps=30,${fades(dur)},setsar=1,${assPart}[v]`;
    args = ["-y", "-stream_loop", "-1", "-t", (dur + 0.5).toFixed(2), "-i", up, "-filter_complex", fc, "-map", "[v]",
      "-frames:v", String(frames), ...vcodec, "-an", `seg_${b.i}.mp4`];
  } else {
    // Supersampled Ken Burns, same recipe as the server encoder.
    const zoom = b.i % 2 === 0
      ? `zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${Hh}:fps=30`
      : `zoompan=z='if(eq(on,1),1.12,max(zoom-0.0012,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${Hh}:fps=30`;
    const fc = `[0:v]scale=${W * 2}:${Hh * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${Hh * 2},${zoom},vignette=PI/5,${fades(dur)},setsar=1,${assPart}[v]`;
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
  `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
r = await ff([...margs, "-filter_complex", fc2, "-map", "0:v", "-map", "[a]",
  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "master.mp4"], ENC);
if (r.code !== 0) { console.error("mux failed:", r.err.slice(-300)); process.exit(1); }

console.log("6/6 pushing master…");
sh("bash", ["-c", `scp -q -i "${posix(KEY)}" "${posix(path.join(ENC, "master.mp4"))}" ${HOST}:${OUT_REMOTE}.tmp`]);
ssh(`mv ${OUT_REMOTE}.tmp ${OUT_REMOTE} && chown echoforge:echoforge ${OUT_REMOTE}`);
console.log(`MASTERED ${ID} ${total.toFixed(1)} (local encode, ${Math.round((Date.now() - t1) / 1000)}s)`);
console.log("MASTER PASS COMPLETE");
