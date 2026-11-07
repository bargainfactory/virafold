// Retro episode key art: compose the designed thumbnail for an ALREADY
// rendered episode (same logic as render.ts makeEpisodeThumb, standalone so
// it needs no app build). Run from /home/echoforge/app as echoforge:
//   node /home/echoforge/make-thumb.mjs <clipId>
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const APP = "/home/echoforge/app";
const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const id = process.argv[2];
if (!id) throw new Error("usage: node make-thumb.mjs <clipId>");

const db = new DatabaseSync(path.join(APP, "data/echoforge.db"));
const clip = db.prepare("SELECT id, user_email, title, status FROM clips WHERE id = ?").get(id);
if (!clip) throw new Error("no such clip");
if (clip.status !== "ready") throw new Error(`clip status is ${clip.status}, not ready`);

const planDir = path.join(APP, "data/renders", "plan-" + id);
const plan = JSON.parse(readFileSync(path.join(planDir, "plan.json"), "utf8"));

const stills = plan.beats.filter(
  (b) => b.frame !== true && /\.(png|jpe?g)$/i.test(b.file) && existsSync(path.join(planDir, b.file))
);
if (!stills.length) throw new Error("no story stills on disk");
const argRef = process.argv[3] || null;
// Third arg: a beat index, OR a direct path to approved key art (.png/.jpg).
const heroFile = argRef && /\.(png|jpe?g)$/i.test(argRef) ? argRef : null;
const forced = argRef && !heroFile ? parseInt(argRef, 10) : null;
const target = forced ?? Math.round((plan.beats.length - 1) * 0.7);
const hero = heroFile
  ? { i: -1, file: heroFile, text: "(direct approved art)" }
  : forced != null
    ? (stills.find((b) => b.i === forced) ?? stills.reduce((a, b) => (Math.abs(b.i - target) < Math.abs(a.i - target) ? b : a)))
    : stills.reduce((a, b) => (Math.abs(b.i - target) < Math.abs(a.i - target) ? b : a));
console.log(`hero beat #${hero.i} (${hero.file}) — "${(hero.text || "").slice(0, 70)}"`);

const full = (clip.title || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
const em = full.includes(" — ") ? full.indexOf(" — ") : -1;
let brand = em > 0 ? full.slice(0, em).trim() : "";
if (/the lamp & the thread/i.test(brand)) brand = "Lamplight Bible Stories";
let main = (em > 0 ? full.slice(em + 3) : full).trim();
let ep = "";
const m = main.match(/^(S\d+\s*E\d+)\s*[:.—-]\s*(.+)$/i);
if (m) { ep = m[1].replace(/\s+/g, "").toUpperCase(); main = m[2].trim(); }
const MAIN = (main || full).toUpperCase();
const big = Math.min(170, Math.floor((2560 - 2 * 96) / Math.max(6, MAIN.length) / 0.68));
const brandLine = [brand ? brand.toUpperCase() : null, ep || null].filter(Boolean).join("  ·  ");
writeFileSync(path.join(planDir, "thumb_main.txt"), MAIN, "utf8");
writeFileSync(path.join(planDir, "thumb_brand.txt"), brandLine || " ", "utf8");
const band = 190 + big;
const thumbAbs = path.join(APP, "data/renders", `${id}-thumb.jpg`);

execFileSync("ffmpeg", ["-y", "-i", hero.file, "-frames:v", "1",
  "-vf",
  `scale=2560:1440:force_original_aspect_ratio=increase:flags=lanczos,crop=2560:1440,` +
  `drawbox=y=ih-${band}:h=${band}:color=0x15112a@0.52:t=fill,` +
  `drawtext=fontfile=${FONT}:textfile=thumb_brand.txt:fontsize=54:fontcolor=0xf2b63c:borderw=4:bordercolor=black@0.7:x=96:y=h-${band - 44},` +
  `drawtext=fontfile=${FONT}:textfile=thumb_main.txt:fontsize=${big}:fontcolor=0xf3ebdc:borderw=8:bordercolor=black@0.75:x=96:y=h-${band - 134},` +
  `scale=1280:720:flags=lanczos`,
  "-q:v", "2", thumbAbs], { cwd: planDir, stdio: ["ignore", "inherit", "inherit"] });

db.prepare("UPDATE clips SET thumb_path = ? WHERE id = ? AND user_email = ?")
  .run(path.relative(APP, thumbAbs), id, clip.user_email);
console.log(`THUMB SET ${path.relative(APP, thumbAbs)}`);
