#!/usr/bin/env node
// Virafold Sharpen helper — sharpens YOUR Virafold videos on YOUR computer.
//
// AI sharpening needs a graphics card, and the Virafold servers have none, so
// this small program does the work here: it asks Virafold for the videos you
// pressed "Sharpen" on, downloads each one, sharpens it with Real-ESRGAN on
// your graphics card, and uploads the result, which appears in your library
// as "<title> (sharpened)". Your original is never changed.
//
// It is one file with no dependencies. It needs Node 20 or newer and two free
// programs that YOU install — it never downloads or installs anything itself:
//   ffmpeg + ffprobe          https://ffmpeg.org/download.html
//   realesrgan-ncnn-vulkan    https://github.com/xinntao/Real-ESRGAN/releases
//                             (the "ncnn-vulkan" zip for your system; keep its
//                              "models" folder next to the program)
// Put them on your PATH, or simply in the same folder as this file.
//
// Run:
//   node virafold-sharpen.mjs --token <your helper token>
// or set VIRAFOLD_TOKEN (and VIRAFOLD_SITE if you were given another address).
//
// Options:
//   --token <t>   helper token from Finishing tools → Sharpen   (env VIRAFOLD_TOKEN)
//   --site <url>  the site address, default https://virafold.ai (env VIRAFOLD_SITE)
//   --work <dir>  where it keeps its working files, default ./virafold-sharpen-work
//   --gpu <n>     which graphics card Real-ESRGAN should use (default: its own choice)
//   --once        do the videos that are waiting, then stop
//   --check       only check that the needed programs are found, then stop
//
// Safe to stop (Ctrl+C) and start again: it carries on with the same video
// where it left off — a download or an upload that was interrupted continues
// from the byte it reached. It only ever deletes files inside its own work
// folder, and it never follows a redirect, so your token only ever goes to
// the site address you gave it.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_SITE = "https://virafold.ai";
/** Frames handled at a time: bounds the disk the frames take (about 0.5 GB). */
export const CHUNK_FRAMES = 240;
export const MAX_RESULT_BYTES = 4 * 1024 * 1024 * 1024;
/**
 * The finished video is uploaded in parts of this size. One request for the
 * whole file would be cut off by the site after five minutes — on a home
 * connection a large video takes far longer — and would then start again from
 * nothing. Parts are small enough to arrive in time, and after a break the
 * upload carries on from the last byte the site has.
 */
export const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
/** On a line that keeps breaking, parts are halved down to this. */
export const UPLOAD_MIN_CHUNK_BYTES = 1024 * 1024;
/**
 * How alike a frame and its "shrunk to half size and stretched back" copy are
 * (SSIM, 0–1). At or above this, the frame carries no detail finer than half
 * size — it is soft footage in a big frame, and sharpening helps. Below it the
 * frame has real fine detail that the half-size step would throw away.
 * Measured on real films: 1080p renders painted small and stretched score
 * 0.98–0.99; the same films after a GPU master score 0.97–0.98. It is a rough
 * guard, which is why the customer can overrule it ("force").
 */
export const SOFT_SSIM = 0.975;
export const MODEL = "realesr-animevideov3";

const FFMPEG_URL = "https://ffmpeg.org/download.html";
const ESRGAN_URL = "https://github.com/xinntao/Real-ESRGAN/releases";
const NODE_URL = "https://nodejs.org";

// ───────────────────────────── pure logic ─────────────────────────────

/** Flags and environment → settings. Never prints the token. */
export function parseArgs(argv, env = {}) {
  const o = {
    token: env.VIRAFOLD_TOKEN || "",
    site: env.VIRAFOLD_SITE || DEFAULT_SITE,
    work: env.VIRAFOLD_WORK || "",
    gpu: env.VIRAFOLD_GPU || "",
    once: false,
    check: false,
    help: false,
    unknown: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => (i + 1 < argv.length ? argv[++i] : "");
    if (a === "--token") o.token = val();
    else if (a === "--site") o.site = val();
    else if (a === "--work") o.work = val();
    else if (a === "--gpu") o.gpu = val();
    else if (a === "--once") o.once = true;
    else if (a === "--check") o.check = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else o.unknown.push(a);
  }
  o.token = String(o.token).trim();
  o.site = String(o.site).trim().replace(/\/+$/, "");
  return o;
}

/** Is this an address the helper may send the token to? https, or http on this computer only. */
export function siteProblem(site) {
  let u;
  try {
    u = new URL(site);
  } catch {
    return `"${site}" is not a web address. It should look like ${DEFAULT_SITE}`;
  }
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return null;
  return `The site address must start with https:// so your token travels encrypted (got "${site}").`;
}

/** "30000/1001" → {num, den, fps}. Null when it is not a usable rate. */
export function parseRate(s) {
  const m = /^(\d+)(?:\/(\d+))?$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2] ?? 1);
  if (!num || !den) return null;
  return { num, den, fps: num / den, text: den === 1 ? String(num) : `${num}/${den}` };
}

/**
 * How to sharpen a video of this size.
 *   direct     — up to 720p: upscale every frame x2, then fit to Full HD.
 *   roundtrip  — larger, up to Full HD: such a file is usually smaller footage
 *                stretched to fill the frame. Shrink each frame to half of
 *                Full HD (960x540) first, then upscale x2 back to 1920x1080.
 *   refuse     — bigger than Full HD: there is nothing to gain.
 * `target` is the finished size (the source's orientation); `pre` is the box
 * frames are shrunk into before upscaling (roundtrip only).
 */
export function decideMethod({ width, height }) {
  if (!(width > 0 && height > 0)) return { method: "refuse", reason: "This file has no picture." };
  const portrait = height > width;
  const target = portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long > 1920 || short > 1080) {
    return { method: "refuse", target, reason: `This video is ${width}x${height}, already larger than Full HD, so sharpening has nothing to add.` };
  }
  if (short <= 720 && long <= 1280) return { method: "direct", target, pre: null };
  return { method: "roundtrip", target, pre: { width: target.width / 2, height: target.height / 2 } };
}

/** Soft footage in a big frame (sharpening helps) or already sharp (it would not)? */
export function detailVerdict(ssim) {
  return ssim >= SOFT_SSIM ? "soft" : "sharp";
}

/** Split `total` frames into runs of at most `size`: [{index, start, count}]. */
export function planChunks(total, size = CHUNK_FRAMES) {
  const n = Math.max(0, Math.floor(total));
  const step = Math.max(1, Math.floor(size));
  const out = [];
  for (let start = 0, index = 0; start < n; start += step, index++) {
    out.push({ index, start, count: Math.min(step, n - start) });
  }
  return out;
}

/** The colour matrix a source was encoded with, as ffmpeg's scale filter names it. */
export function sourceMatrix(info) {
  const cs = String(info.colorSpace ?? "").toLowerCase();
  if (cs === "bt709") return "bt709";
  if (cs === "smpte170m" || cs === "bt470bg" || cs === "bt601") return "bt601";
  // Untagged: HD is BT.709 by convention, smaller pictures BT.601.
  return Math.min(info.width, info.height) >= 720 || Math.max(info.width, info.height) >= 1280 ? "bt709" : "bt601";
}

const sourceRange = (info) => (String(info.colorRange ?? "").toLowerCase() === "pc" ? "pc" : "tv");

/**
 * The filter that turns source frames into JPEGs for the upscaler. A JPEG is
 * full-range BT.601 by definition, and video is limited-range (BT.709 for HD):
 * the conversion is spelled out here so no player or tool has to guess.
 */
export function extractFilter(info, plan, exactRange = null) {
  const parts = [];
  if (exactRange) parts.push(`select='between(n\\,${exactRange.start}\\,${exactRange.start + exactRange.count - 1})'`);
  const conv = `in_color_matrix=${sourceMatrix(info)}:out_color_matrix=bt601:in_range=${sourceRange(info)}:out_range=pc`;
  if (plan.method === "roundtrip") {
    parts.push(
      `scale=${plan.pre.width}:${plan.pre.height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos:${conv}`
    );
  } else {
    parts.push(`scale=iw:ih:${conv}`);
  }
  parts.push("setsar=1", "format=yuvj444p");
  return parts.join(",");
}

/**
 * ffmpeg arguments: write frames [start, start+count) of the source as
 * numbered JPEGs. The quick way seeks to half a frame before the first one
 * wanted (right for constant-frame-rate video); `exact` picks frames by their
 * number instead — slower, right for any video.
 */
export function extractArgs({ source, info, plan, chunk, outDir, exact = false }) {
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
  if (!exact && chunk.start > 0) args.push("-ss", ((chunk.start - 0.5) / info.rate.fps).toFixed(6));
  args.push("-i", source, "-map", "0:v:0", "-an", "-sn", "-dn");
  args.push("-vf", extractFilter(info, plan, exact ? chunk : null));
  args.push("-fps_mode", "passthrough", "-frames:v", String(chunk.count));
  args.push("-c:v", "mjpeg", "-q:v", "2", "-start_number", "0", path.join(outDir, "%06d.jpg"));
  return args;
}

/** Real-ESRGAN arguments: every frame in a folder, x2, into another folder. */
export function upscaleArgs({ inDir, outDir, modelsDir, gpu = "" }) {
  const args = ["-i", inDir, "-o", outDir, "-n", MODEL, "-s", "2", "-f", "jpg"];
  if (modelsDir) args.push("-m", modelsDir);
  if (gpu !== "" && /^\d+$/.test(String(gpu))) args.push("-g", String(gpu));
  return args;
}

/**
 * ffmpeg arguments: upscaled JPEGs → one piece of the finished video. Frames
 * are fitted to the target size (bars only if the shape differs), converted
 * back from full-range BT.601 to limited-range BT.709 yuv420p and tagged so.
 */
export function encodeArgs({ inDir, info, plan, out }) {
  const { width: W, height: H } = plan.target;
  const vf = [
    `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos:in_color_matrix=bt601:out_color_matrix=bt709:in_range=pc:out_range=tv`,
    `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");
  const gop = String(Math.max(12, Math.round(info.rate.fps * 2)));
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-framerate", info.rate.text, "-start_number", "0", "-i", path.join(inDir, "%06d.jpg"),
    "-vf", vf,
    "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p",
    "-g", gop, "-bf", "2",
    "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-r", info.rate.text, "-an",
    out,
  ];
}

/** The concat list for the pieces, by file name (it sits in the same folder). */
export function concatList(names) {
  return names.map((n) => `file '${n.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

/** ffmpeg arguments: join the pieces and lay the source's sound under them, untouched. */
export function muxArgs({ list, source, out }) {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-f", "concat", "-safe", "0", "-i", list,
    "-i", source,
    "-map", "0:v:0", "-map", "1:a?",
    "-c", "copy", "-movflags", "+faststart",
    out,
  ];
}

/** ffprobe arguments for everything the helper needs to know about a video. */
export function probeArgs(file) {
  return [
    "-v", "error", "-count_packets",
    "-show_entries",
    "stream=codec_type,width,height,r_frame_rate,avg_frame_rate,nb_read_packets,color_space,color_range:format=duration",
    "-of", "json", file,
  ];
}

/** ffprobe's JSON → the facts the helper works from. Null when there is no picture. */
export function readProbe(json) {
  const streams = Array.isArray(json?.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === "video");
  if (!v || !v.width || !v.height) return null;
  const r = parseRate(v.r_frame_rate);
  const avg = parseRate(v.avg_frame_rate);
  const constant = Boolean(r && avg && Math.abs(r.fps - avg.fps) / r.fps < 0.01);
  const rate = constant ? r : avg ?? r;
  if (!rate) return null;
  return {
    width: Number(v.width),
    height: Number(v.height),
    rate,
    constantRate: constant,
    frames: Number(v.nb_read_packets ?? 0),
    duration: Number(json?.format?.duration ?? 0),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    colorSpace: v.color_space ?? "",
    colorRange: v.color_range ?? "",
  };
}

/** ffmpeg arguments to measure, on a short stretch, how much fine detail the frames carry. */
export function detailArgs({ source, info, plan, at }) {
  const { width: w, height: h } = plan.pre;
  const graph =
    `[0:v]split[a][b];` +
    `[b]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic,` +
    `scale=${info.width}:${info.height}:flags=bicubic[c];[a][c]ssim`;
  return ["-hide_banner", "-nostdin", "-ss", at.toFixed(3), "-i", source, "-frames:v", "8", "-an", "-filter_complex", graph, "-f", "null", "-"];
}

/** The luma SSIM out of ffmpeg's summary line, or null. Luma is where sharpness lives. */
export function parseSsim(text) {
  const m = /SSIM\s+Y:([0-9.]+)/.exec(String(text));
  return m ? Number(m[1]) : null;
}

/** Where in the video to take detail samples: five spots, away from the very ends. */
export function samplePoints(duration) {
  const d = Math.max(0, Number(duration) || 0);
  if (d < 2) return [0];
  return [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => Math.round(d * f * 1000) / 1000);
}

/** Does the finished file match the source? Null when it does; else what is wrong. */
export function resultProblem(src, out, plan, expectFrames) {
  if (!out) return "the finished file could not be read";
  if (out.width !== plan.target.width || out.height !== plan.target.height) {
    return `the finished file is ${out.width}x${out.height}, not ${plan.target.width}x${plan.target.height}`;
  }
  if (out.frames !== expectFrames) return `the finished file has ${out.frames} frames and the original has ${expectFrames}`;
  if (Math.abs(out.rate.fps - src.rate.fps) > 0.01) return `the frame rate changed (${out.rate.text} instead of ${src.rate.text})`;
  if (Math.abs(out.duration - src.duration) > 0.5) return `the length changed (${out.duration.toFixed(2)} s instead of ${src.duration.toFixed(2)} s)`;
  return null;
}

/** A job id as a folder name: only letters, digits, dash and underscore survive. */
export function safeName(id) {
  const s = String(id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  return s || null;
}

/** Is `child` strictly inside `root`? The only place the helper ever deletes. */
export function isInside(root, child) {
  const r = path.resolve(root);
  const c = path.resolve(child);
  return c !== r && c.startsWith(r + path.sep);
}

export function fmtBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(0, Math.round(n / 1024))} KB`;
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : m ? `${m} min` : `${s} s`;
}

// ───────────────────────────── running programs ─────────────────────────────

/** A problem the customer can act on; `kind` tells the loop what to do next. */
export class HelperError extends Error {
  /** @param {"auth"|"gone"|"retry"|"rejected"|"fatal"|"restart"} kind */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** Run a program to the end. Resolves {stdout, stderr}; rejects with the last lines of its output. */
export function run(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let p;
    try {
      p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      return reject(new Error(`could not start ${path.basename(cmd)}: ${e.message}`));
    }
    p.stdout.on("data", (d) => { stdout += d; if (stdout.length > 4e6) stdout = stdout.slice(-2e6); });
    p.stderr.on("data", (d) => { stderr += d; if (stderr.length > 2e5) stderr = stderr.slice(-1e5); });
    p.on("error", (e) => reject(new Error(`could not start ${path.basename(cmd)}: ${e.message}`)));
    p.on("close", (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" | ").slice(-400);
      reject(new Error(`${path.basename(cmd)} stopped with an error${tail ? `: ${tail}` : ` (code ${code})`}`));
    });
  });
}

/** Find a program beside this file (or one folder down), then on PATH. Looks only; runs nothing. */
export function findProgram(name, { beside, envPath = process.env.PATH ?? "", platform = process.platform } = {}) {
  const exts = platform === "win32" ? [".exe", ""] : [""];
  const dirs = [];
  if (beside) {
    dirs.push(beside);
    try {
      for (const e of fs.readdirSync(beside, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "virafold-sharpen-work") dirs.push(path.join(beside, e.name));
      }
    } catch { /* unreadable folder: PATH only */ }
  }
  for (const d of envPath.split(path.delimiter)) if (d) dirs.push(d);
  for (const d of dirs) {
    for (const x of exts) {
      const f = path.join(d, name + x);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch { /* not here */ }
    }
  }
  return null;
}

/** Locate ffmpeg, ffprobe and the upscaler. Returns {tools, missing[]} — `missing` are lines to print. */
export function locateTools({ beside, env = process.env } = {}) {
  const missing = [];
  const ffmpeg = findProgram("ffmpeg", { beside, envPath: env.PATH });
  const ffprobe = findProgram("ffprobe", { beside, envPath: env.PATH });
  if (!ffmpeg || !ffprobe) {
    missing.push(
      `${!ffmpeg && !ffprobe ? "ffmpeg and ffprobe were" : !ffmpeg ? "ffmpeg was" : "ffprobe was"} not found.`,
      `  Get them from the official site: ${FFMPEG_URL}`,
      "  (one download holds both). Put them on your PATH or in the same folder as this file."
    );
  }
  // A stand-in upscaler for testing the flow without a graphics card.
  const stub = env.VIRAFOLD_SHARPEN_UPSCALER || "";
  let upscaler = null;
  if (stub) {
    upscaler = /\.(mjs|cjs|js)$/i.test(stub) ? { cmd: process.execPath, pre: [stub], modelsDir: "" } : { cmd: stub, pre: [], modelsDir: "" };
  } else {
    const exe = findProgram("realesrgan-ncnn-vulkan", { beside, envPath: env.PATH });
    if (!exe) {
      missing.push(
        "realesrgan-ncnn-vulkan (Real-ESRGAN) was not found.",
        `  Get it from the official releases page: ${ESRGAN_URL}`,
        '  Choose the "realesrgan-ncnn-vulkan" zip for your system (Windows, macOS or Ubuntu), unzip it,',
        '  and put the folder next to this file or on your PATH. Keep its "models" folder beside the program.'
      );
    } else {
      const modelsDir = path.join(path.dirname(exe), "models");
      if (!fs.existsSync(path.join(modelsDir, `${MODEL}-x2.param`))) {
        missing.push(
          `Real-ESRGAN was found at ${exe}, but its model "${MODEL}-x2" is not beside it.`,
          `  The zip from ${ESRGAN_URL} has a "models" folder — keep it in the same folder as the program.`
        );
      } else {
        upscaler = { cmd: exe, pre: [], modelsDir };
      }
    }
  }
  return { tools: { ffmpeg, ffprobe, upscaler }, missing };
}

// ───────────────────────────── talking to Virafold ─────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The worker API as five calls. Everything the helper sends carries the token
 * in the Authorization header and nowhere else; it is never printed. Every
 * request refuses to follow a redirect (`redirect: "error"`), so the token can
 * never be carried to another address than the one you gave. A test passes
 * its own object with the same five methods instead.
 *
 * chunkBytes / minChunkBytes / retryWaitMs: the size of an upload part, the
 * smallest it may shrink to, and the pause after a broken one (tests make
 * them small).
 */
export function createHttpClient({
  site,
  token,
  fetchImpl = globalThis.fetch,
  chunkBytes = UPLOAD_CHUNK_BYTES,
  minChunkBytes = UPLOAD_MIN_CHUNK_BYTES,
  retryWaitMs = 3000,
}) {
  const base = `${site.replace(/\/+$/, "")}/api/sharpen/worker`;
  const auth = { Authorization: `Bearer ${token}` };

  /** Map a refusal to what the loop should do about it. */
  function refusal(status, body) {
    const msg = (body && typeof body.error === "string" && body.error) || `the site answered ${status}`;
    if (status === 401 || status === 403) return new HelperError("auth", msg);
    if (status === 410) return new HelperError("gone", msg);
    if (status === 413 || status === 422 || (status === 404 && body?.code === "source_missing") || (status === 409 && body?.code === "source_missing")) {
      return new HelperError("rejected", msg);
    }
    return new HelperError("retry", msg);
  }

  async function call(method, p, body) {
    let res;
    try {
      res = await fetchImpl(base + p, {
        method,
        redirect: "error",
        headers: body === undefined ? auth : { ...auth, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new HelperError("retry", `could not reach ${site} (${e?.cause?.code ?? e?.message ?? "network error"})`);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw refusal(res.status, json);
    return json ?? {};
  }

  return {
    /** → {job|null, gone} */
    next(resumeId) {
      return call("GET", `/next${resumeId ? `?resume=${encodeURIComponent(resumeId)}` : ""}`);
    },
    progress(jobId, p) {
      return call("POST", `/jobs/${encodeURIComponent(jobId)}/progress`, p);
    },
    fail(jobId, message) {
      return call("POST", `/jobs/${encodeURIComponent(jobId)}/fail`, { message });
    },

    /**
     * Download the job's video to `dest`. Carries on from a partial file
     * (`dest.part`) when the server still has the same version of the video.
     */
    async download(jobId, dest, onProgress = () => {}) {
      const part = `${dest}.part`;
      const tagFile = `${dest}.etag`;
      const url = `${base}/jobs/${encodeURIComponent(jobId)}/source`;
      let have = 0;
      try { have = fs.statSync(part).size; } catch { /* nothing yet */ }
      let tag = "";
      try { tag = fs.readFileSync(tagFile, "utf8").trim(); } catch { /* none */ }
      if (!tag) have = 0;
      const headers = { ...auth };
      if (have > 0) {
        headers.Range = `bytes=${have}-`;
        headers["If-Range"] = tag;
      }
      let res;
      try {
        res = await fetchImpl(url, { headers, redirect: "error" });
      } catch (e) {
        throw new HelperError("retry", `could not reach ${site} (${e?.cause?.code ?? e?.message ?? "network error"})`);
      }
      if (res.status === 416) {
        // Asked for bytes past the end: the partial file is not of this video.
        fs.rmSync(part, { force: true });
        fs.rmSync(tagFile, { force: true });
        throw new HelperError("retry", "the download had to start again");
      }
      if (!res.ok) throw refusal(res.status, await res.json().catch(() => null));
      const resumed = res.status === 206;
      if (!resumed) have = 0;
      const total = have + Number(res.headers.get("content-length") ?? 0);
      const newTag = res.headers.get("etag") ?? "";
      if (!resumed) fs.writeFileSync(tagFile, newTag);
      const fd = fs.openSync(part, resumed ? "a" : "w");
      let got = have;
      try {
        for await (const chunk of res.body) {
          fs.writeSync(fd, chunk);
          got += chunk.length;
          onProgress(got, total);
        }
      } catch (e) {
        throw new HelperError("retry", `the download broke off at ${fmtBytes(got)} (${e?.cause?.code ?? e?.message ?? "connection lost"})`);
      } finally {
        fs.closeSync(fd);
      }
      if (total && got !== total) throw new HelperError("retry", `the download stopped early at ${fmtBytes(got)} of ${fmtBytes(total)}`);
      fs.renameSync(part, dest);
      fs.rmSync(tagFile, { force: true });
      return got;
    },

    /**
     * Upload the finished file in parts, carrying on from wherever the site
     * already has it up to. `key` names THIS file (a new file gets a new key),
     * so parts of two different files are never joined. → {clipId, title}
     *
     *   1. ask the site how many bytes of this file it holds;
     *   2. send the next part, saying where in the file it starts — the site
     *      takes it only if that is exactly where its copy ends, and otherwise
     *      answers with how much it has, and the helper carries on from there;
     *   3. when every byte is there, tell the site so: it checks the video and
     *      puts it in the library.
     *
     * Only one part is ever in memory. A part that breaks off is not lost
     * work: the site keeps what arrived. On a line that keeps breaking the
     * parts get smaller.
     */
    async upload(jobId, file, onProgress = () => {}, { key } = {}) {
      if (!/^[a-f0-9]{16,64}$/.test(String(key ?? ""))) throw new HelperError("fatal", "The finished file had no upload name.");
      const size = fs.statSync(file).size;
      const route = `/jobs/${encodeURIComponent(jobId)}/result`;
      const mismatch = () => new HelperError("restart", "the site holds more of this file than there is of it");
      const held = async () => {
        const n = Number((await call("GET", `${route}?key=${key}`)).received) || 0;
        if (n > size) throw mismatch();
        return n;
      };
      let have = await held();
      // The site takes parts up to 32 MB; a part never shrinks below the floor.
      let part = Math.max(1, Math.min(chunkBytes, 32 * 1024 * 1024));
      const floor = Math.max(1, Math.min(minChunkBytes, part));
      const smaller = () => (part = Math.max(floor, Math.floor(part / 2)));
      let stumbles = 0;
      const stumble = async (why) => {
        if (++stumbles > 6) throw new HelperError("retry", `the upload broke off at ${fmtBytes(have)} of ${fmtBytes(size)} (${why})`);
        await sleep(retryWaitMs * stumbles);
      };
      onProgress(have, size);
      const fd = fs.openSync(file, "r");
      try {
        while (have < size) {
          const n = Math.min(part, size - have);
          const buf = Buffer.allocUnsafe(n);
          if (fs.readSync(fd, buf, 0, n, have) !== n) throw new HelperError("retry", "the finished file could not be read from the disk");
          let res;
          try {
            res = await fetchImpl(`${base}${route}?key=${key}&offset=${have}&total=${size}`, {
              method: "PUT",
              redirect: "error",
              headers: { ...auth, "Content-Type": "application/octet-stream" },
              body: buf,
            });
          } catch (e) {
            // The connection dropped part-way. Some of the part may have
            // arrived: ask, and send smaller parts from there.
            await stumble(e?.cause?.code ?? e?.message ?? "connection lost");
            smaller();
            have = await held();
            continue;
          }
          const json = await res.json().catch(() => null);
          if (res.ok) {
            const now = Number(json?.received);
            if (!(now > have)) throw new HelperError("retry", "the site did not take the part it was sent");
            if (now > size) throw mismatch();
            have = now;
            stumbles = 0;
            onProgress(have, size);
            continue;
          }
          // "You are not where I am": the site says how much it has (after a
          // restart there, that can be nothing at all) and the upload carries on from that byte.
          if ((res.status === 409 && json?.code === "offset") || (res.status === 400 && json?.code === "interrupted")) {
            await stumble("the site and the helper disagreed about how much had arrived");
            const now = Number(json?.received);
            if (!Number.isInteger(now) || now < 0) throw new HelperError("retry", "the site gave no usable answer about the upload");
            if (now > size) throw mismatch();
            have = now;
            continue;
          }
          // "Too large" that is not the site's own answer (it always says why,
          // in JSON) comes from something in between that takes smaller
          // requests only: send smaller parts rather than give the video up.
          if (res.status === 413 && !json?.code && part > floor) {
            smaller();
            continue;
          }
          throw refusal(res.status, json);
        }
      } finally {
        fs.closeSync(fd);
      }
      // All there: the site checks the video and puts it in the library.
      return call("POST", route, { key, total: size });
    },
  };
}

// ───────────────────────────── doing a job ─────────────────────────────

/** A new name for one finished file: 32 random hex characters. */
export function newUploadKey() {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The note left beside a finished, checked result.mp4: its size and its
 * upload name. A helper that is stopped during the upload finds it on the
 * next run and carries on with the SAME file under the SAME name — which is
 * what lets the upload continue instead of starting again. Null when there
 * is no note or the file is not the one it describes.
 */
export function readResultNote(note, result) {
  try {
    const j = JSON.parse(fs.readFileSync(note, "utf8"));
    if (!/^[a-f0-9]{16,64}$/.test(String(j.key)) || !(j.size > 0)) return null;
    return fs.statSync(result).size === j.size ? { key: j.key, size: j.size } : null;
  } catch {
    return null;
  }
}

function countFrames(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".jpg")).length;
  } catch {
    return 0;
  }
}

function rmInside(root, target) {
  if (!isInside(root, target)) throw new Error(`refusing to delete outside the work folder: ${target}`);
  fs.rmSync(target, { recursive: true, force: true });
}

async function probe(tools, file) {
  const { stdout } = await run(tools.ffprobe, probeArgs(file));
  return readProbe(JSON.parse(stdout));
}

/** Average luma SSIM between the video and its half-size round trip, over a few short samples. */
export async function measureDetail(tools, source, info, plan) {
  const got = [];
  for (const at of samplePoints(info.duration)) {
    try {
      const { stderr } = await run(tools.ffmpeg, detailArgs({ source, info, plan, at }));
      const v = parseSsim(stderr);
      if (v !== null) got.push(v);
    } catch { /* a sample that cannot be read is skipped */ }
  }
  return got.length ? got.reduce((a, b) => a + b, 0) / got.length : null;
}

/**
 * Sharpen one video, start to finish. Every step leaves files a later run can
 * pick up from: the download resumes, finished pieces are kept, and only the
 * piece that was in progress is redone.
 *
 * ctx: {client, tools, workRoot, log, gpu?, chunkFrames?, uploadTries?, uploadWaitMs?}
 * Throws HelperError("gone"|"auth"|"retry"|"rejected") for the loop to act on,
 * and HelperError("fatal") when this video cannot be sharpened (the message is
 * for the customer).
 */
export async function processJob(job, ctx) {
  const { client, tools, workRoot, log } = ctx;
  const name = safeName(job.id);
  if (!name) throw new HelperError("fatal", "The job had no usable id.");
  const dir = path.join(workRoot, name);
  if (!isInside(workRoot, dir)) throw new HelperError("fatal", "The job id does not make a safe folder name.");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id: job.id, title: job.title }));
  const tell = (p) => client.progress(job.id, p).catch((e) => {
    if (e instanceof HelperError && (e.kind === "gone" || e.kind === "auth")) throw e;
    /* a missed progress note is not worth stopping for */
  });

  // 0. already sharpened on an earlier run, and only the upload was left?
  const result = path.join(dir, "result.mp4");
  const note = path.join(dir, "result.json");
  let ready = readResultNote(note, result);
  let parts = null;
  if (ready) log(`"${job.title}" was already sharpened on an earlier run — carrying on with the upload.`);
  else {
    // 1. the video
    const source = path.join(dir, "source.mp4");
    if (!fs.existsSync(source)) {
      log(`Downloading "${job.title}"${job.bytes ? ` (${fmtBytes(job.bytes)})` : ""} …`);
      await tell({ note: "downloading" });
      let lastLog = 0;
      for (let attempt = 1; ; attempt++) {
        try {
          await client.download(job.id, source, (got, total) => {
            if (Date.now() - lastLog > 5000) {
              lastLog = Date.now();
              log(`  downloaded ${fmtBytes(got)}${total ? ` of ${fmtBytes(total)}` : ""}`);
            }
          });
          break;
        } catch (e) {
          if (!(e instanceof HelperError) || e.kind !== "retry" || attempt >= 8) throw e;
          log(`  ${e.message} — carrying on in ${attempt * 5} s`);
          await sleep(attempt * 5000);
        }
      }
    }

    // 2. what it is, and how to treat it
    const info = await probe(tools, source);
    if (!info) throw new HelperError("fatal", "The downloaded file has no picture in it.");
    const plan = decideMethod(info);
    if (plan.method === "refuse") throw new HelperError("fatal", plan.reason);
    if (!info.frames) throw new HelperError("fatal", "The video's frames could not be counted.");
    log(`"${job.title}": ${info.width}x${info.height}, ${info.rate.fps.toFixed(2)} frames a second, ${info.frames} frames (${fmtTime(info.duration)}).`);
    if (plan.method === "roundtrip") {
      const marker = path.join(dir, "detail.json");
      let ssim = null;
      try { ssim = JSON.parse(fs.readFileSync(marker, "utf8")).ssim; } catch { /* not measured yet */ }
      if (ssim === null) {
        ssim = await measureDetail(tools, source, info, plan);
        fs.writeFileSync(marker, JSON.stringify({ ssim }));
      }
      if (ssim !== null && detailVerdict(ssim) === "sharp" && !job.force) {
        throw new HelperError(
          "fatal",
          `This video is already sharp at ${info.width}x${info.height} (detail score ${ssim.toFixed(3)}; soft footage scores ${SOFT_SSIM} or more). Sharpening works by rebuilding the picture from half that size, which would lose real detail here, so it was left alone. To try anyway, tick "Sharpen even if it is already sharp" and start it again.`
        );
      }
      log(`  Method: shrink to ${plan.pre.width}x${plan.pre.height}, then upscale x2 to ${plan.target.width}x${plan.target.height}${ssim !== null ? ` (detail score ${ssim.toFixed(3)})` : ""}.`);
    } else {
      log(`  Method: upscale x2, then fit to ${plan.target.width}x${plan.target.height}.`);
    }

    // 3. frames → sharper frames → pieces of video, a chunk at a time
    const chunks = planChunks(info.frames, ctx.chunkFrames ?? CHUNK_FRAMES);
    const segName = (c) => `piece-${String(c.index).padStart(5, "0")}.mp4`;
    let framesOut = 0;
    let workedMs = 0;
    let workedFrames = 0;
    const pieces = [];
    for (const chunk of chunks) {
      const seg = path.join(dir, segName(chunk));
      const last = chunk.index === chunks.length - 1;
      if (fs.existsSync(seg)) {
        const had = await probe(tools, seg).catch(() => null);
        if (had && had.frames > 0 && (had.frames === chunk.count || last)) {
          framesOut += had.frames;
          pieces.push(segName(chunk));
          continue;
        }
        fs.rmSync(seg, { force: true });
      }
      const t0 = Date.now();
      const cdir = path.join(dir, `chunk-${String(chunk.index).padStart(5, "0")}`);
      const inDir = path.join(cdir, "in");
      const outDir = path.join(cdir, "out");
      rmInside(workRoot, cdir);
      fs.mkdirSync(inDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });

      // frames out of the video — the quick way first, by frame number if the count comes out wrong
      let got = 0;
      if (info.constantRate) {
        await run(tools.ffmpeg, extractArgs({ source, info, plan, chunk, outDir: inDir }));
        got = countFrames(inDir);
      }
      if (got !== chunk.count) {
        rmInside(workRoot, inDir);
        fs.mkdirSync(inDir, { recursive: true });
        await run(tools.ffmpeg, extractArgs({ source, info, plan, chunk, outDir: inDir, exact: true }));
        got = countFrames(inDir);
      }
      if (got !== chunk.count && !(last && got < chunk.count)) {
        throw new Error(`frames ${chunk.start}–${chunk.start + chunk.count - 1} could not be read out of the video (got ${got} of ${chunk.count})`);
      }
      if (got === 0) {
        rmInside(workRoot, cdir);
        continue; // the video ended a few frames short of its own count
      }

      // the graphics-card step
      await run(tools.upscaler.cmd, [...tools.upscaler.pre, ...upscaleArgs({ inDir, outDir, modelsDir: tools.upscaler.modelsDir, gpu: ctx.gpu ?? "" })]);
      const up = countFrames(outDir);
      if (up !== got) throw new Error(`the upscaler returned ${up} of ${got} frames`);

      // sharper frames → a piece of video; it only gets its real name once it is whole
      const tmpSeg = path.join(dir, `piece-${String(chunk.index).padStart(5, "0")}.tmp.mp4`);
      await run(tools.ffmpeg, encodeArgs({ inDir: outDir, info, plan, out: tmpSeg }));
      const made = await probe(tools, tmpSeg);
      if (!made || made.frames !== got) throw new Error(`a piece of the video came out with ${made?.frames ?? 0} frames instead of ${got}`);
      fs.renameSync(tmpSeg, seg);
      rmInside(workRoot, cdir);
      framesOut += got;
      pieces.push(segName(chunk));

      workedMs += Date.now() - t0;
      workedFrames += got;
      const left = info.frames - (chunk.start + chunk.count);
      const eta = workedFrames ? (workedMs / workedFrames) * left / 1000 : 0;
      log(`  sharpened ${chunk.start + got} of ${info.frames} frames (${Math.round(((chunk.start + got) / info.frames) * 100)}%)${left > 0 ? ` — about ${fmtTime(eta)} to go` : ""}`);
      await tell({ done: chunk.index + 1, total: chunks.length, note: "sharpening" });
    }
    if (!pieces.length) throw new HelperError("fatal", "No frames could be read out of this video.");

    // 4. one file, with the original sound
    fs.rmSync(note, { force: true });
    const list = path.join(dir, "pieces.txt");
    fs.writeFileSync(list, concatList(pieces));
    await run(tools.ffmpeg, muxArgs({ list, source, out: result }));
    const out = await probe(tools, result);
    const problem = resultProblem(info, out, plan, framesOut);
    if (problem) throw new Error(`the finished video did not pass its check: ${problem}`);
    const made = fs.statSync(result).size;
    if (made > MAX_RESULT_BYTES) {
      throw new HelperError("fatal", `The sharpened video came to ${fmtBytes(made)}, more than the 4 GB the site accepts. Nothing was uploaded.`);
    }
    // The finished file gets its upload name, kept beside it: from here on a
    // restart goes straight to the upload and carries on with this same file.
    ready = { key: newUploadKey(), size: made };
    fs.writeFileSync(note, JSON.stringify(ready));
    parts = chunks.length;
  }

  // 5. hand it in — in parts, carrying on from wherever the site has it up to
  const size = ready.size;
  log(`  Uploading the sharpened video (${fmtBytes(size)}) …`);
  await tell(parts === null ? { note: "uploading" } : { done: parts, total: parts, note: "uploading" });
  let lastLog = 0;
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await client.upload(
        job.id,
        result,
        (sent, total) => {
          if (Date.now() - lastLog > 5000) {
            lastLog = Date.now();
            log(`  uploaded ${fmtBytes(sent)} of ${fmtBytes(total)}`);
          }
        },
        { key: ready.key }
      );
      break;
    } catch (e) {
      if (e instanceof HelperError && e.kind === "restart") {
        // The site's copy is not of this file. Put the file together again
        // under a new name on the next run, and send that from the start.
        fs.rmSync(note, { force: true });
        fs.rmSync(result, { force: true });
        throw new HelperError("retry", "the upload has to start again from the beginning");
      }
      if (!(e instanceof HelperError) || e.kind !== "retry" || attempt >= (ctx.uploadTries ?? 5)) throw e;
      const wait = attempt * (ctx.uploadWaitMs ?? 15000);
      log(`  ${e.message} — carrying on with the upload in ${Math.round(wait / 1000)} s`);
      await sleep(wait);
    }
  }
  rmInside(workRoot, dir);
  log(`Done: "${res?.title ?? `${job.title} (sharpened)`}" is in your library.`);
  return res;
}

/** How many times this job has failed on this computer (kept beside its files). */
function bumpTries(dir) {
  const f = path.join(dir, "tries.json");
  let n = 0;
  try { n = Number(JSON.parse(fs.readFileSync(f, "utf8")).n) || 0; } catch { /* first */ }
  n++;
  try { fs.writeFileSync(f, JSON.stringify({ n })); } catch { /* the folder may be gone */ }
  return n;
}

/**
 * One job with its endings handled: finished, cancelled, refused by the site,
 * cannot be sharpened (the site is told why), or interrupted (kept for later).
 * Returns "done" | "dropped" | "later"; throws only HelperError("auth").
 */
export async function handleJob(job, ctx) {
  const { client, workRoot, log } = ctx;
  const dir = path.join(workRoot, safeName(job.id) ?? "_");
  const drop = () => {
    try { if (isInside(workRoot, dir)) rmInside(workRoot, dir); } catch { /* leave it */ }
  };
  try {
    await processJob(job, ctx);
    return "done";
  } catch (e) {
    if (e instanceof HelperError && e.kind === "auth") throw e;
    if (e instanceof HelperError && e.kind === "gone") {
      log(`"${job.title}" was cancelled or already finished on the site — its working files are removed.`);
      drop();
      return "dropped";
    }
    if (e instanceof HelperError && e.kind === "rejected") {
      log(`The site did not accept "${job.title}": ${e.message}`);
      await client.fail(job.id, `${e.message} Nothing was added to your library.`).catch(() => {});
      drop();
      return "dropped";
    }
    if (e instanceof HelperError && e.kind === "retry") {
      log(`"${job.title}" is paused: ${e.message}. Its files are kept; it carries on when the connection is back.`);
      return "later";
    }
    const fatal = e instanceof HelperError && e.kind === "fatal";
    const tries = fatal ? 99 : bumpTries(dir);
    if (!fatal && tries < 2) {
      log(`A step failed for "${job.title}": ${e.message}. Trying that step once more.`);
      return "later";
    }
    const message = fatal
      ? e.message
      : `The helper on your computer could not sharpen this video: ${e.message}. Check that your graphics driver is up to date and that the disk is not full, then start Sharpen again.`;
    log(fatal ? e.message : `Giving up on "${job.title}": ${e.message}`);
    await client.fail(job.id, message).catch(() => {});
    drop();
    return "dropped";
  }
}

/**
 * The helper's whole life: first carry on with anything left in the work
 * folder, then keep asking the site for the next video. `once` stops when
 * nothing is waiting. `shouldStop` lets a test end the loop.
 */
export async function runLoop(ctx, { once = false, pollMs = 30000, shouldStop = () => false } = {}) {
  const { client, workRoot, log } = ctx;
  fs.mkdirSync(workRoot, { recursive: true });
  let idleSaid = false;
  let wait = 0;
  let setbacks = 0;
  for (;;) {
    if (shouldStop()) return;
    if (wait) await sleep(wait);
    wait = 0;
    try {
      // Unfinished videos from an earlier run come first.
      let job = null;
      for (const e of fs.readdirSync(workRoot, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const d = path.join(workRoot, e.name);
        let saved = null;
        try { saved = JSON.parse(fs.readFileSync(path.join(d, "job.json"), "utf8")); } catch { /* not one of ours */ }
        if (!saved?.id || safeName(saved.id) !== e.name) continue;
        const r = await client.next(saved.id);
        if (r.job) {
          log(`Carrying on with "${r.job.title}".`);
          job = r.job;
          break;
        }
        if (r.gone) {
          log(`"${saved.title ?? saved.id}" is no longer waiting on the site — its working files are removed.`);
          rmInside(workRoot, d);
        }
      }
      if (!job) job = (await client.next()).job ?? null;
      if (!job) {
        if (once) {
          log("Nothing is waiting. Done.");
          return;
        }
        if (!idleSaid) log('Waiting for a video. Press "Sharpen" on one in Finishing tools; leave this window open.');
        idleSaid = true;
        wait = pollMs;
        continue;
      }
      idleSaid = false;
      const how = await handleJob(job, ctx);
      if (how === "later") {
        if (once && ++setbacks >= 3) {
          log("Stopped with a video unfinished. Run the helper again to carry on.");
          return;
        }
        wait = Math.min(pollMs, 60000);
      }
    } catch (e) {
      if (e instanceof HelperError && e.kind === "auth") throw e;
      if (once) throw e;
      log(`${e.message}. Trying again in a minute.`);
      wait = Math.max(pollMs, 60000);
    }
  }
}

// ───────────────────────────── the program ─────────────────────────────

const USAGE = `Virafold Sharpen helper

  node virafold-sharpen.mjs --token <your helper token>

  --token <t>   helper token from Finishing tools → Sharpen   (or env VIRAFOLD_TOKEN)
  --site <url>  site address, default ${DEFAULT_SITE}          (or env VIRAFOLD_SITE)
  --work <dir>  working folder, default ./virafold-sharpen-work
  --gpu <n>     graphics card number for Real-ESRGAN (default: its own choice)
  --once        do the videos that are waiting, then stop
  --check       only check that the needed programs are found
`;

export async function main(argv = process.argv.slice(2), env = process.env) {
  const out = (s) => process.stdout.write(`${s}\n`);
  const log = (s) => out(`[${new Date().toLocaleTimeString()}] ${s}`);
  const o = parseArgs(argv, env);
  if (o.help) {
    out(USAGE);
    return 0;
  }
  if (o.unknown.length) {
    out(`Not understood: ${o.unknown.join(" ")}\n\n${USAGE}`);
    return 2;
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) {
    out(`This helper needs Node 20 or newer; this is Node ${process.versions.node}. Get the current version from ${NODE_URL}`);
    return 2;
  }
  const beside = path.dirname(fileURLToPath(import.meta.url));
  const { tools, missing } = locateTools({ beside, env });
  if (missing.length) {
    out("Before the helper can start, this computer needs:\n");
    for (const line of missing) out(line);
    out("\nThe helper does not download or install anything itself. Install the above, then run it again.");
    return 2;
  }
  out(`ffmpeg:      ${tools.ffmpeg}`);
  out(`ffprobe:     ${tools.ffprobe}`);
  out(`Real-ESRGAN: ${tools.upscaler.pre[0] ?? tools.upscaler.cmd}`);
  if (o.check) {
    out("\nEverything needed was found.");
    return 0;
  }
  if (!o.token) {
    out("\nNo helper token given. Make one under Finishing tools → Sharpen, then run:\n  node virafold-sharpen.mjs --token <your helper token>");
    return 2;
  }
  const bad = siteProblem(o.site);
  if (bad) {
    out(`\n${bad}`);
    return 2;
  }
  const workRoot = path.resolve(o.work || path.join(process.cwd(), "virafold-sharpen-work"));
  fs.mkdirSync(workRoot, { recursive: true });
  out(`Site:        ${o.site}`);
  out(`Work folder: ${workRoot}`);
  try {
    const s = fs.statfsSync(workRoot);
    const free = Number(s.bavail) * Number(s.bsize);
    out(`Free disk:   ${fmtBytes(free)}${free < 5 * 1024 ** 3 ? "  — this is little; a long video needs several GB while it works" : ""}`);
  } catch { /* not every system reports it */ }
  out("");
  const client = createHttpClient({ site: o.site, token: o.token });
  try {
    await runLoop({ client, tools, workRoot, log, gpu: o.gpu }, { once: o.once });
    return 0;
  } catch (e) {
    if (e instanceof HelperError && e.kind === "auth") {
      out(`\nThe site refused this helper token: ${e.message}`);
      return 3;
    }
    out(`\nStopped: ${e?.message ?? e}`);
    return 1;
  }
}

const runDirectly = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (runDirectly) {
  process.on("SIGINT", () => {
    process.stdout.write("\nStopped. Run the helper again to carry on where it left off.\n");
    process.exit(130);
  });
  main().then((code) => process.exit(code));
}
