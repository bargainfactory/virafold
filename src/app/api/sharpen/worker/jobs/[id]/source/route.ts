import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getClip } from "@/lib/server/db";
import { heldJob, workerAuth } from "@/lib/server/finish/sharpen";

export const dynamic = "force-dynamic";

const GONE = { error: "This job is no longer open.", code: "gone" };

/**
 * The video a helper is to sharpen, streamed with Range support so a broken
 * download carries on where it stopped. Reached only through a job the token's
 * own user owns: the job names the video, the helper never does.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = workerAuth(req, "source", 120);
  if (who instanceof NextResponse) return who;
  const { id } = await params;
  const job = heldJob(who.email, id);
  if (!job || !job.clipId) return NextResponse.json(GONE, { status: 410 });
  const clip = getClip(who.email, job.clipId);
  if (!clip?.outputPath) return NextResponse.json({ error: "The original video is no longer in the library.", code: "source_missing" }, { status: 404 });

  // Open first, then measure THAT file (same reasoning as clips/[id]/file).
  const abs = path.join(process.cwd(), clip.outputPath);
  let fd: number;
  try {
    fd = fs.openSync(abs, "r");
  } catch {
    return NextResponse.json({ error: "The original video's file is missing on the server.", code: "source_missing" }, { status: 404 });
  }
  let streaming = false;
  try {
    const st = fs.fstatSync(fd);
    const size = st.size;
    const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const common = {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      ETag: etag,
    };
    const rangeHeader = req.headers.get("range");
    const ifRange = req.headers.get("if-range");
    // A range asked against an older version of the film gets the whole new film.
    const m = !ifRange || ifRange === etag ? rangeHeader?.match(/bytes=(\d+)-(\d*)/) : null;
    if (m) {
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
      if (start >= size || start > end) {
        return new NextResponse(null, { status: 416, headers: { ...common, "Content-Range": `bytes */${size}` } });
      }
      const stream = Readable.toWeb(fs.createReadStream(abs, { fd, start, end, autoClose: true })) as ReadableStream;
      streaming = true;
      return new NextResponse(stream, {
        status: 206,
        headers: { ...common, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` },
      });
    }
    if (size === 0) return new NextResponse(null, { status: 200, headers: { ...common, "Content-Length": "0" } });
    const stream = Readable.toWeb(fs.createReadStream(abs, { fd, start: 0, end: size - 1, autoClose: true })) as ReadableStream;
    streaming = true;
    return new NextResponse(stream, { headers: { ...common, "Content-Length": String(size) } });
  } finally {
    if (!streaming) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}
