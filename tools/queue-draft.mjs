// Queue a DRAFT CUT of a script film, or a full render promoted from one
// (docs/draft-cut.md). Mirrors insertScriptVideo in src/lib/server/db.ts: one
// row in `clips`, status 'queued'; the render worker picks it up on its own.
//
//   node tools/queue-draft.mjs --script <file.txt> --title "<title>" --email <account>
//        [--db data/echoforge.db] [--style bold] [--position bottom] [--animate 3]
//        [--vstyle cartoon] [--orient landscape] [--lang en] [--props id1,id2]
//        [--promote <draft clip id>] [--apply]
//
// Without --apply nothing is written: the row is printed and the tool exits.
// --animate is the level the FULL film will use (it shapes the beats: at 3 a
// spoken line gets its own beat for lip-sync); a draft never animates.
// --promote <id> queues the FULL render instead, reusing that draft's voices;
// title, script and settings then default to the draft's own.
//
// Run it where the database is (on the server, from the app folder). It
// refuses a database without the `draft` column: on a build older than the
// draft cut the worker would make the full, expensive film from this row.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const argv = process.argv.slice(2);
const arg = (k, d = null) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const has = (k) => argv.includes(k);
const die = (msg) => {
  console.error(`queue-draft: ${msg}`);
  process.exit(1);
};

if (has("--help") || argv.length === 0) {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
  process.exit(0);
}

const dbPath = path.resolve(arg("--db", path.join("data", "echoforge.db")));
if (!fs.existsSync(dbPath)) die(`no database at ${dbPath} (use --db)`);
const apply = has("--apply");
const db = new DatabaseSync(dbPath, { readOnly: !apply });

const cols = new Set(db.prepare("PRAGMA table_info(clips)").all().map((c) => c.name));
if (!cols.has("draft") || !cols.has("promote_from")) {
  die("this database has no clips.draft / clips.promote_from column — the draft-cut build is not deployed here. Nothing queued.");
}

const promote = arg("--promote");
let src = null;
if (promote) {
  src = db.prepare("SELECT * FROM clips WHERE id = ?").get(promote);
  if (!src) die(`no clip ${promote}`);
  if (src.draft !== 1) die(`${promote} is not a draft cut`);
  if (src.status !== "ready") die(`${promote} is ${src.status}, not ready — promote a finished draft`);
  const bank = path.join(path.dirname(dbPath), "renders", `plan-${promote}`, "voices");
  if (!fs.existsSync(bank)) die(`the draft's voice bank is missing (${bank}) — a promoted render would pay for every voice again`);
}

const scriptFile = arg("--script");
const script = scriptFile ? fs.readFileSync(path.resolve(scriptFile), "utf8").replace(/^﻿/, "").trim() : (src?.script ?? "");
if (script.length < 40) die("a script of at least 40 characters is required (--script <file>)");
if (src && scriptFile && script !== String(src.script ?? "").trim()) {
  console.warn("queue-draft: the script differs from the draft's — changed lines are voiced (and paid for) again, and the timing will differ from the draft.");
}

const email = String(arg("--email", src?.user_email ?? "")).toLowerCase();
if (!email) die("--email <account> is required");
if (!db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) die(`no account ${email}`);
if (src && src.user_email !== email) die("a draft can only be promoted on its own account");

// The title is used as given: it is drawn on the title card, as in the full film.
const title = String(arg("--title", src?.title ?? "")).trim().slice(0, 120);
if (!title) die("--title is required");

const pick = (flag, fromSrc, dflt) => arg(flag, src ? fromSrc : dflt);
const style = pick("--style", src?.style, "bold");
const position = pick("--position", src?.position, "bottom");
const animate = Number(pick("--animate", src?.animate, 0));
if (![0, 1, 2, 3].includes(animate)) die("--animate must be 0, 1, 2 or 3");
const vstyle = pick("--vstyle", src?.vstyle, null);
const orientRaw = pick("--orient", src?.orient, null);
const orient = orientRaw === "landscape" ? "landscape" : null;
const lang = pick("--lang", src?.lang, "en");
const propsArg = arg("--props");
const props = propsArg ? JSON.stringify(propsArg.split(",").map((s) => s.trim()).filter(Boolean)) : (src?.props ?? null);

const row = {
  id: `sv-${crypto.randomUUID()}`,
  user_email: email,
  title,
  style,
  position,
  created_at: new Date().toISOString(),
  script,
  animate,
  vstyle,
  props,
  lang,
  orient,
  draft: promote ? 0 : 1,
  promote_from: promote ?? null,
};

console.log(JSON.stringify({ ...row, script: `${script.length} characters, ${script.split("\n").length} lines` }, null, 1));
if (!apply) {
  console.log("\nDry run — nothing written. Add --apply to queue it.");
  process.exit(0);
}

db.prepare(
  `INSERT INTO clips (id, user_email, project_id, title, start_sec, end_sec, score, reason, matched, status, style, position, created_at, kind, script, animate, vstyle, persona_id, props, lang, orient, clip_gate, upscale, draft, promote_from)
   VALUES (?, ?, '', ?, 0, 0, 0, '', NULL, 'queued', ?, ?, ?, 'script', ?, ?, ?, NULL, ?, ?, ?, 1, NULL, ?, ?)`
).run(row.id, row.user_email, row.title, row.style, row.position, row.created_at, row.script, row.animate, row.vstyle, row.props, row.lang, row.orient, row.draft, row.promote_from);
console.log(`\nQueued ${row.id} as ${promote ? `a full render promoted from ${promote}` : "a draft cut"}. The worker starts it when the queue reaches it (a running server picks it up at its next queue check).`);
