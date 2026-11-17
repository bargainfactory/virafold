/**
 * Motion presets for photo-to-video — plain data shared by the page, the
 * client tool and the server worker. There is deliberately no free-form
 * prompt: each preset is a fixed, gentle motion with the same hard rules
 * (no speech, no new people or objects, no changed faces or clothes).
 */

export type PhotoVideoKindKey = "old" | "new";

export interface MotionPreset {
  key: string;
  kind: PhotoVideoKindKey;
  label: string;
  blurb: string;
  /** True when faces may move at all (a blink, a breath). */
  faceMotion: boolean;
  /** Only offered for black-and-white or sepia photos. */
  monochromeOnly?: boolean;
}

export const MOTION_PRESETS: MotionPreset[] = [
  {
    key: "slow-memory",
    kind: "old",
    label: "Slow memory",
    blurb:
      "A slow push-in with soft depth. Nobody in the photo moves. Our suggested choice for photos of someone who has passed.",
    faceMotion: false,
  },
  {
    key: "gentle-life",
    kind: "old",
    label: "Gentle life",
    blurb:
      "A soft blink, a slight breath, hair and fabric stirring, a faint flicker of old film light. A smile only if they were already smiling.",
    faceMotion: true,
  },
  {
    key: "colour-bloom",
    kind: "old",
    label: "Colour bloom",
    blurb:
      "For black-and-white or sepia photos: the picture slowly fills with soft, natural colour while the camera eases in. Nobody moves.",
    faceMotion: false,
    monochromeOnly: true,
  },
  {
    key: "bring-to-life",
    kind: "new",
    label: "Bring it to life",
    blurb: "The scene itself moves: leaves, water, hair and light, the way it felt when you took it.",
    faceMotion: true,
  },
  {
    key: "push-in",
    kind: "new",
    label: "Cinematic push-in",
    blurb: "A smooth, steady move toward your subject, with gentle depth. Everything else stays as it was.",
    faceMotion: true,
  },
  {
    key: "parallax",
    kind: "new",
    label: "Parallax 3D",
    blurb: "The camera glides a little so the foreground, subject and background separate in depth.",
    faceMotion: true,
  },
];

export const DEFAULT_PRESET: Record<PhotoVideoKindKey, string> = {
  old: "slow-memory",
  new: "bring-to-life",
};

export const VIDEO_DURATIONS = [6, 10] as const;

export const presetByKey = (key: string): MotionPreset | undefined =>
  MOTION_PRESETS.find((p) => p.key === key);

/** Shared monochrome heuristic over packed RGB(A) pixels. Grey photos have
 *  almost no chroma; sepia and toned prints have a little chroma, all on one
 *  hue. Used in the browser (to offer Colour bloom) and on the server (to
 *  check it). */
export function looksMonochrome(px: Uint8Array | Uint8ClampedArray, stride: 3 | 4): boolean {
  let n = 0;
  let chromaSum = 0;
  let hx = 0;
  let hy = 0;
  let hn = 0;
  for (let i = 0; i + 2 < px.length; i += stride) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const c = mx - mn;
    n++;
    chromaSum += c;
    if (c > 10) {
      let h: number;
      if (mx === r) h = ((g - b) / c) % 6;
      else if (mx === g) h = (b - r) / c + 2;
      else h = (r - g) / c + 4;
      const a = (h * Math.PI) / 3;
      hx += Math.cos(a);
      hy += Math.sin(a);
      hn++;
    }
  }
  if (!n) return false;
  const avgChroma = chromaSum / n;
  if (avgChroma < 8) return true;
  const hueConsistency = hn ? Math.hypot(hx, hy) / hn : 1;
  return avgChroma < 40 && hueConsistency > 0.9;
}
