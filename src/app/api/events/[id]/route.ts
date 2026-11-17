import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser } from "@/lib/server/auth";
import {
  clearEventFaces,
  deleteEvent,
  eventForOwner,
  getOwnedEvent,
  listPhotos,
  listRemovals,
  resolveRemoval,
  updateEvent,
} from "@/lib/server/event-db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function detail(email: string, id: string) {
  const ev = getOwnedEvent(email, id);
  if (!ev) return null;
  const photos = listPhotos(id, { withFaces: true });
  const removals = listRemovals(id);
  return {
    event: eventForOwner(ev, {
      photoCount: photos.length,
      openRemovals: removals.filter((r) => r.status === "open").length,
    }),
    photos: photos.map((p) => ({
      id: p.id,
      name: p.name,
      width: p.width,
      height: p.height,
      bytes: p.bytes,
      hidden: p.hidden,
      removalPending: p.removalPending,
      scanned: p.faces !== null,
      faceCount: p.faces ? p.faces.length : 0,
    })),
    removals,
  };
}

/** GET → the event, every photo (hidden ones too) and removal requests. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const d = detail(user.email, id);
  if (!d) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(d);
}

/**
 * PATCH {title?, date?, pin? ("" clears), faceSearch?, consent?, removal?: {id, action: "restore"|"delete"}}
 * Turning face search off deletes every stored face descriptor for the event.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const ev = getOwnedEvent(user.email, id);
  if (!ev) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const removal = body.removal as { id?: unknown; action?: unknown } | undefined;
  if (removal) {
    const action = removal.action === "delete" ? "delete" : removal.action === "restore" ? "restore" : null;
    if (!action || typeof removal.id !== "string" || !resolveRemoval(id, removal.id, action)) {
      return NextResponse.json({ error: "That request was already handled" }, { status: 400 });
    }
    return NextResponse.json(detail(user.email, id));
  }

  const patch: { title?: string; date?: string | null; pin?: string | null; faceSearch?: boolean } = {};
  if (typeof body.title === "string") {
    const t = body.title.trim().slice(0, 120);
    if (!t) return NextResponse.json({ error: "Give your event a name" }, { status: 400 });
    patch.title = t;
  }
  if (body.date !== undefined) {
    const d = String(body.date ?? "").trim();
    patch.date = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  }
  if (body.pin !== undefined) {
    const p = String(body.pin ?? "").trim();
    if (p && !/^\d{4}$/.test(p)) {
      return NextResponse.json({ error: "The guest PIN must be exactly 4 digits" }, { status: 400 });
    }
    patch.pin = p || null;
  }
  if (typeof body.faceSearch === "boolean") {
    if (body.faceSearch && !ev.faceSearch && body.consent !== true) {
      return NextResponse.json(
        { error: "Please confirm guests were told their photos can be found by face" },
        { status: 400 }
      );
    }
    patch.faceSearch = body.faceSearch;
  }
  updateEvent(user.email, id, patch);
  if (patch.faceSearch === false) clearEventFaces(id);
  return NextResponse.json(detail(user.email, id));
}

/** DELETE → the event, its photos, thumbnails, face descriptors and requests. */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!deleteEvent(user.email, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
