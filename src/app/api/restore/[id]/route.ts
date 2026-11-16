import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getSessionUser } from "@/lib/server/auth";
import { consumeRestoreCredit, getRestoration, getRestoreCredits } from "@/lib/server/db";
import { kickRestoreWorker, restoreDirOf } from "@/lib/server/restore";

export const dynamic = "force-dynamic";

const CT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", tif: "image/tiff", heic: "image/heic",
};

/**
 * GET            → the job: status, fidelity report, signed provenance.
 * GET ?img=original|restored → the image bytes (original = archival upload).
 * POST {action:"redo"}       → requeue for a fresh pass (costs one credit).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const job = getRestoration(user.email, id);
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const dir = restoreDirOf(id);

  const img = req.nextUrl.searchParams.get("img");
  const STYLE_KEYS = ["corporate", "linkedin", "creative", "warm"];
  if (img === "original" || img === "restored" || STYLE_KEYS.includes(img ?? "")) {
    let file: string | undefined;
    if (img && STYLE_KEYS.includes(img)) {
      // A certified headshot style — only served once the session is ready.
      file =
        job.kind === "headshot" && job.status === "ready" && fs.existsSync(path.join(dir, `hs_${img}.png`))
          ? `hs_${img}.png`
          : undefined;
    } else if (img === "restored") {
      // Only a certified result is served — after a redo the old restored.png
      // is stale until the fresh pass passes the gate again. For a headshot
      // session, "restored" aliases the first certified style (grid thumbs).
      if (job.status === "ready" && job.kind === "headshot") {
        file = STYLE_KEYS.map((k) => `hs_${k}.png`).find((f) => fs.existsSync(path.join(dir, f)));
      } else {
        file =
          job.status === "ready" && fs.existsSync(path.join(dir, "restored.png"))
            ? "restored.png"
            : undefined;
      }
    } else {
      file = fs.existsSync(dir)
        ? fs.readdirSync(dir).find((f) => f.startsWith("original."))
        : undefined;
    }
    if (!file) return NextResponse.json({ error: "No such image" }, { status: 404 });
    const ext = file.split(".").pop() ?? "png";
    return new NextResponse(new Uint8Array(fs.readFileSync(path.join(dir, file))), {
      headers: {
        "Content-Type": CT[ext] ?? "application/octet-stream",
        "Cache-Control": "private, max-age=60",
        "Content-Disposition": `inline; filename="${img}-${id.slice(0, 12)}.${ext}"`,
      },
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
    colorize: job.colorize,
    note: job.note,
    likeness: job.likeness,
    qa: parse(job.qa),
    provenance: parse(job.provenance),
    error: job.error,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const job = getRestoration(user.email, id);
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const action = String(((await req.json().catch(() => ({}))) as Record<string, unknown>)?.action ?? "");
  if (action !== "redo") {
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
  if (job.status === "queued" || job.status === "processing") {
    return NextResponse.json({ error: "This photo is already in the queue" }, { status: 400 });
  }
  if (!consumeRestoreCredit(user.email)) {
    return NextResponse.json({ error: "no_credits" }, { status: 402 });
  }
  // Atomic requeue: a concurrent redo loses the UPDATE race and gets its
  // credit straight back instead of double-charging for one pass.
  const { requeueRestoration, addRestoreCredits } = await import("@/lib/server/db");
  if (!requeueRestoration(user.email, id)) {
    addRestoreCredits(user.email, 1);
    return NextResponse.json({ error: "This photo is already in the queue" }, { status: 400 });
  }
  kickRestoreWorker();
  return NextResponse.json({ ok: true, credits: getRestoreCredits(user.email) });
}
