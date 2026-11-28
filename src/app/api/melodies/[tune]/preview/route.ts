import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { getSessionUser } from "@/lib/server/auth";
import { previewFile } from "@/lib/server/finish/melody";
import { isTune } from "@/lib/server/finish/melody-core";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/**
 * A short preview of one tune (its opening phrases, about ten seconds, WAV).
 * Rendered once in plain JS and kept under data/melodies/; every later Play is
 * a file read. Signed-in users only, any plan.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ tune: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { tune } = await params;
  if (!isTune(tune)) return NextResponse.json({ error: "That tune is not in the catalogue." }, { status: 404 });
  const gate = rateLimit(`melody-preview:${user.email}`, 60, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "That is a lot of previews — try again in a few minutes.", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  try {
    const wav = fs.readFileSync(await previewFile(tune));
    return new NextResponse(new Uint8Array(wav), {
      headers: {
        "Content-Type": "audio/wav",
        "Content-Length": String(wav.length),
        // The preview of a tune never changes (a new rendering gets a new file name and a new ?v=).
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch (e) {
    console.error(`[melody] preview ${tune} failed: ${e instanceof Error ? e.message : e}`);
    return NextResponse.json({ error: "The preview could not be made just now. Try again in a moment." }, { status: 500 });
  }
}
