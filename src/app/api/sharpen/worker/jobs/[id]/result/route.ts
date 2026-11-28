import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getClip, insertNotification, updateSideJob } from "@/lib/server/db";
import {
  freeBytes,
  heldJob,
  insertSharpenedClip,
  probeVideo,
  RENDERS_DIR,
  SHARPEN_TMP_DIR,
  sharpenJobOpen,
  uploadLedger,
  workerAuth,
} from "@/lib/server/finish/sharpen";
import {
  chunkProblem,
  partFile,
  partSize,
  removeParts,
  resultProblem,
  SHARPEN_CHUNK_BYTES,
  SHARPEN_MAX_BYTES,
  SHARPEN_SPACE_FLOOR,
} from "@/lib/server/finish/sharpen-core";

export const dynamic = "force-dynamic";

/**
 * A helper hands in the sharpened video — in PARTS, because a file of
 * gigabytes sent as one request is cut by any timeout on the way (Node ends
 * a request after five minutes), and the helper would then send it again for
 * ever.
 *
 *   GET  ?key=K                      how many bytes of file K the server holds
 *   PUT  ?key=K&offset=N&total=T     one part (at most 32 MB); appended only when
 *                                    N is exactly where the server's copy ends,
 *                                    otherwise 409 {code:"offset", received}
 *   POST {key, total}                "that was all of it": the file is checked
 *                                    and becomes a video in the library
 *
 * K is the helper's own name for one finished file, so the parts of two
 * different files are never joined. Parts go straight to disk as they arrive
 * — never held in memory — and stop at 4 GB. Only after the file has passed
 * its checks (an MP4, a picture, Full HD, the original's length) does it
 * become a NEW video in the library, titled "<title> (sharpened)". The
 * original file and row are not touched.
 */

declare global {
  // Jobs with a part being written or a file being checked: a second request
  // for the same job in that moment is refused.
  var __virafoldSharpenUploads: Set<string> | undefined;
}

const GONE = { error: "This job is no longer open.", code: "gone" };
const BUSY = { error: "This job is already being uploaded.", code: "busy" };
const NO_SPACE = { error: "The server is short of space just now. The helper will try again later.", code: "no_space" };

function rm(file: string) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* best-effort */
  }
}

/** Drop everything the server holds of this job's upload: its half-uploaded files and its reserved room. */
function forget(jobId: string) {
  removeParts(SHARPEN_TMP_DIR, jobId);
  uploadLedger().release(jobId);
}

/** How much of this file the server already holds — what a (re)started helper asks first. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = workerAuth(req, "result-status", 60);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const job = heldJob(who.email, id);
  if (!job || !job.clipId) return NextResponse.json(GONE, { status: 410 });
  const file = partFile(SHARPEN_TMP_DIR, job.id, req.nextUrl.searchParams.get("key") ?? "");
  if (!file) return NextResponse.json({ error: "The upload did not name its file.", code: "bad_request" }, { status: 400 });
  return NextResponse.json(
    { received: partSize(file), chunkBytes: SHARPEN_CHUNK_BYTES, maxBytes: SHARPEN_MAX_BYTES },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** One part of the file. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // 4 GB in 16 MB parts is 256 requests; a fast line sends several a second.
  const who = workerAuth(req, "result-part", 600);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const job = heldJob(who.email, id);
  if (!job || !job.clipId) return NextResponse.json(GONE, { status: 410 });
  if (!req.body) return NextResponse.json({ error: "No file was sent." }, { status: 400 });

  const q = req.nextUrl.searchParams;
  const key = q.get("key") ?? "";
  const file = partFile(SHARPEN_TMP_DIR, job.id, key);
  if (!file) return NextResponse.json({ error: "The upload did not name its file.", code: "bad_request" }, { status: 400 });
  const offset = Number(q.get("offset") ?? NaN);
  const total = Number(q.get("total") ?? NaN);
  // A part with no stated length is refused, not assumed small.
  const length = Number(req.headers.get("content-length") ?? NaN);

  const uploads = (globalThis.__virafoldSharpenUploads ??= new Set<string>());
  if (uploads.has(job.id)) return NextResponse.json(BUSY, { status: 409 });
  uploads.add(job.id);
  try {
    fs.mkdirSync(SHARPEN_TMP_DIR, { recursive: true });
    // A new file replaces whatever was half-uploaded of an older one.
    removeParts(SHARPEN_TMP_DIR, job.id, key);
    const size = partSize(file);
    const problem = chunkProblem({ offset, total, length, size });
    if (problem) {
      const { status, ...body } = problem;
      return NextResponse.json(body, { status });
    }

    // Room for what this upload has still to send, on top of what every other
    // upload in progress has been promised, plus a margin — so uploads can
    // never, between them, fill the disk a render is writing to. And one
    // upload at a time for one user.
    const ledger = uploadLedger();
    const now = Date.now();
    ledger.prune(now, sharpenJobOpen);
    const refused = ledger.admit(job.id, who.email, total - size, freeBytes(), now);
    if (refused === "busy_user") {
      return NextResponse.json(
        { error: "Another of your videos is being uploaded right now. This one follows when it is done.", code: "busy" },
        { status: 409 }
      );
    }
    if (refused === "no_space") return NextResponse.json(NO_SPACE, { status: 507 });

    let seen = 0;
    let sinceCheck = 0;
    let lowDisk = false;
    let overrun = false;
    let broke = false;
    const fh = await fs.promises.open(file, "a");
    try {
      const body = Readable.fromWeb(req.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>);
      for await (const chunk of body as AsyncIterable<Buffer>) {
        if (seen + chunk.length > length) {
          overrun = true;
          break;
        }
        await fh.write(chunk);
        seen += chunk.length;
        sinceCheck += chunk.length;
        // The disk is shared with a render that may be filling it as we write:
        // look again every few megabytes, and stop while there is still room.
        if (sinceCheck >= 4 * 1024 * 1024) {
          sinceCheck = 0;
          const free = freeBytes();
          if (free !== null && free < SHARPEN_SPACE_FLOOR) {
            lowDisk = true;
            break;
          }
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOSPC") lowDisk = true;
      else broke = true;
    } finally {
      await fh.close().catch(() => {});
    }
    if (overrun) {
      // More bytes than the part declared: none of it is trusted.
      try {
        fs.truncateSync(file, offset);
      } catch {
        rm(file);
      }
    }
    // What is on disk is always a true beginning of the file (parts arrive in
    // order and are only ever appended), so a part cut short is kept and the
    // helper carries on from where it stopped.
    const received = partSize(file);
    ledger.advance(job.id, total - received, Date.now());
    if (lowDisk) return NextResponse.json({ ...NO_SPACE, received }, { status: 507 });
    if (overrun || broke || seen !== length) {
      return NextResponse.json(
        { error: "The upload broke off before this part finished. The helper carries on from where it stopped.", code: "interrupted", received },
        { status: 400 }
      );
    }
    return NextResponse.json({ received, total });
  } finally {
    uploads.delete(job.id);
  }
}

/** "That was all of it": check the file and put it in the library. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = workerAuth(req, "result", 6);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const gone = () => NextResponse.json(GONE, { status: 410 });
  const job = heldJob(who.email, id);
  if (!job || !job.clipId) return gone();
  let b: Record<string, unknown> = {};
  try {
    b = ((await req.json()) ?? {}) as Record<string, unknown>;
  } catch {
    /* refused below */
  }
  const key = typeof b.key === "string" ? b.key : "";
  const total = Number(b.total ?? NaN);
  const tmp = partFile(SHARPEN_TMP_DIR, job.id, key);
  if (!tmp || !Number.isInteger(total) || total < 1) {
    return NextResponse.json({ error: "The upload did not name its file.", code: "bad_request" }, { status: 400 });
  }

  const uploads = (globalThis.__virafoldSharpenUploads ??= new Set<string>());
  if (uploads.has(job.id)) return NextResponse.json(BUSY, { status: 409 });
  uploads.add(job.id);
  // The new video's file, once it has its final name — removed again on any
  // path that does not end with the video in the library.
  let dest: string | null = null;
  let installed = false;
  try {
    const seen = partSize(tmp);
    if (seen > SHARPEN_MAX_BYTES || total > SHARPEN_MAX_BYTES) {
      forget(job.id);
      return NextResponse.json({ error: "The sharpened file is larger than 4 GB.", code: "too_large" }, { status: 413 });
    }
    if (seen !== total) {
      // Not all there (or more than the helper says it sent): it can carry on, or start this file again.
      if (seen > total) forget(job.id);
      return NextResponse.json(
        { error: "The upload arrived incomplete. The helper will send the rest.", code: "incomplete", received: seen > total ? 0 : seen },
        { status: 409 }
      );
    }

    // What it must match: the original, measured now.
    const clip = getClip(who.email, job.clipId);
    const srcAbs = clip?.outputPath ? path.join(process.cwd(), clip.outputPath) : null;
    if (!clip || !srcAbs || !fs.existsSync(srcAbs)) {
      forget(job.id);
      updateSideJob(job.id, { status: "failed", error: "The original video was deleted while it was being sharpened, so there is nothing to put the sharpened copy beside." });
      return NextResponse.json({ error: "The original video is no longer in the library.", code: "source_missing" }, { status: 409 });
    }
    // Both are opened as MP4 and nothing else (probeVideo): the upload is a
    // stranger's file until it has passed this.
    const [src, out] = await Promise.all([probeVideo(srcAbs), probeVideo(tmp)]);
    if (!src) {
      // Ours to sort out, not the helper's: the upload is kept, and the helper only has to ask again.
      return NextResponse.json({ error: "The server could not read the original just now. The helper will try again.", code: "retry" }, { status: 503 });
    }
    const problem = out ? resultProblem(src, out) : "The uploaded file is not a video the server can read.";
    if (problem) {
      forget(job.id);
      updateSideJob(job.id, { status: "failed", error: `${problem} Nothing was added to your library. Start Sharpen again; if it happens twice, tell support.` });
      return NextResponse.json({ error: problem, code: "rejected" }, { status: 422 });
    }
    // Cancelled while it was uploading? Then nothing is added.
    if (!heldJob(who.email, job.id)) {
      forget(job.id);
      return gone();
    }

    const newId = `sh-${randomUUID()}`;
    const rel = path.join("data", "renders", `${newId}.mp4`);
    dest = path.join(RENDERS_DIR, `${newId}.mp4`);
    fs.mkdirSync(RENDERS_DIR, { recursive: true });
    try {
      fs.renameSync(tmp, dest);
    } catch {
      // A different volume: copy, then drop the temporary file. A copy that
      // fails (the disk filled) leaves neither a half-written video nor the
      // upload behind — the room is worth more than the resend.
      try {
        await fs.promises.copyFile(tmp, dest, fs.constants.COPYFILE_EXCL);
      } catch (e) {
        console.error(`[sharpen] ${job.id}: could not move the upload into the library:`, e);
        rm(dest);
        dest = null;
        forget(job.id);
        return NextResponse.json(NO_SPACE, { status: 507 });
      }
      rm(tmp);
    }
    const title = `${clip.title} (sharpened)`.slice(0, 200);
    if (!insertSharpenedClip(who.email, clip.id, newId, title, rel)) {
      forget(job.id);
      updateSideJob(job.id, { status: "failed", error: "The original video was deleted while it was being sharpened." });
      return NextResponse.json({ error: "The original video is no longer in the library.", code: "source_missing" }, { status: 409 });
    }
    installed = true;
    forget(job.id);
    updateSideJob(job.id, {
      status: "done",
      error: null,
      progress: null,
      result: { clipId: newId, title, width: out!.width, height: out!.height, bytes: seen, summary: `"${title}" is in your library, beside the original.` },
    });
    try {
      insertNotification(who.email, {
        id: `n-${job.id}`,
        title: "Your sharpened video is ready",
        message: `"${title}" is in your library, beside the original.`,
        time: new Date().toISOString(),
        read: false,
        type: "success",
      });
    } catch {
      /* a missed notification never fails the job */
    }
    return NextResponse.json({ ok: true, clipId: newId, title }, { status: 201 });
  } finally {
    if (dest && !installed) rm(dest);
    uploads.delete(job.id);
  }
}
