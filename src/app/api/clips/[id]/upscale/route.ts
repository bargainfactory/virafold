import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { getClip, getDb } from "@/lib/server/db";
import { queueHelperSharpen, upscaleChoiceAvailable } from "@/lib/server/finish/upscale";
import { filmUpscale, parseUpscaleChoice, setFilmUpscale } from "@/lib/server/finish/upscale-core";

export const dynamic = "force-dynamic";

/**
 * One film's own upscaling choice (build 47), overriding the account's.
 *   GET  — {film: choice | null, effective}
 *   POST {choice: "own_gpu" | "rent_gpu" | "hosted" | "keep720" | null} —
 *        null goes back to the account's setting. For a film that is already
 *        finished, "own_gpu" also puts its sharpen job in line now.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const r = filmUpscale(getDb(), user.email, id);
  return r ? NextResponse.json(r) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const choice = body?.choice === null ? null : parseUpscaleChoice(body?.choice);
  if (choice === null && body?.choice !== null) return NextResponse.json({ error: "Unknown choice." }, { status: 400 });
  if (choice && !upscaleChoiceAvailable(choice)) {
    return NextResponse.json({ error: "This option is not set up yet, so it cannot be chosen.", code: "unconfigured" }, { status: 409 });
  }
  const clip = getClip(user.email, id);
  if (!clip) return NextResponse.json({ error: "Not found" }, { status: 404 });
  setFilmUpscale(getDb(), user.email, id, choice);
  const now = filmUpscale(getDb(), user.email, id);
  let queued: { queued: boolean; why?: string } | undefined;
  if (clip.status === "ready" && now?.effective === "own_gpu") queued = await queueHelperSharpen(user.email, id);
  return NextResponse.json({ ...now, ...(queued ? { sharpen: queued } : {}) });
}
