// Master Pass, server side: re-encode segments from GPU-upscaled sources
// (up_<original name> files pushed into the plan dir by tools/master-pass.mjs
// on the creator's machine), then resplice. No generation, no billing — pure
// quality: 2x supersampled sources downscaled with lanczos into the frame.
// Usage: node master-encode.mjs <clipId>
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ID = process.argv[2];
const APP = "/home/echoforge/app";
const DIR = path.join(APP, "data/renders/plan-" + ID);
const OUT = path.join(APP, "data/renders/" + ID + ".mp4");
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "plan.json"), "utf8"));
const wide = plan.wide === true;
const W = wide ? 1920 : 1080;
const Hh = wide ? 1080 : 1920;
const straight = plan.cuts === "straight";

function run(args) {
  // Deprioritized: a master encode must never starve live video playback.
  const r = spawnSync("nice", ["-n", "15", "ffmpeg", ...args], { cwd: DIR, stdio: ["ignore", "ignore", "pipe"] });
  if (r.status !== 0) console.log("  ffmpeg err:", String(r.stderr).slice(-200));
  return r.status === 0;
}
function beatFrames(b) {
  const pos = plan.beats.findIndex((x) => x.i === b.i);
  const startF = Math.round(b.start * 30);
  const endF = pos === plan.beats.length - 1 ? Math.round(plan.duration * 30) : Math.round((b.start + b.dur) * 30);
  return Math.max(15, endF - startF);
}
const fades = (dur) =>
  straight ? "null" : `fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0.4, dur - 0.3).toFixed(2)}:d=0.3`;

let done = 0;
for (const b of plan.beats) {
  const up = "up_" + b.file;
  if (!fs.existsSync(path.join(DIR, up))) continue;
  const frames = beatFrames(b);
  const dur = frames / 30;
  let ok;
  if (up.endsWith(".mp4")) {
    const fc = `[0:v]scale=${W}:${Hh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${Hh},fps=30,${fades(dur)},setsar=1,ass=seg_${b.i}.ass[v]`;
    ok = run(["-y", "-stream_loop", "-1", "-t", (dur + 0.5).toFixed(2), "-i", up, "-filter_complex", fc, "-map", "[v]",
      "-frames:v", String(frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-an", `seg_${b.i}.mp4`]);
  } else {
    // Supersampled Ken Burns: zoompan works on the 2x image, outputs the
    // frame size — every rendered pixel comes from a lanczos downscale.
    const zoom = b.i % 2 === 0
      ? `zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${Hh}:fps=30`
      : `zoompan=z='if(eq(on,1),1.12,max(zoom-0.0012,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${Hh}:fps=30`;
    const fc = `[0:v]scale=${W * 2}:${Hh * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${Hh * 2},${zoom},vignette=PI/5,${fades(dur)},setsar=1,ass=seg_${b.i}.ass[v]`;
    ok = run(["-y", "-i", up, "-filter_complex", fc, "-map", "[v]", "-frames:v", String(frames),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-an", `seg_${b.i}.mp4`]);
  }
  if (ok) { done++; if (done % 10 === 0) console.log("  re-encoded", done); }
  else console.log("  FAIL seg", b.i);
}
console.log("re-encoded", done, "segments");
if (!done) process.exit(1);

const files = [plan.hook, plan.openCard, ...plan.beats.map((x) => `seg_${x.i}.mp4`), plan.endCard].filter(Boolean);
fs.writeFileSync(path.join(DIR, "list.txt"), files.map((f) => `file '${f}'`).join("\n"));
if (!run(["-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "silent.mp4"])) throw new Error("concat");
const total = (plan.lead ?? 0) + plan.duration + (plan.tail ?? 0);
const mix = { voice: 1, music: 0.32, amb: 0.14, duck: 6, ...(plan.mix ?? {}) };
const amb = plan.ambience && fs.existsSync(path.join(DIR, plan.ambience));
const mixIns = ["[voB]", "[bed]", "[md]"];
let ambPart = "";
const margs = ["-y", "-i", "silent.mp4", "-i", plan.voiceFile,
  "-f", "lavfi", "-t", String(total), "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=300", "-i", plan.music];
let idx = 4;
if (amb) { margs.push("-i", plan.ambience); ambPart = `[${idx}:a]volume=${mix.amb.toFixed(2)},apad[am];`; idx++; mixIns.push("[am]"); }
// The foley/motif track — was silently dropped by earlier masters; restored.
let sfxPart = "";
if (fs.existsSync(path.join(DIR, "sfxtrack.mp3"))) {
  margs.push("-i", "sfxtrack.mp3"); sfxPart = `[${idx}:a]volume=0.35,apad[fx];`; idx++; mixIns.push("[fx]");
}
// The hook's whisper+riser plays from t=0, before the cards.
let hookPart = "";
if (plan.hookAudio && fs.existsSync(path.join(DIR, plan.hookAudio))) {
  margs.push("-i", plan.hookAudio); hookPart = `[${idx}:a]apad[hk];`; idx++; mixIns.push("[hk]");
}
const fc2 =
  `[1:a]volume=${mix.voice.toFixed(2)},adelay=${Math.round((plan.lead ?? 0) * 1000)}:all=1,apad[vo];[vo]asplit=2[voA][voB];` +
  `[3:a]volume=${mix.music.toFixed(2)},apad[mu];[mu][voA]sidechaincompress=threshold=0.02:ratio=${mix.duck.toFixed(1)}:attack=80:release=900[md];` +
  `[2:a]volume=0.03[bed];` + ambPart + sfxPart + hookPart +
  `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
// Atomic publish: mux to a temp file, then rename — a viewer watching this
// clip mid-master must never see the file change under the player.
const TMP = OUT.replace(/\.mp4$/, ".tmp.mp4");
if (!run([...margs, "-filter_complex", fc2, "-map", "0:v", "-map", "[a]",
  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", TMP])) throw new Error("mux");
fs.renameSync(TMP, OUT);
console.log("MASTERED", ID, total.toFixed(1));
