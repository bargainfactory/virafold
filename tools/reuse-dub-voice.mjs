// Server half of tools/reuse-dub.mjs — runs ON THE RENDER BOX as root, because the
// ElevenLabs key never leaves it. Network only (no ffmpeg, no CPU work), so it is
// safe while a render is in flight.
//
//   node reuse-dub-voice.mjs <jobs.json> <outDir>
//
// jobs.json: { lang, jobs: [{ id, voice, text, settings? }] }
//   voice    = an engine name from the voiceover integration's elevenVoiceMap
//              ("eve", "luna", "helix", "atlas") or a raw ElevenLabs voice id
//   text     = the line's spoken text, cues already normalised by the local side
//   settings = optional voice_settings override (else the integration's per-voice settings)
// Writes <outDir>/<id>.mp3 + <id>.json (alignment, model, voice, hash). A job whose
// hash (text + voice + model + settings) matches the existing .json is skipped, so
// re-running after changing ONE speaker's voice re-voices only that speaker's lines.
// Prints the characters sent and the account's character counter before/after.
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [jobsPath, outDir] = process.argv.slice(2);
if (!jobsPath || !outDir) { console.error("usage: node reuse-dub-voice.mjs <jobs.json> <outDir>"); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });

const env = fs.readFileSync("/home/echoforge/app/.env", "utf8");
const SS = env.match(/^SESSION_SECRET=(.*)$/m)[1].trim().replace(/^["']|["']$/g, "");
const KEY = crypto.createHash("sha256").update(SS + ":integrations:v1").digest();
const dec = (s) => {
  if (!s.startsWith("enc1:")) return s;
  const [iv, tag, ct] = s.slice(5).split(":").map((x) => Buffer.from(x, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString();
};
const db = new DatabaseSync("/home/echoforge/app/data/echoforge.db", { readOnly: true });
const vo = JSON.parse(dec(db.prepare("select config from integrations where name='voiceover'").get().config));
const EK = vo.elevenlabsApiKey;
const MAP = JSON.parse(vo.elevenVoiceMap || "{}");
const VS = JSON.parse(vo.elevenVoiceSettings || "{}");
// Guest speakers the source film voiced on xAI stock voices ("xai:orion") stay on that same voice.
let XK = "";
try { XK = JSON.parse(dec(db.prepare("select config from integrations where name='llm'").get().config)).xaiApiKey || ""; } catch { /* no xAI key */ }
const scrub = (s) => String(s).split(EK).join("***").split(XK || "\u0000").join("***");

// Same routing as tts.ts: a performable cue sends the line to the expressive model.
const EMOTION_TEST_RE =
  /\[(whisper(?:s|ing)?|softly|gentl[ey]|excited(?:ly)?|awe|amazed|laughs?|laughing|giggles?|sighs?|gasps?|exhales?|gulps?|sadly?|solemn(?:ly)?|serious(?:ly)?|urgent(?:ly)?|cheerful(?:ly)?|tender(?:ly)?|playful(?:ly)?|curious(?:ly)?|warm(?:ly)?|slowly|brightly)\]/i;
const TAGS_MODEL = vo.elevenTagsModel || "eleven_v3";
const PLAIN_MODEL = vo.elevenModel || "eleven_multilingual_v2";

const spec = JSON.parse(fs.readFileSync(jobsPath, "utf8"));
const lang = spec.lang || "fr";

async function counter() {
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": EK } });
    if (!r.ok) return null;
    const j = await r.json();
    return { used: j.character_count, limit: j.character_limit };
  } catch { return null; }
}

async function tts(voiceId, text, model, settings) {
  const withLang = model !== "eleven_multilingual_v2";
  for (let attempt = 0; attempt < 6; attempt++) {
    const body = { text, model_id: model, ...(settings ? { voice_settings: settings } : {}), ...(withLang ? { language_code: lang } : {}) };
    let r;
    try {
      r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps?output_format=mp3_44100_128`, {
        method: "POST", headers: { "xi-api-key": EK, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } catch (e) { await new Promise((z) => setTimeout(z, 2000 * (attempt + 1))); continue; }
    if (r.ok) return await r.json();
    const t = scrub(await r.text()).slice(0, 300);
    console.log(`  EL ${r.status} ${t}`);
    if (r.status === 401 && /quota/.test(t)) throw new Error("ElevenLabs quota exhausted — stopping (no fallback voices)");
    if (![429, 500, 502, 503, 504].includes(r.status)) return null;
    await new Promise((z) => setTimeout(z, 2500 * (attempt + 1)));
  }
  return null;
}

const before = await counter();
let sent = 0, made = 0, skipped = 0;
const queue = [...spec.jobs];
async function worker() {
  for (;;) {
    const job = queue.shift();
    if (!job) return;
    if (job.voice.startsWith("xai:")) {
      // xAI TTS: same stock voice as the source film; no timestamps (the local side times the words)
      const xv = job.voice.slice(4), text = job.text.replace(/\[[^\]]*\]\s*/g, "").trim();
      const hash = crypto.createHash("sha1").update(JSON.stringify([text, job.voice, lang])).digest("hex");
      const metaP = path.join(outDir, `${job.id}.json`);
      try { const old = JSON.parse(fs.readFileSync(metaP, "utf8")); if (old.hash === hash && fs.existsSync(path.join(outDir, `${job.id}.mp3`))) { skipped++; continue; } } catch { /* new */ }
      let ok = false;
      for (let a = 0; a < 4 && !ok; a++) {
        const r = await fetch("https://api.x.ai/v1/tts", { method: "POST", headers: { Authorization: `Bearer ${XK}`, "Content-Type": "application/json" }, body: JSON.stringify({ text, voice_id: xv, language: lang }) }).catch(() => null);
        if (r && r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 2000) { fs.writeFileSync(path.join(outDir, `${job.id}.mp3`), buf); ok = true; break; }
        } else if (r) console.log(`  xai ${r.status} ${scrub(await r.text()).slice(0, 200)}`);
        await new Promise((z) => setTimeout(z, 2500 * (a + 1)));
      }
      sent += text.length;
      if (!ok) { console.log(`  ${job.id}: FAILED (xai ${xv})`); continue; }
      fs.writeFileSync(metaP, JSON.stringify({ id: job.id, voice: job.voice, model: "xai-tts", hash, text, alignment: null }));
      made++;
      console.log(`  ${job.id} xai ${xv}`);
      continue;
    }
    const voiceId = MAP[job.voice] || (/^[A-Za-z0-9]{16,}$/.test(job.voice) ? job.voice : null);
    if (!voiceId) { console.log(`  ${job.id}: no ElevenLabs voice for "${job.voice}" — refusing (no fallback voices)`); continue; }
    const model = EMOTION_TEST_RE.test(job.text) ? TAGS_MODEL : PLAIN_MODEL;
    const settings = job.settings ?? VS[job.voice] ?? null;
    const hash = crypto.createHash("sha1").update(JSON.stringify([job.text, voiceId, model, settings, lang])).digest("hex");
    const metaP = path.join(outDir, `${job.id}.json`);
    try {
      const old = JSON.parse(fs.readFileSync(metaP, "utf8"));
      if (old.hash === hash && fs.existsSync(path.join(outDir, `${job.id}.mp3`))) { skipped++; continue; }
    } catch { /* not made yet */ }
    let res = await tts(voiceId, job.text, model, settings);
    // Truncation guard (tts.ts): no natural voice beats ~5.5 words/s.
    const words = job.text.replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter(Boolean).length;
    const lenOf = (x) => { const e = x?.alignment?.character_end_times_seconds; return e?.length ? e[e.length - 1] : 0; };
    if (res && words >= 8 && lenOf(res) < words / 5.5) {
      console.log(`  ${job.id}: suspiciously short (${lenOf(res).toFixed(1)}s for ${words} words) — one retake`);
      const again = await tts(voiceId, job.text, model, settings);
      sent += job.text.length;
      if (again && lenOf(again) > lenOf(res)) res = again;
    }
    sent += job.text.length;
    if (!res || !res.audio_base64) { console.log(`  ${job.id}: FAILED`); continue; }
    fs.writeFileSync(path.join(outDir, `${job.id}.mp3`), Buffer.from(res.audio_base64, "base64"));
    fs.writeFileSync(metaP, JSON.stringify({ id: job.id, voice: job.voice, voiceId, model, settings, hash, text: job.text, alignment: res.alignment, normalized_alignment: res.normalized_alignment }));
    made++;
    console.log(`  ${job.id} ${model} ${voiceId.slice(0, 6)} ${lenOf(res).toFixed(2)}s`);
  }
}
await Promise.all([worker(), worker(), worker()]);
const after = await counter();
console.log(`DONE made=${made} skipped=${skipped} charsSent=${sent}` +
  (before && after ? ` accountCounter ${before.used} -> ${after.used} (+${after.used - before.used}) of ${after.limit}` : ""));
