/**
 * The identity bake-off: proves (or disproves) that the restoration pipeline
 * preserves likeness BEFORE the guarantee is marketed on it.
 *
 * For N rounds: generate a vintage-style portrait → damage it with ffmpeg
 * (fade, noise, scratches, torn corner) → run the EXACT production restore
 * prompt → run the EXACT production fidelity judge → tabulate.
 *
 * Run on the server (key decrypted from the integrations table, same pattern
 * as the app) or anywhere with XAI_API_KEY set:
 *   node tools/restore-bakeoff.mjs [N] [--dir existing-photos-dir]
 *
 * Prompts here MUST stay in sync with src/lib/server/restore.ts.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const N = Number(process.argv[2]) || 5;
const dirArg = process.argv.indexOf("--dir");
const EXISTING = dirArg > -1 ? process.argv[dirArg + 1] : null;
const OUT = path.resolve("bakeoff-" + new Date().toISOString().slice(0, 10));
fs.mkdirSync(OUT, { recursive: true });

function apiKey() {
  if (process.env.XAI_API_KEY) return process.env.XAI_API_KEY;
  // Server path: decrypt from the integrations table like the app does.
  const envFile = "/home/echoforge/app/.env";
  const dbFile = "/home/echoforge/app/data/echoforge.db";
  if (!fs.existsSync(envFile)) throw new Error("set XAI_API_KEY");
  const secret = fs.readFileSync(envFile, "utf8").match(/^SESSION_SECRET=(.+)$/m)[1].trim();
  return import("node:sqlite").then(({ DatabaseSync }) => {
    const db = new DatabaseSync(dbFile);
    const blob = db.prepare("SELECT config FROM integrations WHERE name='llm'").get().config;
    const [ivB, tagB, ctB] = blob.slice("enc1:".length).split(":");
    const key = crypto.createHash("sha256").update(secret + ":integrations:v1").digest();
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB, "base64"));
    d.setAuthTag(Buffer.from(tagB, "base64"));
    const json = Buffer.concat([d.update(Buffer.from(ctB, "base64")), d.final()]).toString("utf8");
    return JSON.parse(json).xaiApiKey;
  });
}
const KEY = await apiKey();
const scrub = (s) => String(s).split(KEY).join("[KEY]");

const SUBJECTS = [
  "an elderly woman with deep laugh lines and wire glasses, 1948 studio portrait",
  "a young soldier in uniform, 1943, serious expression, studio lighting",
  "a family of four on a porch, 1950s, parents and two children",
  "a bride and groom, 1962 wedding portrait, formal pose",
  "a middle-aged man with a mustache in a suit, 1930s, seated",
  "two sisters in Sunday dresses, 1955, standing in a garden",
  "a grandmother holding an infant, 1958, window light",
  "a teenage boy with a bicycle, 1949, street scene",
];

async function gen(prompt, file) {
  const r = await fetch("https://api.x.ai/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "grok-imagine-image-2.0",
      prompt: `Authentic vintage black-and-white photograph: ${prompt}. Realistic period photography, natural grain, plain background. Pristine undamaged print.`,
      response_format: "b64_json",
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`gen ${r.status}`);
  const b64 = (await r.json())?.data?.[0]?.b64_json;
  fs.writeFileSync(file, Buffer.from(b64, "base64"));
}

/** Period damage: fade + grain + scratches + stains + a torn corner. */
function damage(src, dst) {
  const scratches = Array.from({ length: 6 }, () => {
    const x = Math.floor(Math.random() * 900);
    const w = 2 + Math.floor(Math.random() * 3);
    return `drawbox=x=${x}:y=0:w=${w}:h=ih:color=white@0.8:t=fill`;
  }).join(",");
  const vf =
    `curves=all='0/0.15 0.5/0.55 1/0.85',` + // fade: lifted blacks, dulled whites
    `noise=alls=18:allf=t,` +
    `${scratches},` +
    `drawbox=x=0:y=0:w=220:h=180:color=0xEFE8D8@1:t=fill,` + // "torn" corner
    `drawbox=x=iw-160:y=ih-140:w=160:h=140:color=0x7A6A50@0.55:t=fill,` + // stain
    `vignette=PI/4`;
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", src, "-vf", vf, dst], { timeout: 60_000 });
  if (r.status !== 0) throw new Error("damage ffmpeg failed");
}

// ---- EXACT production prompt + judge (keep in sync with restore.ts) ----
function restorePrompt(colorize, note, correction) {
  return (
    `Restore this damaged old photograph. Repair ONLY the damage: mend tears, creases, scratches, stains, spots, mold marks, missing corners and fading; reduce noise and restore natural contrast and tonal range.` +
    (colorize
      ? ` Then colorize it with realistic, period-appropriate, softly muted colors.`
      : ` Keep it in its original black-and-white / sepia tones — do NOT colorize.`) +
    ` ABSOLUTE RULES: every person must remain EXACTLY the same person — identical face geometry, eyes, nose, mouth, jawline, hairline, expression, age and build; never beautify, never rejuvenate, never sharpen a face into a different face. Never add any person, object, background element, pattern or text that is not in the original. Never remove anyone. Keep the pose, framing, composition and clothing exactly as they are.` +
    (note ? ` Owner's note about this photo: ${note}.` : "") +
    (correction ? ` A previous attempt failed review for this reason — avoid it this time: ${correction}.` : "") +
    ` The result must look like the SAME photograph, cleaned and repaired — not a reinterpretation.`
  );
}

async function edit(prompt, file) {
  const dataUrl = `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
  for (let a = 1; a <= 3; a++) {
    try {
      const r = await fetch("https://api.x.ai/v1/images/edits", {
        method: "POST",
        headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, image: { url: dataUrl } }),
        signal: AbortSignal.timeout(150_000),
      });
      if (!r.ok) { await new Promise((s) => setTimeout(s, 4000 * a)); continue; }
      const url = (await r.json())?.data?.[0]?.url;
      if (!url) continue;
      const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length > 30_000) return buf;
    } catch (e) { console.log("  edit retry:", scrub(e.message ?? e)); }
  }
  return null;
}

function thumb(src, out) {
  spawnSync("ffmpeg", ["-y", "-v", "error", "-i", src, "-vf", "scale=768:-2", "-q:v", "4", out], { timeout: 60_000 });
}

async function judge(origFile, candFile) {
  const ot = origFile + ".j.jpg"; const ct = candFile + ".j.jpg";
  thumb(origFile, ot); thumb(candFile, ct);
  const content = [
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(ot).toString("base64")}` } },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(ct).toString("base64")}` } },
    {
      type: "text",
      text:
        `The FIRST image is a damaged original photograph. The SECOND is an AI restoration of it. ` +
        `You are the fidelity inspector: the restoration is acceptable ONLY if it is the same photograph repaired, never reinterpreted. Judge strictly:\n` +
        `1. likeness (0-100): are the people in the restoration EXACTLY the same people — face geometry, features, age, expression? 100 = indistinguishable identity; below 90 = a family member would notice something off; below 70 = looks like a different person. Score the WORST person in the frame. If there are no people, score faithfulness of the subject instead.\n` +
        `2. nothingAdded: true only if NO person, object, background element, pattern or text was invented.\n` +
        `3. nothingRemoved: true only if no person or significant object was removed (damage, scratches and stains do not count).\n` +
        `4. damageRemoved: true if the visible damage (tears, scratches, stains, fading) is substantially repaired.\n` +
        `5. colorizedFaithfully: set null (colorization was not requested); also treat ADDED color as a failure of nothingAdded.\n` +
        `Return STRICT JSON: {"likeness":<0-100>,"identityPreserved":<bool>,"nothingAdded":<bool>,"nothingRemoved":<bool>,"damageRemoved":<bool>,"colorizedFaithfully":<bool|null>,"notes":"<one short sentence naming the single worst issue, empty if none>"}`,
    },
  ];
  const resp = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "grok-4", messages: [{ role: "user", content }], response_format: { type: "json_object" }, max_tokens: 300 }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!resp.ok) return null;
  const j = await resp.json();
  try { return JSON.parse(j.choices?.[0]?.message?.content ?? ""); } catch { return null; }
}

// ---- Run ----
const results = [];
const sources = EXISTING
  ? fs.readdirSync(EXISTING).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).slice(0, N).map((f) => path.join(EXISTING, f))
  : null;

for (let i = 0; i < (sources ? sources.length : N); i++) {
  const tag = `case${i + 1}`;
  const pristine = path.join(OUT, `${tag}_pristine.png`);
  const damaged = path.join(OUT, `${tag}_damaged.png`);
  console.log(`\n=== ${tag} ===`);
  try {
    if (sources) {
      fs.copyFileSync(sources[i], damaged); // real damaged photos: no pristine reference
    } else {
      await gen(SUBJECTS[i % SUBJECTS.length], pristine);
      damage(pristine, damaged);
      console.log("  generated + damaged");
    }
    let verdict = null, attempts = 0, buf = null;
    for (let round = 1; round <= 2; round++) {
      attempts = round;
      const correction = round > 1 && verdict ? `${verdict.notes || "identity drifted"} (likeness scored ${verdict.likeness}/100)` : undefined;
      buf = await edit(restorePrompt(false, null, correction), damaged);
      if (!buf) continue;
      fs.writeFileSync(path.join(OUT, `${tag}_restored_a${round}.png`), buf);
      verdict = await judge(damaged, path.join(OUT, `${tag}_restored_a${round}.png`));
      console.log(`  attempt ${round}:`, verdict ? `likeness ${verdict.likeness} added:${!verdict.nothingAdded} removed:${!verdict.nothingRemoved} damageFixed:${verdict.damageRemoved} — ${verdict.notes}` : "judge unavailable");
      if (verdict && verdict.likeness >= 90 && verdict.nothingAdded && verdict.nothingRemoved && verdict.identityPreserved) break;
    }
    results.push({ tag, attempts, verdict });
  } catch (e) {
    console.log("  ERROR:", scrub(e.message ?? e));
    results.push({ tag, attempts: 0, verdict: null });
  }
}

console.log("\n==================== BAKE-OFF SUMMARY ====================");
let pass = 0;
for (const r of results) {
  const v = r.verdict;
  const ok = v && v.likeness >= 90 && v.nothingAdded && v.nothingRemoved && v.identityPreserved;
  if (ok) pass++;
  console.log(
    `${r.tag}: ${ok ? "PASS" : "FAIL"} likeness=${v?.likeness ?? "-"} attempts=${r.attempts}${v?.notes ? ` — ${v.notes}` : ""}`
  );
}
console.log(`\nGate pass rate: ${pass}/${results.length}. Outputs in ${OUT}`);
console.log("A FAIL here is the GATE working (it would refund) — the number to watch is how often likeness >= 90 is achievable at all.");
