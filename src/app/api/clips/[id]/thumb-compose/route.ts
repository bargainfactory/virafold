import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/server/auth";
import { getClip } from "@/lib/server/db";
import { composeThumb, heroStills, parseThumbSource, suggestedWords } from "@/lib/server/finish/thumb-compose";
import { THUMB_BANDS, cleanThumbWords, thumbColor, type ThumbBand } from "@/lib/server/finish/thumb-style";
import { enterSlot } from "@/lib/server/finish/st-media";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/**
 * What the thumbnail maker can offer for this video: how many painted stills
 * it has (script films with their editing files on the server), and words to
 * start from. `?still=n` returns still n itself (wrapping), to look at before
 * composing.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "That video no longer exists." }, { status: 404 });
  const stills = heroStills(clip);
  const want = req.nextUrl.searchParams.get("still");
  if (want === null) {
    return NextResponse.json({ stills: stills.length, words: suggestedWords(clip.title) });
  }
  const n = Number(want);
  if (!stills.length || !Number.isInteger(n) || n < 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const s = stills[n % stills.length];
  try {
    return new NextResponse(new Uint8Array(fs.readFileSync(s.abs)), {
      headers: {
        "Content-Type": /\.png$/i.test(s.abs) ? "image/png" : "image/jpeg",
        "Cache-Control": "private, max-age=600",
        "X-Scene": String(s.scene),
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

/**
 * Compose a thumbnail candidate with the person's own words.
 * Body: { words (1–5 words, ≤ 28 characters), color: preset id,
 *         band: "top" | "bottom",
 *         source: {kind:"frame", at} | {kind:"still", pick} | {kind:"upload", imageId} }
 * Answers like POST /api/images — { id, kind } — so the picture is shown by
 * GET /api/images/<id> and installed by POST /api/clips/<id>/thumb { imageId }.
 * Costs nothing and is open to every plan.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "That video no longer exists." }, { status: 404 });
  if (clip.status !== "ready") {
    return NextResponse.json({ error: "A thumbnail can be made once the video has finished rendering." }, { status: 400 });
  }

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const words = cleanThumbWords(b?.words);
  if (!words.ok) return NextResponse.json({ error: words.error }, { status: 400 });
  const color = thumbColor(b?.color);
  if (!color) return NextResponse.json({ error: "Choose one of the lettering colours." }, { status: 400 });
  const band = (THUMB_BANDS as readonly unknown[]).includes(b?.band) ? (b.band as ThumbBand) : null;
  if (!band) return NextResponse.json({ error: "Choose where the words go: top or bottom." }, { status: 400 });
  const source = parseThumbSource(b?.source);
  if (!source) return NextResponse.json({ error: "Choose the picture: a frame of the video, a still, or your own upload." }, { status: 400 });

  const gate = rateLimit(`thumbc:${user.email}`, 30, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `That is the limit of 30 thumbnail previews an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  // Each compose starts ffmpeg inside the request. The hourly limit above is
  // per person; this one is for the box: two at a time, whoever asks.
  const leave = enterSlot("thumb-compose", 2);
  if (!leave) {
    return NextResponse.json(
      { error: "The server is making other thumbnails right now — try again in a few seconds.", code: "busy" },
      { status: 503, headers: { "Retry-After": "5" } }
    );
  }
  let made: Awaited<ReturnType<typeof composeThumb>>;
  try {
    made = await composeThumb({ email: user.email, clip, words: words.words, color, band, source });
  } finally {
    leave();
  }
  if (!made.ok) return NextResponse.json({ error: made.error }, { status: made.status });
  return NextResponse.json(
    { id: made.id, kind: "composed", words: words.words, size: made.size, pick: made.pick, candidates: made.candidates, scene: made.scene },
    { status: 201 }
  );
}
