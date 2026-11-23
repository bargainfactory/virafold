// SERVER tool (copy to /root): the picture gallery behind the RECALL / AHEAD / KEEP picture cues.
// The renderer keeps pictures by itself; this tool is for what it cannot know:
//   node gallery.mjs list  <clipId>                      every kept picture of that clip's owner
//   node gallery.mjs add   <clipId> <beat> <key> [--ahead] [--apply]
//        keep one frame of a FINISHED film (how Season 1 gets into the gallery without a re-render)
//   node gallery.mjs sync  <clipId> [--apply]
//        after repaints: copy the film's current frames over the pictures it keeps (run after every audit)
//   node gallery.mjs rm    <clipId> <key> [--apply]
// Without --apply nothing is written. Keys are <episode>/<slug>, e.g. s1e03/the-promise.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const APP = process.env.APP_DIR || "/home/echoforge/app";
const RENDERS = path.join(APP, "data", "renders");
const [cmd, clipId, ...rest] = process.argv.slice(2);
const APPLY = process.argv.includes("--apply");
const args = rest.filter((a) => !a.startsWith("--"));

const die = (m) => { console.error(m); process.exit(1); };
if (!cmd || !clipId) die("usage: gallery.mjs list|add|sync|rm <clipId> … (see the head of this file)");

const normalizeKey = (k) =>
  k.toLowerCase().replace(/_/g, "-").replace(/[^a-z0-9/-]+/g, "-").replace(/-{2,}/g, "-").replace(/\/{2,}/g, "/").replace(/^[-/]+|[-/]+$/g, "");

const db = new DatabaseSync(path.join(APP, "data", "echoforge.db"), { readOnly: true });
const row = db.prepare("SELECT user_email AS email, title FROM clips WHERE id = ?").get(clipId);
if (!row) die(`no clip ${clipId}`);
const owner = crypto.createHash("sha1").update(String(row.email).trim().toLowerCase()).digest("hex").slice(0, 16);
const DIR = path.join(RENDERS, "gallery", owner);
const stem = (key) => path.join(DIR, normalizeKey(key).replace(/\//g, "__"));
const readEntry = (key) => { try { return JSON.parse(fs.readFileSync(`${stem(key)}.json`, "utf8")); } catch { return null; } };
const planDir = path.join(RENDERS, `plan-${clipId}`);

// files the app (which does not run as root) must be able to read and replace
const own = (p) => { try { const st = fs.statSync(RENDERS); fs.chownSync(p, st.uid, st.gid); } catch { /* not root: nothing to fix */ } };

function put(key, kind, beat, direction) {
  const k = normalizeKey(key);
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(k)) die(`bad key "${key}" — use <episode>/<slug>, e.g. s1e03/the-promise`);
  const src = path.join(planDir, `beat${beat}.png`);
  if (!fs.existsSync(src)) die(`${src} does not exist (a close-up or stock beat has no still)`);
  const was = readEntry(k);
  if (was?.kind === "keep" && kind === "ahead") { console.log(`SKIP ${k}: the episode's own frame is already kept (beat ${was.beat} of ${was.clipId})`); return; }
  console.log(`${APPLY ? "KEPT" : "would keep"} ${k} <- ${clipId} beat ${beat} (${kind})${was ? ` replacing ${was.clipId} beat ${was.beat}` : ""}`);
  if (!APPLY) return;
  fs.mkdirSync(DIR, { recursive: true });
  own(path.join(RENDERS, "gallery")); own(DIR);
  fs.copyFileSync(src, `${stem(k)}.png`);
  fs.writeFileSync(`${stem(k)}.json`, JSON.stringify({ key: k, kind, direction: direction ?? was?.direction ?? "", clipId, beat, savedAt: new Date().toISOString() }, null, 1));
  own(`${stem(k)}.png`); own(`${stem(k)}.json`);
}

if (cmd === "list") {
  const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).sort() : [];
  for (const f of files) {
    const e = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
    console.log(`${e.key.padEnd(40)} ${e.kind.padEnd(5)} ${e.clipId} beat ${e.beat}  ${e.savedAt.slice(0, 10)}  ${String(e.direction).slice(0, 60)}`);
  }
  console.log(`${files.length} picture(s) in ${DIR}`);
} else if (cmd === "add") {
  const [beat, key] = args;
  if (beat === undefined || !key) die("usage: gallery.mjs add <clipId> <beat> <key> [--ahead] [--apply]");
  const plan = JSON.parse(fs.readFileSync(path.join(planDir, "plan.json"), "utf8"));
  const b = plan.beats.find((x) => x.i === +beat);
  if (!b) die(`no beat ${beat} in ${clipId}`);
  const dir = (String(b.text).match(/\[\[([^\]]*)\]\]/) ?? ["", ""])[1].trim();
  put(key, process.argv.includes("--ahead") ? "ahead" : "keep", +beat, dir || String(b.text).slice(0, 160));
} else if (cmd === "sync") {
  const plan = JSON.parse(fs.readFileSync(path.join(planDir, "plan.json"), "utf8"));
  const mine = plan.beats.filter((b) => b.cue?.key && (b.cue.kind === "keep" || b.cue.kind === "ahead"));
  // frames added by hand (`add`) from this film are refreshed too
  const byHand = fs.existsSync(DIR)
    ? fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))).filter((e) => e.clipId === clipId && !mine.some((b) => normalizeKey(b.cue.key) === e.key))
    : [];
  for (const b of mine) put(b.cue.key, b.cue.kind, b.i);
  for (const e of byHand) put(e.key, e.kind, e.beat, e.direction);
  console.log(`${mine.length + byHand.length} picture(s) ${APPLY ? "synced" : "to sync (add --apply)"}`);
} else if (cmd === "rm") {
  const [key] = args;
  if (!key) die("usage: gallery.mjs rm <clipId> <key> [--apply]");
  const s = stem(key);
  if (!fs.existsSync(`${s}.png`)) die(`${normalizeKey(key)} is not in the gallery`);
  console.log(`${APPLY ? "REMOVED" : "would remove"} ${normalizeKey(key)}`);
  if (APPLY) { fs.rmSync(`${s}.png`, { force: true }); fs.rmSync(`${s}.json`, { force: true }); }
} else die(`unknown command ${cmd}`);
