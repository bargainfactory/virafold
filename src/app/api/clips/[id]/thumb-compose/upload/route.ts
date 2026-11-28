import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { getClip } from "@/lib/server/db";
import { storeThumbUpload } from "@/lib/server/finish/thumb-compose";
import { THUMB_LIMITS, uploadLengthProblem } from "@/lib/server/finish/thumb-style";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Upload your own picture to letter as a thumbnail (multipart field `file`):
 * JPEG or PNG, at most 10 MB. It is kept as a thumbnail candidate — the answer
 * is { id, kind: "upload" }, and that id goes into
 * POST /api/clips/<id>/thumb-compose as source { kind: "upload", imageId }.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!getClip(user.email, id)) return NextResponse.json({ error: "That video no longer exists." }, { status: 404 });

  // Refuse an oversized body — and one that does not say how large it is —
  // before reading any of it: formData() below holds the whole body in memory.
  const length = uploadLengthProblem(req.headers.get("content-length"));
  if (length) return NextResponse.json({ error: length.error }, { status: length.status });
  const gate = rateLimit(`thumbu:${user.email}`, 30, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: `That is the limit of 30 picture uploads an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  let file: unknown = null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    /* handled below */
  }
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "Attach a JPEG or PNG picture." }, { status: 400 });
  }
  if (file.size > THUMB_LIMITS.maxUploadBytes) {
    return NextResponse.json({ error: "That picture is larger than 10 MB. Save a smaller copy and try again." }, { status: 413 });
  }
  const kept = await storeThumbUpload(user.email, id, Buffer.from(await file.arrayBuffer()));
  if (!kept.ok) return NextResponse.json({ error: kept.error }, { status: kept.status });
  return NextResponse.json(
    { id: kept.id, kind: "upload", width: kept.width, height: kept.height, small: kept.width < 1280 || kept.height < 720 },
    { status: 201 }
  );
}
