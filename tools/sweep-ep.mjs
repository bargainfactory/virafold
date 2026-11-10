// Generic per-episode consistency sweep: grok-4 vision over every beat still.
// Usage: node sweep-ep.mjs <clipId>
// Checks: (A) unstaged radiant/glowing humanoid (story beats whose direction
// does not stage the LORD), (B) non-trio person inside lamp-room frame beats,
// (C) humans in no-people beats, (D) photoreal/3D style break, (E) painted
// text/letters/speech bubbles, (F) same character duplicated in one frame,
// (G) unreadable staging — no clear single action, the Williams silhouette test.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
const ID = process.argv[2];
const APP = "/home/echoforge/app";
const DIR = path.join(APP, "data/renders/plan-" + ID);
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "plan.json"), "utf8"));
const db = new DatabaseSync(path.join(APP, "data/echoforge.db"), { readOnly: true });
const secret = fs.readFileSync(path.join(APP, ".env"), "utf8").match(/SESSION_SECRET=(.+)/)[1].trim();
const kk = crypto.createHash("sha256").update(secret + ":integrations:v1").digest();
const row = db.prepare("SELECT config FROM integrations WHERE name=?").get("llm");
const [ivb, tagb, datab] = row.config.replace(/^enc1:/, "").split(":");
const dc = crypto.createDecipheriv("aes-256-gcm", kk, Buffer.from(ivb, "base64"));
dc.setAuthTag(Buffer.from(tagb, "base64"));
const KEY = JSON.parse(Buffer.concat([dc.update(Buffer.from(datab, "base64")), dc.final()]).toString()).xaiApiKey;

const beats = plan.beats.map((b) => {
  const t = b.prompt || "";
  const frame = /the storytelling frame between story scenes/i.test(t);
  const m = t.match(/Shot direction[^:]*:([\s\S]*?)\.\s*The shot:/i);
  const dir = m ? m[1].toLowerCase() : "";
  const lordStaged = /(^|[^a-z])the lord([^a-z]|$)/.test(dir);
  const noPeople = /no people anywhere|do NOT add any person/i.test(t);
  return { i: b.i, file: b.file, frame, lordStaged, noPeople };
}).filter((b) => b.file && /\.png$/.test(b.file));

const qaDir = path.join(DIR, "sweep2");
fs.mkdirSync(qaDir, { recursive: true });
const flagged = [];
async function batch(items) {
  const content = [];
  const sent = [];
  for (const b of items) {
    const out = path.join(qaDir, `s${b.i}.jpg`);
    const r = spawnSync("ffmpeg", ["-y","-v","error","-i",path.join(DIR,b.file),"-vf","scale=512:-2","-frames:v","1","-q:v","6",out]);
    if (r.status !== 0) continue;
    content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(out).toString("base64")}` } });
    sent.push(b);
  }
  if (!sent.length) return;
  const ids = sent.map((b) => b.i);
  const noRad = sent.filter((b) => !b.frame && !b.lordStaged).map((b) => b.i);
  const frames = sent.filter((b) => b.frame).map((b) => b.i);
  const nop = sent.filter((b) => b.noPeople).map((b) => b.i);
  content.push({ type: "text", text:
    `These are frames ${ids.join(", ")} (in order) from a hand-painted 2D storybook children\x27s cartoon. FAIL a frame only for a clear violation: ` +
    (noRad.length ? `(A) frames ${noRad.join(", ")}: any glowing, radiant or translucent humanoid figure of light (angel-like luminous being) — light bursts, suns, lamps and skies are fine; ` : "") +
    (frames.length ? `(B) frames ${frames.join(", ")} are the cozy lamp-room storytelling frame holding ONLY an elderly storyteller woman, one or two young children, and possibly a small lamb — FAIL if any OTHER person (king, visitor, adult man, crowd) is inside the room; ` : "") +
    (nop.length ? `(C) frames ${nop.join(", ")} must contain NO person or human-like figure at all; ` : "") +
    `(D) photorealistic or 3D-render look instead of painted 2D cartoon; ` +
    `(E) visible text, letters, captions, speech bubbles or watermarks painted into the image; ` +
    `(F) the same character appearing twice in one frame; ` +
    `(G) unreadable staging — FAIL only when you genuinely cannot tell what the single main action of the frame is (subject lost in clutter, two competing focal actions, or the key pose would be illegible as a silhouette); a calm establishing scene with no action PASSES. ` +
    `Minor imperfections PASS. Return STRICT JSON: {"results":[{"index":<n>,"verdict":"pass"|"fail","reason":"<check letter and what you saw>"}]}` });
  try {
    const resp = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "grok-4", messages: [{ role: "user", content }], response_format: { type: "json_object" }, max_tokens: 800 }),
      signal: AbortSignal.timeout(150000),
    });
    if (!resp.ok) { console.log("batch", ids[0], "HTTP", resp.status); return; }
    const j = await resp.json();
    const parsed = JSON.parse(j.choices?.[0]?.message?.content ?? "{}");
    for (const r of parsed.results ?? []) {
      if (r.verdict === "fail" && ids.includes(r.index)) { flagged.push(r); console.log("FAIL", r.index, String(r.reason).slice(0,120)); }
    }
  } catch (e) { console.log("batch", ids[0], "ERR", String(e).slice(0,80)); }
}
for (let at = 0; at < beats.length; at += 6) await batch(beats.slice(at, at + 6));
console.log(`SWEEP ${ID} DONE — ${flagged.length} flagged of ${beats.length} beats`);
