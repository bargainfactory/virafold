import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, queueMasterJob } from "@/lib/server/db";
import { resolveField } from "@/lib/server/integrations";
import { renderBeatSegment, spliceBlockers, spliceFilm, type FilmPlan } from "@/lib/server/render";
import { FILM_BUSY, servedFilmIsMaster, withFilmLock } from "@/lib/server/film-edit";

export const dynamic = "force-dynamic";

const planDirOf = (id: string) => path.join(process.cwd(), "data", "renders", `plan-${id}`);

function readPlan(dir: string): FilmPlan | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8")) as FilmPlan;
  } catch {
    return null;
  }
}

/** The painted still the FILM uses for a beat — the plan's file, which after
 *  a scene edit is no longer `beat<i>.png`. Null when the beat is not a still. */
function stillOf(dir: string, plan: FilmPlan, i: number): string | null {
  const b = plan.beats.find((x) => x.i === i);
  if (!b?.file || !/^[a-z]+\d+(_[0-9a-z]+)*\.png$/.test(b.file)) return null;
  return fs.existsSync(path.join(dir, b.file)) ? b.file : null;
}

/**
 * The director's frame review, for every user:
 *   GET            → the episode's beat list (+ the render QA note)
 *   GET ?img=<i>   → that beat's painted still (the one the film shows)
 *   POST           → "fix this frame": a repaint of one beat from an
 *                    instruction, or a frame copied from another version.
 *                    The new picture becomes a new take of that scene (the
 *                    previous one stays on disk and in the Cutting Room's
 *                    take history) and reaches the film like any scene edit:
 *                    spliced in at once on the server's own cut, and/or
 *                    through the GPU master queue.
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
  const plan = readPlan(dir);
  if (!plan) return NextResponse.json({ beats: [], qaNote: clip.qaNote ?? null, noPlan: true });

  const img = req.nextUrl.searchParams.get("img");
  if (img !== null) {
    const i = Number(img);
    const name = Number.isInteger(i) && i >= 0 ? stillOf(dir, plan, i) : null;
    if (!name) return NextResponse.json({ error: "No such frame" }, { status: 404 });
    const file = path.join(dir, name);
    const st = fs.statSync(file);
    // The picture behind this address changes when the frame is fixed, so the
    // browser must ask each time; an unchanged frame costs one 304.
    const etag = `"${name}-${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { "Content-Type": "image/png", "Cache-Control": "private, no-cache", ETag: etag };
    if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
    return new NextResponse(new Uint8Array(fs.readFileSync(file)), { headers });
  }

  // Each beat carries a narration snippet so frames can be matched by CONTENT
  // across iterations — a re-render re-segments the script, so "old beat 17"
  // is "new beat 12" and index-matching would lie.
  const snippetOf = (b: { text?: string; prompt?: string }): string => {
    const t = String(b.text ?? "").trim();
    if (t) return t.slice(0, 110);
    const m = String(b.prompt ?? "").match(/narration moment: "([^"]{10,160})/);
    return m ? m[1].slice(0, 110) : "";
  };
  const beats = plan.beats
    .filter((b) => stillOf(dir, plan, b.i) !== null)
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
  const copying = Boolean(fromClip) && Number.isInteger(fromBeat) && fromBeat >= 0;
  if (!copying && instruction.length < 5) {
    return NextResponse.json({ error: "Tell me what to change in this frame (5+ characters)" }, { status: 400 });
  }

  const done = await withFilmLock(id, async () => {
    const clip = getClip(user.email, id);
    if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (clip.status !== "ready" || !clip.outputPath) {
      return NextResponse.json({ error: "Only a finished film's frames can be fixed" }, { status: 400 });
    }
    const dir = planDirOf(id);
    const plan = readPlan(dir);
    const current = plan && Number.isInteger(beat) && beat >= 0 ? stillOf(dir, plan, beat) : null;
    const b = plan?.beats.find((x) => x.i === beat);
    if (!plan || !b || !current) {
      return NextResponse.json({ error: "No such frame" }, { status: 404 });
    }
    const src = path.join(dir, current);

    let picture: Buffer | null = null;
    if (copying) {
      // Cherry-pick between iterations: take a frame from another version of
      // this episode. No AI call — a file copy with the same safety rails.
      const srcClip = getClip(user.email, fromClip);
      if (!srcClip) return NextResponse.json({ error: "Source version not found" }, { status: 404 });
      const fromDir = planDirOf(fromClip);
      const fromPlan = readPlan(fromDir);
      const fromName = fromPlan ? stillOf(fromDir, fromPlan, fromBeat) : null;
      if (!fromName) {
        return NextResponse.json({ error: "That version has no such frame" }, { status: 404 });
      }
      picture = fs.readFileSync(path.join(fromDir, fromName));
    } else {
      const key = resolveField("llm", "xaiApiKey");
      if (!key) return NextResponse.json({ error: "Image editing is not configured" }, { status: 500 });
      // The operator loop's proven repaint pattern: the edit instruction
      // paired with a keep-everything-else clause, transient failures retried.
      // The source is the frame AS IT IS NOW — the picture the person is
      // looking at — so a second fix builds on the first instead of silently
      // starting over from the original.
      const prompt =
        `${instruction}. Keep the hand-painted illustration style, composition, lighting, colors and every other element exactly identical. No text or letters anywhere.`;
      // The source frame ships inline as a data URL: xAI's downloader kept timing
      // out against this box under render load (image_download_interrupted on
      // every attempt), and inlining removes the fetch-back entirely.
      const dataUrl = `data:image/png;base64,${fs.readFileSync(src).toString("base64")}`;
      const { routeCall, ok, fail, httpFail, xaiCost } = await import("@/lib/server/model-router");
      for (let a = 1; a <= 3 && !picture; a++) {
        // Each try is one routed call (model-call log + breaker).
        const res = await routeCall<Buffer>(
          "image.edit",
          {
            xai: async (m) => {
              const r = await fetch("https://api.x.ai/v1/images/edits", {
                method: "POST",
                headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
                body: JSON.stringify({ ...(m.model ? { model: m.model } : {}), prompt, image: { url: dataUrl } }),
                signal: AbortSignal.timeout(120_000),
              });
              if (!r.ok) return httpFail(r.status, await r.text().catch(() => ""), r.headers);
              const data = (await r.json()) as { model?: string; data?: { url?: string }[] };
              const url = data?.data?.[0]?.url;
              if (!url) return fail("bad_output", { note: "no image url" });
              const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
              if (!dl.ok) return fail("error", { http: dl.status, note: "download failed" });
              const buf = Buffer.from(await dl.arrayBuffer());
              if (buf.length <= 60_000) return fail("bad_output", { note: `${buf.length} bytes` });
              return ok(buf, { servedModel: data?.model, costUsd: xaiCost(data), units: { images: 1 } });
            },
          },
          { purpose: "cutting-room", images: 1, units: { images: 1 } }
        );
        if (res.ok) picture = res.value;
      }
      if (!picture) {
        return NextResponse.json({ error: "The repaint did not take — try rephrasing" }, { status: 502 });
      }
    }

    // A new take of this scene, named like every other edit: the previous
    // picture stays on disk and in the Cutting Room's take history, and the
    // new one has a new address (no stale copy in any cache).
    const newName = `edit${beat}_${Date.now() % 100000}.png`;
    fs.writeFileSync(path.join(dir, newName), picture);
    const before = b.file;
    b.file = newName;
    const savePlan = () => fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan), "utf8");

    const viaMaster = servedFilmIsMaster(user.email, clip);
    const canSplice = spliceBlockers(dir, plan).length === 0;
    let inFilmNow = false;
    if (!viaMaster && canSplice) {
      // The server's own cut is what is being served: put the frame in it now.
      try {
        await renderBeatSegment(dir, plan, b);
        await spliceFilm(dir, plan, path.join(process.cwd(), clip.outputPath));
        inFilmNow = true;
      } catch (e) {
        b.file = before;
        await renderBeatSegment(dir, plan, b).catch(() => {});
        fs.rmSync(path.join(dir, newName), { force: true });
        return NextResponse.json(
          { error: `The frame was repainted, but the film could not be rebuilt with it (${String(e instanceof Error ? e.message : e).slice(0, 120)}). Nothing was changed.` },
          { status: 500 }
        );
      }
    } else if (fs.existsSync(path.join(dir, `seg_${b.i}.mp4`))) {
      // Keep the server's copy of this scene in step, so a later server-side
      // cut does not bring the old frame back.
      await renderBeatSegment(dir, plan, b).catch(() => {});
    }
    savePlan();
    // When the frame could not be put into the film here (the film is the GPU
    // master, or its per-scene files are gone) the master rebuilds it. A film
    // the server has just re-cut itself needs no master for this — and queueing
    // one would turn it into "a mastered film" that then waits for the laptop
    // on every later edit.
    const job = inFilmNow ? null : queueMasterJob(user.email, id);
    return NextResponse.json({ ok: true, beat, imported: copying, inFilmNow, job });
  });

  return done ?? NextResponse.json({ error: FILM_BUSY, code: "busy" }, { status: 409 });
}
