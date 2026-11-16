import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getFlags, insertGenImage } from "@/lib/server/db";
import { generateThumbnail } from "@/lib/server/images";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** "The Lamp & The Thread — S1E17: Moses: Through the Sea" → "Moses: Through the Sea".
 *  The series name and episode code are the same on every film; the part
 *  after them is what this one is about. */
function subjectOf(title: string): string {
  const full = title.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s*\[[A-Z-]{2,5}\]\s*$/, "").trim();
  const em = full.indexOf(" — ");
  let main = (em > 0 ? full.slice(em + 3) : full).trim();
  const m = main.match(/^(?:S\d+\s*E\d+|Ep(?:isode)?\.?\s*\d+|Short\s*\d+)\s*[:.—-]\s*(.+)$/i);
  if (m) main = m[1].trim();
  return main || full || title;
}

/**
 * Make a thumbnail candidate.
 *
 *  { clipId, pick? } — a thumbnail FOR A FILM in the library. A script film
 *      with painted story stills gets its own key art (one of its stills with
 *      the series line and the episode title — free, a second or two; `pick`
 *      chooses which still, so asking again gives another). Anything else
 *      gets an AI background about the film's subject with its title on it.
 *  { title, topic? } — the original call: AI background + title overlay.
 *
 * The result is a candidate only: nothing about the film changes until the
 * person applies it (POST /api/clips/<id>/thumb).
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

  let title = String(b?.title ?? "").trim().slice(0, 120);
  let topic = String(b?.topic ?? title).trim().slice(0, 300);

  const clipId = b?.clipId ? String(b.clipId) : "";
  if (clipId) {
    const clip = getClip(user.email, clipId);
    if (!clip) return NextResponse.json({ error: "That video no longer exists" }, { status: 404 });
    if (clip.status !== "ready") {
      return NextResponse.json({ error: "A thumbnail can be made once the video has finished rendering" }, { status: 400 });
    }
    const pick = Number.isFinite(Number(b?.pick)) ? Math.max(0, Math.floor(Number(b.pick))) : 0;
    if (clip.kind === "script" && clip.hasPlan) {
      const { composeEpisodeThumb } = await import("@/lib/server/render");
      const rel = path.join("data", "renders", `img-${id}.jpg`);
      const made = await composeEpisodeThumb(clip.id, clip.title, path.join(process.cwd(), rel), pick).catch(() => null);
      if (made && fs.existsSync(path.join(process.cwd(), rel))) {
        insertGenImage(user.email, id, `keyart:${clip.id}:scene ${made.hero + 1}`, rel);
        return NextResponse.json(
          { id, kind: "keyart", pick: pick % made.candidates, candidates: made.candidates, scene: made.hero + 1 },
          { status: 201 }
        );
      }
      // No plan left, or no painted story still: fall through to the AI cover.
    }
    // The subject of THIS film. (The card used to send the film's description
    // — study notes and AI disclosures — as the thing to paint, and the first
    // four words of the title, the same series name on every episode, as the
    // text to print.)
    title = subjectOf(clip.title).slice(0, 120);
    topic = title;
  }
  if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });

  // From here on it is a paid image call.
  if (!getFlags().generationEnabled) {
    return NextResponse.json({ error: "Generation is temporarily disabled" }, { status: 503 });
  }
  const gate = rateLimit(`img:${user.email}`, 10, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `That is the limit of 10 AI thumbnails an hour — try again in ${Math.max(1, Math.ceil(gate.retryAfterSeconds / 60))} minutes.`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  const result = await generateThumbnail(id, topic, title);
  if ("error" in result && result.error) {
    return NextResponse.json({ error: result.error }, { status: 503 });
  }
  insertGenImage(user.email, id, topic, (result as { path: string }).path);
  return NextResponse.json({ id, kind: "ai" }, { status: 201 });
}
