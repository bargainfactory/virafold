// Verbatim-scripture check for a Lamplight script against the Berean Standard Bible.
//   node vcheck.mjs <script.txt> <bsb.txt>
// Rules checked:
//  1. Every GUEST line (SPEAKER(voice): ..., incl. VOICE(atlas)) — the spoken text, with [[directions]]
//     and [tags] removed — must be a word-for-word run of BSB text (case, punctuation, "..." pauses ignored).
//  2. In every other line, every quoted span (“...” or "...") of 4+ words must be word-for-word BSB.
// Prints FAIL lines with the nearest BSB verse it could find, then a summary. Exit 1 on any failure.
import fs from "node:fs";

const [SCRIPT, BSB] = process.argv.slice(2);
const norm = (s) =>
  s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/'(?![a-z])|(?<![a-z])'/g, " ").replace(/\s+/g, " ").trim();

const verses = [];
for (const line of fs.readFileSync(BSB, "utf8").split(/\r?\n/)) {
  const m = line.match(/^([1-3]?\s?[A-Za-z ]+ \d+:\d+)\t(.*)$/);
  if (m) verses.push({ ref: m[1], text: m[2] });
}
// one long normalized string, plus a map from offset to verse for reporting
let big = " ";
const starts = [];
for (const v of verses) { starts.push([big.length, v.ref]); big += norm(v.text) + " "; }
const refAt = (off) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid][0] <= off) lo = mid; else hi = mid - 1; } return starts[lo][1]; };
const findRun = (s) => { const n = norm(s); if (!n) return { ok: true }; const i = big.indexOf(" " + n + " "); return i >= 0 ? { ok: true, ref: refAt(i + 1) } : { ok: false, n }; };
// best partial: longest prefix of words that matches, to point the writer at the right verse
const nearest = (s) => { const w = norm(s).split(" "); for (let k = Math.min(w.length, 8); k >= 3; k--) { const i = big.indexOf(" " + w.slice(0, k).join(" ") + " "); if (i >= 0) return `${refAt(i + 1)} (first ${k} words match)`; } return "no verse found"; };

const spoken = (t) => t.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").trim();
let fails = 0, checked = 0;
const lines = fs.readFileSync(SCRIPT, "utf8").split(/\r?\n/);
lines.forEach((line, idx) => {
  if (!line.trim() || line.startsWith("#")) return;
  const g = line.match(/^([A-Z][A-Z' -]*)\(([a-z]+)\):\s*(.*)$/);
  if (g) {
    const text = spoken(g[3]).replace(/^["“]|["”]$/g, "");
    if (norm(text).split(" ").length < 2) return;
    checked++;
    const r = findRun(text);
    if (!r.ok) { fails++; console.log(`FAIL line ${idx + 1} ${g[1]}(${g[2]}) not word-for-word BSB: "${text.slice(0, 140)}" — nearest: ${nearest(text)}`); }
    return;
  }
  const body = spoken(line.replace(/^[A-Z][A-Z ]*:\s*/, ""));
  for (const m of body.matchAll(/[“"]([^”"]+)[”"]/g)) {
    if (norm(m[1]).split(" ").length < 4) continue;
    checked++;
    const r = findRun(m[1]);
    if (!r.ok) { fails++; console.log(`FAIL line ${idx + 1} quote not word-for-word BSB: "${m[1].slice(0, 140)}" — nearest: ${nearest(m[1])}`); }
  }
});
// Optional 3rd arg: the place book. Every `# PLACE` line must be copied from it exactly (or be a
// clearly new place), at most 10 per script, and every story direction must start with ONE place name.
const BOOK = process.argv[4];
if (BOOK) {
  const book = new Map(fs.readFileSync(BOOK, "utf8").split(/\r?\n/).filter((l) => l.startsWith("# PLACE")).map((l) => [l.match(/—\s*([^:]+):/)[1].trim(), l.trim()]));
  const decl = lines.filter((l) => /^#\s*PLACE\s*[—-]/.test(l));
  const names = [];
  for (const l of decl) {
    const m = l.match(/^#\s*PLACE\s*[—-]\s*([^:]{2,40}):\s*(.{10,400})$/);
    if (!m) { fails++; console.log(`FAIL place line does not parse (name 2-40 chars, no colon in name, description 10-400 chars): ${l.slice(0, 120)}`); continue; }
    const name = m[1].trim(); names.push(name);
    if (book.has(name) && book.get(name) !== l.trim()) { fails++; console.log(`FAIL place ${name} differs from the place book — copy it exactly`); }
    if (!book.has(name)) console.log(`NEW PLACE (not in the book): ${name}`);
  }
  if (names.length > 10) { fails++; console.log(`FAIL ${names.length} places — at most 10 per script`); }
  // The renderer anchors a cast-less picture to the FIRST declared place whose name it finds, so a name inside
  // another misfires only when the shorter one is declared first. Declared after the longer one it is allowed —
  // but the place guard then adds both descriptions to the longer place's pictures, so the shorter text must suit them.
  for (const a of names) for (const b of names) if (a !== b && b.toLowerCase().includes(a.toLowerCase())) {
    if (names.indexOf(a) < names.indexOf(b)) { fails++; console.log(`FAIL place name "${a}" is inside "${b}" and declared before it — declare "${b}" first`); }
    else console.log(`NOTE place name "${a}" is inside "${b}" (declared after it): pictures set in ${b} also get ${a}'s description`);
  }
  let noPlace = 0;
  lines.forEach((line, idx) => {
    if (!/^(NARRATOR|[A-Z][A-Z' -]*\([a-z]+\)):/.test(line)) return; // story lines only
    for (const d of line.matchAll(/\[\[([\s\S]*?)\]\]/g)) {
      const low = d[1].toLowerCase();
      const all = names.filter((n) => n !== "THE LAMP ROOM" && low.includes(n.toLowerCase()));
      // a name found only as part of a longer place name that is also there is not a second place
      const hit = all.filter((n) => !all.some((m) => m !== n && m.toLowerCase().includes(n.toLowerCase())));
      if (hit.length === 0) { noPlace++; console.log(`WARN line ${idx + 1} direction names no place: ${d[1].slice(0, 90)}`); }
      if (hit.length > 1) { fails++; console.log(`FAIL line ${idx + 1} direction names ${hit.length} places (${hit.join(", ")}) — name exactly one`); }
    }
  });
  console.log(`PLACES ${names.length} declared; story directions without a place: ${noPlace}`);
}
console.log(`VCHECK ${fails ? "FAILED" : "OK"} checked=${checked} failures=${fails}`);
process.exit(fails ? 1 : 0);
