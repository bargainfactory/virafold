import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getSessionUser } from "@/lib/server/auth";
import { getClip } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** Serve the rendered clip: inline for the <video> preview, attachment with
 *  ?download=1. Streams rather than buffering — clips can be tens of MB. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip?.outputPath) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const abs = path.join(process.cwd(), clip.outputPath);
  if (!fs.existsSync(abs)) {
    return NextResponse.json({ error: "Rendered file is missing" }, { status: 404 });
  }
  const size = fs.statSync(abs).size;
  const download = req.nextUrl.searchParams.get("download") === "1";
  const safeName = `${clip.title.replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 60) || "clip"}.mp4`;
  const disposition = download
    ? { "Content-Disposition": `attachment; filename="${safeName}"` }
    : { "Content-Disposition": "inline" };

  // HTTP Range support: without 206 responses the <video> element can neither
  // seek nor resume — any stall under render load restarted playback from
  // byte zero, which read as "all videos loop and are unwatchable" whenever
  // the box was busy. With ranges, the player resumes exactly where it was.
  const range = req.headers.get("range");
  const m = range?.match(/bytes=(\d*)-(\d*)/);
  if (m && (m[1] || m[2])) {
    const start = m[1] ? parseInt(m[1], 10) : Math.max(0, size - parseInt(m[2], 10));
    const end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });
    }
    const stream = Readable.toWeb(fs.createReadStream(abs, { start, end })) as ReadableStream;
    return new NextResponse(stream, {
      status: 206,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=3600",
        ...disposition,
      },
    });
  }

  const stream = Readable.toWeb(fs.createReadStream(abs)) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      ...disposition,
    },
  });
}
