import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, queueMasterJob } from "@/lib/server/db";
import { resolveField } from "@/lib/server/integrations";

export const dynamic = "force-dynamic";

const planDirOf = (id: string) => path.join(process.cwd(), "data", "renders", `plan-${id}`);

/**
 * The director's frame review, for every user:
 *   GET            → the episode's beat list (+ the render QA note)
 *   GET ?img=<i>   → that beat's painted still
 *   POST           → "fix this frame": a surgical in-place repaint of one
 *                    beat (the operator loop's edits-API pattern), then the
 *                    clip is queued for a GPU re-master so the fix reaches
 *                    the finished film.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const dir = planDirOf(id);
  const planPath = path.join(dir, "plan.json");
  if (!fs.existsSync(planPath)) return NextResponse.json({ beats: [], qaNote: clip.qaNote ?? null });

  const img = req.nextUrl.searchParams.get("img");
  if (img !== null) {
    const i = Number(img);
    const file = path.join(dir, `beat${i}.png`);
    if (!Number.isInteger(i) || i < 0 || !fs.existsSync(file)) {
      return NextResponse.json({ error: "No such frame" }, { status: 404 });
    }
    return new NextResponse(new Uint8Array(fs.readFileSync(file)), {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=60" },
    });
  }

  const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as {
    beats?: { i: number; file?: string; text?: string; prompt?: string }[];
  };
  // Each beat carries a narration snippet so frames can be matched by CONTENT
  // across iterations — a re-render re-segments the script, so "old beat 17"
  // is "new beat 12" and index-matching would lie.
  const snippetOf = (b: { text?: string; prompt?: string }): string => {
    const t = String(b.text ?? "").trim();
    if (t) return t.slice(0, 110);
    const m = String(b.prompt ?? "").match(/narration moment: "([^"]{10,160})/);
    return m ? m[1].slice(0, 110) : "";
  };
  const beats = (plan.beats ?? [])
    .filter((b) => b.file && /\.png$/.test(b.file) && fs.existsSync(path.join(dir, b.file)))
    .map((b) => ({ i: b.i, text: snippetOf(b) }));
  return NextResponse.json({ beats, qaNote: clip.qaNote ?? null });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let beat = -1, instruction = "", fromClip = "", fromBeat = -1;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    beat = Number(body.beat);
    instruction = String(body.instruction ?? "").trim().slice(0, 400);
    fromClip = String(body.fromClip ?? "").trim();
    fromBeat = Number(body.fromBeat ?? -1);
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const dir = planDirOf(id);
  const src = path.join(dir, `beat${beat}.png`);
  if (!Number.isInteger(beat) || beat < 0 || !fs.existsSync(src)) {
    return NextResponse.json({ error: "No such frame" }, { status: 404 });
  }

  // Cherry-pick between iterations: copy a frame from another version of this
  // episode into this slot (the original is preserved like any repaint), then
  // re-master. No AI call — it's a file copy with the same safety rails.
  if (fromClip && Number.isInteger(fromBeat) && fromBeat >= 0) {
    const srcClip = getClip(user.email, fromClip);
    if (!srcClip) return NextResponse.json({ error: "Source version not found" }, { status: 404 });
    const fromFile = path.join(planDirOf(fromClip), `beat${fromBeat}.png`);
    if (!fs.existsSync(fromFile)) {
      return NextResponse.json({ error: "That version has no such frame" }, { status: 404 });
    }
    const bakI = path.join(dir, `beat${beat}.user.bak.png`);
    if (!fs.existsSync(bakI)) fs.copyFileSync(src, bakI);
    fs.copyFileSync(fromFile, src);
    const job = queueMasterJob(user.email, id);
    return NextResponse.json({ ok: true, beat, imported: true, job });
  }

  if (instruction.length < 5) {
    return NextResponse.json({ error: "Tell me what to change in this frame (5+ characters)" }, { status: 400 });
  }

  const key = resolveField("llm", "xaiApiKey");
  if (!key) return NextResponse.json({ error: "Image editing is not configured" }, { status: 500 });

  // The operator loop's proven repaint pattern: original kept as .bak, the
  // edit instruction paired with a keep-everything-else clause, transient
  // 400s retried with backoff.
  const bak = path.join(dir, `beat${beat}.user.bak.png`);
  if (!fs.existsSync(bak)) fs.copyFileSync(src, bak);
  const prompt =
    `${instruction}. Keep the hand-painted illustration style, composition, lighting, colors and every other element exactly identical. No text or letters anywhere.`;
  // The source frame ships inline as a data URL: xAI's downloader kept timing
  // out against this box under render load (image_download_interrupted on
  // every attempt), and inlining removes the fetch-back entirely.
  const dataUrl = `data:image/png;base64,${fs.readFileSync(bak).toString("base64")}`;
  let painted = false;
  for (let a = 1; a <= 3 && !painted; a++) {
    try {
      const r = await fetch("https://api.x.ai/v1/images/edits", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, image: { url: dataUrl } }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) continue;
      const url = ((await r.json()) as { data?: { url?: string }[] })?.data?.[0]?.url;
      if (!url) continue;
      const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length > 60_000) {
        fs.writeFileSync(src, buf);
        painted = true;
      }
    } catch {
      /* transient — retry */
    }
  }
  if (!painted) return NextResponse.json({ error: "The repaint did not take — try rephrasing" }, { status: 502 });

  // The fix reaches the finished film through the GPU master queue.
  const job = queueMasterJob(user.email, id);
  return NextResponse.json({ ok: true, beat, job });
}
