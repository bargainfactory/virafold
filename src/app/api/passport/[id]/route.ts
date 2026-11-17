import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getRealSessionUser } from "@/lib/server/auth";
import { getPassportOrderRow, isPassportOrderId, passportDirOf } from "@/lib/server/passport-db";
import { digitalSize, getSpec } from "@/lib/photo/passport-specs";

export const dynamic = "force-dynamic";

/**
 * GET                    → the order (owner only).
 * GET ?file=preview      → the watermarked preview (owner only).
 * GET ?file=digital|sheet → the clean files, owner only and only once paid.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isPassportOrderId(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const order = getPassportOrderRow(user.email, id);
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const spec = getSpec(order.specKey);
  const dir = passportDirOf(id);

  const file = req.nextUrl.searchParams.get("file");
  if (file === "preview" || file === "digital" || file === "sheet") {
    if (file !== "preview" && order.status !== "paid") {
      return NextResponse.json({ error: "payment_required" }, { status: 402 });
    }
    const p = path.join(dir, `${file}.jpg`);
    if (!fs.existsSync(p)) return NextResponse.json({ error: "No such file" }, { status: 404 });
    const size = spec ? digitalSize(spec) : null;
    const base = order.specKey.replace(/[^a-z0-9-]/g, "");
    const name =
      file === "digital"
        ? `${base}-photo-${size ? `${size.widthPx}x${size.heightPx}` : "digital"}.jpg`
        : file === "sheet"
          ? `${base}-photo-print-sheet-4x6in.jpg`
          : `${base}-photo-preview.jpg`;
    return new NextResponse(new Uint8Array(fs.readFileSync(p)), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Disposition": `${file === "preview" ? "inline" : "attachment"}; filename="${name}"`,
      },
    });
  }

  return NextResponse.json(
    {
      id: order.id,
      status: order.status,
      specKey: order.specKey,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      digital: order.meta?.digital ?? null,
      sheet: order.meta?.sheet ?? null,
      background: order.meta?.background ?? null,
      exposure: order.meta?.exposure ?? null,
      expiresAt: new Date(
        Date.parse(order.paidAt ?? order.createdAt) + (order.status === "paid" ? 30 : 7) * 86_400_000
      ).toISOString(),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
