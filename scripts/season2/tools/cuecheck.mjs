// Picture cues across the whole series: does every look-back have a picture, and every look-ahead a keeper?
//   node tools/cuecheck.mjs <scriptsDir> [<scriptsDir> …] [--gallery keys.txt]
// Reads every s<season>e<episode>-*.txt in the folders given.  keys.txt (optional) is the first column of
// `gallery.mjs list` — pictures already kept on the server (Season 1 frames added by hand).
// FAIL  RECALL of a key nobody KEEPs, paints AHEAD, or has in the gallery  (the film would paint a guess)
// FAIL  AHEAD whose episode never KEEPs that key   (the promise would never be kept on screen)
// FAIL  AHEAD of this same night or an earlier one · KEEP under another episode's name · a key kept twice
// FAIL  SHOW / AHEAD / KEEP with no direction · a cue word the renderer will not read (lower case, no key)
// WARN  RECALL of a night not yet told · one key with two different directions (the first painted wins)
import fs from "node:fs";
import path from "node:path";
import { pictureCueOf } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/picture-cues.ts";

const argv = process.argv.slice(2);
const gi = argv.indexOf("--gallery");
const galleryKeys = new Set(
  gi >= 0 ? fs.readFileSync(argv[gi + 1], "utf8").split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter((k) => /\//.test(k)) : []
);
const dirs = argv.filter((a, i) => !a.startsWith("--") && (gi < 0 || i !== gi + 1));
if (!dirs.length) { console.error("usage: cuecheck.mjs <scriptsDir> [...] [--gallery keys.txt]"); process.exit(2); }

const epOf = (s) => (s.toLowerCase().match(/^s(\d+)e(\d+)/) ?? null);
const order = (ep) => { const m = epOf(ep); return m ? +m[1] * 100 + +m[2] : NaN; };

const cues = []; // { ep, file, line, speaker, cue }
const episodes = new Set();
let fails = 0, warns = 0;
const fail = (m) => { fails++; console.log(`FAIL ${m}`); };
const warn = (m) => { warns++; console.log(`WARN ${m}`); };

for (const d of dirs) {
  for (const f of fs.readdirSync(d).filter((x) => /^s\d+e\d+.*\.txt$/i.test(x)).sort()) {
    const m = epOf(f);
    const ep = `s${+m[1]}e${String(+m[2]).padStart(2, "0")}`;
    episodes.add(ep);
    fs.readFileSync(path.join(d, f), "utf8").split(/\r?\n/).forEach((raw, i) => {
      if (!raw.trim() || raw.startsWith("#")) return;
      const sp = raw.match(/^([A-Z][A-Z0-9 .'-]{0,24})(?:\([a-zA-Z]{2,16}\))?:/);
      const cue = pictureCueOf(raw);
      if (cue) cues.push({ ep, file: f, line: i + 1, speaker: sp?.[1] ?? "?", cue });
      // a cue word the renderer will not read
      for (const b of raw.matchAll(/\[\[\s*(show|recall|ahead|keep)\b([^\]]*)\]\]/gi)) {
        if (!pictureCueOf(`[[${b[1]}${b[2]}]]`)) fail(`${f}:${i + 1} "[[${(b[1] + b[2]).slice(0, 40)}…]]" is not a picture cue — write SHOW: / RECALL key / AHEAD key: / KEEP key: in capitals`);
      }
    });
  }
}

const normEp = (key) => { const m = epOf(key); return m ? `s${+m[1]}e${String(+m[2]).padStart(2, "0")}` : null; };
const keepers = new Map(); // key -> first KEEP
const aheads = new Map(); // key -> first AHEAD
for (const c of cues) {
  const { cue } = c;
  const at = `${c.file}:${c.line}`;
  if (cue.kind === "hold") continue;
  if (cue.kind !== "recall" && !cue.direction) fail(`${at} ${cue.kind.toUpperCase()} has no direction — say what the picture shows`);
  if (cue.kind === "show") continue;
  const kep = normEp(cue.key);
  if (!kep || !/^[a-z0-9]+\/[a-z0-9-]+$/.test(cue.key)) { fail(`${at} key "${cue.key}" — use <episode>/<slug>, e.g. s2e06/six-stone-jars`); continue; }
  if (cue.kind === "keep") {
    if (kep !== c.ep) fail(`${at} KEEP ${cue.key} is filed under ${kep} but this is ${c.ep}`);
    const first = keepers.get(cue.key);
    if (first) fail(`${at} ${cue.key} is already kept at ${first.file}:${first.line} — one key, one picture`);
    else keepers.set(cue.key, c);
  }
  if (cue.kind === "ahead") {
    if (!(order(kep) > order(c.ep))) fail(`${at} AHEAD ${cue.key} points at ${kep}, which is not after ${c.ep} — use RECALL for an earlier night, SHOW for tonight`);
    if (!aheads.has(cue.key)) aheads.set(cue.key, c);
  }
}
for (const c of cues) {
  const { cue } = c;
  const at = `${c.file}:${c.line}`;
  if (cue.kind === "show" || cue.kind === "hold" || !normEp(cue.key)) continue;
  const kep = normEp(cue.key);
  if (cue.kind === "ahead") {
    if (!episodes.has(kep) && !galleryKeys.has(cue.key)) warn(`${at} AHEAD ${cue.key}: no script for ${kep} here yet — remember its KEEP line when you write it`);
    else if (!keepers.has(cue.key) && !galleryKeys.has(cue.key)) fail(`${at} AHEAD ${cue.key}: ${kep} has no "[[KEEP ${cue.key}: …]]" line — the picture would never return`);
    const k = keepers.get(cue.key) ?? aheads.get(cue.key);
    if (k && k !== c && k.cue.direction && cue.direction && k.cue.direction !== cue.direction) warn(`${at} ${cue.key} is described differently at ${k.file}:${k.line} — only the first one painted is used`);
  }
  if (cue.kind === "recall") {
    const known = keepers.has(cue.key) || aheads.has(cue.key) || galleryKeys.has(cue.key);
    if (!known) fail(`${at} RECALL ${cue.key}: nothing keeps that picture — add "[[KEEP ${cue.key}: …]]" in ${kep}, or keep the frame with gallery.mjs add`);
    else if (!(order(kep) < order(c.ep)) ) warn(`${at} RECALL ${cue.key} looks back at ${kep}, which is not before ${c.ep}`);
    else if (!galleryKeys.has(cue.key) && gi >= 0) warn(`${at} RECALL ${cue.key}: scripted, but not in the gallery yet — render ${kep} first or the picture is painted from this line`);
  }
}
const n = (k) => cues.filter((c) => c.cue.kind === k).length;
console.log(`CUECHECK ${fails ? "FAILED" : "OK"} fails=${fails} warnings=${warns} | episodes=${episodes.size} | SHOW ${n("show")} · RECALL ${n("recall")} · AHEAD ${n("ahead")} · KEEP ${n("keep")} | gallery keys known=${galleryKeys.size}`);
process.exit(fails ? 1 : 0);
