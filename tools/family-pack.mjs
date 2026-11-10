// Family Pack: the companion layer for one mastered episode —
//   • 3 coloring pages (hero beats → clean line-art via the edits API)
//   • a printable family guide (memory verse, quiz, Bible passage,
//     discussion questions) as a single self-contained HTML page
// Runs ON THE SERVER:  node /home/echoforge/family-pack.mjs <clipId>
// Output: data/renders/familypack/<clipId>/{coloring-1..3.png, guide.html}
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const ID = process.argv[2];
if (!ID) { console.error("usage: node family-pack.mjs <clipId>"); process.exit(1); }
const APP = "/home/echoforge/app";
const DIR = path.join(APP, "data/renders/plan-" + ID);
const OUT = path.join(APP, "data/renders/familypack", ID);
const FRAMES = path.join(APP, "data/renders/frames");
fs.mkdirSync(OUT, { recursive: true });

const db = new DatabaseSync(path.join(APP, "data/echoforge.db"), { readOnly: true });
const secret = fs.readFileSync(path.join(APP, ".env"), "utf8").match(/SESSION_SECRET=(.+)/)[1].trim();
const kk = crypto.createHash("sha256").update(secret + ":integrations:v1").digest();
const cfg = db.prepare("SELECT config FROM integrations WHERE name=?").get("llm");
const [ivb, tagb, datab] = cfg.config.replace(/^enc1:/, "").split(":");
const dc = crypto.createDecipheriv("aes-256-gcm", kk, Buffer.from(ivb, "base64"));
dc.setAuthTag(Buffer.from(tagb, "base64"));
const KEY = JSON.parse(Buffer.concat([dc.update(Buffer.from(datab, "base64")), dc.final()]).toString()).xaiApiKey;
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

const clip = db.prepare("SELECT title, script FROM clips WHERE id=?").get(ID);
if (!clip) { console.error("no clip", ID); process.exit(1); }
const title = String(clip.title);
const script = String(clip.script ?? "");
const code = (title.match(/S\d+E\d+/i)?.[0] ?? "").toUpperCase();
const epName = title.includes(": ") ? title.slice(title.lastIndexOf(": ") + 2) : title;

// --- Parse the companion content straight out of the episode script -------
const lines = script.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
const spoken = (l) => l.replace(/^[^:]+:/, "").replace(/\[\[[^\]]*\]\]/g, "").replace(/\[[^\]]*\]/g, "").trim();
// Memory verse: the NAOMI line right after "Lamp down low".
let verse = "", verseRef = "";
const lampIdx = lines.findIndex((l) => /lamp down low/i.test(l));
if (lampIdx >= 0 && lines[lampIdx + 1]) {
  const v = spoken(lines[lampIdx + 1]);
  const m = v.match(/^(.*?[.!])\s*([A-Z][A-Za-z ]+, chapter [^.]+\.?)$/);
  verse = m ? m[1].trim() : v;
  verseRef = m ? m[2].replace(/\.$/, "") : "";
}
// Quiz: NAOMI questions between "Quiz time" and "Lamp down low", with answers.
const quiz = [];
const qStart = lines.findIndex((l) => /quiz time/i.test(l));
if (qStart >= 0) {
  for (let i = qStart; i < (lampIdx < 0 ? lines.length : lampIdx); i++) {
    const t = spoken(lines[i]);
    const q = t.match(/(?:^|[.!] )([^.!?]*\?)/);
    if (lines[i].startsWith("NAOMI") && q) {
      const a = lines[i + 1] ? spoken(lines[i + 1]) : "";
      quiz.push({ q: q[1].trim(), a });
    }
  }
}
// Bible passage from the send-off line.
const sendoff = lines.map(spoken).find((t) => /read tonight.s story/i.test(t)) ?? "";
const passage = (sendoff.match(/for yourselves:\s*([^.]+)\./i)?.[1] ?? "").trim();

// --- Discussion questions: one grok call, grounded in the script ----------
async function discussionQuestions() {
  try {
    const r = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST", headers: H,
      body: JSON.stringify({
        model: "grok-4",
        messages: [{ role: "user", content:
          `Here is a children's Bible episode script titled "${epName}".\n\n${script.slice(0, 6000)}\n\n` +
          `Write exactly 3 short, warm discussion questions a parent can ask a 4-8 year old after watching, each tied to this episode's story and lesson. Return STRICT JSON: {"questions":["...","...","..."]}` }],
        response_format: { type: "json_object" }, max_tokens: 300,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const j = await r.json();
    return JSON.parse(j.choices?.[0]?.message?.content ?? "{}").questions ?? [];
  } catch { return []; }
}

// --- Coloring pages: hero beats → line art via the edits API --------------
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "plan.json"), "utf8"));
const stills = plan.beats.filter((b) => b.file && /\.png$/.test(b.file));
const pick = (f) => stills[Math.max(0, Math.min(stills.length - 1, Math.round(f * (stills.length - 1))))];
const chosen = [...new Set([pick(0.3), pick(0.55), pick(0.72)])];
const PROMPT = "Convert this picture into a children's COLORING BOOK page: clean bold BLACK outlines on a pure WHITE background — no shading, no gray tones, no color anywhere, simplified shapes and details so a young child can color inside the lines. Keep the characters and composition recognizable. No text or letters anywhere.";
async function colorize(beat, n) {
  const src = path.join(DIR, beat.file);
  for (let a = 1; a <= 5; a++) {
    const t = crypto.randomBytes(16).toString("hex");
    const tf = path.join(FRAMES, t + ".png");
    fs.mkdirSync(FRAMES, { recursive: true });
    fs.copyFileSync(src, tf);
    try {
      const r = await fetch("https://api.x.ai/v1/images/edits", {
        method: "POST", headers: H,
        body: JSON.stringify({ prompt: PROMPT, image: { url: `https://virafold.ai/api/frames/${t}` } }),
        signal: AbortSignal.timeout(150_000),
      });
      if (!r.ok) { await new Promise((x) => setTimeout(x, 5000 * a)); continue; }
      const url = (await r.json())?.data?.[0]?.url;
      if (!url) continue;
      const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length > 60_000) { fs.writeFileSync(path.join(OUT, `coloring-${n}.png`), buf); return true; }
    } catch { /* retry */ }
    finally { fs.rmSync(tf, { force: true }); }
  }
  return false;
}

const qs = await discussionQuestions();
let pages = 0;
for (let i = 0; i < chosen.length; i++) {
  if (await colorize(chosen[i], i + 1)) { pages++; console.log(`coloring-${i + 1} OK (beat ${chosen[i].i})`); }
  else console.log(`coloring-${i + 1} FAILED`);
}

// --- The printable guide ---------------------------------------------------
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(epName)} — Family Pack</title>
<style>
  :root { color-scheme: light; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #2a2118; background: #fffdf7; margin: 0; }
  .page { max-width: 720px; margin: 0 auto; padding: 48px 32px; }
  .brand { color: #b8860b; font-size: 14px; letter-spacing: 2px; text-transform: uppercase; text-align:center; }
  h1 { text-align: center; font-size: 30px; margin: 6px 0 2px; }
  .code { text-align: center; color: #8a7a5c; margin-bottom: 28px; }
  h2 { font-size: 19px; border-bottom: 2px solid #e7d9b8; padding-bottom: 6px; margin-top: 34px; }
  .verse { background: #fdf6e3; border: 1px solid #e7d9b8; border-radius: 10px; padding: 18px 22px; font-size: 19px; font-style: italic; text-align: center; }
  .ref { display:block; margin-top: 8px; font-style: normal; font-size: 14px; color: #8a7a5c; }
  ol li { margin: 10px 0; }
  .ans { color: #8a7a5c; font-size: 14px; }
  .coloring { page-break-before: always; text-align: center; padding-top: 24px; }
  .coloring img { width: 100%; border: 1px solid #ddd; border-radius: 6px; }
  .foot { text-align:center; color:#8a7a5c; font-size: 12px; margin-top: 36px; }
  @media print { .page { padding: 24px; } }
</style></head><body><div class="page">
  <div class="brand">Lamplight Bible Stories</div>
  <h1>${esc(epName)}</h1>
  <div class="code">${esc(code)} · Family Pack</div>
  ${verse ? `<h2>Memory verse</h2><div class="verse">“${esc(verse)}”${verseRef ? `<span class="ref">${esc(verseRef)}</span>` : ""}</div>` : ""}
  ${passage ? `<h2>Read it together</h2><p>Open the real Bible with your child and read tonight's story for yourselves: <b>${esc(passage)}</b>.</p>` : ""}
  ${quiz.length ? `<h2>Quiz time</h2><ol>${quiz.map((x) => `<li>${esc(x.q)}${x.a ? `<div class="ans">Answer: ${esc(x.a)}</div>` : ""}</li>`).join("")}</ol>` : ""}
  ${qs.length ? `<h2>Talk about it</h2><ol>${qs.map((q) => `<li>${esc(q)}</li>`).join("")}</ol>` : ""}
  ${Array.from({ length: pages }, (_, i) => `<div class="coloring"><h2>Coloring page ${i + 1}</h2><img src="coloring-${i + 1}.png"></div>`).join("")}
  <div class="foot">Printed with love · Lamplight Bible Stories</div>
</div></body></html>`;
fs.writeFileSync(path.join(OUT, "guide.html"), html);
console.log(`FAMILY PACK DONE ${ID} — ${pages} coloring pages, guide.html (${quiz.length} quiz, ${qs.length} discussion)`);
