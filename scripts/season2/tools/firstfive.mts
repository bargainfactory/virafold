// The first five minutes of a Lamplight script, measured (writers' brief §14).
//   node --no-warnings tools/firstfive.mts <script.txt> [--lead 7] [--window 300] [--all]
// Times are FILM times: the renderer puts the hook (3.5–5 s) and the title card (3.5 s) before the
// first script line, so --lead defaults to 7 s. Speech is estimated at 2.35 spoken words a second,
// with the renderer's gaps (render.ts): 2.5 s after a pause phrase, 0.7 s after a fireside line
// ending in ! or ?, else 0.3 s. These estimates run about 10% long against a real film (S2E01:
// 12:10 estimated, 11:02 master) — the order of events and the holds are what this tool is for.
// A picture is still-only when its direction matches the renderer's no-animation rule
// (render.ts: opening.ts EMPTY_PICTURE — "no people", "no one/nobody/no person/no figure anywhere",
// "no one is in the picture." — or unfallen / fig-leaf; since build 42 a safety sentence such as
// "no one in the picture is hit" no longer freezes a picture); a RECALL is always a still.
// Prints FAIL / WARN lines and a timeline (--all: every line in the window).
import fs from "node:fs";
import { pictureCueOf } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/picture-cues.ts";
import { songLines } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/story-forms.ts";
import { EMPTY_PICTURE } from "file:///C:/Users/barga/Desktop/Echoforge%20Studio/src/lib/server/opening.ts";

const args = process.argv.slice(2);
const FILE = args[0];
const opt = (k: string, d: number) => { const i = args.indexOf(k); return i > 0 ? Number(args[i + 1]) : d; };
const LEAD = opt("--lead", 7), WIN = opt("--window", 300), ALL = args.includes("--all"), WPS = 2.35;
const INTERACT = /say it (out loud|with me)|i'?ll wait|we'?ll wait|shout it|got it\?|do you have (it|them) in your mind/i;
const STILL = new RegExp(`${EMPTY_PICTURE.source}|\\b(?:unfallen|fig-leaf)\\b`, "i");
const SFX = /\b(thunder|lightning|splash|overboard|into the (sea|waves|water)|plunged|coins?|clink(ed)?|pieces of silver|denarius|knocked|pounded on|hammer-blow|hammered|thudded|whirled|whoosh(ed)?|swooped|rushed past|light broke|shone|glowed to life|healed|rainbow|miracle)\b/i;
const BLOOM = /\b(light (burst|broke|bloomed)|burst (from|out|across)|bloom(ed|ing) into|glowed to life|came alive)\b/i;
const GREETING = /\b(welcome( back)?|hello,? (lamplighters|friends|everyone)|last time|today we('ll| will)|before we (start|begin)|don'?t forget|like and (follow|subscribe)|subscribe)\b/i;
const HUSH = /near silence|silence|hushed|held breath|stillness|solo [a-z]+ .*slowly/i;
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split(/\r?\n/);
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

type Row = { n: number; sp: string; story: boolean; text: string; spoken: string; words: number; t: number; dur: number;
  kind: string; still: boolean; scale: string; dir: string };
const rows: Row[] = [];
let t = LEAD;
lines.forEach((line, i) => {
  if (!line.trim() || line.startsWith("#")) return;
  const m = line.match(/^(NARRATOR|[A-Z][A-Z' -]*)(?:\(([a-z]+)\))?:\s*(.*)$/);
  if (!m) return;
  const body = m[3];
  const dir = (body.match(/\[\[([\s\S]*?)\]\]/) ?? ["", ""])[1].trim();
  const spoken = body.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const story = m[1] === "NARRATOR" || !!m[2];
  const cue = pictureCueOf(body);
  const words = wc(spoken);
  const gap = INTERACT.test(body) ? 2.5 : !story && /[!?]["']?$/.test(body.trim()) ? 0.7 : 0.3;
  const kind = cue?.kind === "hold" ? "HOLD" : cue ? cue.kind.toUpperCase() : story ? (dir ? "STORY" : "STORY?") : "LAMP";
  const scale = (dir.replace(/^(SHOW|HOLD|RECALL\s+\S+|AHEAD\s+\S+|KEEP\s+\S+)\s*:?\s*/i, "")
    .match(/^[A-Z][A-Z' ]+:\s*(wide|medium|close on|close|detail)/i) ?? ["", ""])[1].toLowerCase();
  rows.push({ n: i + 1, sp: m[1], story, text: body, spoken, words, t, dur: words / WPS + gap,
    kind, still: kind === "RECALL" || STILL.test(dir), scale, dir });
  t += words / WPS + gap;
});
const END = t + 4.5;
type Pic = { first: Row; rows: Row[]; t: number; dur: number };
const pics: Pic[] = [];
for (const r of rows) {
  if (r.kind === "HOLD" && pics.length) { const p = pics[pics.length - 1]; p.rows.push(r); p.dur += r.dur; continue; }
  // consecutive lamp-room lines share one painting
  const prev = pics[pics.length - 1];
  if (r.kind === "LAMP" && prev && prev.first.kind === "LAMP" && prev.rows[prev.rows.length - 1].kind === "LAMP") { prev.rows.push(r); prev.dur += r.dur; continue; }
  pics.push({ first: r, rows: [r], t: r.t, dur: r.dur });
}
const win = pics.filter((p) => p.t < WIN);
const wrows = rows.filter((r) => r.t < WIN);
let fails = 0, warns = 0;
const FAIL = (s: string) => { fails++; console.log(`FAIL ${s}`); };
const WARN = (s: string) => { warns++; console.log(`WARN ${s}`); };

// 1. The opening machinery
const hookNote = src.match(/^#\s*NOTE\s*[—–-]+\s*HOOK:\s*line\s*(\d+)/im);
if (!hookNote) WARN(`no "# NOTE — HOOK: line NN — …" — the renderer will open on the still nearest 70% of the film; name the picture the film should open on`);
else {
  const hr = rows.find((r) => r.n === Number(hookNote[1]));
  if (!hr) FAIL(`# NOTE — HOOK names line ${hookNote[1]}, which is not a spoken line`);
  else if (hr.still || hr.kind === "LAMP" || hr.kind === "HOLD") FAIL(`hook line ${hr.n} is not a moving story picture (${hr.still ? "still-only wording" : hr.kind})`);
}
const rep = src.match(/^#\s*REPEATABLE\s*[—–-]+\s*"?(.+?)"?\s*$/m);
if (rep && wc(rep[1]) > 6) WARN(`# REPEATABLE "${rep[1]}" is whispered over the hook at 0:00 — keep it to 6 words or fewer`);

// 2. The first ten / fifteen seconds
const first = pics[0];
if (!first) { console.log("no spoken lines"); process.exit(1); }
if (first.first.kind === "LAMP") FAIL(`line ${first.first.n}: the film opens in the lamp room — the first line must be a story picture`);
if (first.first.still) FAIL(`line ${first.first.n}: the first story picture is still-only (its direction says "${(first.first.dir.match(STILL) ?? [""])[0]}") — open on people or animals doing something`);
if (!/Music:\s*[A-Z]/.test(first.first.dir)) WARN(`line ${first.first.n}: no "Music: NAME." on the first line — the opening has no composed section of its own`);
let qAt = -1;
for (const r of rows) { const k = r.spoken.indexOf("?"); if (k >= 0) { qAt = r.t + wc(r.spoken.slice(0, k)) / WPS; break; } }
if (qAt < 0 || qAt > 15) FAIL(`first question heard at ${qAt < 0 ? "never" : fmt(qAt)} — a question the child wants answered must be heard by 0:15 (aim 0:10)`);
const firstStory = rows.find((r) => r.kind !== "LAMP" && r.kind !== "HOLD");
if (!firstStory || firstStory.t > 15) FAIL(`first story picture at ${firstStory ? fmt(firstStory.t) : "never"} — must be on screen by 0:15`);

// 3. The lamp room at the start, songs, greetings
const lamp = pics.filter((p) => p.first.kind === "LAMP" && p.t < WIN);
const lampEarly = lamp.filter((p) => p.t < 60).reduce((a, p) => a + p.dur, 0);
if (lampEarly > 10) FAIL(`lamp room on screen ${lampEarly.toFixed(1)} s in the first minute — under 10 s (aim 5 s: the lighting line only)`);
for (const p of lamp) if (p.t < 20) WARN(`line ${p.first.n}: lamp room seen at ${fmt(p.t)} — not before 0:20 (the story comes first)`);
for (const p of lamp) if (p.t >= 60) FAIL(`line ${p.first.n}: lamp room on screen at ${fmt(p.t)} — after the opening, fireside lines are SHOW or HOLD over story pictures`);
const dlg = rows.map((r) => ({ frame: !r.story, speaker: r.sp, text: r.text }));
const sung = songLines(dlg);
const firstSong = rows.findIndex((_, k) => sung[k]);
if (firstSong >= 0 && rows[firstSong].t < WIN) FAIL(`line ${rows[firstSong].n}: a sung run starts at ${fmt(rows[firstSong].t)} — no song in the first five minutes (inside 2:00 it also gets the signature jingle)`);
for (const r of rows) if (r.t < 60 && GREETING.test(r.spoken)) FAIL(`line ${r.n}: greeting / recap / channel talk in the first minute: "${(r.spoken.match(GREETING) ?? [""])[0]}"`);
const game = rows.find((r) => !r.story && /\b(game|count|spot|find|guess)\b/i.test(r.spoken));
if (!game || game.t > 45) WARN(`play-along game set up at ${game ? fmt(game.t) + ` (line ${game.n})` : "never"} — set it up by 0:45`);

// 4. Change on screen: holds, stills, faces, voices
let longest = 0;
for (const p of win) {
  longest = Math.max(longest, p.dur);
  const lim = p.first.still ? 8 : 10;
  if (p.dur > lim) (p.dur > lim + 4 ? FAIL : WARN)(`line ${p.first.n}${p.rows.length > 1 ? `–${p.rows[p.rows.length - 1].n}` : ""}: one ${p.first.still ? "STILL" : "moving"} picture held ${p.dur.toFixed(1)} s at ${fmt(p.t)} (limit ${lim} s) — split with a SHOW of what the line talks about, or a second shot`);
}
let run = 0;
for (const p of win) { run = p.first.still ? run + 1 : 0; if (run === 3) WARN(`line ${p.first.n}: three still-only pictures in a row ending at ${fmt(p.t)}`); }
const stills = win.filter((p) => p.first.still).length;
if (win.length && stills / win.length > 1 / 3) FAIL(`${stills} of ${win.length} pictures in the window are still-only — at most one in three`);
const closes = win.filter((p) => p.first.scale === "close on" || p.first.scale === "close").length;
if (win.length && closes / win.length < 1 / 3) WARN(`${closes} of ${win.length} pictures are close-ups on a face — at least one in three`);
const firstClose = win.find((p) => p.first.scale.startsWith("close") && p.first.kind !== "LAMP");
if (!firstClose || firstClose.t > 60) WARN(`first face close-up at ${firstClose ? fmt(firstClose.t) : "never"} — by 1:00`);
let vStart = wrows[0]?.t ?? 0, vWho = wrows[0]?.sp ?? "";
for (const r of wrows.slice(1).concat([{ ...wrows[wrows.length - 1], sp: "__end", t: Math.min(t, WIN) } as Row])) {
  if (r.sp !== vWho) { if (r.t - vStart > 20) WARN(`${vWho} speaks alone for ${(r.t - vStart).toFixed(1)} s from ${fmt(vStart)} — break it with a child's line or a sound by 20 s`); vStart = r.t; vWho = r.sp; }
}
for (const r of wrows) if (INTERACT.test(r.text)) {
  const p = pics.find((q) => q.rows.includes(r));
  if (p && p.first.still && p.first !== r) WARN(`line ${r.n}: the 2.5 s answer pause at ${fmt(r.t)} sits on a held still — give the pause a new or moving picture`);
}
// The first wonder: a sound-effect word or a paint-into-being word in the narration (render.ts / sfx.ts).
const sfx = rows.find((r) => r.story && (SFX.test(r.spoken) || BLOOM.test(r.spoken)));
if (!sfx || sfx.t > 60) WARN(`first sound-effect or paint-into-being word at ${sfx ? fmt(sfx.t) + ` (line ${sfx.n})` : "never"} — one wonder in the first minute if the story allows`);
const openName = (first.first.dir.match(/Music:\s*([A-Z][A-Z ]*?)\./) ?? ["", ""])[1];
const open = openName ? lines.find((l) => new RegExp(`^#\\s*SCORE\\s*[—–-]+\\s*${openName}\\s*:`).test(l)) : undefined;
if (open && HUSH.test(open)) WARN(`the opening score section ${openName} asks for "${(open.match(HUSH) ?? [""])[0]}" — the opening needs a lively, warm tune under it`);

// 5. The whole film: the turning point no later than 70% of the running time
const turn = src.match(/TURN:\s*[^|]*?"([^"]{6,})"/);
let turnAt = "";
if (turn) {
  const key = turn[1].toLowerCase().replace(/[^a-z ]/g, "").split(" ").slice(0, 4).join(" ");
  const tr = rows.find((r) => r.story && r.spoken.toLowerCase().replace(/[^a-z ]/g, "").includes(key));
  if (tr) {
    const pc = (100 * tr.t) / END;
    turnAt = ` | turning point line ${tr.n} at ${fmt(tr.t)} = ${pc.toFixed(0)}%`;
    if (pc > 70) FAIL(`turning point (line ${tr.n}) at ${fmt(tr.t)} = ${pc.toFixed(0)}% of the film — no later than 70%`);
  }
}
const spokenWords = rows.reduce((a, r) => a + r.words, 0);
console.log(`estimated film ${fmt(END)} (hook + card ${LEAD} s, end card 4.5 s) | spoken words ${spokenWords} | pictures in the first ${WIN / 60} min ${win.length}, of them still-only ${stills}, close-ups ${closes} | longest hold ${longest.toFixed(1)} s | first question ${qAt < 0 ? "none" : fmt(qAt)} | lamp room in the first minute ${lampEarly.toFixed(1)} s${turnAt}`);
if (ALL) for (const r of wrows) console.log(`  ${String(r.n).padStart(3)} ${fmt(r.t)} +${r.dur.toFixed(1).padStart(4)}s ${r.sp.slice(0, 14).padEnd(14)} ${String(r.words).padStart(2)}w ${r.kind.padEnd(6)} ${r.still ? "STILL" : "     "} ${r.scale.padEnd(8)} ${r.spoken.slice(0, 60)}`);
console.log(`FIRSTFIVE ${fails ? "FAILED" : "OK"} fails=${fails} warnings=${warns}`);
process.exit(fails ? 1 : 0);
