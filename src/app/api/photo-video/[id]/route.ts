import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getRealSessionUser } from "@/lib/server/auth";
import { getPhotoVideo } from "@/lib/server/photo-video-db";
import { photoVideoDirOf } from "@/lib/server/photo-video";

export const dynamic = "force-dynamic";

const CT: Record<string, string> = {
  mp4: "video/mp4",
  gif: "image/gif",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  tif: "image/tiff",
};

/** fs stream → web stream, for [start, end] inclusive. */
function streamFile(file: string, start: number, end: number): ReadableStream<Uint8Array> {
  if (end < start) return new ReadableStream({ start: (c) => c.close() });
  const node = fs.createReadStream(file, { start, end });
  return Readable.toWeb(node) as unknown as ReadableStream<Uint8Array>;
}

/**
 * GET                         → the job (owner only): status, likeness report, provenance.
 * GET ?file=mp4|gif|still|original[&download=1] → the file bytes (owner only).
 * mp4/gif are served only once the job is ready; "still" is the exact image
 * that was animated (the certified repair when one was used).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!/^pv-[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const job = getPhotoVideo(user.email, id);
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const dir = photoVideoDirOf(id);

  const want = req.nextUrl.searchParams.get("file");
  if (want) {
    let file: string | undefined;
    if (want === "mp4" || want === "gif") {
      const name = want === "mp4" ? "video.mp4" : "preview.gif";
      file = job.status === "ready" && fs.existsSync(path.join(dir, name)) ? name : undefined;
    } else if (want === "still") {
      const restored = path.join(dir, "restored.png");
      file =
        job.status === "ready" && fs.existsSync(restored)
          ? "restored.png"
          : fs.existsSync(path.join(dir, "still.png"))
            ? "still.png"
            : undefined;
    } else if (want === "original") {
      file = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.startsWith("original.")) : undefined;
    }
    if (!file) return NextResponse.json({ error: "No such file" }, { status: 404 });
    const ext = file.split(".").pop() ?? "bin";
    const full = path.join(dir, file);
    const disposition = req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
    const label = want === "mp4" ? "video" : want === "gif" ? "preview" : want;
    const size = fs.statSync(full).size;
    const headers: Record<string, string> = {
      "Content-Type": CT[ext] ?? "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Disposition": `${disposition}; filename="virafold-${label}-${id.slice(3, 11)}.${ext}"`,
    };

    // Byte ranges (Safari/iOS will not play an mp4 without them, and every
    // browser uses them to seek). One range only; anything else → full file.
    const range = req.headers.get("range");
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    if (m && (m[1] !== "" || m[2] !== "")) {
      let start: number;
      let end: number;
      if (m[1] === "") {
        // Suffix range: the last N bytes.
        const n = Number(m[2]);
        start = Math.max(0, size - n);
        end = size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        return new NextResponse(null, {
          status: 416,
          headers: { ...headers, "Content-Range": `bytes */${size}` },
        });
      }
      return new NextResponse(streamFile(full, start, end), {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }
    return new NextResponse(streamFile(full, 0, size - 1), {
      headers: { ...headers, "Content-Length": String(size) },
    });
  }

  const parse = (s: string | null) => {
    try {
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };
  return NextResponse.json({
    id: job.id,
    status: job.status,
    kind: job.kind,
    preset: job.preset,
    durationSec: job.durationSec,
    restoreFirst: job.restoreFirst,
    note: job.note,
    likeness: job.likeness,
    qa: parse(job.qa),
    provenance: parse(job.provenance),
    error: job.error,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    expiredAt: job.expiredAt,
  });
}
