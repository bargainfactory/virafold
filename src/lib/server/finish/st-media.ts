/**
 * Small ffmpeg/ffprobe helpers shared by the Shorts and thumbnail finishing
 * tools: a runner that is always nice'd (web requests win the one core) and
 * always bounded by a timeout, and a one-call probe.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

// ───────────────────────────── inputs that a stranger may have shaped ─────────────────────────────
//
// ffmpeg and ffprobe GUESS what a file is from its bytes. Left to guess, a
// text file made to look like a playlist (HLS, concat) is a "video" whose
// segments are other files on this server — and whatever reads it then reads
// those. Every file that came from outside (a helper's sharpened upload, a
// customer's picture) and every later pass over a library video is therefore
// opened with the container NAMED and with reading limited to plain local
// files: the arguments below go in front of that input's `-i`.

/** Is this an MP4/MOV by its own bytes? (ISO base media: the first box is `ftyp`, bytes 4–8.) */
export function isIsoBmff(abs: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(abs, "r");
    const b = Buffer.alloc(12);
    return fs.readSync(fd, b, 0, 12, 0) === 12 && b.toString("latin1", 4, 8) === "ftyp";
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/** Input arguments that pin an MP4: read as MP4 and nothing else, from the local disk and nowhere else. */
export const MP4_INPUT: readonly string[] = ["-f", "mov", "-protocol_whitelist", "file"];

/**
 * How a library video (data/renders/<id>.mp4) must be opened — or null when
 * the file is not an MP4 by its own bytes, and must not be opened at all.
 */
export function clipInputArgs(abs: string): string[] | null {
  return isIsoBmff(abs) ? [...MP4_INPUT] : null;
}

/** How a picture must be opened, by what its bytes said it is (thumb-style sniffImage; sniffStill below). */
export function imageInputArgs(kind: "jpg" | "png" | "webp"): string[] {
  return ["-f", kind === "png" ? "png_pipe" : kind === "webp" ? "webp_pipe" : "jpeg_pipe", "-protocol_whitelist", "file"];
}

/**
 * What kind of picture a file on disk is, by its first bytes: JPEG, PNG or
 * WebP (painters hand back any of the three, whatever the file is called).
 * Null for anything else — which is then not opened.
 */
export function sniffStill(abs: string): "jpg" | "png" | "webp" | null {
  const b = Buffer.alloc(16);
  let fd: number | null = null;
  let n = 0;
  try {
    fd = fs.openSync(abs, "r");
    n = fs.readSync(fd, b, 0, 16, 0);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
  if (n > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (n > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (n >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

// ───────────────────────────── a ceiling on work done inside requests ─────────────────────────────

declare global {
  var __virafoldFfSlots: Map<string, number> | undefined;
}

/**
 * At most `max` of one kind of work at a time, across all requests. Returns
 * the function that gives the place back (call it exactly once, in a
 * `finally`), or null when every place is taken.
 */
export function enterSlot(name: string, max: number): (() => void) | null {
  const slots = (globalThis.__virafoldFfSlots ??= new Map<string, number>());
  const n = slots.get(name) ?? 0;
  if (n >= max) return null;
  slots.set(name, n + 1);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    slots.set(name, Math.max(0, (slots.get(name) ?? 1) - 1));
  };
}

export interface Ran {
  code: number;
  err: string;
  out: string;
  timedOut: boolean;
}

export function runFf(cmd: "ffmpeg" | "ffprobe", args: string[], cwd: string | undefined, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let err = "";
    let out = "";
    let timedOut = false;
    let child;
    try {
      const [bin, argv] = process.platform === "win32" ? [cmd, args] : ["nice", ["-n", "15", cmd, ...args]];
      child = spawn(bin, argv, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, err: String(e), out: "", timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const cap = 4_000_000;
    child.stderr?.on("data", (d) => {
      err += String(d);
      if (err.length > cap) err = err.slice(-cap);
    });
    child.stdout?.on("data", (d) => {
      if (out.length < cap) out += String(d);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, err: String(e), out, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, err, out, timedOut });
    });
  });
}

export interface MediaInfo {
  width: number;
  height: number;
  /** Seconds; 0 for a still picture. */
  duration: number;
  hasAudio: boolean;
  vcodec: string;
  pixFmt: string;
  /** Frames per second of the picture stream (0 when unknown). */
  fps: number;
}

/**
 * What a media file is, by ffprobe; null when it cannot be read as picture or
 * video. `input` pins how the file is opened (clipInputArgs / imageInputArgs)
 * — pass it for every file that did not come out of this server's own ffmpeg
 * a moment ago.
 */
export async function probeMedia(abs: string, input: readonly string[] = []): Promise<MediaInfo | null> {
  const r = await runFf(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate:stream_side_data=rotation:format=duration", "-of", "json", ...input, abs],
    undefined,
    20_000
  );
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out) as {
      streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string; r_frame_rate?: string; side_data_list?: { rotation?: number }[] }[];
      format?: { duration?: string };
    };
    const v = (j.streams ?? []).find((s) => s.codec_type === "video");
    if (!v || !v.width || !v.height) return null;
    // A phone video stored sideways plays turned: its shown size is swapped.
    const rot = Math.abs(Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0)) % 180 === 90;
    const [n, d] = String(v.r_frame_rate ?? "0/1").split("/").map(Number);
    const dur = Number(j.format?.duration);
    return {
      width: rot ? v.height : v.width,
      height: rot ? v.width : v.height,
      duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
      hasAudio: (j.streams ?? []).some((s) => s.codec_type === "audio"),
      vcodec: String(v.codec_name ?? ""),
      pixFmt: String(v.pix_fmt ?? ""),
      fps: d ? n / d : 0,
    };
  } catch {
    return null;
  }
}
