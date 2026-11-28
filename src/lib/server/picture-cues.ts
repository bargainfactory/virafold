/**
 * Picture cues: a `[[direction]]` that begins with one of four capital words
 * decides WHERE a line's picture comes from, not only what it shows.
 *
 *   NAOMI: [[SHOW: THE STABLE: close on the baby asleep, a lamb beside the manger.]] He was born where lambs are born.
 *     A lamp-room line that plays over a full-screen story picture (painted
 *     like a narrator shot) while the cast's voices carry on.
 *
 *   NAOMI: [[RECALL s1e03/the-promise]] Watch the lamp — do you remember the garden?
 *     The picture is lifted from the gallery: the very frame the child saw
 *     in that episode. Nothing is painted.
 *
 *   NAOMI: [[AHEAD s2e06/six-stone-jars: THE WEDDING HOUSE: detail: exactly SIX stone jars in a row.]] Tuck that in your treasure-box.
 *     A picture that belongs to an episode not yet made. It is painted now,
 *     from that direction, and KEPT in the gallery under its key.
 *
 *   NARRATOR: [[KEEP s2e06/six-stone-jars: THE WEDDING HOUSE: detail: exactly SIX stone jars in a row.]] Nearby stood six stone jars.
 *     In the episode the picture belongs to: use the gallery's picture if one
 *     is already there (the promise and its keeping are the same frame);
 *     otherwise paint it and keep it, so later episodes can RECALL it.
 *
 *   ELI: [[HOLD]] [excited] She said YES!
 *     A fireside line that stays on the picture already showing: the story
 *     keeps the screen and only the voice comes from the lamp room.
 *
 * The gallery is one folder of PNGs per owner. Keys are `<episode>/<slug>`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type PictureCue =
  | { kind: "show"; direction: string }
  | { kind: "recall"; key: string; direction: string }
  | { kind: "ahead"; key: string; direction: string }
  | { kind: "keep"; key: string; direction: string }
  | { kind: "hold"; direction: "" };

const SHOW_RE = /^\s*SHOW\s*:\s*([\s\S]+)$/;
const KEYED_RE = /^\s*(RECALL|AHEAD|KEEP)\s+([A-Za-z0-9][A-Za-z0-9/_-]{2,63})\s*(?::\s*([\s\S]*))?$/;

/** `S2E06/Six_Stone-Jars` → `s2e06/six-stone-jars`. */
export function normalizeKey(key: string): string {
  return key
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/[^a-z0-9/-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "");
}

/** The cue a single direction body (the text between `[[` and `]]`) carries. */
export function cueOfDirection(body: string): PictureCue | null {
  if (/^\s*HOLD\s*$/.test(body)) return { kind: "hold", direction: "" };
  const show = SHOW_RE.exec(body);
  if (show) {
    const direction = show[1].trim();
    return direction ? { kind: "show", direction } : null;
  }
  const keyed = KEYED_RE.exec(body);
  if (!keyed) return null;
  const key = normalizeKey(keyed[2]);
  if (!key) return null;
  const direction = (keyed[3] ?? "").trim();
  const kind = keyed[1] === "RECALL" ? "recall" : keyed[1] === "AHEAD" ? "ahead" : "keep";
  return { kind, key, direction };
}

/** The first picture cue on a script line (a line carries at most one). */
export function pictureCueOf(lineText: string): PictureCue | null {
  for (const m of lineText.matchAll(/\[\[([^\]]*)\]\]/g)) {
    const cue = cueOfDirection(m[1]);
    if (cue) return cue;
  }
  return null;
}

/** A direction body with its cue word and key removed: what the painter reads. */
export function stripCue(body: string): string {
  const cue = cueOfDirection(body);
  return cue ? cue.direction : body.trim();
}

// ---------------------------------------------------------------- the gallery

export interface GalleryEntry {
  key: string;
  /** "keep" = a frame of the episode it belongs to; "ahead" = painted early. */
  kind: "keep" | "ahead";
  direction: string;
  clipId: string;
  beat: number;
  savedAt: string;
}

const GALLERY_ROOT = path.join(process.cwd(), "data", "renders", "gallery");

// Build 44: a picture with painted letterbox bars is never kept. The check
// lives in letterbox.ts (ffmpeg); render.ts installs it here, so this file
// keeps node: imports only for the tools that import it under plain Node.
let barred: (png: string) => boolean = () => false;
export function setGalleryLetterboxCheck(fn: (png: string) => boolean): void {
  barred = fn;
}

/** One folder per owner — a picture never crosses accounts. */
export function galleryDirFor(email: string, root: string = GALLERY_ROOT): string {
  const owner = crypto.createHash("sha1").update(email.trim().toLowerCase()).digest("hex").slice(0, 16);
  return path.join(root, owner);
}

const fileStem = (key: string) => normalizeKey(key).replace(/\//g, "__");

export function galleryPaths(email: string, key: string, root?: string): { png: string; json: string } {
  const stem = path.join(galleryDirFor(email, root), fileStem(key));
  return { png: `${stem}.png`, json: `${stem}.json` };
}

/** The kept picture for a key, or null when the gallery has none. */
export function galleryGet(email: string, key: string, root?: string): { png: string; entry: GalleryEntry | null } | null {
  const p = galleryPaths(email, key, root);
  try {
    if (!fs.existsSync(p.png) || fs.statSync(p.png).size < 1_000) return null;
  } catch {
    return null;
  }
  let entry: GalleryEntry | null = null;
  try {
    entry = JSON.parse(fs.readFileSync(p.json, "utf8")) as GalleryEntry;
  } catch {
    /* a picture without its note is still a picture */
  }
  return { png: p.png, entry };
}

/**
 * Keep a picture. An "ahead" picture never replaces a "keep" one: the frame
 * of the episode itself outranks an early painting of it. A picture with
 * black bars painted into it is never kept (build 44): every later film that
 * RECALLs or KEEPs the key would inherit the bars.
 */
export function galleryPut(
  email: string,
  entry: Omit<GalleryEntry, "savedAt">,
  srcPng: string,
  root?: string
): boolean {
  const key = normalizeKey(entry.key);
  if (!key) return false;
  if (barred(srcPng)) {
    console.warn(`[gallery] ${key}: the picture has painted letterbox bars — not kept`);
    return false;
  }
  const existing = galleryGet(email, key, root);
  if (existing?.entry?.kind === "keep" && entry.kind === "ahead") return false;
  const p = galleryPaths(email, key, root);
  fs.mkdirSync(path.dirname(p.png), { recursive: true });
  fs.copyFileSync(srcPng, p.png);
  fs.writeFileSync(p.json, JSON.stringify({ ...entry, key, savedAt: new Date().toISOString() }, null, 1), "utf8");
  return true;
}
