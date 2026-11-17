import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser, isAdminEmail } from "@/lib/server/auth";
import { addAuditCredits, addBonusProjects, getUserCredits, insertAudit } from "@/lib/server/db";
import { resolveField } from "@/lib/server/integrations";
import { publicOrigin } from "@/lib/server/base-url";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** One-off packs sold on the pricing page. Prices here are authoritative for
 *  checkout; the pricing page reads the same numbers from DEFAULT_PRICING. */
const PACKS: Record<string, { name: string; description: string; cents: number }> = {
  auditPack: {
    name: "Virafold Agency Audit Pack",
    description: "10 Complete Content Audit credits for client sites",
    cents: 34900,
  },
  episodeKit: {
    name: "Virafold Podcast Episode Kit",
    description: "One bonus project: one episode → clips, chapters, notes, newsletter",
    cents: 2900,
  },
  restoreSingle: {
    name: "Faithful Photo Restoration",
    description: "1 photo restoration with likeness check and signed fidelity record",
    cents: 900,
  },
  restorePack10: {
    name: "Photo Restoration — Family Pack",
    description: "10 photo restorations with likeness checks and signed fidelity records",
    cents: 4900,
  },
  restorePack50: {
    name: "Photo Restoration — Archive Pack",
    description: "50 photo restorations — for scanning projects and whole shoeboxes",
    cents: 14900,
  },
  restorePack100: {
    name: "Photo Restoration — Family Album Pack",
    description: "100 photo restorations — a whole family album, every photo likeness-checked",
    cents: 24900,
  },
  passportPhoto: {
    name: "Passport / Visa Photo",
    description: "One compliant passport or visa photo: digital file plus a printable 4x6 sheet",
    cents: 1499,
  },
  eventGallery: {
    name: "Event Gallery",
    description: "One event gallery: up to 1,000 photos, guest face search, 90 days online",
    cents: 2900,
  },
};

/** Packs that unlock ONE specific thing the buyer already created (a passport
 *  photo order, an event) rather than adding credits. `ref` must be that
 *  thing's id and must belong to the buyer. */
const REF_PACKS = new Set(["passportPhoto", "eventGallery"]);

async function ownsRef(packId: string, email: string, ref: string): Promise<boolean> {
  if (!ref || ref.length > 80) return false;
  if (packId === "passportPhoto") {
    const { getPassportOrder } = await import("@/lib/server/passport-db");
    const o = getPassportOrder(email, ref);
    return Boolean(o && o.status === "preview");
  }
  if (packId === "eventGallery") {
    const { getEvent } = await import("@/lib/server/event-db");
    const e = getEvent(email, ref);
    return Boolean(e && !e.paid);
  }
  return false;
}

async function unlockRef(packId: string, email: string, ref: string): Promise<void> {
  if (packId === "passportPhoto") {
    const { markPassportOrderPaid } = await import("@/lib/server/passport-db");
    markPassportOrderPaid(ref, email);
  } else if (packId === "eventGallery") {
    const { markEventPaid } = await import("@/lib/server/event-db");
    markEventPaid(ref, email);
  }
}

const RESTORE_GRANTS: Record<string, number> = {
  restoreSingle: 1,
  restorePack10: 10,
  restorePack50: 50,
  restorePack100: 100,
};

/** Current balances, so the UI can show what a signed-in user already owns. */
export async function GET() {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { getRestoreCredits } = await import("@/lib/server/db");
  return NextResponse.json({
    ...getUserCredits(user.email),
    restoreCredits: getRestoreCredits(user.email),
  });
}

export async function POST(req: NextRequest) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const gate = rateLimit(`pack:${user.email}`, 10, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const packId = String((body as Record<string, unknown>)?.pack ?? "");
  const pack = PACKS[packId];
  if (!pack) return NextResponse.json({ error: "Unknown pack" }, { status: 400 });
  const ref = String((body as Record<string, unknown>)?.ref ?? "");
  if (REF_PACKS.has(packId) && !(await ownsRef(packId, user.email, ref))) {
    return NextResponse.json({ error: "Nothing to unlock — start again from the page" }, { status: 400 });
  }

  // Operators get the grant directly — that's how fulfillment is tested
  // before and after Stripe goes live.
  if (isAdminEmail(user.email)) {
    if (packId === "auditPack") addAuditCredits(user.email, 10);
    else if (REF_PACKS.has(packId)) await unlockRef(packId, user.email, ref);
    else if (RESTORE_GRANTS[packId]) {
      const { addRestoreCredits } = await import("@/lib/server/db");
      addRestoreCredits(user.email, RESTORE_GRANTS[packId]);
    } else addBonusProjects(user.email, 1);
    insertAudit(user.email, "pack.operator", packId);
    return NextResponse.json({ granted: true, operator: true }, { status: 201 });
  }

  const secretKey = resolveField("stripe", "secretKey");
  if (!secretKey) {
    return NextResponse.json({ demo: true, error: "Payments aren't live quite yet — one-off packs launch soon." });
  }

  const origin = publicOrigin(req);
  // Where Stripe sends the buyer back. Unlock packs get a distinct success
  // URL (paid=1) so the page shows "confirming payment" instead of the buy
  // button while the webhook lands — a cancel returns without it.
  const from = String((body as Record<string, unknown>)?.from ?? "");
  const album = String((body as Record<string, unknown>)?.album ?? "");
  const restoreBack =
    from === "family-archive"
      ? `${origin}/family-archive${/^[A-Za-z0-9_-]{1,80}$/.test(album) ? `?album=${album}` : ""}`
      : from === "photo-to-video"
        ? `${origin}/photo-to-video`
        : `${origin}/restore`;
  const back =
    packId === "passportPhoto"
      ? `${origin}/passport-photo?order=${encodeURIComponent(ref)}`
      : packId === "eventGallery"
        ? `${origin}/event-gallery?event=${encodeURIComponent(ref)}`
        : RESTORE_GRANTS[packId]
          ? restoreBack
          : null;
  const success = back && REF_PACKS.has(packId) ? `${back}&paid=1` : back;
  const params = new URLSearchParams({
    mode: "payment",
    customer_email: user.email,
    success_url: success ?? `${origin}/dashboard`,
    cancel_url: back ?? `${origin}/#pricing`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(pack.cents),
    "line_items[0][price_data][product_data][name]": pack.name,
    "line_items[0][price_data][product_data][description]": pack.description,
    "metadata[pack]": packId,
    ...(REF_PACKS.has(packId) ? { "metadata[ref]": ref } : {}),
  });
  try {
    const resp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data?.url) {
      return NextResponse.json({ error: "Checkout could not be started — try again shortly" }, { status: 502 });
    }
    return NextResponse.json({ checkoutUrl: String(data.url) }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not reach the payment provider" }, { status: 502 });
  }
}
