/**
 * Thumbnail maker (build 45) — the pure half: the words a person may type,
 * the colour pairs, how large one line may be, and the ffmpeg arguments. No
 * imports, so scripts/finish-shorts-thumb.test.mjs loads this file as it is.
 *
 * The look itself is the channel style in opening.ts (channelThumbArgs): one
 * line of Anton with a thick outline and a soft shadow, across a blurred,
 * darkened band of the picture.
 */

export const THUMB_LIMITS = {
  maxWords: 5,
  maxChars: 28,
  /** An uploaded picture: JPEG or PNG, at most 10 MB. */
  maxUploadBytes: 10 * 1024 * 1024,
  /** Smallest picture worth lettering, and the largest that is decoded. */
  minWidth: 320,
  minHeight: 180,
  maxSide: 8000,
  maxPixels: 40_000_000,
} as const;

export type ThumbBand = "top" | "bottom";
export const THUMB_BANDS: readonly ThumbBand[] = ["top", "bottom"];

export interface ThumbColor {
  id: string;
  /** Lettering and its outline, as 0xRRGGBB (ffmpeg) — `css` gives #RRGGBB. */
  ink: string;
  outline: string;
}
/**
 * Lettering / outline pairs. Each pair contrasts strongly with itself (≥ 4.5:1,
 * checked by the tests), which is what keeps a line readable on any frame: on
 * a dark picture the light member carries it, on a bright one the dark member
 * does, and the darkened band and shadow sit under both. The first is the
 * channel style (look book, 2026-11-27).
 */
export const THUMB_COLORS: readonly ThumbColor[] = [
  { id: "red", ink: "0xE1121E", outline: "0xFFFFFF" },
  { id: "yellow", ink: "0xFFD60A", outline: "0x000000" },
  { id: "white", ink: "0xFFFFFF", outline: "0x000000" },
  { id: "blue", ink: "0x1554F0", outline: "0xFFFFFF" },
  { id: "lime", ink: "0xB6F500", outline: "0x000000" },
];
export const thumbColor = (id: unknown): ThumbColor | null => THUMB_COLORS.find((c) => c.id === id) ?? null;
export const css = (hex: string): string => `#${hex.replace(/^0x/i, "")}`;

/** WCAG contrast ratio of two 0xRRGGBB colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.replace(/^0x|^#/i, ""), 16);
    const ch = (v: number) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch((n >> 16) & 255) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The line as it will be drawn: capitals (the style), single spaces, straight
 * apostrophes. 1–5 words, at most 28 characters, Latin letters and digits with
 * ' & ! ? . , : - only — the lettering face (Anton) has no other alphabets,
 * and "%" and "\" mean something to ffmpeg's text filter.
 */
export function cleanThumbWords(raw: unknown): { ok: true; words: string } | { ok: false; error: string } {
  const words = String(raw ?? "")
    .normalize("NFC")
    .replace(/[‘’`´]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  if (!words) return { ok: false, error: "Type the words for the thumbnail — one to five of them." };
  if (Array.from(words).length > THUMB_LIMITS.maxChars) {
    return { ok: false, error: `Keep it to ${THUMB_LIMITS.maxChars} characters — short words read best on a phone.` };
  }
  if (words.split(" ").length > THUMB_LIMITS.maxWords) {
    return { ok: false, error: `Use at most ${THUMB_LIMITS.maxWords} words — two or three is best.` };
  }
  if (!/^[\p{Script=Latin}\p{Nd} '&!?.,:-]+$/u.test(words)) {
    return { ok: false, error: "The lettering has Latin letters, numbers and ' & ! ? . , : - only. Remove the other characters." };
  }
  if (!/[\p{Script=Latin}\p{Nd}]/u.test(words)) return { ok: false, error: "Type at least one letter or number." };
  return { ok: true, words };
}

/** The largest the line is ever set, px on the 1280x720 canvas. */
export const THUMB_MAX_SIZE = 128;
/**
 * How wide the line may run. Across the top: the frame less a 44 px margin
 * each side (the channel rule). At the foot the line is centred and kept to
 * 980 px, so it ends 150 px short of the right edge — clear of the corner
 * where YouTube prints the video's length.
 */
export function thumbLineWidth(band: ThumbBand): number {
  return band === "bottom" ? 980 : 1280 - 2 * 44;
}

/**
 * The lettering size that keeps the words on ONE line: 128 px, smaller only
 * when they would run past `thumbLineWidth`. `widthAt200` is the line's
 * measured width at 200 px (opening.ts textWidthAt200); when ffmpeg could not
 * measure it, the width is estimated from the character count, on the wide
 * side so the line still fits.
 */
export function fitThumbSize(words: string, widthAt200: number | null, band: ThumbBand): number {
  const maxW = thumbLineWidth(band);
  const w200 = widthAt200 && widthAt200 > 0 ? widthAt200 : Math.max(1, Array.from(words).length) * 0.62 * 200;
  return Math.max(16, Math.min(THUMB_MAX_SIZE, Math.floor((maxW * 200) / w200)));
}

/** opening.ts channelThumbArgs, passed in so this file stays import-free. */
export type ChannelThumbArgs = (o: {
  still: string;
  out: string;
  font: string;
  textfile: string;
  size: number;
  color?: string;
  outline?: string;
  band?: ThumbBand;
}) => string[];

/**
 * ffmpeg arguments that compose the 1280x720 thumbnail. `source` is a picture,
 * or a video with `at` — then one frame is taken at that second (the seek is
 * placed before the input, so only that frame is decoded). `input` are the
 * arguments that pin how the source is opened (st-media.ts: a library video
 * as MP4, an uploaded picture as the JPEG or PNG its bytes said it is).
 */
export function thumbComposeArgs(
  build: ChannelThumbArgs,
  o: { source: string; at?: number | null; out: string; font: string; textfile: string; size: number; color: ThumbColor; band: ThumbBand; input?: readonly string[] }
): string[] {
  const args = build({ still: o.source, out: o.out, font: o.font, textfile: o.textfile, size: o.size, color: o.color.ink, outline: o.color.outline, band: o.band });
  const i = args.indexOf("-i");
  if (i >= 0) args.splice(i, 0, ...(o.at != null ? ["-ss", Math.max(0, o.at).toFixed(2)] : []), ...(o.input ?? []));
  // One light job on a shared core: two threads at most.
  args.splice(args.length - 1, 0, "-threads", "2");
  return args;
}

/**
 * May a picture upload's body be read at all? Decided from the Content-Length
 * header alone, BEFORE a byte of the body is read: a request that does not
 * say how large it is (a chunked body) would otherwise be buffered whole,
 * gigabytes and all. `slack` is the little the form wrapping adds to the file.
 */
export function uploadLengthProblem(
  contentLength: string | null | undefined,
  maxBytes: number = THUMB_LIMITS.maxUploadBytes,
  slack = 64 * 1024
): { status: 411 | 413; error: string } | null {
  const raw = (contentLength ?? "").trim();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(n)) {
    return { status: 411, error: "The upload did not say how large it is. Choose the picture again and upload it from this page." };
  }
  if (n > maxBytes + slack) return { status: 413, error: "That picture is larger than 10 MB. Save a smaller copy and try again." };
  return null;
}

/** JPEG or PNG by the file's first bytes (what it is, not what it is called). */
export function sniffImage(bytes: Uint8Array): "jpg" | "png" | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length > 8 && png.every((b, k) => bytes[k] === b)) return "png";
  return null;
}
