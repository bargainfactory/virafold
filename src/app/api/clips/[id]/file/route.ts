import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getSessionUser } from "@/lib/server/auth";
import { getClip } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/**
 * A download name the person recognises. The plain `filename` is ASCII for old
 * clients; `filename*` (RFC 5987) carries the real title — accents, dashes,
 * apostrophes — for everything current. Characters no file system accepts are
 * the only ones removed.
 */
function attachment(title: string): string {
  // Cut by whole characters: slicing through the middle of an emoji leaves
  // half a character, and encoding that throws.
  const real =
    Array.from(
      title
        .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    )
      .slice(0, 90)
      .join("")
      .replace(/[. ]+$/, "") || "video";
  const ascii =
    real
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[‒-―]/g, "-")
      .replace(/[‘’]/g, "'")
      .replace(/[^a-zA-Z0-9 _.'()&,+-]/g, "")
      .replace(/\s+/g, " ")
      .trim() || "video";
  let star: string;
  try {
    star = encodeURIComponent(real).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    return `attachment; filename="${ascii}.mp4"`; // a title no encoder accepts: the plain name alone
  }
  return `attachment; filename="${ascii}.mp4"; filename*=UTF-8''${star}.mp4`;
}

/** Serve the rendered clip: inline for the <video> preview, attachment with
 *  ?download=1. Streams rather than buffering — clips can be hundreds of MB. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const download = req.nextUrl.searchParams.get("download") === "1";
  // A download is a page navigation: an error must land the person somewhere
  // useful, not on a bare {"error": ...} page (in the installed app there is
  // no back button to leave it).
  const bounce = (to: string, status: number, error: string) =>
    download
      ? NextResponse.redirect(new URL(to, req.nextUrl.origin), 303)
      : NextResponse.json({ error }, { status });

  const user = await getSessionUser();
  if (!user) return bounce("/login?next=/dashboard", 401, "Unauthorized");
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip?.outputPath) return bounce("/dashboard?notice=video-missing", 404, "Not found");

  // Open first, then measure THAT file: the film can be replaced at any moment
  // (an edit, a GPU master) and the length we promise must be the length of
  // the file we stream.
  const abs = path.join(process.cwd(), clip.outputPath);
  let fd: number;
  try {
    fd = fs.openSync(abs, "r");
  } catch {
    return bounce("/dashboard?notice=video-missing", 404, "Rendered file is missing");
  }
  let streaming = false;
  try {
    const st = fs.fstatSync(fd);
    const size = st.size;
    // Validators: without them the browser can neither resume a broken
    // 500 MB download nor notice that a cached preview is an older cut.
    const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const lastModified = new Date(Math.floor(st.mtimeMs / 1000) * 1000).toUTCString();
    const common = {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      // Always ask before reusing: an unchanged film costs one 304, a changed
      // one is fetched fresh instead of playing the old cut for an hour.
      "Cache-Control": "private, no-cache",
      ETag: etag,
      "Last-Modified": lastModified,
      "Content-Disposition": download ? attachment(clip.title) : "inline",
    };

    // HEAD (link checkers, download managers probing first): the headers, and
    // no stream — a stream nobody reads would keep the file open.
    if (req.method === "HEAD") {
      return new NextResponse(null, { status: 200, headers: { ...common, "Content-Length": String(size) } });
    }

    const rangeHeader = req.headers.get("range");
    const ifRange = req.headers.get("if-range");
    const ifNoneMatch = req.headers.get("if-none-match");
    if (!rangeHeader && ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === etag)) {
      return new NextResponse(null, { status: 304, headers: common });
    }
    // A range asked against an older version of the film gets the whole new
    // film, never a slice of it glued onto bytes the browser already has.
    const rangeUsable = !ifRange || ifRange === etag || ifRange === lastModified;
    const m = rangeUsable ? rangeHeader?.match(/bytes=(\d*)-(\d*)/) : null;
    if (m && (m[1] || m[2])) {
      const start = m[1] ? parseInt(m[1], 10) : Math.max(0, size - parseInt(m[2], 10));
      const end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
      if (start >= size || start > end) {
        return new NextResponse(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${size}` },
        });
      }
      // HTTP Range support: without 206 responses the <video> element can
      // neither seek nor resume — any stall under render load restarted
      // playback from byte zero.
      const stream = Readable.toWeb(
        fs.createReadStream(abs, { fd, start, end, autoClose: true })
      ) as ReadableStream;
      streaming = true;
      return new NextResponse(stream, {
        status: 206,
        headers: {
          ...common,
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${size}`,
        },
      });
    }

    if (size === 0) return new NextResponse(null, { status: 200, headers: { ...common, "Content-Length": "0" } });
    const stream = Readable.toWeb(
      fs.createReadStream(abs, { fd, start: 0, end: size - 1, autoClose: true })
    ) as ReadableStream;
    streaming = true;
    return new NextResponse(stream, {
      headers: { ...common, "Content-Length": String(size) },
    });
  } finally {
    // The stream owns the descriptor once it exists; every other way out closes it.
    if (!streaming) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}
