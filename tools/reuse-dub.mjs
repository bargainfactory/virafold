// Re-voice a finished Lamplight film in another language WITHOUT repainting it.
//
// Keeps every approved still and the source film's beat -> line mapping; voices each
// translated line on ElevenLabs (same cast voices, "with timestamps" so captions need no
// speech recognition); re-times every beat to its new line lengths (stills, same gentle
// zoom, nothing loops); re-fits the source film's score, ambience and foley to the new
// timeline; burns translated captions; rebuilds the hook, title card and end card in the
// new language; mixes and masters to -14 LUFS. All encoding is LOCAL; the server is only
// read from (plus the small voice job, which must run there because the key stays there).
//
//   node tools/reuse-dub.mjs prep   <config.json> --plan <localPlanCopy> --out <workDir>
//   node tools/reuse-dub.mjs voice  <config.json> --out <workDir> [--only SPEAKER] [--narrator <elVoiceId>]
//   node tools/reuse-dub.mjs build  <config.json> --plan <dir> --out <workDir> [--ups <upscaledStillsDir>] [--final <file.mp4>]
//   node tools/reuse-dub.mjs check  <config.json> --out <workDir> --model <ggml-whisper.bin> [--final <file.mp4>]
//   node tools/reuse-dub.mjs thumb  <config.json> --plan <dir> --out <workDir> --font <anton.ttf> --text "QUE LA LUMIÈRE SOIT !" [--ups <dir>]
//
// Swapping the narrator is one command:
//   node tools/reuse-dub.mjs voice <config> --out <dir> --only NARRATOR --narrator <id> && node tools/reuse-dub.mjs build <config> --plan <dir> --out <dir>
// (voice lines are cached by text+voice+model+settings; only the narrator's lines are re-made.)
//
// Config (JSON, paths relative to the repo root): clip, lang, script (translated, one line per
// source line, same order, tags/[[directions]]/[cues] in English), sourceScript (the clip's
// own script), voices {SPEAKER: {voice, settings?, fx?:"god"}}, speakerTints, cuts {lineIdx: why},
// hook {beat, text, voice}, cards {brand, title, end, cardBeat}, thumbBeat, quietCap, segCrf/segPreset (scene
// segment x264 quality; default crf 19 veryfast).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// The renderer's own score rules (Node strips music.ts's types on import): one definition of a
// call-and-response line, of the dip across its answer pause and of the music-hole filler, so a
// dub's score behaves exactly like a rendered film's (build 44: music under the answer pauses).
import { isPauseLine, PAUSE_DIP_DB, SCORE_RULES, dipPcm, pcmLevels, planHoleFills, applyHoleFills, writtenHush } from "../src/lib/server/music.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const [CMD, CONFIG] = process.argv.slice(2);
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(k);
if (!CMD || !CONFIG) { console.error("usage: node tools/reuse-dub.mjs prep|voice|build|check|thumb <config.json> --out <dir> …"); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
const OUT = path.resolve(arg("--out") ?? path.join(REPO, "tools", "dub-work", `${cfg.clip}-${cfg.lang}`));
const PLAN = arg("--plan") ? path.resolve(arg("--plan")) : null;
fs.mkdirSync(OUT, { recursive: true });
const HOST = "root@45.76.15.204";
const KEY = path.join(os.homedir(), ".ssh", "echoforge_vultr");
const SR = 44100;
const W = 1920, H = 1080, FPS = 30;
// One picture format for every frame of the film: 8-bit 4:2:0, limited ("tv") range, colour matrix left unspecified
// (a full-range or GBR-tagged piece — e.g. a patch whose grey mask PNG drags the chain to yuvj420p/gbr — is
// misread by decoders that honour the tag).
const NORM = "scale=out_range=tv,format=yuv420p,setparams=range=tv:colorspace=unknown";
const TAGS = ["-color_range", "tv", "-colorspace", "unknown"];
const log = (...a) => console.log(...a);
const posix = (p) => p.replace(/\\/g, "/");

// ---------------------------------------------------------------- shared helpers
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 6).join(" ")} … failed: ${String(r.stderr || "").slice(-600)}`);
  return r;
}
function ffAsync(args, cwd) {
  return new Promise((resolve) => {
    const p = spawn("ffmpeg", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; if (err.length > 6000) err = err.slice(-3000); });
    p.on("close", (code) => resolve({ code, err }));
  });
}
async function pool(jobs, width) {
  const out = new Array(jobs.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
    for (;;) { const i = next++; if (i >= jobs.length) return; out[i] = await jobs[i](); }
  }));
  return out;
}
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const writeJson = (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 1));

// 16-bit PCM wav <-> Float32 interleaved
function readWav(file) {
  const buf = fs.readFileSync(file);
  let off = 12, ch = 2, sr = SR, dataOff = 0, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), sz = buf.readUInt32LE(off + 4);
    if (id === "fmt ") { ch = buf.readUInt16LE(off + 10); sr = buf.readUInt32LE(off + 12); }
    if (id === "data") { dataOff = off + 8; dataLen = Math.min(sz, buf.length - dataOff); break; }
    off += 8 + sz + (sz & 1);
  }
  const n = Math.floor(dataLen / 2);
  const i16 = new Int16Array(buf.buffer.slice(buf.byteOffset + dataOff, buf.byteOffset + dataOff + n * 2));
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = i16[i] / 32768;
  return { sr, ch, data: f, frames: n / ch };
}
function writeWav(file, data, ch = 2, sr = SR) {
  const n = data.length, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8); buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * ch * 2, 28); buf.writeUInt16LE(ch * 2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, buf);
}
// decode anything to 44.1k stereo (or mono) s16 wav
function decode(src, dst, ch = 2, af = null) {
  sh("ffmpeg", ["-y", "-v", "error", "-i", src, ...(af ? ["-af", af] : []), "-ac", String(ch), "-ar", String(SR), "-c:a", "pcm_s16le", dst]);
  return dst;
}

// ---------------------------------------------------------------- script parsing
function parseScript(txt) {
  const out = [];
  for (const raw of txt.split(/\r?\n/)) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    const m = raw.match(/^(NARRATOR|[A-Z][A-Z' -]*)(?:\(([a-z]+)\))?:\s*(.*)$/);
    if (m) out.push({ speaker: m[1].trim(), tag: m[2] ?? null, body: m[3] });
  }
  return out;
}
const captionOf = (b) => b.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
const enTok = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’]/g, "'").replace(/[^a-z0-9']+/g, " ").split(" ").filter(Boolean);

// tts.ts, ported: cues -> canonical tags (performed by v3), stage business dropped.
const EMOTION_TAG_SRC = "\\[(whisper(?:s|ing)?|softly|gentl[ey]|excited(?:ly)?|awe|amazed|laughs?|laughing|giggles?|sighs?|gasps?|exhales?|gulps?|sadly?|solemn(?:ly)?|serious(?:ly)?|urgent(?:ly)?|cheerful(?:ly)?|tender(?:ly)?|playful(?:ly)?|curious(?:ly)?|warm(?:ly)?|slowly|brightly)\\]";
const EMOTION_TEST_RE = new RegExp(EMOTION_TAG_SRC, "i");
const CUE_MAP = [
  [/\bwhisper|\bhush/i, "[whispers]"], [/\bgiggl/i, "[giggles]"], [/\blaugh|\bchuckl/i, "[laughs]"], [/\bsigh|\bgroan/i, "[sighs]"],
  [/\bgasp/i, "[gasps]"], [/\bexhal/i, "[exhales]"], [/\bgulp/i, "[gulps]"],
  [/\bawed?\b|\bmarvel|\bamaz|\bstunned|\bastonish|\bbreathless|\bwonder(?!ing)/i, "[awe]"],
  [/\bexcit|\bdelight|\bthrill|\beager|\bglee|\bjoy/i, "[excited]"], [/\btender|\bloving/i, "[tenderly]"],
  [/\bsad|\bsorrow|\bgrie|\baching|\bmourn|\bbroken|\btroubled/i, "[sadly]"], [/\bsolemn|\bgrave|\breveren/i, "[solemnly]"],
  [/\bserious|\bsober|\bfirm|\bstern/i, "[seriously]"], [/\burgent|\balarm|\bafraid|\bscared|\bpanic/i, "[urgently]"],
  [/\bplayful|\bteas|\bmischiev|\bcheek/i, "[playfully]"], [/\bcheer|\bbright|\bbubbl|\bhappy|\bglad|\bgrin|\bsmil/i, "[cheerfully]"],
  [/\bcurious|\bpuzzl|\bwondering|\bconfus/i, "[curious]"], [/\bwarm/i, "[warmly]"],
  [/\bsoft|\bquiet|\bgentl|\bhushed|\bmurmur|\blow\b|\bsmall\b|\btiny\b|\bbarely/i, "[softly]"], [/\bslow/i, "[slowly]"],
];
const normalizeCues = (s) => s.replace(/\[\[[^\]]*\]\]/g, " ")
  .replace(/\[([^[\]]*)\]/g, (tag, inner) => (EMOTION_TEST_RE.test(tag) ? tag : (CUE_MAP.find(([re]) => re.test(inner))?.[1] ?? " ")))
  .replace(/\s{2,}/g, " ").trim();
// ALL-CAPS emphasis words are title-cased before synthesis (tts.ts deAcronym), Unicode-aware for French.
const deAcronym = (s) => s.replace(/(?<!\p{L})(\p{Lu})(\p{Lu}+)(?!\p{L})/gu, (_, a, rest) => a + rest.toLocaleLowerCase("fr"));
const ttsText = (body) => normalizeCues(deAcronym(body.replace(/\[\[[\s\S]*?\]\]/g, " ")));

// Caption words: French spaces before ! ? : ; » and after « are typographic — glue those
// marks (and stray dashes) to their word with a no-break space so a caption never starts with "!".
function captionWords(body) {
  const raw = captionOf(body).split(" ").filter(Boolean);
  const out = [];
  for (const t of raw) {
    if (/^[!?:;»…—–]+$/.test(t) && out.length) { out[out.length - 1] += "\u00a0" + t; continue; }
    out.push(t);
  }
  for (let i = 0; i < out.length - 1; i++) if (/^«$/.test(out[i])) { out[i + 1] = "«\u00a0" + out[i + 1]; out.splice(i, 1); }
  return out;
}

// Levenshtein alignment of token streams; returns for each a-index the matched b-index (or -1).
function alignTokens(a, b) {
  const n = a.length, m = b.length, w = m + 1;
  const D = new Int32Array((n + 1) * w);
  for (let j = 0; j <= m; j++) D[j] = j;
  for (let i = 1; i <= n; i++) {
    D[i * w] = i;
    for (let j = 1; j <= m; j++) {
      const sub = D[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      D[i * w + j] = Math.min(sub, D[(i - 1) * w + j] + 1, D[i * w + j - 1] + 1);
    }
  }
  const map = new Int32Array(n).fill(-1);
  let i = n, j = m;
  while (i > 0 && j > 0) {
    const cur = D[i * w + j];
    if (cur === D[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) { map[i - 1] = a[i - 1] === b[j - 1] ? j - 1 : -(j - 1) - 2; i--; j--; }
    else if (cur === D[(i - 1) * w + j] + 1) i--;
    else j--;
  }
  return map; // >=0 exact match, <=-2 substitution partner (-(j)-2), -1 none
}

// ---------------------------------------------------------------- PREP
function prep() {
  if (!PLAN) throw new Error("--plan <local copy of the plan folder> is required");
  const plan = readJson(path.join(PLAN, "plan.json"));
  const fr = parseScript(fs.readFileSync(path.join(REPO, cfg.script), "utf8"));
  // sourceSkip: leading source lines with no translated counterpart (e.g. a cold open the new cut dropped)
  const en = parseScript(fs.readFileSync(path.join(REPO, cfg.sourceScript), "utf8")).slice(cfg.sourceSkip ?? 0);
  // alternates: one-entry wording swaps the owner may ask for ({line, from, to, use})
  for (const a of cfg.alternates ?? []) {
    if (!a.use) continue;
    const l = fr[a.line];
    if (!l || !l.body.includes(a.from)) throw new Error(`alternate for line ${a.line} not found: ${a.from}`);
    l.body = l.body.replace(a.from, a.to);
  }
  if (fr.length !== en.length) throw new Error(`translated script has ${fr.length} spoken lines, source ${en.length} — they must be 1:1`);
  fr.forEach((l, i) => { if (l.speaker !== en[i].speaker) throw new Error(`line ${i}: speaker ${l.speaker} vs source ${en[i].speaker}`); });

  // line -> beat, by aligning the source lines' words with the beats' words
  const aTok = [], aLine = [];
  en.forEach((l, i) => enTok(captionOf(l.body)).forEach((t) => { aTok.push(t); aLine.push(i); }));
  const bTok = [], bBeat = [];
  plan.beats.forEach((b, k) => enTok(captionOf(b.text)).forEach((t) => { bTok.push(t); bBeat.push(k); }));
  const m1 = alignTokens(aTok, bTok);
  const beatOf = en.map(() => []);
  m1.forEach((j, x) => { const jj = j >= 0 ? j : j <= -2 ? -j - 2 : -1; if (jj >= 0) beatOf[aLine[x]].push(bBeat[jj]); });
  // line -> source words (k flag = sung karaoke line; start/end = source timing)
  const wTok = [], wIdx = [];
  plan.words.forEach((w, k) => enTok(w.w).forEach((t) => { wTok.push(t); wIdx.push(k); }));
  const m2 = alignTokens(aTok, wTok);
  const wordsOf = en.map(() => []);
  m2.forEach((j, x) => { if (j >= 0) wordsOf[aLine[x]].push(wIdx[j]); });

  const mode = (arr) => { const c = new Map(); for (const v of arr) c.set(v, (c.get(v) ?? 0) + 1); let best = null, bc = -1; for (const [v, n] of c) if (n > bc) { best = v; bc = n; } return best; };
  const FRAME = new Set(["NAOMI", "ELI", "PIP"]);
  // caption tint per speaker = the source film's own (majority of its words' sp), narrator untinted
  const spVotes = new Map();
  en.forEach((l, i) => wordsOf[i].forEach((k) => { const sp = plan.words[k].sp; if (sp === undefined) return; const m = spVotes.get(l.speaker) ?? new Map(); m.set(sp, (m.get(sp) ?? 0) + 1); spVotes.set(l.speaker, m); }));
  const spOf = (speaker) => { if (speaker === "NARRATOR") return undefined; const m = spVotes.get(speaker); return m ? mode([...m].flatMap(([v, n]) => Array(n).fill(v))) : undefined; };
  const lines = fr.map((l, i) => {
    let beat = mode(beatOf[i]);
    const ws = wordsOf[i].map((k) => plan.words[k]);
    // sung = the source's karaoke words, or a line in a beat the source flagged as song (the source's
    // aligner left the first line of each sung run without its karaoke flag)
    const song = (ws.length ? ws.filter((w) => w.k).length > ws.length / 2 : false) || !!plan.beats[beat ?? 0]?.song;
    const enText = captionOf(en[i].body);
    // a call-and-response line (its own spoken words, music.ts isPauseLine) holds 2.5 s for the answer
    const pause = isPauseLine(en[i].body);
    const gap = pause ? 2.5 : !song && FRAME.has(en[i].speaker) && /[!?]["']?$/.test(en[i].body.trim()) ? 0.7 : 0.3;
    const v = cfg.voices[l.speaker] ?? (l.tag ? { voice: `xai:${l.tag}` } : null);
    if (!v) throw new Error(`line ${i}: no voice for ${l.speaker}`);
    return {
      i, speaker: l.speaker, beat, song, gap, pause, cut: cfg.cuts?.[String(i)] ?? null,
      voice: v.voice, settings: v.settings ?? null, fx: v.fx ?? null,
      sp: cfg.speakerTints?.[l.speaker] ?? spOf(l.speaker),
      tts: ttsText(l.body), words: captionWords(l.body), en: enText,
      enStart: ws.length ? ws[0].s : null, enEnd: ws.length ? ws[ws.length - 1].e : null,
    };
  });
  // a line whose words matched nothing inherits its neighbour's beat
  lines.forEach((l, i) => { if (l.beat === null) l.beat = lines[i - 1]?.beat ?? 0; });
  for (let i = 1; i < lines.length; i++) if (lines[i].beat < lines[i - 1].beat) throw new Error(`beat order broken at line ${i}`);
  writeJson(path.join(OUT, "lines.json"), lines);
  const byBeat = new Map();
  lines.forEach((l) => byBeat.set(l.beat, [...(byBeat.get(l.beat) ?? []), l.i]));
  log(`prep: ${lines.length} lines, ${plan.beats.length} beats; ${lines.filter((l) => l.cut).length} lines cut; ${lines.filter((l) => l.song).length} sung lines`);
  plan.beats.forEach((b, k) => { if (!byBeat.has(k)) log(`  WARNING beat ${k} has no line`); });
  for (const [k, ls] of byBeat) log(`  beat ${String(k).padStart(2)} <- lines ${ls.join(",")}${ls.every((x) => lines[x].cut) ? "  (CUT)" : ""}`);
}

// ---------------------------------------------------------------- VOICE (server side job)
function voice() {
  const lines = readJson(path.join(OUT, "lines.json"));
  const only = arg("--only");
  const narrator = arg("--narrator");
  if (narrator) {
    // persist the swap in the config so build/notes stay consistent
    cfg.voices.NARRATOR = { ...(cfg.voices.NARRATOR ?? {}), voice: narrator };
    fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n");
    lines.forEach((l) => { if (l.speaker === "NARRATOR") l.voice = narrator; });
    writeJson(path.join(OUT, "lines.json"), lines);
  }
  const jobs = lines.filter((l) => !l.cut && (!only || l.speaker === only)).map((l) => ({ id: `L${l.i}`, voice: l.voice, text: l.tts, ...(l.settings ? { settings: l.settings } : {}) }));
  if (cfg.hook?.text && (!only || only === "HOOK")) jobs.push({ id: "hook", voice: cfg.hook.voice ?? "eve", text: normalizeCues(deAcronym(cfg.hook.text)) });
  // voiceTag (optional): the server job folder under /root/fr/dub/ (default <clip id prefix>-<lang>)
  const tag = cfg.voiceTag ?? `${cfg.clip.slice(3, 11)}-${cfg.lang}`;
  const rdir = `/root/fr/dub/${tag}`;
  const jobFile = path.join(OUT, "voice-jobs.json");
  writeJson(jobFile, { lang: cfg.lang, jobs });
  log(`voice: ${jobs.length} jobs, ${jobs.reduce((a, j) => a + j.text.length, 0)} characters -> ${rdir}`);
  const ssh = (cmd) => sh("ssh", ["-i", KEY, "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", HOST, cmd], { stdio: ["ignore", "pipe", "pipe"] });
  ssh(`mkdir -p ${rdir}/out`);
  sh("scp", ["-q", "-i", KEY, posix(jobFile), posix(path.join(HERE, "reuse-dub-voice.mjs")), `${HOST}:${rdir}/`]);
  const r = sh("ssh", ["-i", KEY, "-o", "ServerAliveInterval=15", HOST, `cd ${rdir} && node reuse-dub-voice.mjs voice-jobs.json out`], { stdio: ["ignore", "pipe", "pipe"] });
  process.stdout.write(r.stdout);
  fs.appendFileSync(path.join(OUT, "voice-log.txt"), `${new Date().toISOString()}\n${r.stdout}\n`);
  // pull results in a few parallel streams (the box paces each stream when busy)
  const VD = path.join(OUT, "voice");
  fs.mkdirSync(VD, { recursive: true });
  const want = jobs.map((j) => j.id);
  // a stream can stall when the box is busy: keep-alives end a dead one, a time limit ends a hung one,
  // and whatever is still missing is asked for again in a fresh stream
  const have = (id) => fs.existsSync(path.join(VD, `${id}.mp3`)) && fs.existsSync(path.join(VD, `${id}.json`));
  for (let pass = 0; pass < 4; pass++) {
    const need = want.filter((id) => pass === 0 || !have(id));
    if (!need.length) break;
    const groups = Array.from({ length: pass === 0 ? 6 : 1 }, () => []);
    need.forEach((id, k) => groups[k % groups.length].push(`${id}.mp3`, `${id}.json`));
    for (const g of groups.filter((x) => x.length)) spawnSync("bash", ["-c",
      `set -o pipefail; ssh -i "${posix(KEY)}" -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 ${HOST} "cd ${rdir}/out && tar -cf - ${g.join(" ")}" | tar -xf - -C "${posix(VD)}"`], { stdio: "inherit", timeout: 600_000 });
  }
  const missing = want.filter((id) => !have(id));
  if (missing.length) throw new Error(`voice files missing after pull: ${missing.join(", ")}`);
  log(`voice: pulled ${want.length} lines into ${VD}`);
}

// ---------------------------------------------------------------- caption builders (render.ts ports)
const fmtAss = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h}:${String(m).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const assEscape = (t) => t.replace(/[{}\\]/g, "").replace(/[ \t]+/g, " ").trim();
function buildAss(words, clipStart, clipEnd) {
  // style "bold", position "bottom", 1920x1080 (the series' landscape caption style)
  const k = H / 1920, size = Math.max(18, Math.round(96 * k)), outline = Math.max(1, Math.round(7 * k)), marginLR = Math.round(60 * k), marginV = Math.round(64 * (H / 1080));
  const style = `Style: Default,DejaVu Sans,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,${outline},0,2,${marginLR},${marginLR},${marginV},1`;
  const TINTS = ["3CB6F2", "F0D75A", "D26AF0", "A8E07F"];
  const inRange = words.filter((w) => w.e > clipStart && w.s < clipEnd);
  const events = []; let chunk = [];
  const up = (t) => t.toLocaleUpperCase("fr");
  const flush = () => {
    if (!chunk.length) return;
    const start = Math.max(0, chunk[0].s - clipStart), end = Math.min(clipEnd - clipStart, chunk[chunk.length - 1].e - clipStart);
    if (end - start >= 0.08) {
      if (chunk[0].k) {
        const parts = chunk.map((w, j) => { const nx = chunk[j + 1]; const cs = Math.max(1, Math.round(((nx ? nx.s : w.e) - w.s) * 100)); return `{\\k${cs}}${up(assEscape(w.w))}${j < chunk.length - 1 ? " " : ""}`; });
        events.push(`Dialogue: 0,${fmtAss(start)},${fmtAss(end)},Default,,0,0,0,,{\\fscx118\\fscy118}{\\1c&H3CD7F0&}{\\2c&HFFFFFF&}${parts.join("")}`);
      } else {
        const text = up(assEscape(chunk.map((w) => w.w).join(" ")));
        const sp = chunk[0].sp;
        if (text) events.push(`Dialogue: 0,${fmtAss(start)},${fmtAss(end)},Default,,0,0,0,,${sp !== undefined ? `{\\1c&H${TINTS[sp % TINTS.length]}&}` : ""}${text}`);
      }
    }
    chunk = [];
  };
  const chunkWords = 3 + 3;
  for (const w of inRange) {
    if (chunk.length && w.sp !== chunk[chunk.length - 1].sp) flush();
    if (chunk.length && (w.k ? 1 : 0) !== (chunk[chunk.length - 1].k ? 1 : 0)) flush();
    chunk.push(w);
    if (chunk.length >= chunkWords || chunk[chunk.length - 1].e - chunk[0].s >= 3.2) flush();
  }
  flush();
  return ["[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style, "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...events, ""].join("\n");
}
function srtFromWords(words, offset) {
  const fmt = (t) => { const ms = Math.max(0, Math.round(t * 1000)); return `${String(Math.floor(ms / 3600000)).padStart(2, "0")}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`; };
  const cues = []; let chunk = [];
  const flush = () => { if (!chunk.length) return; const text = chunk.map((w) => w.w).join(" ").trim(); if (text) cues.push(`${cues.length + 1}\n${fmt(chunk[0].s + offset)} --> ${fmt(chunk[chunk.length - 1].e + offset)}\n${text}\n`); chunk = []; };
  for (const w of words) { if (chunk.length && w.sp !== chunk[chunk.length - 1].sp) flush(); chunk.push(w); if (chunk.length >= 7 || chunk[chunk.length - 1].e - chunk[0].s >= 3.2) flush(); }
  flush();
  return cues.join("\n");
}

// Word timings for a voice with no character alignment (xAI guests): the audio's own speech runs
// (20 ms frames above -42 dBFS, pauses >= 0.18 s split them) are filled with the words in order,
// each run getting words in proportion to its length, each word in proportion to its letters.
function propWords(words, data) {
  const fr = Math.round(SR * 0.02), n = Math.floor(data.length / fr), on = [];
  for (let q = 0; q < n; q++) { let s = 0; for (let i = q * fr; i < (q + 1) * fr; i++) s += data[i] * data[i]; on.push(10 * Math.log10(s / fr + 1e-12) > -42); }
  const runs = []; let a = -1, gap = 0;
  for (let q = 0; q <= n; q++) {
    if (q < n && on[q]) { if (a < 0) a = q; gap = 0; continue; }
    if (a >= 0) { gap++; if (gap >= 9 || q === n) { runs.push([a * 0.02, (q - gap + 1) * 0.02]); a = -1; gap = 0; } }
  }
  if (!runs.length) runs.push([0, data.length / SR]);
  const weight = (w) => [...w].filter((c) => /\p{L}|\p{N}/u.test(c)).length + 1;
  const total = runs.reduce((s, [x, y]) => s + (y - x), 0), W = words.reduce((s, w) => s + weight(w), 0);
  const out = []; let wi = 0;
  runs.forEach(([x, y], ri) => {
    const share = ri === runs.length - 1 ? W - words.slice(0, wi).reduce((s, w) => s + weight(w), 0) : ((y - x) / total) * W;
    let acc = 0; const start = wi;
    while (wi < words.length && (ri === runs.length - 1 || acc + weight(words[wi]) / 2 <= share || wi === start)) { acc += weight(words[wi]); wi++; }
    let t = x; const per = (y - x) / Math.max(1, acc);
    for (let k = start; k < wi; k++) { const d = weight(words[k]) * per; out[k] = { s: t, e: t + d }; t += d; }
  });
  for (let k = 0; k < words.length; k++) if (!out[k]) out[k] = { ...(out[k - 1] ?? { s: 0, e: 0.3 }) };
  return out;
}

// word timings from the TTS character alignment
function timeWords(words, meta, lineDur) {
  const al = meta.alignment ?? meta.normalized_alignment;
  if (!al?.characters?.length) return null;
  const A = al.characters.join("");
  const fold = (s) => s.toLocaleLowerCase("fr").replace(/[’]/g, "'");
  const AF = fold(A);
  let ptr = 0;
  const out = [];
  for (const w of words) {
    const core = fold(w).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    let p = core ? AF.indexOf(core, ptr) : -1;
    if (p < 0 && core) {
      // de-hyphenated / re-cased forms ("Do-MI-ner" sent as "Do-Mi-ner" still matches after fold; try the first letters)
      p = AF.indexOf(core.slice(0, Math.max(2, Math.floor(core.length / 2))), ptr);
    }
    if (p < 0) { out.push(null); continue; }
    const q = Math.min(A.length - 1, p + Math.max(1, core.length) - 1);
    out.push({ s: al.character_start_times_seconds[p], e: al.character_end_times_seconds[q] });
    ptr = q + 1;
  }
  // fill gaps by interpolation
  for (let i = 0; i < out.length; i++) if (!out[i]) {
    const prev = out.slice(0, i).reverse().find(Boolean), next = out.slice(i + 1).find(Boolean);
    const s = prev ? prev.e : 0, e = next ? next.s : lineDur;
    out[i] = { s, e: Math.max(s + 0.05, e) };
  }
  return out;
}

// ---------------------------------------------------------------- score / ambience windows (music.ts @ the source render)
const TENSION_RE = /\b(storm|wind|waves?|thunder|afraid|fear|lions?|giant|robbers?|danger|pit|prison|flood|trouble|enem|sink|dark)\b/i;
const SORROW_RE = /\b(wept|weeping|cried|tears|sad(ness)?|sorrow|alone|lonely|missed|mourn|grie(f|ved)|heart (sank|broke)|half alive)\b/i;
const JOY_RE = /\b(rejoice|celebrat|party|laugh|found|healed|home|rainbow|feast|joy|glad|danced|sang|sing|thank|hooray|welcome)\b/i;
const MAJESTY_RE = /\b(glory|praise|holy|worship|altar|decree|throne|king of|heavens? declare|salvation belongs)\b/i;
const WONDER_RE = /\b(let there be|creat|heavens?|miracle|spoke|light broke|amazed|wonder|obey|stars? (came|declare)|very good)\b/i;
const NIGHT_RE = /\b(night|sleep|asleep|lamp down|bed(time)?|quiet|still|hush|moonlit|evening)\b/i;
const TRAVEL_RE = /\b(road|journey|set out|sailed|traveled|walked (all|for|down)|miles|path wound|caravan|marched)\b/i;
const STORM_MOOD_RE = /\b(storm|thunder|tempest|gale|howl(ing|ed)?|waves? (rose|broke|towered)|wall of (black )?water|sky collapsed)\b/i;
const moodFor = (t) => STORM_MOOD_RE.test(t) ? "storm" : TENSION_RE.test(t) ? "tension" : SORROW_RE.test(t) ? "sorrow" : JOY_RE.test(t) ? "joy" : MAJESTY_RE.test(t) ? "majesty" : WONDER_RE.test(t) ? "wonder" : NIGHT_RE.test(t) ? "night" : TRAVEL_RE.test(t) ? "travel" : "shepherd";
// The rule a build-43-or-older score was MADE with: a scene whose text (directions included) held a
// call fell silent, and short neighbours merged into the silence. Used only to read such a source
// score back (scoreWindows legacy); every new score plays on under the calls (music.ts, build 44).
const LEGACY_QUIET_RE = /say it (out loud|with me)|i'?ll wait|we'?ll wait|shout it|got it\?|do you have (it|them) in your mind/i;
const CLIMAX_RE = /\bpeace\.?,? be still\b|let there be light|your faith has made you|today,? salvation|and he answered me|it is very good|rise,? and go your way|the battle is the lord'?s|god himself will provide|the lord has made room|i am with you wherever you go/i;
const SFX_TRIGGERS = [
  ["thunder", /\b(thunder|lightning|crack(ed)? across the sky)\b/i], ["splash", /\b(splash(ed)?|overboard|into the (sea|waves|water)|plunged)\b/i],
  ["coins", /\b(coins?|denari(us|i)|silver pieces|pieces of silver|gold pieces|clink(ed)?)\b/i], ["knock", /\b(knock(ed)?|pounded on|hammer-blow|hammered|thudded)\b/i],
  ["whoosh", /\b(sling (sang|whirled)|whirled|whoosh(ed)?|swooped|rushed past)\b/i], ["sparkle", /\b(let there be light|light broke|shone|glowed to life|healed|rainbow|miracle)\b/i],
];
// legacy = the source score was built by build 43 or older (plan.scoreV absent): its call-and-response
// windows were silence. Otherwise no window is "quiet" but the pre-climax rests (carve).
function scoreWindows(B, lead, total, legacy = false) {
  const raw = []; let jingleDone = false, inSong = false;
  for (const b of B) {
    let cue;
    if (b.song) { cue = !jingleDone && lead + b.start < 120 ? "jingle" : "song"; inSong = true; }
    else { if (inSong) jingleDone = true; inSong = false; cue = legacy && LEGACY_QUIET_RE.test(b.text) ? "quiet" : moodFor(b.text); }
    const start = lead + b.start, end = start + b.dur, prev = raw[raw.length - 1];
    if (prev && (prev.cue === cue || (end - start < 6 && cue !== "quiet"))) prev.end = end; else raw.push({ cue, start, end });
  }
  const windows = [];
  for (const w of raw) { const prev = windows[windows.length - 1]; if (prev && w.end - w.start < 12 && w.cue !== "quiet" && prev.cue !== "quiet") prev.end = w.end; else windows.push({ ...w }); }
  const openEnd = Math.min(lead + 35, total), closeStart = Math.max(openEnd, total - 30);
  const mids = windows.map((w) => ({ ...w, start: Math.max(w.start, openEnd), end: Math.min(w.end, closeStart) })).filter((w) => w.end - w.start >= (w.cue === "quiet" ? 2 : 8));
  const final = [{ cue: "theme", start: 0, end: openEnd }, ...mids, { cue: "theme", start: closeStart, end: total }];
  for (let i = 1; i < final.length; i++) final[i].start = final[i - 1].end;
  final[final.length - 1].end = total;
  const climaxAts = [];
  for (const b of B) { if (!CLIMAX_RE.test(b.text)) continue; const at = lead + b.start; if (climaxAts.length >= 2 || (climaxAts.length && at - climaxAts[climaxAts.length - 1] < 60)) continue; climaxAts.push(at); }
  let carved = final;
  for (const at of climaxAts) {
    const s = Math.max(0, at - 2), next = [];
    for (const w of carved) { if (w.end <= s || w.start >= at) { next.push(w); continue; } if (w.start < s) next.push({ ...w, end: s }); next.push({ cue: "quiet", start: Math.max(w.start, s), end: Math.min(w.end, at), carve: true }); if (w.end > at) next.push({ ...w, start: at }); }
    carved = next.filter((w) => w.end - w.start > 0.05);
  }
  // stingers (opening + sparkle/climax beats), same walk as buildScore
  const stingers = [{ at: 0.4, beat: null, vol: 0.75 }]; let last = -999;
  for (const b of B) { if (b.song) continue; const at = lead + b.start; if ((SFX_TRIGGERS[5][1].test(b.text) || climaxAts.includes(at)) && at - last >= 20) { last = at; stingers.push({ at, beat: b.k, vol: 0.9 }); if (stingers.length >= 6) break; } }
  return { windows: carved, climaxAts, stingers };
}
// The answer pauses of the new film (film time): from the end of each call's last word to the next
// line, at most `cap` s — the renderer's 2.5 s hold. The music plays on there, dipped PAUSE_DIP_DB.
function answerPauseWindows(kept, lead, total, cap = 3.5) {
  const out = [];
  kept.forEach((l, j) => {
    if (!(l.pause ?? l.gap >= 2.5)) return;
    const lastE = l.tw?.length ? Math.min(l.dur, l.tw[l.tw.length - 1].e) : l.dur;
    const a = lead + l.start + lastE, nx = kept[j + 1];
    const b = Math.min(nx ? lead + nx.start : total, a + cap);
    if (b - a > 0.3) out.push({ start: a, end: b, line: l.i });
  });
  return out;
}
// The source film's written hushes (its composed movements' # SCORE sections), in source film time.
function sourceSections(dir) {
  try {
    return fs.readdirSync(path.join(dir, "songs")).filter((f) => /^scored_\d+\.json$/.test(f))
      .flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, "songs", f), "utf8")).sections ?? []);
  } catch { return []; }
}
function ambWindows(B, lead, total) {
  const SEA_RE = /\b(sea|waves?|boat|shore|harbor|sail|deep dark sea|fish)\b/i, STORMY_RE = /\b(storm|thunder|tempest|howl|gale)\b/i, RAIN_RE = /\b(rain(ed|ing|drops)?|drizzle|downpour|drummed on the (great )?roof)\b/i;
  const ambFor = (t, frame) => { if (frame) return "fireside"; if (STORMY_RE.test(t)) return "storm"; if (RAIN_RE.test(t)) return "rain"; if (SEA_RE.test(t)) return "waves"; const m = moodFor(t); if (m === "night") return "crickets"; if (m === "travel" || m === "tension") return "wind"; return null; };
  const hits = []; const lastAt = {};
  for (const b of B) {
    if (b.song) continue;
    for (const [kind, re] of SFX_TRIGGERS) { if (!re.test(b.text)) continue; const at = lead + b.start + 0.3; if (lastAt[kind] !== undefined && at - lastAt[kind] < 8) continue; lastAt[kind] = at; hits.push({ kind, at }); break; }
    if (hits.length >= 14) break;
  }
  const raw = [{ amb: null, start: 0, end: lead }];
  for (const b of B) { const amb = ambFor(b.text, b.frame); const start = lead + b.start, end = start + b.dur, prev = raw[raw.length - 1]; if (prev && (prev.amb === amb || end - start < 5)) prev.end = end; else raw.push({ amb, start, end }); }
  raw[raw.length - 1].end = total;
  const windows = [];
  for (const w of raw) { const prev = windows[windows.length - 1]; if (prev && w.end - w.start < 9) prev.end = w.end; else windows.push({ ...w }); }
  return { windows, hits };
}

// ---------------------------------------------------------------- loop units for the score's mood cues
function mono(x, ch) { const n = x.length / ch, m = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) s += x[i * ch + c]; m[i] = s / ch; } return m; }
function ncc(sig, a, b, len) { let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < len; i++) { const x = sig[a + i], y = sig[b + i]; sab += x * y; saa += x * x; sbb += y * y; } return sab / Math.sqrt(saa * sbb + 1e-12); }
// Estimate the loop period (in samples) of a clean stretch [s0, s1) of a mono signal.
function findPeriod(m, s0, s1) {
  const dec = 20, sr = SR / dec; // ~2.2 kHz envelope-ish signal for the coarse search
  const n = Math.floor((s1 - s0) / dec), d = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < dec; j++) s += m[s0 + i * dec + j]; d[i] = s / dec; }
  const tl = Math.floor(3 * sr);
  let best = -1, bestLag = 0;
  for (let lag = Math.floor(6 * sr); lag + tl < n; lag++) { const c = ncc(d, 0, lag, tl); if (c > best) { best = c; bestLag = lag; } }
  if (best < 0.85) return null;
  // refine at full rate: least squared difference over as long a span as the stretch allows
  const lo = bestLag * dec - 4 * dec, hi = bestLag * dec + 4 * dec;
  const span = Math.min(Math.floor(8 * SR), s1 - s0 - hi - 1);
  if (span < SR) return null;
  let best2 = Infinity, fl = 0, energy = 0;
  for (let i = 0; i < span; i++) energy += m[s0 + i] * m[s0 + i];
  for (let lag = lo; lag <= hi; lag++) { let d = 0; for (let i = 0; i < span; i += 2) { const x = m[s0 + i] - m[s0 + lag + i]; d += x * x; if (d > best2) break; } if (d < best2) { best2 = d; fl = lag; } }
  const rel = (2 * best2) / (energy + 1e-12);
  return rel < 0.02 ? { period: fl, corr: 1 - rel } : null;
}

// per-frame pix_fmt / range / matrix of a video, counted (a splice of differently tagged pieces shows up here)
function frameFormats(file) {
  const out = sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pix_fmt,color_range,color_space", "-of", "csv=p=0", file]).stdout;
  const c = {}; for (const l of out.split(/\r?\n/)) { const k = l.trim().replace(/,+$/, ""); if (k) c[k] = (c[k] ?? 0) + 1; }
  return c;
}

// ---------------------------------------------------------------- elastic stem re-fit
// segs: [srcStart, srcEnd, newStart, newEnd] (seconds, film time), in order. Each new span gets its
// own source span: cut short where it is shorter; where it is longer, the source is loop-extended
// inside its own span at the most self-similar point (so a pad or a song keeps its pulse), keeping
// the span's ending; a span too short to loop reads on into the source that follows. Pieces join
// with 0.12 s linear crossfades.
function elasticFit(E, segs, total) {
  const xf = Math.round(0.12 * SR), nOut = Math.round(total * SR), out = new Float32Array(nOut * 2), srcN = E.length / 2;
  const dec = 20, m = new Float32Array(Math.floor(srcN / dec));
  for (let i = 0; i < m.length; i++) { let s = 0; for (let j = 0; j < dec; j++) { const q = (i * dec + j) * 2; s += E[q] + E[q + 1]; } m[i] = s / (2 * dec); }
  const notes = { cut: 0, looped: 0, read: 0 };
  // a list of source intervals [a, b) in samples -> overlap-added samples
  const render = (iv) => {
    const len = iv.reduce((s, [a, b]) => s + (b - a), 0) - (iv.length - 1) * xf;
    const buf = new Float32Array(Math.max(0, len) * 2); let o = 0;
    iv.forEach(([a, b], k) => {
      const start = k === 0 ? 0 : o - xf;
      for (let i = 0; i < b - a; i++) {
        const d = start + i; if (d < 0 || d * 2 >= buf.length) continue;
        const sI = Math.min(srcN - 1, Math.max(0, a + i));
        const g = k > 0 && i < xf ? i / xf : 1;
        for (let ch = 0; ch < 2; ch++) buf[d * 2 + ch] = (k > 0 && i < xf ? buf[d * 2 + ch] * (1 - g) : 0) + E[sI * 2 + ch] * g;
      }
      o = start + (b - a);
    });
    return buf;
  };
  segs.forEach(([s0, s1, n0, n1], k) => {
    const S = Math.round(s0 * SR), Sb = Math.round(s1 * SR), need = Math.round((n1 - n0) * SR) + (k < segs.length - 1 ? xf : 0);
    if (need <= 0) return;
    const L = Sb - S;
    let iv;
    if (need <= L || L < 2.5 * SR) {
      iv = [[S, S + need]];
      if (need <= L) notes.cut += need < L - xf ? 1 : 0; else notes.read++;
    } else {
      notes.looped++;
      const t2 = S + Math.round(Math.max(L * 0.6, L - 1.6 * SR));
      const w = Math.round(0.6 * SR / dec), T2 = Math.floor(t2 / dec), minLag = Math.round(1.0 * SR / dec), maxLag = Math.floor((t2 - S) / dec) - w - 1;
      let best = -2, lag = Math.max(minLag, 1);
      for (let L2 = minLag; L2 <= maxLag; L2++) { const c = ncc(m, T2 - w, T2 - L2 - w, w); if (c > best) { best = c; lag = L2; } }
      const P = Math.max(Math.round(0.5 * SR), lag * dec), a = t2 - P;
      const tail = Sb - t2;
      // each loop pass adds P - xf samples (one crossfade per join); the kept ending costs one join
      iv = [[S, t2]];
      let remaining = need - ((t2 - S) + tail - xf);
      while (remaining > 0) { const add = Math.min(P - xf, remaining); iv.push([a, a + add + xf]); remaining -= add; }
      iv.push([t2, Sb]);
    }
    const piece = render(iv);
    const at = Math.round(n0 * SR);
    for (let i = 0; i < piece.length / 2 && at + i < nOut; i++) {
      const gi = k > 0 && i < xf ? i / xf : 1, go = k < segs.length - 1 && i >= piece.length / 2 - xf ? (piece.length / 2 - i) / xf : 1;
      for (let ch = 0; ch < 2; ch++) out[(at + i) * 2 + ch] += piece[i * 2 + ch] * Math.min(gi, go);
    }
  });
  return { out, notes };
}

// ---------------------------------------------------------------- BUILD
async function build() {
  if (!PLAN) throw new Error("--plan is required");
  const plan = readJson(path.join(PLAN, "plan.json"));
  const lines = readJson(path.join(OUT, "lines.json"));
  const VD = path.join(OUT, "voice"), WD = path.join(OUT, "work");
  fs.mkdirSync(WD, { recursive: true });
  const UPS = arg("--ups");
  const srcLead = plan.lead, srcTotal = plan.lead + plan.duration + plan.tail;

  // 1. voice lines -> wav (God's lines through the divine effect, render.ts recipe)
  log("1/8 voice lines…");
  const GOD_FX = "asetrate=44100*0.85,aresample=44100,atempo=1.1765,bass=g=9:f=100,aecho=0.8:0.75:100|210|360:0.32|0.20|0.12,alimiter=limit=0.95";
  // angels (/root/angelvoice.mjs): shimmer double + hall echo, with 1.4 s of echo tail ringing into the gap
  const ANGEL_TAIL = 1.4;
  const ANGEL_FX = `apad=pad_dur=${ANGEL_TAIL},chorus=0.7:0.9:45|62:0.35|0.28:0.25|0.4:2|1.3,treble=g=3:f=6500,aecho=0.8:0.75:80|170|300:0.34|0.22|0.13,volume=5dB,alimiter=limit=0.95`;
  const kept = lines.filter((l) => !l.cut);
  await pool(kept.map((l) => async () => {
    const src = path.join(VD, `L${l.i}.mp3`), dst = path.join(WD, `L${l.i}.wav`);
    if (!fs.existsSync(src)) throw new Error(`missing voice ${src} — run the voice step`);
    // lineFx (optional) {lineIdx: ffmpeg audio filter}: one line's own voice treatment (e.g. a lighter echo on a God
    // line the recogniser cannot hear through the full one); its filter is remembered so a change re-decodes the line
    const own = cfg.lineFx?.[String(l.i)], fxTag = path.join(WD, `L${l.i}.fx`), fxNow = own ?? "";
    const fxSame = (fs.existsSync(fxTag) ? fs.readFileSync(fxTag, "utf8") : "") === fxNow;
    if (fxSame && fs.existsSync(dst) && fs.statSync(dst).mtimeMs > fs.statSync(src).mtimeMs) return;
    const af = own ? ["-af", own] : l.fx === "god" ? ["-af", GOD_FX] : l.fx === "angel" ? ["-af", `aresample=${SR},${ANGEL_FX}`] : [];
    if (own || fs.existsSync(fxTag)) fs.writeFileSync(fxTag, fxNow);
    const r = await ffAsync(["-y", "-v", "error", "-i", src, ...af, "-ac", "1", "-ar", String(SR), "-c:a", "pcm_s16le", dst]);
    if (r.code !== 0) throw new Error(`decode L${l.i}: ${r.err.slice(-200)}`);
  }), 8);

  // 2. timeline: lines with their source gaps, beats re-timed to their lines
  log("2/8 timeline…");
  let t = 0;
  const pcm = [];
  const fold = (x) => x.toLocaleLowerCase("fr").replace(/[^\p{L}\p{N}']/gu, "");
  for (const l of kept) {
    const w = readWav(path.join(WD, `L${l.i}.wav`));
    let data = w.data, dur = w.frames / SR - (l.fx === "angel" ? ANGEL_TAIL : 0);
    const meta = readJson(path.join(VD, `L${l.i}.json`));
    let tw = timeWords(l.words, meta, dur) ?? propWords(l.words, data.subarray(0, Math.round(dur * SR)));
    // phrase cuts inside a line (config "trims": {lineIdx: "exact words to remove"}), cut on the
    // TTS word timings with a short crossfade; the captions lose the same words
    const trim = cfg.trims?.[String(l.i)];
    if (trim) {
      const tw2 = captionWords(trim).map(fold), n = tw2.length;
      const j = l.words.findIndex((_, k) => l.words.slice(k, k + n).map(fold).join(" ") === tw2.join(" "));
      if (j < 0) throw new Error(`trim for line ${l.i} not found: ${trim}`);
      const from = Math.max(0, tw[j].s - 0.02), to = j + n < l.words.length ? Math.max(from, tw[j + n].s - 0.06) : dur;
      const A = Math.round(from * SR), B = Math.round(to * SR), X = Math.min(Math.round(0.015 * SR), A, data.length - B);
      const out = new Float32Array(data.length - (B - A));
      out.set(data.subarray(0, A));
      for (let k = 0; k < X; k++) { const g = k / X; out[A - X + k] = data[A - X + k] * (1 - g) + data[B - X + k] * g; }
      out.set(data.subarray(B), A);
      data = out; dur = data.length / SR;
      const shift = to - from;
      l.words = [...l.words.slice(0, j), ...l.words.slice(j + n)];
      tw = [...tw.slice(0, j), ...tw.slice(j + n).map((x) => ({ s: x.s - shift, e: x.e - shift }))];
      if (j > 0 && j < l.words.length && /[.!?…]$/.test(l.words[j - 1])) l.words[j] = l.words[j][0].toLocaleUpperCase("fr") + l.words[j].slice(1);
      log(`   line ${l.i}: cut "${trim}" (${shift.toFixed(2)} s)`);
    }
    l.tw = tw; l.dur = dur; l.start = t; pcm.push({ l, data });
    t += l.dur + l.gap;
  }
  const duration = t;
  const voiceN = Math.round(duration * SR), voiceBuf = new Float32Array(voiceN);
  // lines are ADDED (an angel's echo tail rings on into the gap after its line)
  for (const { l, data } of pcm) { const at = Math.round(l.start * SR); for (let i = 0; i < data.length && at + i < voiceN; i++) voiceBuf[at + i] += data[i]; }
  writeWav(path.join(WD, "voice.wav"), voiceBuf, 1);
  // beats
  const beats = [];
  plan.beats.forEach((b, k) => {
    const ls = kept.filter((l) => l.beat === k);
    if (!ls.length) return;
    beats.push({ k, i: b.i, file: b.file, text: b.text, frame: !!b.frame, song: !!b.song, fx: b.fx ?? {}, start: ls[0].start, lines: ls.map((l) => l.i) });
  });
  beats.forEach((b, j) => { b.dur = (beats[j + 1]?.start ?? duration) - b.start; });
  // source beats at RENDER time (ns = the start the score was built from)
  const srcB = plan.beats.map((b, k) => { const s = b.ns ?? b.start, nx = plan.beats[k + 1]; return { k, i: b.i, text: b.text, song: !!b.song, frame: !!b.frame, start: s, dur: (nx ? nx.ns ?? nx.start : plan.duration) - s }; });

  // 3. words + captions
  log("3/8 captions…");
  const words = [];
  for (const l of kept) {
    const tw = l.tw;
    l.words.forEach((w, j) => words.push({ w, s: l.start + Math.min(tw[j].s, l.dur), e: l.start + Math.min(Math.max(tw[j].e, tw[j].s + 0.05), l.dur), ...(l.sp !== undefined && l.sp !== null ? { sp: l.sp } : {}), ...(l.song ? { k: 1 } : {}), line: l.i }));
  }
  for (const b of beats) fs.writeFileSync(path.join(WD, `seg_${b.i}.ass`), buildAss(words, b.start, b.start + b.dur));

  // 4. hook + cards
  log("4/8 hook, title card, end card…");
  const upOf = (file) => { const u = UPS && path.join(UPS, `up_${file}`); return u && fs.existsSync(u) ? u : path.join(PLAN, file); };
  const hookBeat = plan.beats[cfg.hook?.beat ?? 0];
  let hookDur = plan.hookDur ?? 3.5;
  const hookVo = path.join(VD, "hook.mp3");
  if (cfg.hook?.video) {
    // a ready-made opening in the new language (e.g. a cold open of moving shots with the title, and its audio)
    fs.copyFileSync(path.resolve(cfg.hook.video), path.join(WD, "hook.mp4"));
    sh("ffmpeg", ["-y", "-v", "error", "-i", path.resolve(cfg.hook.audio), "-ac", "2", "-ar", String(SR), "-c:a", "pcm_s16le", path.join(WD, "hook_audio.wav")]);
    hookDur = Number(sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path.join(WD, "hook.mp4")]).stdout.trim()) / FPS;
  } else if (fs.existsSync(hookVo)) {
    const voDur = readWav(decode(hookVo, path.join(WD, "hook_vo.wav"), 1)).frames / SR;
    const hookFrames = Math.round(Math.min(5, Math.max(3.5, voDur + 1.4)) * 30);
    hookDur = hookFrames / 30;
    sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(WD, "hook_vo.wav"), "-f", "lavfi", "-t", hookDur.toFixed(2), "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=420", "-filter_complex",
      `[0:a]adelay=500:all=1,apad[v];[1:a]afade=t=in:d=${(hookDur * 0.8).toFixed(2)},volume=0.5[r];[v][r]amix=inputs=2:duration=longest:normalize=0,afade=t=out:st=${(hookDur - 0.3).toFixed(2)}:d=0.3,atrim=0:${hookDur.toFixed(2)}[a]`,
      "-map", "[a]", "-ac", "2", "-ar", String(SR), "-c:a", "pcm_s16le", path.join(WD, "hook_audio.wav")]);
    const hf = Math.round(hookDur * 30);
    if (cfg.hook?.reuseVideo && fs.existsSync(path.join(PLAN, plan.hook ?? "hook.mp4"))) {
      // the source film's own (caption-free) hook shot, re-timed to the new whisper: trimmed, or its
      // last frame held
      sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(PLAN, plan.hook ?? "hook.mp4"), "-vf",
        `fps=30,tpad=stop_mode=clone:stop_duration=3,scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,${NORM}`,
        "-frames:v", String(hf), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", path.join(WD, "hook.mp4")]);
    } else {
      sh("ffmpeg", ["-y", "-v", "error", "-loop", "1", "-framerate", "30", "-t", (hookDur + 0.2).toFixed(2), "-i", upOf(hookBeat.file), "-vf",
        `scale=2880:1620:force_original_aspect_ratio=increase:flags=lanczos,crop=2880:1620,zoompan=z='min(1.14,1+0.0016*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=2880x1620:fps=30,scale=${W}:${H}:flags=lanczos,fade=t=in:d=0.25,fade=t=out:st=${(hookDur - 0.25).toFixed(2)}:d=0.25,setsar=1,${NORM}`,
        "-frames:v", String(hf), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", path.join(WD, "hook.mp4")]);
    }
  }
  const openCard = cfg.cards?.open !== false;
  const lead = hookDur + (openCard ? 3.5 : 0), tail = plan.tail ?? 4.5, total = lead + duration + tail;
  // the series' card face (DejaVu Sans Bold, as the source film's cards); copied beside the
  // card jobs so no drive-letter path has to be escaped inside a filtergraph
  fs.copyFileSync(path.join(PLAN, "fonts", "DejaVuSans-Bold.ttf"), path.join(WD, "dejavu.ttf"));
  const DEJAVU = "dejavu.ttf";
  fs.writeFileSync(path.join(WD, "card_brand.txt"), cfg.cards.brand);
  fs.writeFileSync(path.join(WD, "card_main.txt"), cfg.cards.title);
  fs.writeFileSync(path.join(WD, "card_end_main.txt"), cfg.cards.end);
  fs.writeFileSync(path.join(WD, "card_end.txt"), cfg.cards.brand);
  fs.writeFileSync(path.join(WD, "card_stars.txt"), fs.existsSync(path.join(PLAN, "card_stars.txt")) ? fs.readFileSync(path.join(PLAN, "card_stars.txt"), "utf8") : "★");
  const big = Math.min(Math.round(Math.min(W, H) * 0.07), Math.floor((W * 0.88) / Math.max(8, [...cfg.cards.title].length) / 0.58)), small = Math.round(big * 0.45);
  // the title plays over the story's own picture: a still pushed in, or a moving clip ("hook" = the
  // hook shot carrying on, else a beat's clip), blurred and darkened so the type reads
  const cardSrc = cfg.cards.cardBeat === "hook" ? path.join(PLAN, plan.hook ?? "hook.mp4") : upOf(plan.beats[cfg.cards.cardBeat ?? cfg.hook?.beat ?? 0].file);
  const cardIsClip = /\.mp4$/i.test(cardSrc);
  fs.rmSync(path.join(WD, "card_open.mp4"), { force: true });
  if (openCard) sh("ffmpeg", ["-y", "-v", "error", ...(cardIsClip ? ["-ss", String(cfg.cards.clipFrom ?? 0)] : ["-loop", "1", "-framerate", "30", "-t", "3.5"]), "-i", cardSrc, "-vf",
    (cardIsClip
      ? `fps=30,tpad=stop_mode=clone:stop_duration=4,scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},boxblur=5,eq=brightness=0.16,`
      : `scale=2880:1620:force_original_aspect_ratio=increase:flags=lanczos,crop=2880:1620,boxblur=8,zoompan=z='min(1.10,1+0.0011*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=2880x1620:fps=30,scale=${W}:${H}:flags=lanczos,`) +
    `eq=brightness='-0.42+0.04*sin(2*PI*t/2.2)':saturation=0.8,` +
    `drawtext=fontfile='${DEJAVU}':textfile=card_brand.txt:fontsize=${small}:fontcolor=0xf2b63c:borderw=3:bordercolor=black@0.7:x=(w-text_w)/2:y=h*0.30:alpha='min(1,t*2.5)',` +
    `drawtext=fontfile='${DEJAVU}':textfile=card_main.txt:fontsize=${big}:fontcolor=0xf3ebdc:borderw=4:bordercolor=black@0.75:x=(w-text_w)/2:y=(h-text_h)/2:alpha='min(1,max(0,(t-0.55)*2))',` +
    `fade=t=in:d=0.4,fade=t=out:st=3.0:d=0.5,setsar=1,${NORM}`, "-frames:v", "105", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", "card_open.mp4"], { cwd: WD });
  // endVideo: the source cut's own closing shot when it carries no lettering (S2E01 v5's outro)
  if (cfg.cards.endVideo) fs.copyFileSync(path.resolve(cfg.cards.endVideo), path.join(WD, "card_end.mp4"));
  else sh("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-t", String(tail), "-i", `color=c=0x15112a:s=${W}x${H}:r=30`, "-vf",
    `drawtext=fontfile='${DEJAVU}':textfile=card_end_main.txt:fontsize=${big}:fontcolor=0xf2b63c:x=(w-text_w)/2:y=(h-text_h)/2,` +
    `drawtext=fontfile='${DEJAVU}':textfile=card_end.txt:fontsize=${small}:fontcolor=0xf3ebdc:x=(w-text_w)/2:y=h*0.62,` +
    `drawtext=fontfile='${DEJAVU}':textfile=card_stars.txt:fontsize=${Math.round(small * 0.8)}:fontcolor=0xf2b63c@0.85:x=(w-text_w)/2:y=h*0.74,` +
    `fade=t=in:d=0.5,fade=t=out:st=${(tail - 1).toFixed(1)}:d=1,setsar=1,${NORM}`, "-frames:v", String(Math.round(tail * 30)), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", "card_end.mp4"], { cwd: WD });

  // time map: source film time -> new film time (piecewise linear per beat; cut beats collapse)
  const keptByK = new Map(beats.map((b) => [b.k, b]));
  const newStartOfK = (k) => { for (let q = k; q < plan.beats.length; q++) if (keptByK.has(q)) return keptByK.get(q).start; return duration; };
  const mapT = (tt) => {
    if (tt <= srcLead) return (tt / srcLead) * lead;
    const v = tt - srcLead;
    if (v >= plan.duration) return lead + duration + (tt - srcLead - plan.duration);
    let k = srcB.findIndex((b) => v >= b.start && v < b.start + b.dur); if (k < 0) k = srcB.length - 1;
    const b = srcB[k], nb = keptByK.get(k);
    if (!nb) return lead + newStartOfK(k);
    return lead + nb.start + ((v - b.start) / b.dur) * nb.dur;
  };

  // 5./6. music + ambience. "elastic" (any film, any renderer version): every beat's own stretch of
  // the source stems, cut where the new beat is shorter and loop-extended where it is longer.
  let nw = [];
  if (cfg.musicMode === "elastic") {
    log("5/8 score (elastic)…");
    const segs = [[0, srcLead, 0, lead], ...beats.map((b) => { const sb = srcB[b.k]; return [srcLead + sb.start, srcLead + sb.start + sb.dur, lead + b.start, lead + b.start + b.dur]; }), [srcLead + plan.duration, srcTotal, lead + duration, total]];
    for (const [name, file] of [["score", plan.music], ["ambience", plan.ambience]]) {
      if (!file || !fs.existsSync(path.join(PLAN, file))) { log(`   ${name}: no source stem`); writeWav(path.join(WD, `${name}.wav`), new Float32Array(Math.round(total * SR) * 2), 2); continue; }
      const src = readWav(path.join(PLAN, file));
      const { out, notes } = elasticFit(src.data, segs, total);
      if (name === "score" && cfg.fillHoles) {
        // A silence the source score has by accident (build 34's window merge swallowed the closing
        // gathering into a "quiet" rest; build 43 silenced every call-and-response scene; composed
        // movements that die before the next one starts) is filled by the renderer's own rule
        // (music.ts planHoleFills): 1.5 s or more, 30 dB under the score's median, outside the
        // pre-climax rests and the written hushes, covered by the full-level music just before it
        // (else after it) with equal-power cross-fades.
        const rests = scoreWindows(beats.map((b) => ({ ...b })), lead, total).windows.filter((w) => w.carve).map((w) => ({ start: w.start - 1.6, end: w.end + 1.0 }));
        const hush = writtenHush(sourceSections(PLAN).map((s) => ({ ...s, start: mapT(s.start), end: mapT(s.end) })));
        const fp = planHoleFills(pcmLevels(out, SR, 2, 0.5), 0.5, { asked: [...rests, ...hush], spans: [{ start: 0, end: total }], total });
        applyHoleFills(out, SR, 2, fp.fills);
        for (const f of fp.fills) log(`   score: a ${(f.end - f.start).toFixed(1)} s silence at ${fmtT(f.start)} filled with the music ${f.from < f.start ? "before" : "after"} it`);
        for (const s of fp.skipped) log(`   score: ${fmtT(s.start)}–${fmtT(s.end)} left quiet (${s.why})`);
      }
      if (name === "score") {
        // elasticLift [{ beat, db }] (elastic mode only): the score raised or lowered under one beat, 0.5 s ramps
        // (e.g. a negative lift where the source's sung bed sits too close under speech)
        for (const L of cfg.elasticLift ?? []) {
          const b = beats.find((x) => x.k === L.beat); if (!b) continue;
          const a = Math.round((lead + b.start) * SR), e = Math.min(out.length / 2, Math.round((lead + b.start + b.dur) * SR)), r = Math.round(0.5 * SR), G = 10 ** (L.db / 20);
          for (let i = a; i < e; i++) { const t = Math.min(1, (i - a) / r, (e - i) / r), g = 1 + (G - 1) * t; out[i * 2] *= g; out[i * 2 + 1] *= g; }
          log(`   score: lift ${L.db > 0 ? "+" : ""}${L.db} dB under beat ${L.beat} (${fmtT(lead + b.start)}–${fmtT(lead + b.start + b.dur)})`);
        }
        // The answer pauses: the music plays on under the child's answer, dipped (never silenced).
        const dips = dipPcm(out, SR, 2, answerPauseWindows(kept, lead, total, cfg.quietCap ?? 3.5), PAUSE_DIP_DB);
        if (dips.length) log(`   score: music under ${dips.length} answer pause(s), dipped ${PAUSE_DIP_DB} dB`);
      }
      if (name === "score" && cfg.leadMusic === "silent-fadein") {
        // the opening brings its own music (S2E01 v5.x): the score is silent under it and fades in across the cut
        const a = Math.round((lead - 0.6) * SR), b2 = Math.round((lead + 0.3) * SR);
        for (let i = 0; i < Math.min(b2, out.length / 2); i++) { const g = i < a ? 0 : (i - a) / (b2 - a); out[i * 2] *= g; out[i * 2 + 1] *= g; }
      }
      writeWav(path.join(WD, `${name}_raw.wav`), out, 2);
      sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(WD, `${name}_raw.wav`), "-af", "alimiter=limit=0.95", "-c:a", "pcm_s16le", path.join(WD, `${name}.wav`)]);
      log(`   ${name}: ${notes.cut} beats cut short, ${notes.looped} loop-extended, ${notes.read} read on`);
    }
  } else {
  // 5. score re-fit
  log("5/8 score…");
  const E = readWav(path.join(PLAN, plan.music));
  const Em = mono(E.data, 2);
  // read the source score by the rule that made it
  const srcW = scoreWindows(srcB, srcLead, srcTotal, !((plan.scoreV ?? 0) >= SCORE_RULES));
  const motifs = (plan.motifs ?? []).map((m) => ({ who: m.who, at: srcLead + m.at }));
  const overlayIv = [...srcW.stingers.map((s) => [s.at - 0.05, s.at + 5]), ...motifs.map((m) => [m.at - 0.05, m.at + 12])];
  const MUSIC = arg("--music") ? path.resolve(arg("--music")) : path.join(path.dirname(PLAN), "music");
  const fileCue = (cue) => { const f = path.join(MUSIC, `${cue}.wav`); return fs.existsSync(f) ? readWav(f) : null; };
  const units = {};
  const report = [];
  for (const cue of [...new Set(srcW.windows.map((w) => w.cue))]) {
    if (["quiet", "song", "jingle"].includes(cue)) continue;
    // clean body stretches of this cue in the source score
    const clean = [];
    for (const w of srcW.windows.filter((x) => x.cue === cue)) {
      let segs = [[w.start + 1.05, w.end - 1.55]];
      for (const [a, b] of overlayIv) segs = segs.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, a], [b, e]].filter(([x, y]) => y - x > 0.5)));
      for (const [s, e] of segs) if (e - s > 2) clean.push({ s, e, w0: w.start });
    }
    clean.sort((a, b) => b.e - b.s - (a.e - a.s));
    let unit = null, how = "";
    const f = fileCue(cue);
    if (f && f.ch === 2 && clean.length) {
      // the cue's own file: check it IS what the source score looped (phase from the window start)
      const P = f.frames, c0 = clean[0], s0 = Math.round(c0.s * SR), ph = Math.round((c0.s - c0.w0) * SR) % P;
      let num = 0, den = 0; for (let i = 0; i < Math.min(SR * 4, (c0.e - c0.s) * SR); i++) { const a = Em[s0 + i], b = (f.data[((ph + i) % P) * 2] + f.data[((ph + i) % P) * 2 + 1]) / 2; num += (a - b) * (a - b); den += a * a; }
      if (num / (den + 1e-12) < 0.01) { unit = { data: f.data, P, phase0: 0 }; how = `cue file (residual ${(10 * Math.log10(num / den + 1e-12)).toFixed(0)} dB)`; }
    }
    if (!unit) {
      for (const c of clean) {
        const per = findPeriod(Em, Math.round(c.s * SR), Math.round(c.e * SR));
        if (per && (c.e - c.s) * SR >= per.period + SR * 0.2) {
          const s0 = Math.round(c.s * SR), xf = Math.round(0.03 * SR);
          // one period; its first 30 ms blended from the true continuation, so the loop seam is seamless
          const d = E.data.slice(s0 * 2, (s0 + per.period) * 2);
          for (let i = 0; i < xf; i++) { const g = i / xf; for (let ch = 0; ch < 2; ch++) d[i * 2 + ch] = E.data[(s0 + per.period + i) * 2 + ch] * (1 - g) + d[i * 2 + ch] * g; }
          unit = { data: d, P: per.period, phase0: Math.round((c.s - c.w0) * SR) % per.period };
          how = `period ${(per.period / SR).toFixed(3)} s from the source score (corr ${per.corr.toFixed(3)})`;
          break;
        }
      }
    }
    if (!unit && clean.length) {
      // no exact period: the longest clean stretch, looped with an equal-power crossfade
      const c = clean[0], s0 = Math.round(c.s * SR), n = Math.round((c.e - c.s) * SR), xf = Math.min(SR, Math.floor(n / 4));
      const d = E.data.slice(s0 * 2, (s0 + n) * 2), P = n - xf, out = new Float32Array(P * 2);
      for (let i = 0; i < P; i++) for (let ch = 0; ch < 2; ch++) { let v = d[i * 2 + ch]; if (i < xf) { const g = i / xf; v = v * Math.sin(g * Math.PI / 2) + d[(P + i) * 2 + ch] * Math.cos(g * Math.PI / 2); } out[i * 2 + ch] = v; }
      unit = { data: out, P, phase0: 0 }; how = `crossfaded loop of ${(n / SR).toFixed(1)} s (no clean period found)`;
    }
    if (!unit) { report.push(`${cue}: NO SOURCE — falls back to its neighbour`); continue; }
    // A loop with a silent stretch in it (the source's 'shepherd' cue has ~10 s of silence per
    // pass) would leave holes in the music: cut silent stretches out of the unit.
    const fr = Math.floor(SR / 10), nF = Math.floor(unit.P / fr), loud = [];
    for (let q = 0; q < nF; q++) { let s = 0; for (let i = q * fr; i < (q + 1) * fr; i++) s += unit.data[i * 2] ** 2 + unit.data[i * 2 + 1] ** 2; loud.push(10 * Math.log10(s / (2 * fr) + 1e-12)); }
    // Only rests of 4 s or more are shortened (to 1.5 s); a shorter rest is the music breathing.
    const keep = []; let run = 0;
    for (let q = 0; q < nF; q++) { if (loud[q] < -55) run++; else { if (run >= 40) keep.push([q - run, q]); run = 0; } }
    if (run >= 40) keep.push([nF - run, nF]);
    if (keep.length) {
      const parts = []; let from = 0;
      for (const [a, b] of keep) { parts.push([from * fr, (a + 8) * fr]); from = b - 7; }
      parts.push([from * fr, unit.P]);
      // join the sounding parts with short equal-power crossfades (overlap xf samples)
      const xf = Math.floor(SR * 0.15); const segs = parts.filter(([a, b]) => b - a > xf * 3);
      const out = new Float32Array(segs.reduce((s, [a, b]) => s + (b - a), 0) * 2); let o = 0;
      segs.forEach(([a, b], si) => {
        const back = si > 0 ? xf : 0; o -= back;
        for (let i = a; i < b; i++, o++) for (let ch = 0; ch < 2; ch++) {
          const v = unit.data[i * 2 + ch], k = i - a;
          if (k < back) { const g = k / back; out[o * 2 + ch] = out[o * 2 + ch] * Math.cos(g * Math.PI / 2) + v * Math.sin(g * Math.PI / 2); }
          else out[o * 2 + ch] = v;
        }
      });
      report.push(`${cue}: rests of ${keep.map(([x, y]) => ((y - x) / 10).toFixed(1)).join(", ")} s in its loop shortened to 1.5 s (no music holes)`);
      unit = { data: out.subarray(0, o * 2), P: o, phase0: 0, trimmed: true };
    }
    units[cue] = unit;
    report.push(`${cue}: ${how}${unit.trimmed ? " (trimmed)" : ""}`);
  }
  // song files (looped like the source: volume 1.4, fade in 0.6 / out 1.5)
  const songsDir = path.join(PLAN, "songs");
  const songWav = (base) => { for (const ext of ["wav", "mp3", "m4a"]) { const p = path.join(songsDir, `${base}.${ext}`); if (fs.existsSync(p) && fs.statSync(p).size > 50000) return readWav(decode(p, path.join(WD, `song_${base}.wav`), 2)); } return null; };
  // source windows -> new windows (same cue sequence, re-timed)
  let songNo = 0;
  const srcSong = new Map();
  for (const w of srcW.windows) if (w.cue === "jingle") srcSong.set(w, "jingle"); else if (w.cue === "song") srcSong.set(w, `song${++songNo}`);
  // The opening theme ends where the SOURCE's opening theme ends, mapped through the cuts — not a fixed
  // lead + 35 s. (A fixed hold let the theme run over the story when the opening was cut: S1E01 FR played
  // the theme over the darkness before « Que la lumière soit » and lost the 2 s hush before God speaks.)
  const openEndNew = Math.min(mapT(srcLead + 35), lead + 35);
  nw = srcW.windows.map((w) => ({ cue: w.cue, song: srcSong.get(w), carve: w.carve, src: w,
    start: w.start === srcLead + 35 ? openEndNew : w.start === 0 ? 0 : Math.abs(w.start - (srcTotal - 30)) < 1e-6 ? total - 30 : mapT(w.start),
    end: Math.abs(w.end - srcTotal) < 1e-6 ? total : w.end === srcLead + 35 ? openEndNew : Math.abs(w.end - (srcTotal - 30)) < 1e-6 ? total - 30 : mapT(w.end) }));
  // climax rests stay exactly 2 s before their (moved) climax line
  for (const w of nw) if (w.carve) { const at = mapT(w.src.end); w.end = at; w.start = at - 2; }
  // monotone, no slivers, merge equal neighbours
  let cur = 0; const nn = [];
  for (const w of nw) { const s = Math.max(cur, w.start), e = Math.max(s, w.end); if (e - s < 3 && !w.carve && w.cue !== "quiet" && nn.length && nn[nn.length - 1].cue !== "quiet") { nn[nn.length - 1].end = e; cur = e; continue; } const p = nn[nn.length - 1]; if (p && p.cue === w.cue && p.song === w.song && !w.carve && !p.carve) { p.end = e; } else nn.push({ ...w, start: s, end: e }); cur = e; }
  nn[0].start = 0; for (let i = 1; i < nn.length; i++) nn[i].start = nn[i - 1].end; nn[nn.length - 1].end = total;
  // Call-and-response scenes (build 44): the music plays on under them. A legacy source's silent
  // window is played by the cue before it (else the one after it); the dip across each answer pause
  // comes once the bed is built. Only the pre-climax rests (carve) stay silent.
  const played = [];
  for (let i = 0; i < nn.length; i++) {
    const w = nn[i], p = played[played.length - 1];
    if (w.cue === "quiet" && !w.carve) {
      if (p && !p.carve) { p.end = w.end; report.push(`call-and-response window ${fmtT(w.start)}–${fmtT(w.end)} scored (${p.cue} plays on)`); continue; }
      const nx = nn.slice(i + 1).find((x) => x.cue !== "quiet");
      played.push({ ...w, cue: nx?.cue ?? "theme", song: nx?.song });
      continue;
    }
    if (p && !p.carve && !w.carve && p.cue === w.cue && p.song === w.song) { p.end = w.end; continue; }
    played.push(w);
  }
  nw = played;
  const bed = new Float32Array(Math.round(total * SR) * 2);
  for (const w of nw) {
    const a = Math.round(w.start * SR), n = Math.round(w.end * SR) - a;
    if (w.cue === "quiet" || n <= 0) continue;
    let src = null, phase0 = 0, P = 0, vol = 1, fin = 1.0;
    if (w.song) { const sw = songWav(w.song); if (sw) { src = sw.data; P = sw.frames; vol = 1.4; fin = 0.6; } }
    if (!src) { const u = units[w.cue] ?? units.theme; if (!u) continue; src = u.data; P = u.P; phase0 = u.trimmed ? 0 : (P - u.phase0) % P; }
    const fi = Math.round(fin * SR), fo = Math.round(1.5 * SR);
    for (let i = 0; i < n; i++) {
      const q = (phase0 + i) % P;
      let g = vol; if (i < fi) g *= i / fi; if (i > n - fo) g *= Math.max(0, (n - i) / fo);
      bed[(a + i) * 2] += src[q * 2] * g; bed[(a + i) * 2 + 1] += src[q * 2 + 1] * g;
    }
  }
  // musicLift [{ beat, db }]: the owner's lift of the score under one beat (stingers and motifs are added
  // after, so they are not lifted). 0.5 s ramps at both ends.
  for (const L of cfg.musicLift ?? []) {
    const b = beats.find((x) => x.k === L.beat); if (!b) continue;
    const a = Math.round((lead + b.start) * SR), e = Math.min(bed.length / 2, Math.round((lead + b.start + b.dur) * SR)), r = Math.round(0.5 * SR), G = 10 ** (L.db / 20);
    for (let i = a; i < e; i++) { const t = Math.min(1, (i - a) / r, (e - i) / r), g = 1 + (G - 1) * t; bed[i * 2] *= g; bed[i * 2 + 1] *= g; }
    report.push(`music lift ${L.db > 0 ? "+" : ""}${L.db} dB under beat ${L.beat} (${fmtT(lead + b.start)}–${fmtT(lead + b.start + b.dur)})`);
  }
  // the answer pauses: music under the child's answer, dipped (the renderer's rule, music.ts)
  {
    const dips = dipPcm(bed, SR, 2, answerPauseWindows(kept, lead, total, cfg.quietCap ?? 3.5), PAUSE_DIP_DB);
    if (dips.length) report.push(`music under ${dips.length} answer pause(s), dipped ${PAUSE_DIP_DB} dB: ${dips.map((d) => `${fmtT(d.start)}–${fmtT(d.end)}`).join(", ")}`);
  }
  // the source bed, rebuilt the same way, to (a) validate and (b) lift the stingers out of the source score
  const srcBed = new Float32Array(E.data.length);
  songNo = 0;
  for (const w of srcW.windows) {
    const a = Math.round(w.start * SR), n = Math.round(w.end * SR) - a;
    if (w.cue === "quiet") continue;
    let src = null, P = 0, phase0 = 0, vol = 1, fin = 1.0;
    if (srcSong.get(w)) { const sw = songWav(srcSong.get(w)); if (sw) { src = sw.data; P = sw.frames; vol = 1.4; fin = 0.6; } }
    const u = units[w.cue];
    if (!src && u && !u.trimmed) { src = u.data; P = u.P; phase0 = (P - u.phase0) % P; }
    if (!src) continue;
    const fi = Math.round(fin * SR), fo = Math.round(1.5 * SR);
    for (let i = 0; i < n && a + i < srcBed.length / 2; i++) { const q = (phase0 + i) % P; let g = vol; if (i < fi) g *= i / fi; if (i > n - fo) g *= Math.max(0, (n - i) / fo); srcBed[(a + i) * 2] += src[q * 2] * g; srcBed[(a + i) * 2 + 1] += src[q * 2 + 1] * g; }
  }
  for (const w of srcW.windows) {
    if (["quiet"].includes(w.cue)) continue;
    const u = units[w.cue]; if (!srcSong.get(w) && (!u || u.trimmed)) continue;
    let num = 0, den = 0; const a = Math.round((w.start + 1.1) * SR), b = Math.round((w.end - 1.6) * SR);
    for (let i = a; i < b; i++) { if (overlayIv.some(([x, y]) => i / SR >= x && i / SR < y)) continue; const d = E.data[i * 2] - srcBed[i * 2]; num += d * d; den += E.data[i * 2] ** 2; }
    if (den > 0) report.push(`  check ${w.cue} ${fmtT(w.start)}-${fmtT(w.end)}: rebuilt vs source residual ${(10 * Math.log10(num / den + 1e-12)).toFixed(0)} dB`);
  }
  // stingers: lifted out of the source (source minus rebuilt bed), placed at the new times
  const newSt = scoreWindows(beats.map((b) => ({ ...b, k: b.k })), lead, total).stingers;
  const hitsAdd = (data, at, gain = 1) => { const a = Math.round(at * SR) * 2; for (let i = 0; i < data.length && a + i < bed.length; i++) bed[a + i] += data[i] * gain; };
  const srcStByBeat = new Map(srcW.stingers.map((s) => [s.beat, s]));
  // Each stinger is SPLICED in: the source score's own few seconds (stinger + the bed under it)
  // replace the new bed there, with equal-power crossfades at both ends. The opening (title-card
  // bloom) is the source's first 5.4 s verbatim: both films begin the same way.
  // lift (dB, optional): the spliced source is raised by lift for its first 2.5 s (the burst) and eased
  // back to its own level by the end of the splice, so a lifted build-up before it still lands.
  const splice = (from, to, len, xin, xout, lift = 0) => {
    const a = Math.round(from * SR), b = Math.round(to * SR), n = Math.round(len * SR), xi = Math.max(1, Math.round(xin * SR)), xo = Math.round(xout * SR);
    const G = 10 ** (lift / 20), h0 = Math.round(2.5 * SR);
    for (let i = 0; i < n && b + i < bed.length / 2; i++) {
      let g = 1; if (i < xi && to > 0.01) g = Math.sin((i / xi) * Math.PI / 2); if (i > n - xo) g = Math.sin(((n - i) / xo) * Math.PI / 2);
      const h = Math.sqrt(Math.max(0, 1 - g * g)), L = i < h0 ? G : G + (1 - G) * Math.min(1, (i - h0) / (n - xo - h0));
      for (let ch = 0; ch < 2; ch++) bed[(b + i) * 2 + ch] = bed[(b + i) * 2 + ch] * h + E.data[(a + i) * 2 + ch] * g * L;
    }
  };
  for (const s of newSt) {
    const o = srcStByBeat.get(s.beat);
    if (!o) continue;
    const lift = o.beat === null ? 0 : (cfg.stingerLift?.[String(s.beat)] ?? 0);
    if (o.beat === null) splice(0, 0, 5.4, 0, 0.6); else splice(o.at - 0.15, s.at - 0.15, 5.0, 0.12, 0.6, lift);
    report.push(`stinger ${o.beat === null ? "opening" : `beat ${o.beat}`}: ${fmtT(o.at)} -> ${fmtT(s.at)}${lift ? ` (lifted ${lift} dB)` : ""}`);
  }
  // character motifs at each cast member's FIRST kept line (the renderer's rule)
  for (const who of ["naomi", "eli", "pip"]) {
    const l = kept.find((x) => x.speaker === who.toUpperCase());
    const f = path.join(MUSIC, `motif_${who}.wav`);
    if (!l || !fs.existsSync(f)) continue;
    hitsAdd(readWav(f).data, lead + l.start, 0.8);
    report.push(`motif ${who} at ${fmtT(lead + l.start)}`);
  }
  writeWav(path.join(WD, "score_raw.wav"), bed, 2);
  sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(WD, "score_raw.wav"), "-af", "alimiter=limit=0.95", "-c:a", "pcm_s16le", path.join(WD, "score.wav")]);
  writeJson(path.join(WD, "score-windows.json"), { src: srcW.windows, new: nw.map(({ src, ...w }) => w), report });
  report.forEach((r) => log("   " + r));

  // 6. ambience (same beds and one-shots as the source, rebuilt on the new timeline) + foley track
  log("6/8 ambience + foley…");
  const amb = ambWindows(beats.map((b) => ({ ...b })), lead, total);
  const ambBed = new Float32Array(Math.round(total * SR) * 2);
  const ambSrc = {};
  for (const w of amb.windows) {
    if (!w.amb) continue;
    const f = path.join(MUSIC, `el_${w.amb}.wav`);
    if (!fs.existsSync(f)) { log(`   ambience ${w.amb}: source loop missing — left silent`); continue; }
    const u = ambSrc[w.amb] ??= readWav(f);
    const a = Math.round(w.start * SR), n = Math.round(w.end * SR) - a, fi = Math.round(1.5 * SR);
    for (let i = 0; i < n; i++) { const q = i % u.frames; let g = 1; if (i < fi) g *= i / fi; if (i > n - fi) g *= Math.max(0, (n - i) / fi); ambBed[(a + i) * 2] += u.data[q * 2] * g; ambBed[(a + i) * 2 + 1] += u.data[q * 2 + 1] * g; }
  }
  for (const h of amb.hits) {
    const f = path.join(MUSIC, `sfx_${h.kind}.wav`);
    if (!fs.existsSync(f)) continue;
    const d = readWav(f), x = d.ch === 2 ? d.data : Float32Array.from({ length: d.data.length * 2 }, (_, i) => d.data[i >> 1]);
    const a = Math.round(h.at * SR) * 2; for (let i = 0; i < x.length && a + i < ambBed.length; i++) ambBed[a + i] += x[i] * 2.4;
  }
  writeWav(path.join(WD, "ambience_raw.wav"), ambBed, 2);
  sh("ffmpeg", ["-y", "-v", "error", "-i", path.join(WD, "ambience_raw.wav"), "-af", "alimiter=limit=0.95", "-c:a", "pcm_s16le", path.join(WD, "ambience.wav")]);
  }
  // foley: each source beat's slice of the effects track, moved with its beat
  let sfxOk = false;
  if (fs.existsSync(path.join(PLAN, "sfxtrack.mp3"))) {
    const S = readWav(decode(path.join(PLAN, "sfxtrack.mp3"), path.join(WD, "sfx_src.wav"), 2));
    const out = new Float32Array(Math.round(total * SR) * 2);
    for (const b of beats) {
      const sb = srcB[b.k], from = Math.round((srcLead + sb.start) * SR), len = Math.round(Math.min(sb.dur, b.dur) * SR), to = Math.round((lead + b.start) * SR), ft = Math.round(0.25 * SR);
      for (let i = 0; i < len; i++) { let g = 1; if (b.dur < sb.dur && i > len - ft) g = (len - i) / ft; for (let ch = 0; ch < 2; ch++) { const si = (from + i) * 2 + ch, di = (to + i) * 2 + ch; if (si < S.data.length && di < out.length) out[di] += S.data[si] * g; } }
    }
    writeWav(path.join(WD, "sfxtrack.wav"), out, 2); sfxOk = true;
  }

  // 7. picture: one segment per kept beat (supersampled Ken Burns, master-pass recipe)
  log("7/8 picture segments…");
  const GRADES = { warm: "eq=gamma_r=1.05:gamma_b=0.94:saturation=1.12", cool: "eq=gamma_b=1.06:gamma_r=0.95:saturation=0.95", night: "eq=brightness=-0.07:saturation=0.72,colorbalance=bs=0.12:bm=0.06", golden: "colorbalance=rs=0.10:rm=0.05:bs=-0.08,eq=saturation=1.1", dream: "gblur=sigma=1.2,eq=brightness=0.04:saturation=1.08", memory: "colorbalance=rs=0.10:rm=0.07:bs=-0.09,eq=saturation=0.88:brightness=0.03", ahead: "colorbalance=bs=0.09:bm=0.05:rh=0.03,eq=saturation=0.9:brightness=0.04" };
  if (!fs.existsSync(path.join(WD, "fonts"))) fs.cpSync(path.join(PLAN, "fonts"), path.join(WD, "fonts"), { recursive: true });
  const probe = (f, entries) => sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", entries, "-of", "csv=p=0", f]).stdout.trim().split(",");
  const KMAX = cfg.slowMax ?? 1.4, LIPLO = cfg.lipWarpMin ?? 0.6, LIPHI = cfg.lipWarpMax ?? 1.8;
  const out3 = (grade, ass) => `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},${grade}null,setsar=1,${ass},${NORM}[v]`;
  const kenBurns = (frames, grade, ass) => {
    const hold = Math.min(15, Math.floor(frames / 4)), span = Math.max(1, frames - 1 - hold);
    const PP = `min(1,max(0,(on-${hold})/${span}))`, EE = `(${PP}*${PP}*(3-2*${PP}))`;
    return `[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${H * 2},zoompan=z='1+0.060*${EE}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=30,vignette=PI/5,${grade}null,setsar=1,${ass},${NORM}[v]`;
  };
  const lipReport = [];
  const segJobs = beats.map((b, j) => async () => {
    const startF = Math.round(b.start * FPS), endF = j === beats.length - 1 ? Math.round(duration * FPS) : Math.round((b.start + b.dur) * FPS);
    const frames = Math.max(15, endF - startF), dur = frames / FPS;
    b.frames = frames;
    // sourceSegments: caption-free scene segments at the SOURCE timing, already framed, patched and graded
    // by the source cut's own build (S2E01 v5.x) — re-timed here like clips, never re-graded
    const SS = cfg.sourceSegments ? path.resolve(cfg.sourceSegments) : null;
    const grade = !SS && b.fx?.grade && GRADES[b.fx.grade] ? GRADES[b.fx.grade] + "," : "";
    const ass = `ass=seg_${b.i}.ass:fontsdir=fonts`;
    let src = SS ? path.join(SS, `seg_${b.i}.mp4`) : upOf(b.file), inOpts = [], fc;
    if (!/\.mp4$/i.test(src)) {
      fc = kenBurns(frames, grade, ass); b.how = "still";
    } else {
      // The master pass reads every up_ clip at the frame rate of its ORIGINAL in master-work/in (some up_
      // files are stamped 30 fps though their source is 24 fps): do the same, or timing and slow-downs drift.
      const orig = UPS && !SS ? path.join(path.dirname(UPS), "in", b.file) : null;
      const [rate] = probe(orig && fs.existsSync(orig) ? orig : src, "stream=r_frame_rate");
      inOpts = ["-r", rate];
      const rateN = rate.includes("/") ? Number(rate.split("/")[0]) / Number(rate.split("/")[1]) : Number(rate);
      const clipDur = Number(probe(src, "stream=nb_read_packets")[0]) / rateN;
      const isLip = /^lip/i.test(b.file) || !!plan.beats[b.k].lip;
      if (isLip) {
        // The painted mouth speaks the SOURCE line; it must move while the NEW line plays and rest in
        // the silences: the clip's speaking stretch is time-warped onto the new line's speaking stretch.
        const sb = plan.beats[b.k];
        // the talking clip speaks its beat's FIRST line; any later line in the beat plays over the held frame
        const enL = lines.filter((l) => l.beat === b.k && l.enStart !== null).slice(0, 1);
        const eS = enL.length ? Math.min(...enL.map((l) => l.enStart)) - sb.start : null, eE = enL.length ? Math.max(...enL.map((l) => l.enEnd)) - sb.start : null;
        const fw = words.filter((w) => enL.length && w.line === enL[0].i && b.lines.includes(w.line));
        const fS = fw.length ? Math.min(...fw.map((w) => w.s)) - b.start : null, fE = fw.length ? Math.max(...fw.map((w) => w.e)) - b.start : null;
        const f = eS !== null && fS !== null && eE - eS > 0.2 ? (fE - fS) / (eE - eS) : NaN;
        if (cfg.lipMode !== "still" && Number.isFinite(f) && f >= LIPLO && f <= LIPHI && eS >= 0 && eE <= clipDur + 0.05) {
          const parts = [], labels = [];
          const pre0 = fS >= eS ? 0 : eS - fS, holdHead = Math.max(0, fS - eS);
          if (eS - pre0 >= 0.05) parts.push(`[x${parts.length}]trim=start=${pre0.toFixed(3)}:end=${eS.toFixed(3)},setpts=PTS-STARTPTS,fps=30[p${parts.length}]`);
          parts.push(`[x${parts.length}]trim=start=${eS.toFixed(3)}:end=${Math.min(eE, clipDur).toFixed(3)},setpts=(PTS-STARTPTS)*${f.toFixed(5)},${f > 1.001 ? "framerate=fps=30:interp_start=0:interp_end=255:scene=100" : "fps=30"}[p${parts.length}]`);
          const postEnd = Math.min(clipDur, eE + Math.max(0, dur - fE));
          if (postEnd - eE >= 0.05) parts.push(`[x${parts.length}]trim=start=${eE.toFixed(3)}:end=${postEnd.toFixed(3)},setpts=PTS-STARTPTS,fps=30[p${parts.length}]`);
          parts.forEach((_, q) => labels.push(`[p${q}]`));
          fc = `[0:v]split=${parts.length}${parts.map((_, q) => `[x${q}]`).join("")};${parts.join(";")};${labels.join("")}concat=n=${parts.length}:v=1:a=0,setpts=N/30/TB,` +
            `tpad=start_mode=clone:start_duration=${holdHead.toFixed(3)}:stop_mode=clone:stop_duration=${(dur + 2).toFixed(2)},${out3(grade, ass)}`;
          b.how = `lip warp x${f.toFixed(2)}`;
          lipReport.push({ beat: b.k, file: b.file, mode: "warp", factor: +f.toFixed(2), en: [+eS.toFixed(2), +eE.toFixed(2)], fr: [+fS.toFixed(2), +fE.toFixed(2)] });
        } else {
          // the mouth would fight the new line: the beat's own painting (the clip's first frame), gently pushed in
          const still = path.join(WD, `still_${b.i}.png`);
          if (!fs.existsSync(still)) sh("ffmpeg", ["-y", "-v", "error", "-i", src, "-frames:v", "1", "-update", "1", still]);
          src = still; fc = kenBurns(frames, grade, ass); inOpts = [];
          b.how = `lip -> still (x${Number.isFinite(f) ? f.toFixed(2) : "?"})`;
          lipReport.push({ beat: b.k, file: b.file, mode: "still", factor: Number.isFinite(f) ? +f.toFixed(2) : null });
        }
      } else {
        // An animated clip is never looped: shorter than its new span it is slowed with blended frames up
        // to KMAX, then its last frame is held; longer, its tail is trimmed.
        const k = clipDur < dur - 0.04 ? Math.min(KMAX, dur / clipDur) : 1;
        const timing = k > 1.001 ? `setpts=PTS*${k.toFixed(5)},framerate=fps=30:interp_start=0:interp_end=255:scene=100,setpts=N/30/TB,` : "fps=30,";
        fc = `[0:v]${timing}tpad=stop_mode=clone:stop_duration=${Math.max(2, dur - clipDur * k + 2).toFixed(2)},${out3(grade, ass)}`;
        b.how = k > 1.001 ? `clip slowed x${k.toFixed(2)}${clipDur * k < dur - 0.04 ? `, last frame held ${(dur - clipDur * k).toFixed(1)} s` : ""}` : clipDur > dur + 0.04 ? `clip trimmed ${(clipDur - dur).toFixed(1)} s` : "clip 1x";
      }
    }
    const key = crypto.createHash("sha1").update(JSON.stringify([src, fs.statSync(src).size, frames, fc, inOpts, fs.readFileSync(path.join(WD, `seg_${b.i}.ass`), "utf8"), ...(cfg.segCrf || cfg.segPreset ? [cfg.segCrf, cfg.segPreset] : [])])).digest("hex");
    const keyP = path.join(WD, `seg_${b.i}.key`);
    if (fs.existsSync(path.join(WD, `seg_${b.i}.mp4`)) && fs.existsSync(keyP) && fs.readFileSync(keyP, "utf8") === key) return;
    const r = await ffAsync(["-y", "-v", "error", ...inOpts, "-i", src, "-filter_complex", fc, "-map", "[v]", "-frames:v", String(frames), "-c:v", "libx264", "-preset", cfg.segPreset ?? "veryfast", "-crf", String(cfg.segCrf ?? 19), "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", `seg_${b.i}.mp4`], WD);
    if (r.code !== 0) throw new Error(`segment ${b.i} (${b.file}): ${r.err.slice(-400)}`);
    fs.writeFileSync(keyP, key);
  });
  await pool(segJobs, 6);
  const sumF = beats.reduce((a, b) => a + b.frames, 0);
  log(`   ${beats.length} segments, ${sumF} frames (${(sumF / 30).toFixed(2)} s; voice ${duration.toFixed(2)} s)`);
  const howCount = {}; for (const b of beats) { const h = b.how.replace(/ x[\d.?]+.*$| [\d.]+ s$/, ""); howCount[h] = (howCount[h] ?? 0) + 1; }
  log(`   pictures: ${Object.entries(howCount).map(([h, n]) => `${n} ${h}`).join(", ")}`);
  if (lipReport.length) log(`   lip clips: ${lipReport.filter((x) => x.mode === "warp").length} time-warped to the new line, ${lipReport.filter((x) => x.mode === "still").length} replaced by their painting`);

  // 8. concat + mix + two-pass loudness (-14 LUFS, true peak under -1.5)
  log("8/8 mix + master…");
  const list = [fs.existsSync(path.join(WD, "hook.mp4")) ? "hook.mp4" : null, openCard ? "card_open.mp4" : null, ...beats.map((b) => `seg_${b.i}.mp4`), "card_end.mp4"].filter(Boolean);
  for (let q = 0; q < list.length; q++) {
    // only pieces whose PIXELS are another format or full range are re-encoded; tags alone are rewritten
    // losslessly for the whole film by the bitstream filter at the final mux
    const f = list[q], st = sh("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=pix_fmt,color_range,color_space", "-of", "csv=p=0", path.join(WD, f)]).stdout.trim();
    const [pix, range] = st.split(",");
    if (pix === "yuv420p" && range !== "pc") continue;
    log(`   ${f}: ${st} -> yuv420p limited range`);
    sh("ffmpeg", ["-y", "-v", "error", "-i", f, "-vf", NORM, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", ...TAGS, "-r", "30", "-an", `norm_${f}`], { cwd: WD });
    list[q] = `norm_${f}`;
  }
  fs.writeFileSync(path.join(WD, "list.txt"), list.map((f) => `file '${f}'`).join("\n"));
  sh("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "silent.mp4"], { cwd: WD });
  const ins = ["-i", "voice.wav", "-f", "lavfi", "-t", total.toFixed(3), "-i", "anoisesrc=colour=brown:sample_rate=44100,lowpass=f=300", "-i", "score.wav", "-i", "ambience.wav"];
  const mixIns = ["[voB]", "[bed]", "[md]", "[am]"]; let extra = "", idx = 4;
  if (sfxOk) { ins.push("-i", "sfxtrack.wav"); extra += `[${idx}:a]volume=0.35,apad[fx];`; mixIns.push("[fx]"); idx++; }
  if (fs.existsSync(path.join(WD, "hook_audio.wav"))) { ins.push("-i", "hook_audio.wav"); extra += `[${idx}:a]apad[hk];`; mixIns.push("[hk]"); idx++; }
  const mix = { voice: 1, music: 0.32, amb: 0.14, duck: 6, ...(plan.mix ?? {}) };
  const fc2 = `[0:a]volume=${mix.voice.toFixed(2)},adelay=${Math.round(lead * 1000)}:all=1,apad,aformat=channel_layouts=stereo[vo];[vo]asplit=2[voA][voB];` +
    `[2:a]volume=${mix.music.toFixed(2)},apad[mu];[mu][voA]sidechaincompress=threshold=0.02:ratio=${mix.duck.toFixed(1)}:attack=80:release=900[md];` +
    `[1:a]volume=0.03,aformat=channel_layouts=stereo[bed];[3:a]volume=${mix.amb.toFixed(2)},apad[am];` + extra +
    `${mixIns.join("")}amix=inputs=${mixIns.length}:duration=longest:normalize=0,atrim=0:${total.toFixed(3)},aformat=channel_layouts=stereo[a]`;
  sh("ffmpeg", ["-y", "-v", "error", ...ins, "-filter_complex", fc2, "-map", "[a]", "-c:a", "pcm_f32le", "mix_raw.wav"], { cwd: WD });
  const m1 = sh("ffmpeg", ["-hide_banner", "-i", "mix_raw.wav", "-af", "loudnorm=I=-14:TP=-2.0:LRA=11:print_format=json", "-f", "null", "-"], { cwd: WD }).stderr;
  const J = JSON.parse(m1.slice(m1.lastIndexOf("{"), m1.lastIndexOf("}") + 1));
  const final = arg("--final") ? path.resolve(arg("--final")) : path.join(OUT, `${cfg.label}-${cfg.lang}.mp4`);
  // the true peak is measured on the SHIPPED (AAC) file; the oversampled limiter comes down until it is under -1.5 dBTP
  // (and when the limiting pulls the programme under -14.3 LUFS, the gain before the limiter goes up)
  for (let lim = 0.76, gain = 0, pass = 0; pass < 6; pass++) {
    sh("ffmpeg", ["-y", "-v", "error", "-i", "mix_raw.wav", "-af",
      `loudnorm=I=-14:TP=-2.0:LRA=11:measured_I=${J.input_i}:measured_TP=${J.input_tp}:measured_LRA=${J.input_lra}:measured_thresh=${J.input_thresh}:offset=${J.target_offset}:linear=true,volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=${lim.toFixed(3)}:attack=2:release=60:level=false,aresample=48000,afade=t=out:st=${(total - 1.5).toFixed(2)}:d=1.5`,
      "-ar", "48000", "-c:a", "pcm_s16le", "mix.wav"], { cwd: WD });
    // every SPS of the spliced stream gets the same signal type: limited range, matrix unspecified (2)
    sh("ffmpeg", ["-y", "-v", "error", "-i", "silent.mp4", "-i", "mix.wav", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-bsf:v", "h264_metadata=video_full_range_flag=0:matrix_coefficients=2", "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000", "-movflags", "+faststart", final], { cwd: WD });
    const eb = sh("ffmpeg", ["-hide_banner", "-i", final, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"]).stderr;
    const tp = Number(eb.match(/Peak:\s+(-?[\d.]+) dBFS(?![\s\S]*Peak:)/)?.[1] ?? 0);
    const I = Number(eb.match(/I:\s+(-?[\d.]+) LUFS(?![\s\S]*I:\s+-?[\d.]+ LUFS)/)?.[1] ?? -14);
    log(`   gain ${gain.toFixed(2)} dB, limiter ${lim.toFixed(3)} -> ${I.toFixed(1)} LUFS, true peak ${tp.toFixed(1)} dBTP`);
    if (tp > -1.6) { lim *= 0.9; continue; }
    if (I < -14.3) { gain += -14 - I; continue; }
    break;
  }
  const uni = frameFormats(final);
  log(`   frames: ${Object.entries(uni).map(([k, v]) => `${v} × ${k}`).join("; ")}`);
  if (Object.keys(uni).length !== 1) throw new Error(`mixed picture formats in ${final}: ${JSON.stringify(uni)}`);
  // captions file + the new plan (for checks, chapters, later repairs)
  const srtPath = final.replace(/\.mp4$/i, ".srt");
  fs.writeFileSync(srtPath, srtFromWords(words, lead));
  writeJson(path.join(OUT, "plan.fr.json"), { clip: cfg.clip, lang: cfg.lang, lead, tail, hookDur, duration, total, beats, words, lines: kept.map(({ i, speaker, start, dur, gap, beat, song }) => ({ i, speaker, start, dur, gap, beat, song })), cuts: cfg.cuts, final, srt: srtPath, scoreWindows: nw.map(({ src, ...w }) => w), lips: lipReport });
  log(`MASTER ${final} (${total.toFixed(2)} s; lead ${lead.toFixed(3)}; ${beats.length} beats)`);
}
const fmtT = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

// ---------------------------------------------------------------- CHECK
function check() {
  const P = readJson(path.join(OUT, "plan.fr.json"));
  const final = arg("--final") ? path.resolve(arg("--final")) : P.final;
  const model = arg("--model");
  const CK = path.join(OUT, "check"); fs.mkdirSync(CK, { recursive: true });
  // loudness
  const eb = sh("ffmpeg", ["-hide_banner", "-i", final, "-af", "ebur128=peak=true", "-f", "null", "-"]).stderr;
  const I = eb.match(/I:\s+(-?[\d.]+) LUFS(?![\s\S]*I:\s+-?[\d.]+ LUFS)/)?.[1], TP = eb.match(/Peak:\s+(-?[\d.]+) dBFS(?![\s\S]*Peak:)/)?.[1];
  const probe = sh("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,sample_rate,channels:format=duration", "-of", "json", final]).stdout;
  log(`loudness I=${I} LUFS, true peak ${TP} dBTP; ${probe.replace(/\s+/g, " ")}`);
  const uni = frameFormats(final);
  log(`frames: ${Object.entries(uni).map(([k, v]) => `${v} × ${k}`).join("; ")}${Object.keys(uni).length === 1 ? " (uniform)" : "  MIXED — FAIL"}`);
  // music holes (score stem, 1 s windows; 30 dB under the median = a hole)
  if (!fs.existsSync(path.join(OUT, "work", "score.wav"))) log("music: work/score.wav not present (a check of a shipped file without a build) - hole check skipped");
  else {
  const S = readWav(path.join(OUT, "work", "score.wav")), m = mono(S.data, 2), win = SR;
  const db = []; for (let a = 0; a + win <= m.length; a += win) { let s = 0; for (let i = a; i < a + win; i++) s += m[i] * m[i]; db.push(10 * Math.log10(s / win + 1e-12)); }
  const med = [...db].sort((a, b) => a - b)[Math.floor(db.length / 2)];
  const holes = []; let st = -1; db.forEach((v, i) => { if (v < med - 30) { if (st < 0) st = i; } else if (st >= 0) { holes.push([st, i]); st = -1; } }); if (st >= 0) holes.push([st, db.length]);
  log(`music: median ${med.toFixed(1)} dB; holes ≥2 s: ${holes.filter(([a, b]) => b - a >= 2).map(([a, b]) => `${fmtT(a)}+${b - a}s`).join(", ") || "none"}; longest ${Math.max(0, ...holes.map(([a, b]) => b - a))} s`);
  }
  // contact sheets from the SHIPPED file: every beat at its first caption, its middle and its end
  if (flag("--sheets")) {
    const FD = path.join(CK, "frames"); fs.mkdirSync(FD, { recursive: true });
    const shots = [{ name: "hook", t: 1.5 }, { name: "title", t: P.hookDur + 2.5 }];
    for (const b of P.beats) {
      const ws = P.words.filter((w) => w.s >= b.start && w.s < b.start + b.dur);
      const first = ws[0] ? ws[0].s + 0.25 : b.start + 0.5;
      shots.push({ name: `b${b.k}a`, t: P.lead + first }, { name: `b${b.k}m`, t: P.lead + b.start + b.dur / 2 }, { name: `b${b.k}z`, t: P.lead + b.start + b.dur - 0.35 });
    }
    shots.push({ name: "end", t: P.total - 2.5 });
    for (const s of shots) sh("ffmpeg", ["-y", "-v", "error", "-ss", s.t.toFixed(3), "-i", final, "-frames:v", "1", "-vf", `scale=640:360,drawtext=fontfile=dejavu.ttf:text='${s.name} ${s.t.toFixed(1)}s':fontsize=22:fontcolor=yellow:box=1:boxcolor=black@0.6:x=8:y=8`, "-update", "1", path.join(FD, `${s.name}.jpg`)], { cwd: path.join(OUT, "work") });
    const names = shots.map((s) => `${s.name}.jpg`);
    for (let g = 0; g * 12 < names.length; g++) {
      const part = names.slice(g * 12, g * 12 + 12);
      while (part.length < 12) part.push(part[part.length - 1]);
      const inputs = part.flatMap((n) => ["-i", n]);
      const layout = Array.from({ length: 12 }, (_, i) => `${(i % 3) * 640}_${Math.floor(i / 3) * 360}`).join("|");
      sh("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", `${part.map((_, i) => `[${i}:v]`).join("")}xstack=inputs=12:layout=${layout}`, "-frames:v", "1", "-update", "1", path.join(CK, `sheet${String(g).padStart(2, "0")}.jpg`)], { cwd: FD });
    }
    log(`sheets: ${Math.ceil(names.length / 12)} in ${CK}`);
  }
  // STT of the finished French audio vs the script
  if (model) {
    const wav = path.join(CK, "final16k.wav");
    sh("ffmpeg", ["-y", "-v", "error", "-i", final, "-ac", "1", "-ar", "16000", wav]);
    // one recognition per line (cut from the finished mix at the line's own time): no chunk
    // boundaries, no dropped stretches, and a per-line score
    const rel = posix(path.relative(CK, path.resolve(model)));
    const per = [];
    const L = P.lines.map((l) => ({ ...l, ref: P.words.filter((w) => w.line === l.i).map((w) => w.w).join(" ") }));
    const norm = (s) => s.toLocaleLowerCase("fr").normalize("NFC").replace(/[’']/g, "' ").replace(/[«»"“”—–\-…,.;:!?() ]/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    let R = 0, Esum = 0; const diffs = [];
    for (const l of L) {
      fs.rmSync(path.join(CK, "line.json"), { force: true });
      sh("ffmpeg", ["-hide_banner", "-v", "error", "-ss", Math.max(0, P.lead + l.start - 0.15).toFixed(3), "-t", (l.dur + 0.3).toFixed(3), "-i", "final16k.wav",
        "-af", `whisper=model=${rel}:language=${P.lang}:queue=60:destination=line.json:format=json`, "-f", "null", "-"], { cwd: CK });
      const hyp = fs.existsSync(path.join(CK, "line.json")) ? fs.readFileSync(path.join(CK, "line.json"), "utf8").trim().split("\n").filter(Boolean).map((x) => (x.match(/"text":"([\s\S]*)"\}\s*$/)?.[1] ?? "")).join(" ") : ""; // whisper.cpp does not escape quotes in its JSON
      const r = norm(l.ref), h = norm(hyp), map = alignTokens(r, h);
      const sub = [...map].filter((x) => x <= -2).length, del = [...map].filter((x) => x === -1).length, ins = Math.max(0, h.length - [...map].filter((x) => x >= 0 || x <= -2).length);
      R += r.length; Esum += sub + del + ins;
      per.push({ i: l.i, speaker: l.speaker, words: r.length, errors: sub + del + ins, ref: l.ref, hyp });
      if (sub + del + ins) diffs.push(`L${l.i} ${l.speaker} (${sub + del + ins}/${r.length})\n  script: ${l.ref}\n  heard : ${hyp}`);
    }
    const wer = Esum / R;
    writeJson(path.join(CK, "stt-lines.json"), per);
    fs.writeFileSync(path.join(CK, "stt-diffs.txt"), diffs.join("\n"));
    log(`STT (per line): ${R} script words, ${Esum} word errors, WER ${(100 * wer).toFixed(1)}%; word accuracy ${(100 * (1 - wer)).toFixed(1)}%; ${diffs.length} lines differ — ${path.join(CK, "stt-diffs.txt")}`);
  }
}

// ---------------------------------------------------------------- THUMB (channel style: Anton, red #E1121E, thick white outline, one line on a blurred dark band)
function thumb() {
  const plan = readJson(path.join(PLAN, "plan.json"));
  const UPS = arg("--ups"), font = arg("--font"), text = arg("--text");
  // --src: a picture to use as is (e.g. the installed source-language thumbnail's clean picture)
  const b = plan.beats[cfg.thumbBeat ?? cfg.hook?.beat ?? 0];
  const src = arg("--src") ? path.resolve(arg("--src")) : UPS && fs.existsSync(path.join(UPS, `up_${b.file}`)) ? path.join(UPS, `up_${b.file}`) : path.join(PLAN, b.file);
  const TD = path.join(OUT, "thumb"); fs.mkdirSync(TD, { recursive: true });
  fs.writeFileSync(path.join(TD, "t.txt"), text);
  fs.copyFileSync(font, path.join(TD, "anton.ttf"));
  const size = Number(arg("--size") ?? 128), shift = Number(arg("--shift") ?? 100), y = Number(arg("--y") ?? 14);
  const name = arg("--name") ?? "thumb";
  // the picture moved down `shift` px; the strip it leaves is the picture's own top, blurred and
  // darkened; ONE line of Anton red with a thick white outline and a soft dark shadow on it
  sh("ffmpeg", ["-y", "-v", "error", "-i", src, "-filter_complex",
    `[0:v]scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720,eq=saturation=1.12:contrast=1.04,split[a][b];` +
    `[a]pad=1280:${720 + shift}:0:${shift},crop=1280:720:0:0[moved];[b]crop=1280:${shift}:0:0,boxblur=12,eq=brightness=-0.30[band];[moved][band]overlay=0:0,` +
    `drawtext=fontfile=anton.ttf:textfile=t.txt:fontsize=${size}:fontcolor=0xE1121E:borderw=9:bordercolor=white:shadowcolor=black@0.55:shadowx=4:shadowy=6:x=(w-text_w)/2:y=${y}`,
    "-frames:v", "1", "-q:v", "2", `${name}.jpg`], { cwd: TD });
  sh("ffmpeg", ["-y", "-v", "error", "-i", `${name}.jpg`, "-vf", "scale=168:94:flags=lanczos", `${name}_168x94.png`], { cwd: TD });
  sh("ffmpeg", ["-y", "-v", "error", "-i", `${name}_168x94.png`, "-vf", "scale=672:376:flags=neighbor", `${name}_168x94_x4.png`], { cwd: TD });
  log(`THUMB ${path.join(TD, `${name}.jpg`)}`);
}

const run = { prep, voice, build, check, thumb }[CMD];
if (!run) { console.error(`unknown command ${CMD}`); process.exit(1); }
await run();
