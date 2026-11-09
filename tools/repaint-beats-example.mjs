// Cross-episode surgical repaints from the full consistency audit.
// Originals kept as .orig2.bak. Usage: node batch-repaint.mjs
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const APP = "/home/echoforge/app";
const FRAMES = path.join(APP, "data/renders/frames");
const db = new DatabaseSync(path.join(APP, "data/echoforge.db"), { readOnly: true });
const secret = fs.readFileSync(path.join(APP, ".env"), "utf8").match(/SESSION_SECRET=(.+)/)[1].trim();
const kk = crypto.createHash("sha256").update(secret + ":integrations:v1").digest();
const row = db.prepare("SELECT config FROM integrations WHERE name=?").get("llm");
const [ivb, tagb, datab] = row.config.replace(/^enc1:/, "").split(":");
const dc = crypto.createDecipheriv("aes-256-gcm", kk, Buffer.from(ivb, "base64"));
dc.setAuthTag(Buffer.from(tagb, "base64"));
const KEY = JSON.parse(Buffer.concat([dc.update(Buffer.from(datab, "base64")), dc.final()]).toString()).xaiApiKey;
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const S = " Keep the hand-painted 2D storybook cartoon style, composition, lighting, colors and every other element exactly identical. No text or letters anywhere.";

const EP = {
  e03: "plan-sv-90e103b5-1355-4f8a-b2b9-df1896e0ae50",
  e04: "plan-sv-3c021c15-f5c5-4102-88ed-ca83abac4138",
  e05: "plan-sv-afd1dfe0-82f3-43ef-b73a-8bf260d9f1d0",
  e06: "plan-sv-baea6c12-d8aa-41fa-915f-67055bf0a045",
  e07: "plan-sv-01de5e25-7d0b-4850-968b-871cd5f41a58",
};
const FIXES = [
  ["e03", 10, "Remove the tall glowing radiant figure of light on the right completely — leave only warm golden sunlight in the sky and garden there. Keep the woman and the serpent exactly as they are." + S],
  ["e03", 12, "Remove the tall glowing radiant figure of light on the right completely — leave only warm golden sunlight over the hills and garden there. Keep the woman, the great tree and the serpent exactly as they are." + S],
  ["e03", 13, "Remove the tall glowing radiant figure of light on the right completely — leave only warm golden sunlight breaking through the sky there. Keep the serpent and the trees exactly as they are." + S],
  ["e04", 4, "Remove the young woman holding the baby on the right side completely — leave only the warm courtyard wall and stones behind. Keep the old storyteller woman, the boy and the lamb exactly as they are." + S],
  ["e04", 6, "Remove the tall glowing figure of light in the center completely; in its place warm golden light from the sky falls gently and rests on the young shepherd and the lamb at the right altar, while the left altar with the vegetables stays in plain dusk light with no light resting on it. Keep both men, both stone altars and everything else exactly as they are." + S],
  ["e04", 10, "Remove the glowing figure of light on the right completely; in its place leave warm golden light falling from the sky onto the flowers and the ground by the house. Keep the brooding man at the doorway exactly as he is." + S],
  ["e04", 11, "Remove the standing man in the red-brown robe on the left completely; in his place leave soft warm golden light falling from the sky onto the step. Keep the sitting boy and the doorway exactly as they are." + S],
  ["e04", 15, "Remove the glowing figure of light on the right completely — leave only warm sunlight breaking through the sky onto the stony field. Keep the standing man with crossed arms exactly as he is." + S],
  ["e04", 17, "Remove the glowing figure of light on the right completely — leave only warm golden light in the sky over the flowers. Keep the pointing man exactly as he is." + S],
  ["e04", 18, "Remove the glowing figure of light on the right completely — leave soft warm light filling that side of the room; and replace the glowing RING on the kneeling man's forehead with a faint soft SHAPELESS patch of warm glow on the skin — no ring, no circle, no symbol, no letter. Keep the kneeling tearful man, the lamp and the room exactly as they are." + S],
  ["e04", 24, "Remove the glowing figure of light on the right completely; in its place leave one small warm floating spark of golden light drifting above the garden path. Keep the father, the mother, the baby at the window and the flowers exactly as they are." + S],
  ["e05", 4, "Remove the giant glowing figure of light in the center of the village completely — leave an empty dirt square there. Keep all the houses and all the small people exactly as they are." + S],
  ["e05", 5, "Remove the glowing figure of light on the right completely; in its place leave a warm beam of golden evening light falling from the sky onto the path ahead of the old man. Keep the walking old man and the sunset valley exactly as they are." + S],
  ["e05", 10, "Remove the glowing figure of light on the hill in the upper left completely — leave only a warm beam of sunlight on the green hillside. Keep the wooden ark frame, all the workers and everything else exactly as they are." + S],
  ["e05", 14, "Remove the glowing figure of light in the upper left completely — leave sunlit leafy trees there; and remove the little girl in the pink dress on the lower right completely — leave the wooden ramp and plants there. Keep the old man, the elephants, the sheep, the turtle, the peacocks, the monkeys and the bees exactly as they are." + S],
  ["e05", 17, "Remove the glowing figure of light inside the ark on the right completely, and remove the green plants beneath it — leave the warm wooden interior of the ark lit by soft golden lamplight. Keep the old man at the great door and all the family members exactly as they are." + S],
  ["e05", 19, "Remove the glowing figure of light standing in the boat completely, and remove all the grass and flowers growing on the boat — leave the plain dark wooden ark riding the stormy waves in the rain. Keep the waves, the rain and the sky exactly as they are." + S],
  ["e05", 21, "Remove the glowing figure of light on the upper right completely, and remove the green plants floating on the water beneath it — leave only open sunlit blue water. Keep the old man at the ark window and the flying white dove exactly as they are." + S],
  ["e05", 22, "Remove the glowing figure of light on the upper right completely, and remove the white flowering plants beneath it — leave soft warm golden sky light over the scene. Keep the old man's face, his cupped hands and the green olive leaf exactly as they are." + S],
  ["e05", 32, "Inside the floating golden dream-circle only, replace the scene: instead of the robed man standing in a boat with other men on water, show a single old white-bearded man in plain brown robes hammering wooden planks of a huge boat frame on dry green land. Keep the boy, the old storyteller woman, the lamp and the room outside the circle exactly as they are." + S],
  ["e06", 20, "Remove the glowing figure of light on the right completely — leave only the quiet dusk field and flowers. Keep the family around the campfire, the tents, the sheep and the distant dark tower exactly as they are." + S],
  ["e06", 24, "Remove the glowing figure of light on the blooming hill completely — leave the flowering hillside under warm light from the sky. Keep the young man, the family in the doorway and everything else exactly as they are." + S],
  ["e07", 0, "Remove the glowing figure of light on the right completely, and remove the small patch of flowers at its feet — leave bare starlit desert ground there. Keep the old man, his tent and the starry sky exactly as they are." + S],
  ["e07", 22, "Remove the glowing figure of light on the right completely, and remove the flowering plants at its feet — leave bare desert ground under the starry night sky, with soft warm light falling near the old man. Keep the old man, his staff and the dark tent exactly as they are." + S],
  ["e07", 25, "Remove the glowing figure of light on the right completely, and remove the hooded figure in the dark purple cloak on the left completely — leave the stone doorway and the courtyard empty, lit by warm golden light from the evening sky; the flowers may remain. Keep the stone building, the distant town and the sky exactly as they are." + S],
];

let ok = 0, fail = 0;
for (const [ep, i, prompt] of FIXES) {
  const DIR = path.join(APP, "data/renders", EP[ep]);
  const src = path.join(DIR, `beat${i}.png`);
  const bak = path.join(DIR, `beat${i}.orig2.bak.png`);
  if (!fs.existsSync(src)) { console.log(ep, `beat${i}`, "MISSING"); fail++; continue; }
  if (!fs.existsSync(bak)) fs.copyFileSync(src, bak);
  let done = false;
  for (let a = 1; a <= 6 && !done; a++) {
    const t = crypto.randomBytes(16).toString("hex");
    const tf = path.join(FRAMES, t + ".png");
    fs.mkdirSync(FRAMES, { recursive: true });
    fs.copyFileSync(bak, tf);
    try {
      const r = await fetch("https://api.x.ai/v1/images/edits", {
        method: "POST", headers: H,
        body: JSON.stringify({ prompt, image: { url: `https://virafold.ai/api/frames/${t}` } }),
        signal: AbortSignal.timeout(150_000),
      });
      if (!r.ok) { console.log(ep, `beat${i}`, "att", a, r.status); await new Promise(x => setTimeout(x, 5000 * a)); continue; }
      const url = (await r.json())?.data?.[0]?.url;
      if (!url) { console.log(ep, `beat${i}`, "no url", a); continue; }
      const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length > 100_000) { fs.writeFileSync(src, buf); console.log(ep, `beat${i}`, "REPAINTED"); done = true; ok++; }
      else console.log(ep, `beat${i}`, "too small", a);
    } catch (e) { console.log(ep, `beat${i}`, "ERR", a, String(e).slice(0, 60)); }
    finally { fs.rmSync(tf, { force: true }); }
  }
  if (!done) { console.log(ep, `beat${i}`, "FAILED_ALL"); fail++; }
}
console.log(`BATCH REPAINT DONE: ${ok} ok, ${fail} failed`);
