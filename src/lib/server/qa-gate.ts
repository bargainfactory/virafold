/**
 * The automated QA gate: every painted beat still is inspected by a vision
 * model against the production contract BEFORE animation and splicing —
 * institutionalizing the manual frame-review loop that caught the drawn
 * cameras, style breaks and stranger-casting bugs. Failed beats get one
 * regeneration with the failure reason folded into the prompt.
 *
 * Checks per frame: hand-painted 2D storybook style held (no photoreal, no
 * 3D render), no text/letters/watermarks/speech bubbles, no camera or filming
 * equipment drawn, not an empty/abstract frame, no grotesque anatomy, no
 * duplicated identical character; frames marked `noPeople` fail on ANY human
 * figure; frames carrying a `ref` are verified against that character's
 * registered design sheet (the identity contract).
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveField } from "./integrations";

const QA_SCHEMA_HINT = `Return STRICT JSON: {"results":[{"index":<number>,"verdict":"pass"|"fail","reason":"<short reason, empty when pass>"}]} — one entry per numbered FRAME, in order (never for the reference sheet).`;

function thumb(jobDir: string, file: string, out: string): boolean {
  const r = spawnSync(
    "ffmpeg",
    ["-y", "-v", "error", "-i", file, "-vf", "scale=512:-2", "-frames:v", "1", "-q:v", "6", out],
    { cwd: jobDir }
  );
  return r.status === 0 && fs.existsSync(path.join(jobDir, out));
}

export interface QaFlag {
  i: number;
  reason: string;
}

interface QaEntry {
  i: number;
  file: string;
  noPeople?: boolean;
  noWoman?: boolean;
  /** Lamp-room storytelling frame: only the storyteller trio (+ lamb) belong. */
  frame?: boolean;
  /** The shot direction stages the LORD — a radiant light-figure is legitimate here. */
  lordStaged?: boolean;
  ref?: { file: string; name: string };
}

/** Inspect the given beat stills (indices into `images`); returns flags. */
export async function inspectStills(jobDir: string, entries: QaEntry[]): Promise<QaFlag[]> {
  const key = resolveField("llm", "xaiApiKey");
  if (!key || !entries.length) return [];
  const qaDir = path.join(jobDir, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  const flags: QaFlag[] = [];

  const send = async (batch: QaEntry[], ref?: { file: string; name: string }) => {
    const content: Record<string, unknown>[] = [];
    // The reference sheet rides FIRST so the model reads it as ground truth.
    if (ref) {
      const rt = `qa/ref_${ref.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.jpg`;
      if (thumb(jobDir, ref.file, rt)) {
        const b64 = fs.readFileSync(path.join(jobDir, rt)).toString("base64");
        content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
      } else ref = undefined;
    }
    const sent: number[] = [];
    const noPeople: number[] = [];
    const noWoman: number[] = [];
    const frames: number[] = [];
    const noRadiant: number[] = [];
    for (const e of batch) {
      const t = `qa/qa_${e.i}.jpg`;
      if (!thumb(jobDir, e.file, t)) continue;
      const b64 = fs.readFileSync(path.join(jobDir, t)).toString("base64");
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
      sent.push(e.i);
      if (e.noPeople) noPeople.push(e.i);
      if (e.noWoman && !e.noPeople) noWoman.push(e.i);
      if (e.frame) frames.push(e.i);
      if (!e.frame && !e.lordStaged) noRadiant.push(e.i);
    }
    if (!sent.length) return;
    content.push({
      type: "text",
      text:
        (ref
          ? `The FIRST image is the official character design reference sheet for ${ref.name}. ` +
            `The following images are frames ${sent.join(", ")} (in order) from a hand-painted 2D storybook children's cartoon in which ${ref.name} appears. `
          : `These are frames ${sent.join(", ")} (in order) from a hand-painted 2D storybook children's cartoon. `) +
        `Judge EACH frame against the production contract. FAIL a frame only for a clear violation: ` +
        `(a) style break — photorealistic or 3D-render look instead of painted 2D cartoon; ` +
        `(b) visible text, letters, captions, speech bubbles or watermarks painted into the image; ` +
        `(c) a camera, lens, film equipment or UI drawn in the picture; ` +
        `(d) empty/abstract frame with no recognizable subject; ` +
        `(e) grotesque anatomy (extra limbs, mangled hands, two heads); ` +
        `(f) the same character appearing twice in one frame. ` +
        (noPeople.length
          ? `(g) frames ${noPeople.join(", ")} depict the world BEFORE mankind and must contain NO person or human-like figure at all — FAIL any of those frames that shows one, however small or distant. `
          : "") +
        (noWoman.length
          ? `(g2) frames ${noWoman.join(", ")} come from a story moment BEFORE any woman exists — FAIL any of those frames that shows a woman or girl anywhere, however small or distant. `
          : "") +
        (ref
          ? `(h) IDENTITY: ${ref.name} in each frame must MATCH the reference sheet — the same FACE and the same HAIR are non-negotiable; FAIL any frame where ${ref.name} looks like a different person or has different hair. Clothing should match the sheet's design language (colors, class, era) but MAY differ when the scene clearly calls for other dress (work vs travel vs feast); pose, angle and expression differ freely. `
          : "") +
        (frames.length
          ? `(i) frames ${frames.join(", ")} are the cozy lamp-room storytelling frame, which holds ONLY an elderly storyteller woman, one or two young children, and possibly a small lamb — FAIL any of those frames that contains any OTHER person (a king, visitor, adult man, crowd or stranger) inside the room. `
          : "") +
        (noRadiant.length
          ? `(j) frames ${noRadiant.join(", ")} must NOT contain any glowing, radiant or translucent humanoid figure of light (an angel-like or ghost-like luminous being) — FAIL any of those frames that shows one; ordinary characters, lamps, fires and sky light are fine. `
          : "") +
        `Minor imperfections PASS. ${QA_SCHEMA_HINT}`,
    });
    try {
      const resp = await fetch("https://api.x.ai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "grok-4",
          messages: [{ role: "user", content }],
          response_format: { type: "json_object" },
          max_tokens: 500,
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!resp.ok) return; // QA is best-effort — a down inspector never blocks a render
      const j = (await resp.json()) as { choices?: { message?: { content?: string } }[] };
      const text = j.choices?.[0]?.message?.content ?? "";
      const parsed = JSON.parse(text) as { results?: { index?: number; verdict?: string; reason?: string }[] };
      for (const r of parsed.results ?? []) {
        if (r.verdict === "fail" && typeof r.index === "number" && sent.includes(r.index)) {
          flags.push({ i: r.index, reason: String(r.reason ?? "").slice(0, 140) });
        }
      }
    } catch {
      /* best-effort */
    }
  };

  // Plain frames in batches of 4; identity-checked frames grouped per
  // character (their reference sheet rides along), batches of 3.
  const plain = entries.filter((e) => !e.ref);
  for (let at = 0; at < plain.length; at += 4) await send(plain.slice(at, at + 4));
  const groups = new Map<string, { ref: { file: string; name: string }; items: QaEntry[] }>();
  for (const e of entries) {
    if (!e.ref) continue;
    const g = groups.get(e.ref.name) ?? { ref: e.ref, items: [] };
    g.items.push(e);
    groups.set(e.ref.name, g);
  }
  for (const g of groups.values()) {
    for (let at = 0; at < g.items.length; at += 3) await send(g.items.slice(at, at + 3), g.ref);
  }
  return flags;
}
