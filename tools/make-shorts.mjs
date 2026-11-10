// Auto-Shorts: derive three vertical Shorts from a mastered episode —
// (1) the hook/cold-open, (2) the tear-beat zone (~70%), (3) the quiz chant.
// Runs ON THE SERVER (needs the master, plan.json, DejaVu font, ffmpeg):
//   node /home/echoforge/make-shorts.mjs <clipId>
// Output: data/renders/shorts/<clipId>-short-{1,2,3}.mp4  (1080x1920)
// Look: full-width film letterboxed over a blurred self background, the
// locked pre-title band up top, episode code beneath it.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const ID = process.argv[2];
if (!ID) { console.error("usage: node make-shorts.mjs <clipId>"); process.exit(1); }
const APP = "/home/echoforge/app";
const DIR = path.join(APP, "data/renders/plan-" + ID);
const MASTER = path.join(APP, "data/renders", ID + ".mp4");
const OUTDIR = path.join(APP, "data/renders/shorts");
const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
fs.mkdirSync(OUTDIR, { recursive: true });
if (!fs.existsSync(MASTER)) { console.error("no master for", ID); process.exit(1); }
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "plan.json"), "utf8"));

// The episode code rides from the clip title ("… — S1E03: …").
const db = new DatabaseSync(path.join(APP, "data/echoforge.db"), { readOnly: true });
const row = db.prepare("SELECT title FROM clips WHERE id=?").get(ID);
const code = (String(row?.title ?? "").match(/S\d+E\d+/i)?.[0] ?? "").toUpperCase();
const BRAND = "Lamplight Bible Stories";

const lead = plan.lead ?? 0;
const dur = plan.duration ?? 0;
const total = lead + dur + (plan.tail ?? 0);
const LEN = 42; // short length; YouTube Shorts allows 60s — leave headroom
const clamp = (t) => Math.max(0, Math.min(t, total - LEN));
// Zone starts: hook+cold open from 0; tear-beat centered on 70% of the
// story; quiz chant sits around 85% of the story.
const zones = [
  ["short-1", 0, "The hook & cold open"],
  ["short-2", clamp(lead + dur * 0.70 - LEN / 2), "The tear-beat"],
  ["short-3", clamp(lead + dur * 0.85 - LEN / 3), "The quiz chant"],
];

for (const [name, start, label] of zones) {
  const out = path.join(OUTDIR, `${ID}-${name}.mp4`);
  // Blur-pad vertical: film full-width at 1080, blurred self fills 1080x1920.
  const fc =
    `[0:v]split=2[bg][fg];` +
    `[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24,eq=brightness=-0.18[b];` +
    `[fg]scale=1080:-2[f];[b][f]overlay=(W-w)/2:(H-h)/2,` +
    `drawtext=fontfile=${FONT}:text='${BRAND}':fontsize=42:fontcolor=0xf2b63c:borderw=3:bordercolor=black@0.7:x=(w-text_w)/2:y=170` +
    (code ? `,drawtext=fontfile=${FONT}:text='${code}':fontsize=34:fontcolor=0xf3ebdc@0.9:borderw=3:bordercolor=black@0.7:x=(w-text_w)/2:y=236` : "") +
    `,fade=t=in:d=0.3,fade=t=out:st=${(LEN - 0.5).toFixed(1)}:d=0.5[v]`;
  const r = spawnSync("ffmpeg", [
    "-y", "-v", "error", "-ss", start.toFixed(2), "-t", String(LEN), "-i", MASTER,
    "-filter_complex", fc, "-map", "[v]", "-map", "0:a?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  if (r.status !== 0) console.error(name, "FAILED:", String(r.stderr).slice(-200));
  else console.log(name, `OK (${label}, from ${Math.round(start)}s)`, out);
}
console.log("SHORTS DONE", ID);
