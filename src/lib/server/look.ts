/**
 * The look of a film, chosen by its script.
 *
 * The series was built as a hand-painted 2D storybook, and that phrase is
 * written into every prompt (stills, sheets, places, talking clips, the QA
 * contract). A script that carries the header line
 *
 *     # LOOK — 3D
 *
 * is rendered instead as a 3D computer-animated family feature film. The
 * prompts are rewritten at the last moment, where they leave for the
 * provider, so every path — fresh stills, edits, animation, lip-sync and the
 * QA inspector — speaks of the same look. One film renders at a time, so the
 * look is set when a script render starts.
 */

export type FilmLook = "3d" | null;

let current: FilmLook = null;

export function parseLook(script: string | null | undefined): FilmLook {
  return /^#\s*LOOK\s*[—–-]\s*3D\b/im.test(script ?? "") ? "3d" : null;
}

export function setFilmLook(look: FilmLook): void {
  current = look;
}

export function filmLook(): FilmLook {
  return current;
}

const L3D =
  "Premium 3D computer-animated family feature film still — fully modelled and rendered 3D characters and sets, appealing rounded character design, soft subsurface-scattered skin, finely detailed hair and woven cloth, physically based materials, cinematic global illumination, gentle depth of field; every human character has warm, deeply sun-tanned olive-brown Middle-Eastern skin; an angel is a brightly glowing figure made wholly of white-gold light with no human skin tone anywhere on it";

const RULES: [RegExp, string][] = [
  [
    /Hand-painted 2D storybook cartoon illustration, flat painterly animation style \(never 3D render\)/gi,
    `${L3D} (never a flat 2D drawing, never photorealistic live action)`,
  ],
  [
    /Keep this exact hand-painted 2D storybook illustration: the same painted style/gi,
    "Keep this exact 3D computer-animated film image: the same rendered 3D style",
  ],
  [/nothing redrawn in 3D or made realistic/gi, "nothing redrawn as a flat 2D drawing or made photorealistic"],
  [
    /warm soft children's-storybook cartoon — rounded shapes, gentle linework, luminous painted light/gi,
    "premium 3D computer-animated family film — rounded appealing shapes, richly rendered materials, luminous cinematic light",
  ],
  [/never photorealism, never painterly concept art/gi, "never photorealistic live action, never a flat 2D drawing, never painterly concept art"],
  [
    /photorealistic or 3D-render look instead of painted 2D cartoon/gi,
    "photorealistic live-action look, or a flat 2D drawing, instead of the 3D computer-animated film look",
  ],
  [/hand-painted 2D storybook children's cartoon/gi, "premium 3D computer-animated children's film"],
  [/hand-painted 2D storybook cartoon illustration/gi, L3D],
  [/hand-painted 2D storybook cartoon style/gi, "Premium 3D computer-animated family feature film style, fully rendered 3D character model"],
  [/hand-painted 2D storybook cartoon/gi, "Premium 3D computer-animated family feature film"],
  [/Keep the flat vector style exactly\./gi, "Keep the style exactly."],
];

/** The prompt as this film's look wants it. A 2D film's prompt is untouched. */
export function applyLook(prompt: string): string {
  if (current !== "3d" || !prompt) return prompt;
  let out = prompt;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

/**
 * A registered reference sheet as this film's look wants it. The registry
 * holds the series' 2D sheets and is never changed here: a 3D film gets a 3D
 * re-rendering of the same sheet, kept beside it as `<name>.3d.png` so every
 * 3D film uses the same one.
 */
export async function sheetForLook(
  sheetPath: string,
  kind: "character" | "place",
  /** Who the sheet shows, so a human is never re-rendered as light. */
  who?: { name: string; design: string }
): Promise<Buffer> {
  const fs = await import("node:fs");
  const buf = fs.readFileSync(sheetPath);
  if (current !== "3d") return buf;
  const p3 = sheetPath.replace(/\.png$/i, "") + ".3d.png";
  try {
    if (fs.statSync(p3).size > 5_000) return fs.readFileSync(p3);
  } catch {
    /* not made yet */
  }
  const { editImage } = await import("./images");
  // One sentence for the one kind of figure this sheet shows. The prompt used
  // to describe a human AND an angel of light for every sheet, and Joseph of
  // Nazareth's 3D sheet came back with glowing pale skin in three panels.
  const { beingOfLight } = await import("./story-forms");
  const skin = !who
    ? "A human character has warm, deeply sun-tanned olive-brown Middle-Eastern skin. An angel or being of light is made wholly of light instead: its face stays pure featureless light, and its hair, neck, hands and feet are pure glowing white-gold light too, with no human skin tone anywhere on it, and a strong bright radiance pours from the whole figure."
    : beingOfLight(who.name, who.design)
      ? "This is a being of light, made wholly of light: its face stays pure featureless light, and its hair, neck, hands and feet are pure glowing white-gold light too, with no human skin tone anywhere on it, and a strong bright radiance pours from the whole figure."
      : "This is an ordinary human being of flesh and blood: keep exactly the skin tone the sheet gives them — warm, deeply sun-tanned brown, never lighter, never pale, white, grey or luminous — matte natural skin lit only by soft ordinary studio light. Nothing about this person glows, shines or gives off light: no halo, no radiance, no light coming from the face, skin, hair or clothes, unless the sheet itself shows one, and then exactly as much as it shows.";
  const prompt =
    kind === "character"
      ? `Re-render this exact character reference sheet as a premium 3D computer-animated family feature film character model sheet: the very same character in every panel — the same face, age, skin tone, hair, beard, build, clothes and colours, the same views in the same layout on the same plain light background — now as a fully modelled and rendered 3D character with soft subsurface-scattered skin, finely detailed hair and woven cloth, appealing rounded design and soft studio lighting. ${skin} Change nothing else about who the character is or what they wear. Absolutely no text, letters or labels.`
      : "Re-render this exact place as a premium 3D computer-animated family feature film set: the very same place, layout, objects, colours, time of day and camera view, now fully modelled and rendered in 3D with physically based materials, cinematic global illumination and gentle depth of field. No people, no animals, nothing added or removed, absolutely no text or letters.";
  const out = await editImage(buf, prompt, { task: "image.sheet", purpose: `sheet-3d:${kind}` }).catch(() => null);
  if (!out) return buf;
  try {
    fs.writeFileSync(p3, out);
  } catch {
    /* the film still gets its 3D sheet */
  }
  return out;
}
