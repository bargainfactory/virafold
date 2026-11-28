import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { getDb } from "@/lib/server/db";
import { rateLimit } from "@/lib/server/rate-limit";
import { mintToken, revokeToken, saveToken, tokenInfo } from "@/lib/server/finish/sharpen-core";

export const dynamic = "force-dynamic";

/**
 * The signed-in user's helper token for Sharpen (one per user).
 *   GET    — whether one exists, when it was made and last used. Never the token.
 *   POST   — make one, replacing any earlier one. The token is in this response
 *            and nowhere else: only its hash is stored.
 *   DELETE — revoke it; a helper using it is refused from then on.
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ token: tokenInfo(getDb(), user.email) });
}

export async function POST() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const gate = rateLimit(`sharpen-token:${user.email}`, 10, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  const t = mintToken();
  saveToken(getDb(), user.email, t.id, t.hash, new Date().toISOString());
  return NextResponse.json(
    { value: t.token, token: tokenInfo(getDb(), user.email) },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  revokeToken(getDb(), user.email);
  return NextResponse.json({ token: null });
}
