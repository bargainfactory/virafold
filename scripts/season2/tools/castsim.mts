// Who will the renderer PAINT in each story picture of a Lamplight script?  (same rules as render.ts)
//   node castsim.mts <script.txt> <registry.json> [--all]
// A character enters a story picture when the line (narration + [[direction]]) contains their NAME as a whole
// word (this script's own cast: name OR alias), or they are the speaker — unless the direction denies them
// ("No X in this scene."). Registered characters from other episodes ride along by NAME only (never JESUS).
// FAIL  = a registered character this script does not declare would be painted (a leak).
// WARN  = a declared character is painted only because the NARRATION names them (the direction does not) —
//         either name them in the direction (they are in the picture) or deny them ("No X in this scene.").
// WARN  = a story line with no [[direction]], or a direction that names no declared place.
// Also prints totals: story pictures, spoken words, fireside lines.
import fs from "node:fs";
import { pictureCueOf, stripCue } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/picture-cues.ts";
import { deniedByDirection, stagedByDirection, isStagedOnly, songLines } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/story-forms.ts";

const [SCRIPT, REG] = process.argv.slice(2);
const ALL = process.argv.includes("--all");
const src = fs.readFileSync(SCRIPT, "utf8");
const lines = src.split(/\r?\n/);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasWord = (txt: string, t: string) => new RegExp(`(^|[^a-z])${esc(t.toLowerCase())}([^a-z]|$)`).test(txt);

type C = { name: string; aliases: string[]; own: boolean };
const cast: C[] = [];
for (const l of lines) {
  const m = l.match(/^#\s*(CAST|GROUP)\s*[—–-]+\s*([^:]+?):\s*(.*)$/);
  if (!m) continue;
  const name = m[2].replace(/\s*\([^)]*\)\s*/g, " ").trim().toUpperCase();
  const al = (l.match(/Aliases\s*[—–-]+\s*(.*)$/)?.[1] ?? "");
  const aliases = [...al.matchAll(/[“"]([^”"]+)[”"]/g)].map((x) => x[1].trim()).filter((a) => a.length > 2);
  const lines2 = l.match(/Their lines are tagged ([A-Z' -]+)\./);
  const prev = cast.find((c) => c.name === name);
  if (prev) { prev.aliases.push(...aliases); continue; }
  cast.push({ name, aliases, own: true });
  if (lines2) cast[cast.length - 1].aliases.push(lines2[1].trim());
}
const declared = new Set(cast.map((c) => c.name));
const reg: { charname: string }[] = JSON.parse(fs.readFileSync(REG, "utf8"));
for (const r of reg) {
  if (/^(PLACE|FORM):/.test(r.charname) || r.charname === "JESUS") continue;
  if (declared.has(r.charname) || cast.some((c) => c.name === r.charname)) continue;
  cast.push({ name: r.charname, aliases: [], own: false });
}
const places = lines.filter((l) => /^#\s*PLACE\s*[—–-]/.test(l)).map((l) => l.match(/[—–-]\s*([^:]+):/)![1].trim());

let fails = 0, warns = 0, pics = 0, words = 0, fire = 0, noDir = 0, longStory = 0, cuePics = 0, recalls = 0, holds = 0, roomWords = 0;
const roomLines: number[] = [];
const dlg: { frame: boolean; speaker: string; text: string; n: number }[] = [];
lines.forEach((line, i) => {
  if (!line.trim() || line.startsWith("#")) return;
  const m = line.match(/^(NARRATOR|[A-Z][A-Z' -]*)(?:\(([a-z]+)\))?:\s*(.*)$/);
  if (!m) { console.log(`WARN line ${i + 1}: not a SPEAKER: line`); warns++; return; }
  const spoken = m[3].replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ");
  words += spoken.split(/\s+/).filter(Boolean).length;
  const story = m[1] === "NARRATOR" || !!m[2];
  dlg.push({ frame: !story, speaker: m[1], text: m[3], n: i + 1 });
  // pace: one story picture should hold about five seconds (~14 spoken words)
  if (story && spoken.split(/\s+/).filter(Boolean).length > 22 && !m[3].includes("[[End card")) longStory++;
  // A picture cue (SHOW / RECALL / AHEAD / KEEP) makes ANY line a full-screen picture: a fireside line with one
  // is still fireside talk, but it is painted and cast like a story line.
  const cueAny = pictureCueOf(m[3]);
  // HOLD keeps the picture already showing: no new picture, nothing painted.
  if (cueAny?.kind === "hold") { fire++; holds++; if (story) { warns++; console.log(`WARN line ${i + 1}: HOLD belongs on a fireside line`); } return; }
  const cue = cueAny;
  if (!story) { fire++; roomWords += spoken.split(/\s+/).filter(Boolean).length * (cue ? 0 : 1); if (!cue) roomLines.push(i + 1); }
  if (!story && !cue) return;
  pics++;
  if (cue) cuePics++;
  if (cue && !story && spoken.split(/\s+/).filter(Boolean).length < 7) { warns++; console.log(`WARN line ${i + 1}: picture cue on a line under 7 words — the picture will flash by`); }
  // RECALL shows a kept frame as it is: nothing is painted, so nothing can leak.
  if (cue?.kind === "recall") { recalls++; if (ALL) console.log(`  line ${i + 1} ${m[1]}: RECALL ${cue.key}`); return; }
  const dir = stripCue((m[3].match(/\[\[([\s\S]*?)\]\]/) ?? ["", ""])[1]);
  if (!dir) { noDir++; warns++; console.log(`WARN line ${i + 1} ${m[1]}: story line with NO direction — the painter will invent`); }
  else if (cue?.kind !== "ahead" /* a later episode's place */ && !/^End card/i.test(dir) && !places.some((p) => p !== "THE LAMP ROOM" && dir.toLowerCase().includes(p.toLowerCase())) && !/remembering-circle|above the clay lamp/i.test(dir)) {
    warns++; console.log(`WARN line ${i + 1}: direction names no declared place: ${dir.slice(0, 70)}`);
  }
  const lower = ` ${m[3].toLowerCase()} `;
  const dlow = ` ${dir.toLowerCase()} `;
  const speaker = m[2] ? m[1] : "";
  const painted: string[] = [];
  for (const c of cast) {
    const speaks = speaker === c.name || c.aliases.some((a) => a.toUpperCase() === speaker);
    if (isStagedOnly(c.name)) { if (stagedByDirection(dir, c.name)) painted.push(c.name); continue; }
    const terms = c.own ? [c.name, ...c.aliases] : [c.name];
    if (!speaks && deniedByDirection(dir, terms)) continue;
    const inLine = terms.some((t) => hasWord(lower, t));
    if (!(speaks || inLine)) continue;
    painted.push(c.name);
    if (!c.own) { fails++; console.log(`FAIL line ${i + 1}: registered ${c.name} (not in this script's cast) would be painted — add "No ${c.name[0] + c.name.slice(1).toLowerCase()} in this scene." to the direction and keep the name out of the rest of it`); }
    else if (!speaks && !terms.some((t) => hasWord(dlow, t))) { warns++; console.log(`WARN line ${i + 1}: ${c.name} is painted only because the narration names them — name them in the direction, or deny them there`); }
  }
  if (ALL) console.log(`  line ${i + 1} ${m[1]}${m[2] ? `(${m[2]})` : ""}: ${painted.join(", ") || "(no cast)"}`);
});
{
  const sung = songLines(dlg);
  let k = 0, songs = 0, talk = 0;
  while (k < dlg.length) {
    // old rule: any run of 4+ short fireside lines between 2+ speakers
    let e = k; while (e < dlg.length && dlg[e].frame && dlg[e].text.length < 100) e++;
    if (e - k >= 4 && new Set(dlg.slice(k, e).map((d) => d.speaker)).size >= 2) {
      if (sung[k]) { songs++; if (ALL) console.log(`  SONG lines ${dlg[k].n}-${dlg[e - 1].n}`); }
      else { talk++; if (ALL) console.log(`  TALK (unrhymed, spoken) lines ${dlg[k].n}-${dlg[e - 1].n}`); }
    }
    k = Math.max(e, k + 1);
  }
  console.log(`SONGS ${songs} sung run(s), ${talk} quick spoken exchange(s) | story lines over 22 words: ${longStory}`);
}
console.log(`LAMP ROOM on screen: ${roomLines.length} line(s), ${roomWords} words (${Math.round((100 * roomWords) / Math.max(1, words))}% of the film) | held over a story picture: ${holds}`);
console.log(`CASTSIM ${fails ? "FAILED" : "OK"} leaks=${fails} warnings=${warns} | story pictures=${pics} (without direction ${noDir}; with a picture cue ${cuePics}, of which recalled ${recalls}) | fireside lines=${fire} | spoken words=${words} | places=${places.length}`);
process.exit(fails ? 1 : 0);
