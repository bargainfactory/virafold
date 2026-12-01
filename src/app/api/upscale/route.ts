import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { upscaleChoiceAvailable, upscaleOptions } from "@/lib/server/finish/upscale";
import { accountUpscale, parseUpscaleChoice, setAccountUpscale } from "@/lib/server/finish/upscale-core";

export const dynamic = "force-dynamic";

/**
 * The signed-in user's upscaling choice — what happens after each of their
 * films is finished (build 47).
 *   GET  — the current choice and the four options (with "not set up yet"
 *          and an estimated price for the two that rent a graphics card).
 *   POST {choice} — save it for every film from now on (a film can override it).
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The price example is for a film of this length (default ten minutes).
  const secs = Math.min(7200, Math.max(30, Math.round(Number(req.nextUrl.searchParams.get("seconds") ?? 600) || 600)));
  return NextResponse.json({ choice: accountUpscale(getDb(), user.email), options: upscaleOptions(secs) });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const choice = parseUpscaleChoice(body?.choice);
  if (!choice) return NextResponse.json({ error: "Unknown choice." }, { status: 400 });
  if (!upscaleChoiceAvailable(choice)) {
    return NextResponse.json({ error: "This option is not set up yet, so it cannot be chosen.", code: "unconfigured" }, { status: 409 });
  }
  if (!setAccountUpscale(getDb(), user.email, choice)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ choice });
}
