// Series localization: dub a whole season's masters into one target language
// with one command, producing <clipId>-<lang>.mp4 beside each master.
// Runs ON THE SERVER:  node /home/echoforge/series-dub.mjs <lang> <clipId> [clipId…]
// COSTS ElevenLabs credits per minute of film — run only on the user's word.
// Orchestrates the proven el-dub.mjs per clip: start → poll → fetch → mux.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const [lang, ...ids] = process.argv.slice(2);
if (!lang || !ids.length) {
  console.error("usage: node series-dub.mjs <lang> <clipId> [clipId…]   (e.g. es, pt, fr, de)");
  process.exit(1);
}
const APP = "/home/echoforge/app";
const run = (args) => {
  const r = spawnSync("node", ["/home/echoforge/el-dub.mjs", ...args], { encoding: "utf8" });
  return (r.stdout + r.stderr).trim();
};

// 1. Start every dub (ElevenLabs runs them concurrently server-side).
const jobs = [];
for (const id of ids) {
  const out = run([id, lang]);
  const dubId = out.match(/dubbing[_ ]?id[":\s]+([A-Za-z0-9]+)/i)?.[1];
  console.log(`start ${id} → ${dubId ?? "FAILED"}${dubId ? "" : `\n${out.slice(-200)}`}`);
  if (dubId) jobs.push({ id, dubId });
}

// 2. Poll until every dub lands (dubbing a feature takes minutes, not hours).
const pending = new Set(jobs.map((j) => j.dubId));
while (pending.size) {
  await new Promise((r) => setTimeout(r, 30_000));
  for (const j of jobs) {
    if (!pending.has(j.dubId)) continue;
    const st = run(["status", j.dubId]);
    if (/dubbed|complete/i.test(st)) { console.log(`done ${j.id}`); pending.delete(j.dubId); }
    else if (/failed|error/i.test(st)) { console.log(`FAILED ${j.id}: ${st.slice(-160)}`); pending.delete(j.dubId); j.failed = true; }
  }
}

// 3. Fetch each dubbed track and mux it over the master (video untouched).
for (const j of jobs) {
  if (j.failed) continue;
  run(["fetch", j.dubId, lang, j.id]);
  const dubDir = path.join(APP, "data/renders", `plan-${j.id}`, "dubs");
  const audio = fs.existsSync(dubDir)
    ? fs.readdirSync(dubDir).filter((f) => f.includes(lang)).map((f) => path.join(dubDir, f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    : null;
  const master = path.join(APP, "data/renders", `${j.id}.mp4`);
  const out = path.join(APP, "data/renders", `${j.id}-${lang}.mp4`);
  if (!audio || !fs.existsSync(master)) { console.log(`mux SKIP ${j.id} (missing ${audio ? "master" : "dub audio"})`); continue; }
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", master, "-i", audio,
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
    "-shortest", "-movflags", "+faststart", out]);
  console.log(r.status === 0 ? `muxed ${out}` : `mux FAILED ${j.id}`);
}
console.log("SERIES DUB DONE", lang, `(${jobs.filter((j) => !j.failed).length}/${ids.length})`);
