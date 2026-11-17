import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { getRealSessionUser } from "@/lib/server/auth";
import { rateLimit } from "@/lib/server/rate-limit";
import {
  countRecentPassportOrders,
  insertPassportOrder,
  listPassportOrders,
  passportDirOf,
} from "@/lib/server/passport-db";
import { PassportBusyError, PassportRenderError, probeDims, renderPassportOrder } from "@/lib/server/passport-render";
import { digitalSize, getSpec, sheetLayout, type CropRect } from "@/lib/photo/passport-specs";

export const dynamic = "force-dynamic";

const MAX_PHOTO = 6 * 1024 * 1024;
const MAX_MASK = 6 * 1024 * 1024;
/** Both files plus 64 KB for the text fields and multipart framing. */
const MAX_BODY = MAX_PHOTO + MAX_MASK + 64 * 1024;
const MAX_SIDE = 2400;
const MIN_SIDE = 200;

/** Magic bytes decide, not the declared MIME type (same rule as /api/restore). */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) return "tif";
  return null;
}

function parseRect(raw: FormDataEntryValue | null, w: number, h: number, minSide: number): CropRect | null {
  if (typeof raw !== "string" || raw.length > 200) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const r = { x: Number(o.x), y: Number(o.y), w: Number(o.w), h: Number(o.h) };
    if (![r.x, r.y, r.w, r.h].every((v) => Number.isInteger(v))) return null;
    if (r.x < 0 || r.y < 0 || r.w < minSide || r.h < minSide) return null;
    if (r.x + r.w > w || r.y + r.h > h) return null;
    return r;
  } catch {
    return null;
  }
}

function aspectOk(r: CropRect, wPx: number, hPx: number): boolean {
  return Math.abs(r.w / r.h - wPx / hPx) / (wPx / hPx) < 0.02;
}

/** GET → the signed-in user's recent passport photo orders. */
export async function GET() {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({
    orders: listPassportOrders(user.email).map((o) => ({
      id: o.id,
      status: o.status,
      specKey: o.specKey,
      createdAt: o.createdAt,
      paidAt: o.paidAt,
    })),
  });
}

/**
 * POST multipart {photo, mask?, crop, printCrop?, face?, spec, background, checks}
 * → renders the photo set and creates an order in 'preview'. Free; only the
 * download is paid.
 */
export async function POST(req: NextRequest) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const gate = rateLimit(`passport:${user.email}`, 30, 60 * 60 * 1000);
  if (!gate.ok || countRecentPassportOrders(user.email, 60 * 60 * 1000) >= 40) {
    return NextResponse.json(
      { error: "That's a lot of retakes in one hour. Take a short break and try again." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds || 600) } }
    );
  }

  // Refuse oversized or unsized bodies before buffering anything.
  const len = Number(req.headers.get("content-length") ?? "");
  if (!Number.isFinite(len) || len <= 0 || len > MAX_BODY) {
    return NextResponse.json({ error: "That photo is too large; try again" }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
  }

  const spec = getSpec(String(form.get("spec") ?? ""));
  if (!spec) return NextResponse.json({ error: "Choose a country and document" }, { status: 400 });
  if (!spec.sellable) {
    return NextResponse.json({ error: "This office doesn't accept photos made at home, so we can't make one for it." }, { status: 400 });
  }
  const background = String(form.get("background") ?? "") === "keep" || spec.editPolicy === "no-edits" ? "keep" : "replace";

  const photo = form.get("photo");
  if (!(photo instanceof File) || photo.size === 0) return NextResponse.json({ error: "Attach your photo" }, { status: 400 });
  if (photo.size > MAX_PHOTO) return NextResponse.json({ error: "That photo is too large; try again" }, { status: 400 });
  const photoBytes = Buffer.from(await photo.arrayBuffer());
  if (sniffImage(photoBytes) !== "jpg") return NextResponse.json({ error: "The photo must be a JPEG" }, { status: 400 });

  let maskBytes: Buffer | null = null;
  if (background === "replace") {
    const mask = form.get("mask");
    if (!(mask instanceof File) || mask.size === 0) return NextResponse.json({ error: "The background mask is missing; try again" }, { status: 400 });
    if (mask.size > MAX_MASK) return NextResponse.json({ error: "The background mask is too large" }, { status: 400 });
    maskBytes = Buffer.from(await mask.arrayBuffer());
    if (sniffImage(maskBytes) !== "png") return NextResponse.json({ error: "The background mask must be a PNG" }, { status: 400 });
  }

  const id = `pp-${crypto.randomUUID()}`;
  const dir = passportDirOf(id);
  const fail = (msg: string, status = 400) => {
    fs.rmSync(dir, { recursive: true, force: true });
    return NextResponse.json({ error: msg }, { status });
  };

  try {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "source.jpg"), photoBytes);
      if (maskBytes) fs.writeFileSync(path.join(dir, "mask.png"), maskBytes);
    } catch {
      return fail("Upload failed; try again", 500);
    }

    const dims = await probeDims(path.join(dir, "source.jpg"));
    if (!dims || dims.w > MAX_SIDE || dims.h > MAX_SIDE || dims.w < MIN_SIDE || dims.h < MIN_SIDE) {
      return fail("That photo couldn't be read; try again");
    }
    if (maskBytes) {
      const md = await probeDims(path.join(dir, "mask.png"));
      if (!md || md.w !== dims.w || md.h !== dims.h) return fail("The background mask doesn't match the photo; try again");
    }

    const out = digitalSize(spec);
    const crop = parseRect(form.get("crop"), dims.w, dims.h, 60);
    if (!crop || !aspectOk(crop, out.widthPx, out.heightPx)) return fail("The crop doesn't fit the photo; try again");

    const layout = sheetLayout(spec);
    let printCrop: CropRect | null = null;
    if (layout) {
      printCrop = parseRect(form.get("printCrop"), dims.w, dims.h, 60) ?? (aspectOk(crop, layout.tileW, layout.tileH) ? crop : null);
      if (!printCrop || !aspectOk(printCrop, layout.tileW, layout.tileH)) return fail("The print crop doesn't fit the photo; try again");
    }
    const face = parseRect(form.get("face"), dims.w, dims.h, 16);

    let checks: unknown = null;
    const rawChecks = form.get("checks");
    if (typeof rawChecks === "string" && rawChecks.length <= 4000) {
      try {
        checks = JSON.parse(rawChecks);
      } catch {
        checks = null;
      }
    }

    let res: Awaited<ReturnType<typeof renderPassportOrder>>;
    try {
      res = await renderPassportOrder({ dir, spec, src: dims, crop, printCrop, face, background });
    } catch (e) {
      if (e instanceof PassportBusyError) {
        fs.rmSync(dir, { recursive: true, force: true });
        return NextResponse.json(
          { error: "We're making a lot of photos right now. Try again in a few seconds; nothing was charged." },
          { status: 503, headers: { "Retry-After": "20" } }
        );
      }
      if (e instanceof PassportRenderError) return fail(e.message, 422);
      console.error("[passport] render failed:", e);
      return fail("We couldn't make your photo from that picture. Try another one.", 500);
    }
    if (!res) return fail("We couldn't make your photo from that picture. Try another one.", 500);

    try {
      insertPassportOrder(user.email, id, spec.key, {
        digital: res.digital,
        sheet: res.sheet,
        background,
        exposure: res.exposure,
        crop,
        checks,
      });
    } catch (e) {
      console.error("[passport] order insert failed:", e);
      return fail("We couldn't save your photo; try again.", 500);
    }

    return NextResponse.json(
      { id, status: "preview", specKey: spec.key, digital: res.digital, sheet: res.sheet, background },
      { status: 201 }
    );
  } finally {
    // The upload and the mask never outlive the request, whatever happened.
    for (const f of ["source.jpg", "mask.png"]) {
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* the retention sweep removes stray folders */
      }
    }
  }
}
