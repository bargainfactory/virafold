import { NextRequest, NextResponse } from "next/server";
import { getRealSessionUser } from "@/lib/server/auth";
import {
  deletePhoto,
  getOwnedEvent,
  getPhoto,
  sanitizeFaces,
  setPhotoFaces,
  setPhotoHidden,
} from "@/lib/server/event-db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; photoId: string }> };

/** PATCH {hidden?: boolean, faces?: number[][]} → hide/show a photo, or attach
 *  face descriptors computed in the organiser's browser (re-scan after face
 *  search was switched back on). */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, photoId } = await params;
  const ev = getOwnedEvent(user.email, id);
  if (!ev || !getPhoto(id, photoId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  if (typeof body.hidden === "boolean") setPhotoHidden(id, photoId, body.hidden);
  if (body.faces !== undefined) {
    if (!ev.faceSearch) return NextResponse.json({ error: "Face search is off for this event" }, { status: 400 });
    const faces = sanitizeFaces(body.faces);
    if (!faces) return NextResponse.json({ error: "Invalid face data" }, { status: 400 });
    setPhotoFaces(id, photoId, faces);
  }
  const p = getPhoto(id, photoId)!;
  return NextResponse.json({ photo: { id: p.id, hidden: p.hidden, removalPending: p.removalPending } });
}

/** DELETE → the photo, its thumbnail and its face descriptors. */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const user = await getRealSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, photoId } = await params;
  if (!getOwnedEvent(user.email, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!deletePhoto(id, photoId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
