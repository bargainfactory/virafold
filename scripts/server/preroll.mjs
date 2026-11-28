// Re-bake a film's opening from its CURRENT frames, at the length the plan says it has.
// (Source of /root/preroll.mjs on the render box — copy it there with each build.)
//
// Two defects, both baked at render time and untouched by repaints or masters:
//  1. hook.mp4 (the cold open) and the key-art thumbnail are encoded from the hero picture as it
//     was when the render finished. Repaint that frame later (remove an unstaged God figure…)
//     and the film still OPENS on the uncorrected picture, and so does its thumbnail.
//  2. hook.mp4 and card_open.mp4 were encoded from a looped image at ffmpeg's default 25 fps
//     but stamped 30 fps, so each runs 5/6 of its planned length. The voice is delayed by
//     plan.lead while the picture starts after the (short) clips: picture and burned-in
//     captions run 1.1-1.4 s AHEAD of the voice for the whole film.
// This regenerates hook.mp4 and card_open.mp4 with the renderer's own recipes at exactly
// round(seconds*30) frames, and the thumbnail from the current hero still.
//
// Build 42 (the first five minutes): the recipes are no longer copied here — this imports the
// renderer's own src/lib/server/opening.ts (Node strips its types), so a re-bake is the render:
//  - a film with a MOVING cold open (plan.coldOpen) is re-cut from its clips, never from a still,
//    at the exact length its lead was built on; --hero N or --force re-picks the shots;
//  - a film whose still hook carries the title (plan.hookTitled) keeps it; it has no title card;
//  - the thumbnail is the channel style (Anton red, white outline, one line on top);
//  - an INSTALLED thumbnail is never painted over: the owner's S2E01 "JESUS IS BORN!" was
//    written by hand two days after the last bake, and a stale-hero or --force re-run would have
//    replaced it. A thumbnail newer than the last bake note, or a film carrying
//    thumb_installed.json (the library writes it), is left alone and marked; only
//    --replace-installed overrides that.
// usage: node preroll.mjs <clipId> [--apply] [--force] [--hero N] [--no-thumb] [--thumb-only] [--replace-installed] [--title "…"]
//   backups: <file>.prefix.bak     env: VF_APP (app root, default /home/echoforge/app), VF_RENDERS
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const id = argv[0], APPLY = argv.includes("--apply"), THUMB = !argv.includes("--no-thumb");
const APP = process.env.VF_APP || "/home/echoforge/app";
const RENDERS = process.env.VF_RENDERS || `${APP}/data/renders`;
const DIR = `${RENDERS}/plan-${id}`;
const O = await import(pathToFileURL(path.join(APP, "src", "lib", "server", "opening.ts")).href);
// The renderer's letterbox rule (build 44): a hero with painted bars is never the thumbnail or the
// cold open's title shot. (Older app trees have no letterbox.ts; the rule is then simply off.)
try {
  const L = await import(pathToFileURL(path.join(APP, "src", "lib", "server", "letterbox.ts")).href);
  if (O.setLetterboxCheck) O.setLetterboxCheck(L.isLetterboxed);
} catch { /* pre-44 app tree */ }
const WIN = process.platform === "win32";
const FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const faceOr = (n) => { const p = `${APP}/data/fonts/${n}`; return fs.existsSync(p) && !WIN ? p : FONT; };
const CHANNEL = O.channelFont(DIR, APP) ?? faceOr("title.ttf");
const planFile = `${DIR}/plan.json`;
const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
const probe = (f, entries) => { try { return execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", ...entries, "-of", "csv=p=0", f]).toString().trim(); } catch { return ""; } };
const frames = (f) => +probe(f, ["-count_packets", "-show_entries", "stream=nb_read_packets"]) || 0;
const R = plan.wide === true ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 };
const niced = (args) => (WIN ? ["ffmpeg", args] : ["nice", ["-n", "10", "ffmpeg", ...args]]);
const ff = (args) => { const [bin, a] = niced(["-v", "error", ...args]); return execFileSync(bin, a, { cwd: DIR, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 24 }); };
// The Runner opening.ts expects: stderr comes back (ffmpeg's measurements are there).
const run = (cmd, args, cwd) => new Promise((resolve) => {
  const [bin, a] = cmd === "ffmpeg" ? niced(args) : [cmd, args];
  let err = "";
  const p = spawn(bin, a, { cwd, stdio: ["ignore", "ignore", "pipe"] });
  p.stderr.on("data", (d) => { err += d; if (err.length > 400000) err = err.slice(-200000); });
  p.on("error", () => resolve({ code: -1, err }));
  p.on("close", (code) => resolve({ code: code ?? -1, err }));
});
const duration = async (abs) => { const s = (() => { try { return execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs]).toString().trim(); } catch { return ""; } })(); const n = parseFloat(s); return Number.isFinite(n) && n > 0 ? n : null; };
const common = ["-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30", "-an"];
const bak = (abs) => { if (fs.existsSync(abs) && !fs.existsSync(`${abs}.prefix.bak`)) fs.copyFileSync(abs, `${abs}.prefix.bak`); };
const S15 = { w: Math.round(R.w * 1.5), h: Math.round(R.h * 1.5) };
const mt = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const out = [];

// The clip's title, read-only from the app database (the thumbnail's words and the opening title
// come from it); without it, the title text the render left in the plan folder.
let clipTitle = "";
try {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(`${APP}/data/echoforge.db`, { readOnly: true });
  clipTitle = db.prepare("SELECT title FROM clips WHERE id = ?").get(id)?.title ?? "";
  db.close();
} catch { /* no database here */ }
const fileText = (n) => { try { return fs.readFileSync(`${DIR}/${n}`, "utf8").trim(); } catch { return ""; } };
// --title "…" stands in for the database (a copy of a plan folder on another machine).
const titleArg = argv.includes("--title") ? argv[argv.indexOf("--title") + 1] : "";
const titleSource = titleArg || clipTitle || fileText("open_title.txt") || fileText("thumb_main.txt");

// owner's choice of hero: `--hero N` records it in hero.txt, and it then holds for every later run
const HERO_ARG = argv.includes("--hero");
if (HERO_ARG) fs.writeFileSync(`${DIR}/hero.txt`, String(+argv[argv.indexOf("--hero") + 1]));
// The renderer's hero rule (opening.ts heroRanking): a story beat nearest the 70% mark, never the
// end card (S1E19 opened on the lamp picture), never a picture from another episode or one that
// names God; an animated scene counts by the still it moves from; hero.txt leads.
const ranked = O.heroRanking(DIR, { ...plan, hook: plan.hook ?? "hook.mp4" }, true);
const hero = ranked[0] ? { i: ranked[0].b.i, file: ranked[0].still } : null;

// ---- 1. the hook ---------------------------------------------------------------------------
const hookDur = plan.hook ? plan.hookDur ?? 0 : 0;
const THUMB_ONLY = argv.includes("--thumb-only");
// --force: re-bake hook and thumbnail even when the files look current (needed when the CHOICE of hero
// changed - the staleness test only compares file times).
const FORCE = argv.includes("--force");
const hookAbs = `${DIR}/${plan.hook ?? "hook.mp4"}`;
if (THUMB_ONLY) out.push("(thumbnail only)");
else if (plan.hook && plan.coldOpen && hookDur > 0) {
  // A moving cold open: re-cut from the clips themselves, at the length the lead was built on.
  const want = Math.round(hookDur * 30), have = frames(hookAbs);
  const shots = plan.coldOpen.shots;
  const stale = shots.filter((s) => mt(`${DIR}/${s.file}`) > mt(hookAbs) + 60000).map((s) => s.i);
  const repick = FORCE || HERO_ARG;
  out.push(`cold open: ${have} frames -> ${want} (${hookDur.toFixed(2)}s), shots ${shots.map((s) => s.i).join(", ")}${stale.length ? `; RE-ANIMATED SINCE the cut: ${stale.join(", ")}` : ""}`);
  if (APPLY && (have !== want || stale.length || repick)) {
    const res = await O.buildColdOpen(DIR, plan, {
      title: titleSource, font: CHANNEL, run, probe: duration, W: R.w, H: R.h,
      heroI: hero?.i ?? null, ...(repick ? {} : { shots: shots.map(({ i, file }) => ({ i, file })) }),
      totalFrames: want, out: "hook.new.mp4",
    });
    const got = res ? frames(`${DIR}/hook.new.mp4`) : 0;
    if (!res || got !== want) { fs.rmSync(`${DIR}/hook.new.mp4`, { force: true }); throw new Error(`cold open re-cut ${res ? `produced ${got} frames, wanted ${want}` : "failed"}`); }
    bak(hookAbs); fs.renameSync(`${DIR}/hook.new.mp4`, hookAbs);
    bak(planFile); plan.coldOpen = res.coldOpen; fs.writeFileSync(planFile, JSON.stringify(plan));
    out.push(`  cold open re-cut (shots ${res.coldOpen.shots.map((s) => s.i).join(", ")})`);
  }
} else if (plan.hook && hero && hookDur > 0) {
  const want = Math.round(hookDur * 30), have = frames(hookAbs);
  const stale = mt(`${DIR}/${hero.file}`) > mt(hookAbs) + 60000;
  out.push(`hook: ${have} frames -> ${want} (${hookDur.toFixed(2)}s), hero beat ${hero.i}${stale ? " REPAINTED SINCE the hook was baked" : ""}${plan.hookTitled ? ", titled" : ""}`);
  if (APPLY && (have !== want || stale || FORCE)) {
    let title;
    if (plan.hookTitled) {
      const t = await O.openTitle(run, DIR, titleSource, CHANNEL, R.w, R.h);
      if (!t) throw new Error("the hook's title could not be measured");
      title = { font: CHANNEL, textfile: t.textfile, size: t.size };
    }
    ff(O.stillHookArgs({ still: hero.file, frames: want, W: R.w, H: R.h, out: "hook.new.mp4", ...(title ? { title } : {}) }));
    const got = frames(`${DIR}/hook.new.mp4`);
    if (got !== want) { fs.rmSync(`${DIR}/hook.new.mp4`, { force: true }); throw new Error(`hook encode produced ${got} frames, wanted ${want}`); }
    bak(hookAbs); fs.renameSync(`${DIR}/hook.new.mp4`, hookAbs);
    out.push("  hook re-baked");
  }
} else out.push(`hook: ${plan.hook ? "no hero still" : "none in this film"}`);

// ---- 2. the title card (films before build 42; a series film since has none) -----------------
if (plan.openCard && !THUMB_ONLY) {
  const cardDur = (plan.lead ?? 0) - hookDur;
  const want = Math.round(cardDur * 30), have = frames(`${DIR}/${plan.openCard}`);
  out.push(`title card: ${have} frames -> ${want} (${cardDur.toFixed(2)}s)`);
  if (Math.abs(cardDur - 3.5) > 0.02) out.push(`  UNEXPECTED card length ${cardDur.toFixed(3)}s — left alone`);
  else if (APPLY && have !== want) {
    const main = fs.readFileSync(`${DIR}/card_main.txt`, "utf8");
    const big = Math.min(Math.round(Math.min(R.w, R.h) * 0.07), Math.floor((R.w * 0.88) / Math.max(8, main.length) / 0.58));
    const small = Math.round(big * 0.45);
    const sheet = fs.existsSync(`${DIR}/castsheet.png`);
    ff(["-y",
      ...(sheet ? ["-loop", "1", "-framerate", "30", "-t", (cardDur + 0.2).toFixed(2), "-i", "castsheet.png"] : ["-f", "lavfi", "-t", String(cardDur), "-i", `color=c=0x15112a:s=${R.w}x${R.h}:r=30`]),
      "-vf",
      (sheet
        ? `scale=${S15.w}:${S15.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S15.w}:${S15.h},boxblur=8,` +
          `zoompan=z='min(1.10,1+0.0011*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${S15.w}x${S15.h}:fps=30,` +
          `scale=${R.w}:${R.h}:flags=lanczos,` +
          `eq=brightness='-0.42+0.04*sin(2*PI*t/2.2)':saturation=0.8,`
        : "") +
      `drawtext=fontfile=${FONT}:textfile=card_brand.txt:fontsize=${small}:fontcolor=0xf2b63c:borderw=3:bordercolor=black@0.7:x=(w-text_w)/2:y=h*0.30:alpha='min(1,t*2.5)',` +
      `drawtext=fontfile=${FONT}:textfile=card_main.txt:fontsize=${big}:fontcolor=0xf3ebdc:borderw=4:bordercolor=black@0.75:x=(w-text_w)/2:y=(h-text_h)/2:alpha='min(1,max(0,(t-0.55)*2))',` +
      `fade=t=in:d=0.4,fade=t=out:st=${(cardDur - 0.5).toFixed(1)}:d=0.5,setsar=1`,
      "-frames:v", String(want), ...common, "card_open.new.mp4"]);
    const got = frames(`${DIR}/card_open.new.mp4`);
    if (got !== want) { fs.rmSync(`${DIR}/card_open.new.mp4`, { force: true }); throw new Error(`card encode produced ${got} frames, wanted ${want}`); }
    bak(`${DIR}/${plan.openCard}`); fs.renameSync(`${DIR}/card_open.new.mp4`, `${DIR}/${plan.openCard}`);
    out.push("  title card re-baked");
  }
}

// ---- 3. the key-art thumbnail (the channel style) ----------------------------------------------
const thumbAbs = `${RENDERS}/${id}-thumb.jpg`;
if (THUMB && hero && fs.existsSync(thumbAbs)) {
  const art = fs.existsSync(`${DIR}/thumb_art.png`) ? "thumb_art.png" : hero.file;
  const stale = mt(`${DIR}/${art}`) > mt(thumbAbs) + 60000;
  // Installed or baked? The renderer leaves thumb_baked.txt when it bakes (this tool too; older
  // bakes left thumb_fit.txt / thumb_main.txt). A thumbnail written two minutes or more after the
  // last of those notes was put there by someone — and with no note at all, nobody can tell.
  const bakedAt = Math.max(mt(`${DIR}/thumb_baked.txt`), mt(`${DIR}/thumb_fit.txt`), mt(`${DIR}/thumb_main.txt`));
  const marked = fs.existsSync(`${DIR}/thumb_installed.json`);
  const installed = marked || !bakedAt || mt(thumbAbs) > bakedAt + 120000;
  const REPLACE = argv.includes("--replace-installed");
  const words = fileText("thumb_words.txt") || O.thumbWordsOf(titleSource);
  out.push(`thumbnail: hero beat ${hero.i}${art === "thumb_art.png" ? " (thumb_art.png)" : ""}${stale ? " REPAINTED SINCE the thumbnail was baked" : " (current)"}; words "${words}"${installed ? (REPLACE ? "; installed by hand, --replace-installed given" : "; INSTALLED BY HAND — left alone (--replace-installed to bake over it)") : ""}`);
  if (installed && APPLY && !marked) {
    fs.writeFileSync(`${DIR}/thumb_installed.json`, JSON.stringify({ at: new Date(mt(thumbAbs)).toISOString(), by: "preroll: newer than the last bake" }));
  }
  if (APPLY && (stale || FORCE) && (!installed || REPLACE)) {
    fs.writeFileSync(`${DIR}/thumb_line.txt`, words);
    const size = await O.thumbTextSize(run, DIR, "thumb_line.txt", CHANNEL);
    ff(O.channelThumbArgs({ still: art, out: "thumb.new.jpg", font: CHANNEL, textfile: "thumb_line.txt", size }));
    bak(thumbAbs); fs.renameSync(`${DIR}/thumb.new.jpg`, thumbAbs);
    fs.writeFileSync(`${DIR}/thumb_baked.txt`, new Date().toISOString());
    fs.rmSync(`${DIR}/thumb_installed.json`, { force: true });
    out.push(`  thumbnail re-baked (${size}px)`);
  }
}
if (APPLY && !WIN) for (const f of [hookAbs, `${DIR}/${plan.openCard ?? "card_open.mp4"}`, thumbAbs, planFile, `${DIR}/thumb_installed.json`, `${DIR}/thumb_baked.txt`]) { try { execFileSync("chown", ["echoforge:echoforge", f]); } catch { /* absent */ } }
const pre = (frames(hookAbs) + frames(`${DIR}/${plan.openCard ?? "-"}`)) / 30;
console.log(`${id.slice(0, 11)}: picture pre-roll ${pre.toFixed(2)}s vs voice delay ${(plan.lead ?? 0).toFixed(2)}s (picture early by ${((plan.lead ?? 0) - pre).toFixed(2)}s)\n  ${out.join("\n  ")}`);
