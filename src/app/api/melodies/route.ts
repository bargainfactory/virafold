import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { bestPlanFor } from "@/lib/server/db";
import { MAX_FILM_S, MAX_WINDOW_S, MIN_WINDOW_S, catalogue } from "@/lib/server/finish/melody-core";

export const dynamic = "force-dynamic";

/**
 * The tunes a melody can be made from — each with its composer, year, source
 * and why it is in the public domain — plus the limits the form validates
 * against and whether this account's plan may add one.
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({
    tunes: catalogue(),
    limits: { minWindow: MIN_WINDOW_S, maxWindow: MAX_WINDOW_S, maxFilm: MAX_FILM_S },
    paid: bestPlanFor(user.email) !== "Free",
  });
}
