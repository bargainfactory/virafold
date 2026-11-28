/**
 * Faithful photo restoration — the no-hallucination pipeline.
 *
 * Every job runs restore → identity gate → (one corrective retry) → sign:
 *
 *   1. The damaged original is archived untouched and never overwritten.
 *   2. An image-edit model repairs damage under a strict keep-identity
 *      contract (the engine only ever asks for repair, never invention).
 *   3. A vision judge compares ORIGINAL vs RESTORED and scores likeness
 *      0–100, flagging anything added, any identity drift, any leftover
 *      damage. A failing verdict is folded into ONE corrective re-restore.
 *   4. Only a restoration that passes the gate (likeness ≥ LIKENESS_PASS and
 *      nothing invented) is delivered; otherwise the job is REJECTED and the
 *      credit refunded. We would rather hand money back than hand back a
 *      stranger's face — that refusal is the product.
 *   5. The deliverable ships with a signed provenance manifest binding the
 *      original's hash, the restored file's hash, and the full action trail.
 *
 * Jobs queue in `restorations` and drain one at a time off the same
 * worker-kick pattern as the site-audit product.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  addRestoreCredits,
  countRecentRejections,
  getRestorationById,
  insertNotification,
  listQueuedRestorations,
  updateRestoration,
} from "./db";
import { resolveField } from "./integrations";
import { createManifest, appendAction, signManifest, sha256 } from "./provenance";
import { isArchiveRestoration } from "./archive-db";

/** Album photos are bought in bulk and every uncertified one is promised a
 *  refund, so the reject-refund abuse cap (meant for single uploads retried
 *  over and over) does not apply to them. */
const refundAllowed = (email: string, id: string): boolean =>
  isArchiveRestoration(id) || countRecentRejections(email, 24 * 60 * 60 * 1000) < 3;

export const LIKENESS_PASS = 90;

const restoreRoot = () => path.join(process.cwd(), "data", "renders", "restore");
export const restoreDirOf = (id: string) => path.join(restoreRoot(), id);

/** Async ffmpeg/ffprobe — never spawnSync here: these run in the request path
 *  and a sync call would stall every other request on this single process. */
function run(cmd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 60_000 }, (err, stdout) =>
      resolve({ ok: !err, stdout: String(stdout ?? "") })
    );
  });
}

/** Decode guard: header-only probe, rejects decompression bombs before the
 *  decoder allocates. The upload route already verified magic bytes. */
async function probeDims(file: string): Promise<{ w: number; h: number } | null> {
  const r = await run("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height", "-of", "csv=p=0", file,
  ]);
  if (!r.ok) return null;
  const [w, h] = r.stdout.trim().split(",").map(Number);
  return Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null;
}

/** Normalize any upload to a working PNG capped at 2048px on the long side —
 *  big enough to keep detail, small enough for inline data-URL transport. */
export async function normalizeOriginal(dir: string): Promise<boolean> {
  const raw = fs.readdirSync(dir).find((f) => f.startsWith("original."));
  if (!raw) return false;
  const src = path.join(dir, raw);
  const dims = await probeDims(src);
  if (!dims || dims.w < 32 || dims.h < 32 || dims.w > 12_000 || dims.h > 12_000) return false;
  const r = await run("ffmpeg", [
    "-y", "-v", "error", "-i", src,
    "-vf", "scale='min(2048,iw)':'min(2048,ih)':force_original_aspect_ratio=decrease",
    "-frames:v", "1", path.join(dir, "work.png"),
  ]);
  return r.ok && fs.existsSync(path.join(dir, "work.png"));
}

const dataUrlOf = (file: string) =>
  `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;

/** JPEG thumb for the judge — keeps the two-image compare well under limits. */
async function judgeThumb(src: string, out: string): Promise<boolean> {
  const r = await run("ffmpeg", [
    "-y", "-v", "error", "-i", src, "-vf", "scale=768:-2", "-frames:v", "1", "-q:v", "4", out,
  ]);
  return r.ok && fs.existsSync(out);
}

function restorePrompt(colorize: boolean, note: string | null, correction?: string): string {
  return (
    `Restore this damaged old photograph. Repair ONLY the damage: mend tears, creases, scratches, stains, spots, mold marks, missing corners and fading; reduce noise and restore natural contrast and tonal range.` +
    (colorize
      ? ` Then colorize it with realistic, period-appropriate, softly muted colors.`
      : ` Keep it in its original black-and-white / sepia tones — do NOT colorize.`) +
    ` ABSOLUTE RULES: every person must remain EXACTLY the same person — identical face geometry, eyes, nose, mouth, jawline, hairline, expression, age and build; never beautify, never rejuvenate, never sharpen a face into a different face. Never add any person, object, background element, pattern or text that is not in the original. Never remove anyone. Keep the pose, framing, composition and clothing exactly as they are.` +
    (note ? ` Owner's note about this photo: ${note}.` : "") +
    (correction ? ` A previous attempt failed review for this reason — avoid it this time: ${correction}.` : "") +
    ` The result must look like the SAME photograph, cleaned and repaired — not a reinterpretation.`
  );
}

// ---- Professional headshots: same gate, four styles, one session ----------

export const HEADSHOT_STYLES = [
  { key: "corporate", label: "Corporate studio", look: "a professional corporate studio headshot: dark charcoal business suit over a crisp white shirt, soft neutral grey seamless studio background, polished three-point lighting" },
  { key: "linkedin", label: "LinkedIn natural", look: "a clean modern profile headshot: smart business-casual blazer over a plain top, softly blurred bright office background, natural window light" },
  { key: "creative", label: "Creative editorial", look: "a contemporary creative-professional headshot: dark smart-casual knit top, deep muted-navy seamless background with a gentle rim light, editorial studio look" },
  { key: "warm", label: "Warm approachable", look: "a warm approachable headshot: earth-tone attire, soft golden-hour light, gently blurred warm-toned background" },
] as const;

function headshotPrompt(look: string, note: string | null, correction?: string): string {
  return (
    `Transform this photo into ${look}. Head-and-shoulders framing, photorealistic, sharp focus on the eyes.` +
    ` ABSOLUTE RULES: the person must remain EXACTLY the same person — identical face geometry, eyes, nose, mouth, jawline, skin tone, age and hairstyle (neatly groomed is fine, restyled is not); keep glasses, facial hair, moles and scars; keep natural skin texture — never beautify, never slim, never de-age, no airbrushed plastic skin. The expression stays natural and consistent with the original. No text or watermark.` +
    (note ? ` Note from the person: ${note}.` : "") +
    (correction ? ` A previous attempt failed review for this reason — avoid it this time: ${correction}.` : "")
  );
}

interface StyleResult {
  key: string;
  label: string;
  certified: boolean;
  likeness: number | null;
  notes: string;
  sha256?: string;
}

async function xaiEdit(key: string, prompt: string, imageDataUrl: string): Promise<Buffer | null> {
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  for (let a = 1; a <= 3; a++) {
    // Each try is one routed call: logged, priced, and the breaker sees it.
    let waitAfter = false;
    const res = await routeCall<Buffer>(
      "image.edit",
      {
        xai: async (m) => {
          const r = await fetch("https://api.x.ai/v1/images/edits", {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ...(m.model ? { model: m.model } : {}), prompt, image: { url: imageDataUrl } }),
            signal: AbortSignal.timeout(150_000),
          });
          if (!r.ok) {
            waitAfter = true;
            return httpFail(r.status, await r.text().catch(() => ""), r.headers);
          }
          const data = (await r.json()) as { model?: string; data?: { url?: string }[] };
          const url = data?.data?.[0]?.url;
          if (!url) return fail("bad_output", { note: "no image url" });
          const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          const buf = Buffer.from(await dl.arrayBuffer());
          if (buf.length <= 30_000) return fail("bad_output", { note: `${buf.length} bytes` });
          return ok(buf, { servedModel: data?.model, costUsd: xaiCost(data), units: { images: 1 } });
        },
      },
      { purpose: "restore", images: 1, units: { images: 1 } }
    );
    if (res.ok) return res.value;
    if (waitAfter) await new Promise((s) => setTimeout(s, 4_000 * a));
  }
  return null;
}

export interface FidelityReport {
  likeness: number; // 0–100, weakest person in the frame
  identityPreserved: boolean;
  nothingAdded: boolean;
  nothingRemoved: boolean;
  damageRemoved: boolean;
  colorizedFaithfully: boolean | null; // null when colorize was off
  notes: string;
  judged: boolean; // false = judge unreachable (job FAILS rather than ships unjudged)
  attempts: number;
}

/** The identity gate: original and candidate side by side, strict JSON out.
 *  Headshot mode keeps the identity bar identical but EXPECTS new clothing,
 *  background and lighting — there, "nothing added" means nothing added to
 *  the FACE. */
async function judgeFidelity(
  key: string,
  dir: string,
  candidateFile: string,
  opts: { colorize: boolean; headshot?: boolean }
): Promise<Omit<FidelityReport, "judged" | "attempts"> | null> {
  const ot = path.join(dir, "judge_orig.jpg");
  const ct = path.join(dir, "judge_cand.jpg");
  if (!(await judgeThumb(path.join(dir, "work.png"), ot)) || !(await judgeThumb(candidateFile, ct))) return null;
  const rubric = opts.headshot
    ? `The FIRST image is a person's own photo. The SECOND is an AI-generated professional studio headshot of the same person. ` +
      `You are the fidelity inspector: the headshot is acceptable ONLY if it is unmistakably the SAME person — colleagues who know them must not sense anything off. New clothing, background and lighting are EXPECTED and fine. Judge strictly:\n` +
      `1. likeness (0-100): identical face geometry, eyes, nose, mouth, jawline, skin tone, age and hairstyle (neatened is fine, restyled is not)? 100 = indistinguishable; below 90 = a colleague would notice; below 70 = a different person.\n` +
      `2. nothingAdded: true only if the FACE gained nothing invented — no new facial features, no beautification that changes identity, no plastic airbrushed skin, no text or watermark anywhere.\n` +
      `3. nothingRemoved: true only if no defining facial feature (glasses, beard, mole, scar) was removed.\n` +
      `4. damageRemoved: true if the result is clean professional studio quality (sharp, well-lit, composed head-and-shoulders).\n` +
      `5. colorizedFaithfully: set null.\n`
    : `The FIRST image is a damaged original photograph. The SECOND is an AI restoration of it. ` +
      `You are the fidelity inspector: the restoration is acceptable ONLY if it is the same photograph repaired, never reinterpreted. Judge strictly:\n` +
      `1. likeness (0-100): are the people in the restoration EXACTLY the same people — face geometry, features, age, expression? 100 = indistinguishable identity; below 90 = a family member would notice something off; below 70 = looks like a different person. Score the WORST person in the frame. If there are no people, score faithfulness of the subject instead.\n` +
      `2. nothingAdded: true only if NO person, object, background element, pattern or text was invented.\n` +
      `3. nothingRemoved: true only if no person or significant object was removed (damage, scratches and stains do not count).\n` +
      `4. damageRemoved: true if the visible damage (tears, scratches, stains, fading) is substantially repaired.\n` +
      (opts.colorize
        ? `5. colorizedFaithfully: true if colors look natural and period-appropriate without altering identity.\n`
        : `5. colorizedFaithfully: set null (colorization was not requested); also treat ADDED color as a failure of nothingAdded.\n`);
  const content = [
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(ot).toString("base64")}` } },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(ct).toString("base64")}` } },
    {
      type: "text",
      text:
        rubric +
        `Return STRICT JSON: {"likeness":<0-100>,"identityPreserved":<bool>,"nothingAdded":<bool>,"nothingRemoved":<bool>,"damageRemoved":<bool>,"colorizedFaithfully":<bool|null>,"notes":"<one short sentence naming the single worst issue, empty if none>"}`,
    },
  ];
  try {
    const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
    const routed = await routeCall<Record<string, unknown>>(
      "vision.fidelity",
      {
        xai: async (m) => {
          const resp = await fetch("https://api.x.ai/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: m.model,
              messages: [{ role: "user", content }],
              response_format: { type: "json_object" },
              max_tokens: 300,
            }),
            signal: AbortSignal.timeout(90_000),
          });
          if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
          const j = (await resp.json()) as { model?: string; choices?: { message?: { content?: string } }[] };
          try {
            return ok(JSON.parse(j.choices?.[0]?.message?.content ?? "") as Record<string, unknown>, {
              servedModel: j.model,
              costUsd: xaiCost(j),
            });
          } catch {
            return fail("bad_output", { note: "unparsable verdict" });
          }
        },
      },
      { purpose: opts.headshot ? "headshot-judge" : "restore-judge", images: 2 }
    );
    if (!routed.ok) return null;
    const parsed = routed.value;
    const likeness = Math.max(0, Math.min(100, Math.round(Number(parsed.likeness))));
    if (!Number.isFinite(likeness)) return null;
    return {
      likeness,
      identityPreserved: parsed.identityPreserved === true,
      nothingAdded: parsed.nothingAdded === true,
      nothingRemoved: parsed.nothingRemoved === true,
      damageRemoved: parsed.damageRemoved === true,
      colorizedFaithfully:
        parsed.colorizedFaithfully === null ? null : parsed.colorizedFaithfully === true,
      notes: String(parsed.notes ?? "").slice(0, 200),
    };
  } catch {
    return null;
  }
}

const gatePasses = (r: Omit<FidelityReport, "judged" | "attempts">): boolean =>
  r.likeness >= LIKENESS_PASS &&
  r.identityPreserved &&
  r.nothingAdded &&
  r.nothingRemoved;

const sha256File = (file: string) =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function processOne(id: string): Promise<void> {
  const job = getRestorationById(id);
  if (!job || job.status !== "queued") return;
  const dir = restoreDirOf(id);
  const key = resolveField("llm", "xaiApiKey");
  // A failure is never the customer's fault — the credit always comes back.
  const fail = (msg: string) => {
    addRestoreCredits(job.userEmail, 1);
    updateRestoration(id, { status: "failed", error: msg, completedAt: new Date().toISOString() });
  };

  updateRestoration(id, { status: "processing" });
  if (!key) return fail("Restoration engine is not configured — your credit was returned");
  if (!fs.existsSync(path.join(dir, "work.png")) && !(await normalizeOriginal(dir))) {
    return fail("The uploaded image could not be read — your credit was returned");
  }
  const workUrl = dataUrlOf(path.join(dir, "work.png"));

  if (job.kind === "headshot") {
    return processHeadshot(job.userEmail, id, dir, key, workUrl, job.note, fail);
  }

  let best: { buf: Buffer; report: Omit<FidelityReport, "judged" | "attempts">; round: number } | null = null;
  let lastReport: Omit<FidelityReport, "judged" | "attempts"> | null = null;
  let attempts = 0;
  for (let round = 1; round <= 2; round++) {
    attempts = round;
    const correction =
      round > 1 && lastReport
        ? `${lastReport.notes || "identity drifted"} (likeness scored ${lastReport.likeness}/100)`
        : undefined;
    const buf = await xaiEdit(key, restorePrompt(job.colorize, job.note, correction), workUrl);
    if (!buf) continue;
    const candFile = path.join(dir, `attempt${round}.png`);
    fs.writeFileSync(candFile, buf);
    const report = await judgeFidelity(key, dir, candFile, { colorize: job.colorize });
    if (!report) continue; // judge unreachable — never ship unjudged
    lastReport = report;
    // A gate-passing attempt always wins; among failing ones, highest likeness.
    if (gatePasses(report)) {
      best = { buf, report, round };
      break;
    }
    if (!best || report.likeness > best.report.likeness) best = { buf, report, round };
  }

  if (!best) {
    return fail("The restoration engine did not produce a reviewable result — your credit was returned; try again shortly");
  }

  const finalReport: FidelityReport = { ...best.report, judged: true, attempts };

  if (!gatePasses(best.report)) {
    // The gate holds: refund rather than deliver a stranger's face — but cap
    // refunds so the reject-refund loop can't be farmed for free API spend.
    const refundable = refundAllowed(job.userEmail, id);
    if (refundable) addRestoreCredits(job.userEmail, 1);
    updateRestoration(id, {
      status: "rejected",
      likeness: finalReport.likeness,
      qa: JSON.stringify(finalReport),
      error:
        `Our fidelity check could not certify this restoration (likeness ${finalReport.likeness}/100` +
        (finalReport.notes ? `: ${finalReport.notes}` : "") +
        (refundable
          ? `). Your credit has been returned.`
          : `). Several rejections in a row — this credit stays used; contact support if a photo keeps failing.`),
      completedAt: new Date().toISOString(),
    });
    insertNotification(job.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "Restoration not certified",
      message: refundable
        ? "This photo's restoration failed our likeness check, so we didn't deliver it — your credit is back in your account. A different scan or a note about the photo often helps."
        : "This photo's restoration failed our likeness check again. Repeated rejections pause automatic refunds — reply to any receipt and we'll make it right by hand.",
      time: "Just now",
      read: false,
      type: "info",
    });
    return;
  }

  const restoredFile = path.join(dir, "restored.png");
  fs.writeFileSync(restoredFile, best.buf);

  // Signed provenance: original hash + restored hash + the full action trail.
  const now = new Date().toISOString();
  let manifest = createManifest({
    assetId: id,
    projectId: "photo-restore",
    content: "",
    sourceText: "",
    voiceApplied: false,
    firstAction: { action: "generated", at: now, engine: "xai:image-edit + grok-4 fidelity gate" },
  });
  if (best.round > 1) {
    manifest = appendAction(manifest, "", {
      action: "regenerated",
      at: now,
      engine: "xai:image-edit",
      feedback: "first pass failed the fidelity gate",
    });
  }
  // Bind the manifest to the literal files the customer can hold: plain sha256
  // digests of the archival upload and the deliverable, verifiable with any
  // sha256 tool against the two downloads.
  const archival = fs.readdirSync(dir).find((f) => f.startsWith("original."));
  manifest = {
    ...manifest,
    sourceHash: sha256File(archival ? path.join(dir, archival) : path.join(dir, "work.png")),
    contentHash: sha256File(restoredFile),
  };
  const signed = { manifest, signature: signManifest(manifest) };

  updateRestoration(id, {
    status: "ready",
    likeness: finalReport.likeness,
    qa: JSON.stringify(finalReport),
    provenance: JSON.stringify(signed),
    completedAt: now,
  });
  insertNotification(job.userEmail, {
    id: `n-${crypto.randomUUID()}`,
    title: "Photo restored ✓",
    message: `Your photo passed the likeness check at ${finalReport.likeness}/100 and is ready to download, with its signed fidelity record.`,
    time: "Just now",
    read: false,
    type: "success",
  });
}

/** One headshot session: every style must pass the SAME likeness gate as a
 *  restoration or it is not delivered. Zero certified styles = rejected and
 *  refunded (under the same abuse cap); partial sets deliver what passed. */
async function processHeadshot(
  email: string,
  id: string,
  dir: string,
  key: string,
  workUrl: string,
  note: string | null,
  fail: (msg: string) => void
): Promise<void> {
  const gate = (r: Omit<FidelityReport, "judged" | "attempts">) =>
    r.likeness >= LIKENESS_PASS && r.identityPreserved && r.nothingAdded && r.nothingRemoved;

  // A redo reruns in the same dir: drop every prior style file so a style
  // that fails this run's gate can never be served from a previous run.
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith("hs_") && f.endsWith(".png")) fs.unlinkSync(path.join(dir, f));
  }

  const styles: StyleResult[] = [];
  for (const s of HEADSHOT_STYLES) {
    let best: { buf: Buffer; report: Omit<FidelityReport, "judged" | "attempts"> } | null = null;
    for (let round = 1; round <= 2; round++) {
      const correction =
        round > 1 && best
          ? `${best.report.notes || "identity drifted"} (likeness scored ${best.report.likeness}/100)`
          : undefined;
      const buf = await xaiEdit(key, headshotPrompt(s.look, note, correction), workUrl);
      if (!buf) continue;
      const candFile = path.join(dir, `hs_${s.key}_a${round}.png`);
      fs.writeFileSync(candFile, buf);
      const report = await judgeFidelity(key, dir, candFile, { colorize: false, headshot: true });
      if (!report) continue; // judge unreachable — this style never ships unjudged
      if (gate(report)) {
        best = { buf, report };
        break;
      }
      if (!best || report.likeness > best.report.likeness) best = { buf, report };
    }
    if (best && gate(best.report)) {
      const file = path.join(dir, `hs_${s.key}.png`);
      fs.writeFileSync(file, best.buf);
      styles.push({
        key: s.key,
        label: s.label,
        certified: true,
        likeness: best.report.likeness,
        notes: best.report.notes,
        sha256: sha256File(file),
      });
    } else {
      styles.push({
        key: s.key,
        label: s.label,
        certified: false,
        likeness: best?.report.likeness ?? null,
        notes: best?.report.notes || "no reviewable result",
      });
    }
  }

  const certified = styles.filter((s) => s.certified);
  const now = new Date().toISOString();

  // Nothing was even reviewable — an engine/judge outage, not a gate verdict:
  // plain failure with an unconditional refund, no rejection-cap slot burned.
  if (!certified.length && styles.every((s) => s.likeness === null)) {
    return fail("The headshot engine did not produce a reviewable result — your credit was returned; try again shortly");
  }

  if (!certified.length) {
    const refundable = countRecentRejections(email, 24 * 60 * 60 * 1000) < 3;
    if (refundable) addRestoreCredits(email, 1);
    updateRestoration(id, {
      status: "rejected",
      qa: JSON.stringify({ kind: "headshot", styles }),
      error:
        `None of the four headshots passed our likeness check, so we didn't deliver any.` +
        (refundable
          ? ` Your credit has been returned — a sharper, front-facing photo in even light usually fixes this.`
          : ` Several rejections in a row — this credit stays used; contact support if it keeps failing.`),
      completedAt: now,
    });
    insertNotification(email, {
      id: `n-${crypto.randomUUID()}`,
      title: "Headshots not certified",
      message: refundable
        ? "No headshot in this set passed the likeness check, so nothing was delivered — your credit is back. A sharper, front-facing photo usually fixes it."
        : "No headshot passed the likeness check again. Repeated rejections pause automatic refunds — reply to any receipt and we'll make it right by hand.",
      time: "Just now",
      read: false,
      type: "info",
    });
    return;
  }

  // Signed record binds the selfie and every certified style's exact bytes.
  let manifest = createManifest({
    assetId: id,
    projectId: "headshots",
    content: "",
    sourceText: "",
    voiceApplied: false,
    firstAction: { action: "generated", at: now, engine: "xai:image-edit + grok-4 fidelity gate" },
  });
  const archival = fs.readdirSync(dir).find((f) => f.startsWith("original."));
  manifest = {
    ...manifest,
    sourceHash: sha256File(archival ? path.join(dir, archival) : path.join(dir, "work.png")),
    contentHash: sha256(certified.map((s) => `${s.key}:${s.sha256}`).join("|")),
  };
  const minLikeness = Math.min(...certified.map((s) => s.likeness ?? 0));

  updateRestoration(id, {
    status: "ready",
    likeness: minLikeness,
    qa: JSON.stringify({ kind: "headshot", styles }),
    provenance: JSON.stringify({ manifest, signature: signManifest(manifest) }),
    completedAt: now,
  });
  insertNotification(email, {
    id: `n-${crypto.randomUUID()}`,
    title: "Headshots ready ✓",
    message: `${certified.length} of 4 styles passed the likeness check (lowest ${minLikeness}/100) and are ready to download with the signed fidelity record.`,
    time: "Just now",
    read: false,
    type: "success",
  });
}

declare global {
  // eslint-disable-next-line no-var
  var __virafoldRestoreBusy: boolean | undefined;
}

export function kickRestoreWorker(): void {
  if (globalThis.__virafoldRestoreBusy) return;
  if (!listQueuedRestorations().length) return;
  globalThis.__virafoldRestoreBusy = true;
  (async () => {
    try {
      for (;;) {
        // Fair order: a single restoration or headshot never waits behind
        // someone's 200-photo album — album photos run when nothing else is
        // waiting, oldest first.
        const queued = listQueuedRestorations();
        const next = queued.find((r) => !isArchiveRestoration(r.id)) ?? queued[0];
        if (!next) break;
        try {
          await processOne(next.id);
        } catch (e) {
          console.error("[restore]", next.id, e);
          // Refund only when the job died mid-flight — a throw after the
          // rejected/failed branches would otherwise refund twice.
          const row = getRestorationById(next.id);
          if (row?.status === "processing" || row?.status === "queued") {
            addRestoreCredits(row.userEmail, 1);
            updateRestoration(next.id, {
              status: "failed",
              error: "Restoration hit an internal error — your credit was returned; try again shortly",
              completedAt: new Date().toISOString(),
            });
          }
        }
      }
    } finally {
      globalThis.__virafoldRestoreBusy = false;
    }
  })();
}
