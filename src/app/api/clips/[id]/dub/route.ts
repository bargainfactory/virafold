import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/server/auth";
import { bestPlanFor, getClip, getFlags, getSideJob, insertScriptVideo, listAllClips, listSideJobs } from "@/lib/server/db";
import { kickRenderWorker } from "@/lib/server/render";
import { DUB_DRAFT_KIND, scriptFingerprint, translateForDub } from "@/lib/server/finish/dub";
import { DUB_LANGS as LANGS, SCRIPT_CAPS, validateReviewedScript } from "@/lib/dub-script";
import { rateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

/**
 * One-click dubbing: a ready script video re-rendered in another language —
 * script translated for the ear, narrated by the multilingual TTS chain (the
 * creator's cloned voice where the provider supports it), captions in the
 * target language. A dub is a COMPLETE new render: new narration, and the
 * pictures and any animation are made again (nothing is reused from the
 * original), so it costs and takes about as much as the original did. Paid
 * plans only, one dub per language at a time.
 *
 * Two ways in (build 45):
 *   {language}                    — translate here, in the request, and render
 *                                   straight away (the library card's button).
 *   {language, script, draftId?}  — render a translation the customer has read
 *                                   and corrected in the Dub tool. The script is
 *                                   checked against the server's own draft
 *                                   (dub/draft): only spoken words may differ.
 */

declare global {
  // Dubs being translated right now ("<email>|<clipId>|<lang>"): the
  // translation runs for a minute or more inside the request, and a second
  // click in that window used to start a second full, paid render.
  var __virafoldDubs: Set<string> | undefined;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!getFlags().generationEnabled) {
    return NextResponse.json({ error: "Generation is temporarily disabled" }, { status: 503 });
  }
  if (bestPlanFor(user.email) === "Free") {
    return NextResponse.json(
      { error: "Dubbing is included on paid plans — each dub is a full narration and render run." },
      { status: 403 }
    );
  }
  const { id } = await params;
  const clip = getClip(user.email, id);
  if (!clip || clip.kind !== "script" || clip.status !== "ready" || !clip.script) {
    return NextResponse.json({ error: "Only ready script videos can be dubbed" }, { status: 400 });
  }
  // DRAFT-CUT: a dub is a new, publishable film — never made from a draft cut.
  if (clip.draft === 1) return NextResponse.json({ error: "A draft cut can't be dubbed. Render the full film first.", code: "draft" }, { status: 409 });

  let lang = "";
  let again = false;
  let reviewed: string | null = null;
  let draftId = "";
  try {
    const body = (await req.json()) as Record<string, unknown>;
    lang = String(body?.language ?? "");
    again = body?.again === true;
    if (typeof body?.script === "string") reviewed = body.script;
    draftId = typeof body?.draftId === "string" ? body.draftId : "";
  } catch {
    /* fall through to validation */
  }
  if (!LANGS[lang]) return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  if (lang === clip.lang) {
    return NextResponse.json({ error: "The video is already in that language" }, { status: 400 });
  }

  // A reviewed script is only ever accepted against the draft this server
  // made for this film and language — and only while the film's own script is
  // still the one that draft was translated from.
  let checked: string | null = null;
  if (reviewed !== null) {
    const draft = draftId
      ? getSideJob(user.email, draftId)
      : listSideJobs(user.email, { kind: DUB_DRAFT_KIND, clipId: id }, 50).find(
          (j) => j.status === "done" && j.result?.language === lang
        ) ?? null;
    const draftScript = draft?.result?.script;
    if (
      !draft ||
      draft.kind !== DUB_DRAFT_KIND ||
      draft.clipId !== id ||
      draft.status !== "done" ||
      draft.result?.language !== lang ||
      typeof draftScript !== "string"
    ) {
      return NextResponse.json(
        { error: "There is no finished translation of this film in that language to render. Press Translate first.", code: "no_draft" },
        { status: 409 }
      );
    }
    if (draft.result?.sourceHash !== scriptFingerprint(clip.script)) {
      return NextResponse.json(
        { error: "This film's script has changed since it was translated. Press Translate again so the dub matches the film.", code: "stale_draft" },
        { status: 409 }
      );
    }
    // A corrected script may not grow past what the normal script route would
    // take for a script of this kind (api/script-video).
    const { parseScreenplay } = await import("@/lib/server/dialogue");
    const routeCap = parseScreenplay(clip.script) ? SCRIPT_CAPS.screenplay : SCRIPT_CAPS.plain;
    const v = validateReviewedScript(draftScript, reviewed, { routeCap });
    if (!v.ok) return NextResponse.json({ error: v.error, code: "invalid_script" }, { status: 400 });
    checked = v.script;
  }

  // A dub is a whole paid render. Never start a second one for the same
  // language by accident: say what already exists and let the person decide.
  const dubTitle = `${clip.title} [${lang.toUpperCase()}]`;
  const existing = listAllClips(user.email).find(
    (c) => c.kind === "script" && c.lang === lang && c.title === dubTitle && c.status !== "failed"
  );
  if (existing && !again) {
    return NextResponse.json(
      {
        error:
          existing.status === "ready"
            ? `A ${LANGS[lang]} dub of this video already exists — it is in your library as "${dubTitle}".`
            : `A ${LANGS[lang]} dub of this video is already being made — it is in your library as "${dubTitle}".`,
        code: "duplicate",
        existing: existing.status,
      },
      { status: 409 }
    );
  }
  const inFlight = (globalThis.__virafoldDubs ??= new Set<string>());
  const flightKey = `${user.email.toLowerCase()}|${id}|${lang}`;
  if (inFlight.has(flightKey)) {
    return NextResponse.json(
      { error: `This video is already being translated into ${LANGS[lang]} — it will appear in your library in a minute or two.`, code: "in_progress" },
      { status: 409 }
    );
  }
  // Counted here, once a dub is really about to be made: a refusal above (a
  // language not picked, a dub that already exists) used to spend the hour's
  // allowance too.
  const gate = rateLimit(`dub:${user.email}`, 6, 60 * 60 * 1000);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSeconds) } }
    );
  }
  inFlight.add(flightKey);
  let translated: string | null;
  try {
    // The insert below is synchronous, so for a reviewed script the "already
    // being made" check above is what stops a double click.
    translated = checked ?? (await translateForDub(clip.script, LANGS[lang]));
  } finally {
    inFlight.delete(flightKey);
  }
  if (!translated) {
    return NextResponse.json(
      { error: "The translation could not be completed just now — nothing was started or charged. Try again in a minute." },
      { status: 502 }
    );
  }

  let props: string[] | undefined;
  try {
    props = clip.props ? (JSON.parse(clip.props) as string[]) : undefined;
  } catch {
    props = undefined;
  }
  const dub = insertScriptVideo(user.email, {
    id: `sv-${crypto.randomUUID()}`,
    title: dubTitle,
    script: translated,
    style: clip.style,
    position: clip.position,
    animate: clip.animate, // the exact animation level — a dub is the same film
    vstyle: clip.vstyle ?? undefined,
    personaId: clip.personaId ?? undefined,
    props,
    lang,
    orient: clip.orient ?? undefined,
  });
  kickRenderWorker();
  return NextResponse.json({ clip: dub }, { status: 201 });
}
