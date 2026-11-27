// S2E01: caption-free English-timed scene segments built exactly as the v5.x release cut builds them
// (v5build.mjs: REFRAME second framings, PATCH picture fixes, new star clips/stills; master-pass recipe
// for every other scene, no colour grade) — minus the burned-in English captions. The French dub then
// re-times these segments. Also builds the French cold open (same four shots, « JÉSUS EST NÉ ! »).
//   node tools/dub-sources-s2e01.mjs <outDir> [segs] [open <frenchWhisper.mp3>]   (then reuse-dub build with "sourceSegments": <outDir>)
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const WORK = "C:/Users/barga/Desktop/Echoforge Studio/tools/master-work/sv-49685947-cdb6-4790-8b5d-3f1b218648c8";
const ENC = `${WORK}/enc`, V5 = `${WORK}/v5`;
const saved = process.argv; process.argv = [process.argv[0], "v5build.mjs"]; // import with no steps
const { REFRAME, PATCH, OPEN_MUSIC, LEAD_F } = await import(pathToFileURL(`${V5}/v5build.mjs`).href);
process.argv = saved;
const OUT = path.resolve(process.argv[2]);
fs.mkdirSync(OUT, { recursive: true });
const steps = process.argv.slice(3);
const plan = JSON.parse(fs.readFileSync(`${WORK}/plan.json`, "utf8"));
const VC = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"];
const probe = (f, e) => spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", ...e, "-of", "csv=p=0", f], { encoding: "utf8" }).stdout.trim().split(",")[0].trim();
const nFrames = (f) => Number(probe(f, ["-count_packets", "-show_entries", "stream=nb_read_packets"]));
const rateOf = (f) => { const m = /up_(.+\.mp4)$/.exec(f); const o = m ? `${WORK}/in/${m[1]}` : null; return probe(o && fs.existsSync(o) ? o : f, ["-show_entries", "stream=r_frame_rate"]) || "30"; };
const rateN = (r) => (r.includes("/") ? Number(r.split("/")[0]) / Number(r.split("/")[1]) : Number(r));
const beatFrames = (b) => { const pos = plan.beats.findIndex((x) => x.i === b.i); const s = Math.round(b.start * 30); const e = pos === plan.beats.length - 1 ? Math.round(plan.duration * 30) : Math.round((b.start + b.dur) * 30); return Math.max(15, e - s); };
function zoompanExpr(parts, frames) {
  const ps = parts.map((p, k) => {
    const f0 = Math.round(p.t * 30), f1 = k + 1 < parts.length ? Math.round(parts[k + 1].t * 30) : frames;
    const P = `clip((on-${f0})/${Math.max(1, f1 - f0 - 1)},0,1)`, E = `(${P}*${P}*(3-2*${P}))`;
    const lin = (a, b) => (a === b ? `${a}` : `(${a}+(${b - a})*${E})`);
    return { f1, z: lin(p.z0, p.z1), cx: lin(p.cx0, p.cx1), cy: lin(p.cy0, p.cy1) };
  });
  const pick = (key) => ps.slice(0, -1).reduceRight((acc, p) => `if(lt(on,${p.f1}),${p[key]},${acc})`, ps[ps.length - 1][key]);
  return { z: pick("z"), x: `max(0,min(iw-iw/zoom,(${pick("cx")})*iw-iw/zoom/2))`, y: `max(0,min(ih-ih/zoom,(${pick("cy")})*ih-ih/zoom/2))` };
}
const NEW_CLIPS = { 65: `${V5}/up_beat65.png`, 66: `${V5}/up_anim66.mp4`, 68: `${V5}/up_beat68.png`, 70: `${V5}/up_anim70.mp4` };
const STILL_CROPY = { 68: 60 };
function job(b) {
  const frames = beatFrames(b), dur = frames / 30;
  const up = NEW_CLIPS[b.i] || `${ENC}/up_${b.file}`;
  const parts = REFRAME[b.i];
  let fc, args;
  if (up.endsWith(".mp4")) {
    const rate = rateOf(up), clipDur = nFrames(up) / rateN(rate);
    const k = clipDur < dur - 0.04 ? Math.min(1.45, dur / clipDur) : 1;
    const timing = k > 1.001 ? `setpts=PTS*${k.toFixed(5)},framerate=fps=30:interp_start=0:interp_end=255:scene=100,setpts=N/30/TB,` : "fps=30,";
    let chain = `[0:v]${timing}tpad=stop_mode=clone:stop_duration=${Math.max(2, dur - clipDur * k + 2).toFixed(2)},scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080`;
    if (PATCH[b.i]) chain += `[c0];${PATCH[b.i]("[c0]", "[c1]")};[c1]null`;
    if (parts) { const { z, x, y } = zoompanExpr(parts, frames); chain += `,scale=3840:2160:flags=lanczos,zoompan=z='${z}':x='${x}':y='${y}':d=1:s=1920x1080:fps=30`; }
    fc = `${chain},setsar=1[v]`;
    args = ["-r", rate, "-i", up];
  } else {
    const ps = parts ?? (() => { const hold = Math.min(15, Math.floor(frames / 4)); return null; })();
    if (ps) {
      const { z, x, y } = zoompanExpr(ps, frames);
      fc = `[0:v]scale=3840:2160:force_original_aspect_ratio=increase:flags=lanczos,crop=3840:2160:(iw-3840)/2:${STILL_CROPY[b.i] ?? "(ih-2160)/2"},zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=1920x1080:fps=30,vignette=PI/5,setsar=1[v]`;
    } else {
      const hold = Math.min(15, Math.floor(frames / 4)), span = Math.max(1, frames - 1 - hold);
      const PP = `min(1,max(0,(on-${hold})/${span}))`, EE = `(${PP}*${PP}*(3-2*${PP}))`;
      fc = `[0:v]scale=3840:2160:force_original_aspect_ratio=increase:flags=lanczos,crop=3840:2160,zoompan=z='1+0.060*${EE}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30,vignette=PI/5,setsar=1[v]`;
    }
    args = ["-i", up];
  }
  const script = path.join(OUT, `seg_${b.i}.fc.txt`);
  fs.writeFileSync(script, fc);
  return () => new Promise((res) => {
    // ENC is the cwd: the patches' movie= overlays (v5_glow51.png, v5_mask58.png) live there already
    const p = spawn("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args, "-filter_complex_script", script, "-map", "[v]", "-frames:v", String(frames), ...VC, "-an", path.join(OUT, `seg_${b.i}.mp4`)], { cwd: ENC, stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => (err += d)); p.on("close", (c) => res(c === 0 ? `${b.i} ok` : `${b.i} FAILED ${err.slice(-300)}`));
  });
}
if (steps.includes("segs")) {
  // PATCH 51/58 would (re)write their overlay PNGs into ENC; they already exist there, so the filter strings only are used
  for (const f of ["v5_glow51.png", "v5_mask58.png"]) if (!fs.existsSync(`${ENC}/${f}`)) throw new Error(`${f} missing in ENC`);
  const jobs = plan.beats.map((b) => job(b));
  let next = 0; const res = [];
  await Promise.all(Array.from({ length: 6 }, async () => { for (;;) { const i = next++; if (i >= jobs.length) return; res[i] = await jobs[i](); } }));
  console.log(res.filter((r) => /FAILED/.test(r)).join("\n") || `${res.length} segments ok`);
}
if (steps.includes("open")) {
  // same four moving shots as the v5.x cold open, French title in the channel style
  const whisper = path.resolve(steps[steps.indexOf("open") + 1]);
  const SHOTS = [
    { src: `${ENC}/up_anim41.mp4`, ss: 0.6, f: 45 }, { src: `${ENC}/up_anim56.mp4`, ss: 0.8, f: 42 },
    { src: `${V5}/up_anim66b.mp4`, ss: 1.0, f: 42 }, { src: `${ENC}/up_anim73.mp4`, ss: 0.3, f: 60 },
  ];
  const LEAD = LEAD_F / 30;
  fs.copyFileSync(`${V5}/anton.ttf`, path.join(OUT, "anton.ttf"));
  fs.writeFileSync(path.join(OUT, "title.txt"), "JÉSUS EST NÉ !");
  const ins = [], legs = [];
  SHOTS.forEach((s, k) => { ins.push("-ss", String(s.ss), "-r", rateOf(s.src), "-i", s.src); legs.push(`[${k}:v]fps=30,scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080,setsar=1,trim=end_frame=${s.f},setpts=PTS-STARTPTS[s${k}]`); });
  const t0 = SHOTS.slice(0, 3).reduce((a, s) => a + s.f, 0) / 30, a = 0.10, b = 1.92;
  const alpha = `if(lt(t,${(t0 + a).toFixed(3)}),0,if(lt(t,${(t0 + a + 0.18).toFixed(3)}),(t-${(t0 + a).toFixed(3)})/0.18,if(lt(t,${(t0 + b - 0.22).toFixed(3)}),1,max(0,(${(t0 + b).toFixed(3)}-t)/0.22))))`;
  const fc = [...legs, `[s0][s1][s2][s3]concat=n=4:v=1:a=0[cat]`,
    `color=c=black:s=1920x330:r=30:d=${(LEAD + 0.5).toFixed(2)},format=rgba,geq=r=0:g=0:b=0:a='165*pow(1-Y/330,1.6)',fade=t=in:st=${(t0 + a).toFixed(3)}:d=0.18:alpha=1,fade=t=out:st=${(t0 + b - 0.22).toFixed(3)}:d=0.22:alpha=1[band]`,
    `[cat][band]overlay=0:0:shortest=1,drawtext=fontfile=anton.ttf:textfile=title.txt:fontsize=178:fontcolor=0xE1121E:borderw=13:bordercolor=white:shadowx=6:shadowy=7:shadowcolor=black@0.55:x=(w-text_w)/2:y=52:alpha='${alpha}',setsar=1[v]`].join(";\n");
  fs.writeFileSync(path.join(OUT, "open.fc.txt"), fc);
  let r = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", ...ins, "-filter_complex_script", "open.fc.txt", "-map", "[v]", "-frames:v", String(LEAD_F), ...VC, "-an", "coldopen_fr.mp4"], { cwd: OUT, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr.slice(-500));
  // opening music: the same Gloria excerpt of the score, dipped under the French whisper
  const M = OPEN_MUSIC;
  const wDur = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", whisper], { encoding: "utf8" }).stdout.trim());
  const wEnd = M.whisperAt + wDur;
  const env = `${M.gain}*(1-${(1 - M.dip).toFixed(2)}*clip((t-${(M.whisperAt - 0.15).toFixed(2)})/0.15,0,1)*clip((${(wEnd + 0.3).toFixed(2)}-t)/0.4,0,1))`;
  r = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", String(M.at), "-t", (LEAD + 1.0).toFixed(2), "-i", `${ENC}/score.wav`, "-i", whisper, "-filter_complex",
    `[0:a]aformat=sample_rates=44100:channel_layouts=stereo,volume='${env}':eval=frame,afade=t=in:d=0.03,afade=t=out:st=${(LEAD - 0.55).toFixed(2)}:d=1.0[m];` +
    `[1:a]aresample=44100,aformat=channel_layouts=stereo,adelay=${Math.round(M.whisperAt * 1000)}:all=1,apad[w];[m][w]amix=inputs=2:duration=first:normalize=0[o]`,
    "-map", "[o]", "-c:a", "pcm_s16le", "open_audio_fr.wav"], { cwd: OUT, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr.slice(-500));
  console.log(`cold open ${nFrames(path.join(OUT, "coldopen_fr.mp4"))} frames; whisper ${wDur.toFixed(2)} s`);
}
