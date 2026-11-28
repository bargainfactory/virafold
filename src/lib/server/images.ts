/**
 * AI image generation for thumbnails and cover art. Provider chain mirrors
 * the LLM one: xAI (grok-imagine-image-2.0) first, then OpenAI (dall-e-3).
 * The model paints a text-free background; ffmpeg overlays the title in the
 * brand's caption style, because image models still butcher typography.
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { resolveField } from "./integrations";

const RENDERS_DIR = path.join(process.cwd(), "data", "renders");

/**
 * Vision pass: describe an uploaded/generated prop image so its look can be
 * injected verbatim into scene prompts (prompt-level consistency — the same
 * trick as cast sheets, grounded in a real image). Best-effort: null on any
 * failure, and props still work as plain attachments.
 */
export async function describeImage(image: Buffer, instruction: string): Promise<string | null> {
  const xaiKey = resolveField("llm", "xaiApiKey");
  if (!xaiKey) return null;
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  const res = await routeCall<string>(
    "vision.describe",
    {
      xai: async (m) => {
        const resp = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${xaiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: m.model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: instruction },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${image.toString("base64")}` },
                  },
                ],
              },
            ],
            max_tokens: 200,
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
        const data = await resp.json();
        const text = String(data?.choices?.[0]?.message?.content ?? "").trim();
        if (text.length <= 10) return fail("bad_output");
        return ok(text.slice(0, 400), { servedModel: data?.model, costUsd: xaiCost(data) });
      },
    },
    { purpose: "describe", images: 1 }
  );
  return res.ok ? res.value : null;
}

/**
 * Image-to-image edit via Imagine's edits endpoint (recon-verified:
 * {prompt, image: {url}} → {data: [{url}]}). The source image is published at
 * a one-time token URL the API can fetch, then removed. Null on any failure —
 * callers fall back to fresh generation.
 *
 * Several images (an array of 2–5) make one multi-image edit: the API takes
 * up to five source images in `images`, addressed in the prompt as <IMAGE_0>,
 * <IMAGE_1> … in the order sent (docs.x.ai multi-image editing). Its output
 * takes the FIRST image's shape unless `aspectRatio` says otherwise.
 */
export async function editImage(
  image: Buffer | Buffer[],
  rawPrompt: string,
  opts?: {
    aspectRatio?: "16:9" | "9:16";
    /** Router task when it is not a plain edit: "image.sheet" = 2D→3D
     *  sheet conversion. Several images are always "image.edit.multi". */
    task?: "image.sheet";
    purpose?: string;
  }
): Promise<Buffer | null> {
  const prompt = (await import("./look")).applyLook(rawPrompt);
  const xaiKey = resolveField("llm", "xaiApiKey");
  if (!xaiKey) return null;
  const { FRAMES_DIR } = await import("./video-gen");
  const { publicOriginStatic } = await import("./base-url");
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  const crypto = await import("node:crypto");
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  const sources = (Array.isArray(image) ? image : [image]).slice(0, 5);
  if (!sources.length) return null;
  const tokens = sources.map(() => crypto.randomBytes(16).toString("hex"));
  const framePaths = tokens.map((t) => path.join(FRAMES_DIR, `${t}.png`));
  sources.forEach((buf, k) => fs.writeFileSync(framePaths[k], buf));
  const urlOf = (t: string) => `${publicOriginStatic()}/api/frames/${t}`;
  try {
    const res = await routeCall<Buffer>(
      sources.length > 1 ? "image.edit.multi" : (opts?.task ?? "image.edit"),
      {
        xai: async (m) => {
          const resp = await fetch("https://api.x.ai/v1/images/edits", {
            method: "POST",
            headers: { Authorization: `Bearer ${xaiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              // The endpoint default serves unless config pins a model.
              ...(m.model ? { model: m.model } : {}),
              prompt,
              ...(sources.length > 1
                ? { images: tokens.map((t) => ({ url: urlOf(t) })) }
                : { image: { url: urlOf(tokens[0]) } }),
              ...(opts?.aspectRatio ? { aspect_ratio: opts.aspectRatio } : {}),
            }),
            signal: AbortSignal.timeout(90_000),
          });
          if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
          const data = await resp.json();
          const url = data?.data?.[0]?.url;
          if (!url) return fail("bad_output", { note: "no image url" });
          const dl = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          if (!dl.ok) return fail("error", { http: dl.status, note: "download failed" });
          const buf = Buffer.from(await dl.arrayBuffer());
          if (buf.length <= 5_000) return fail("bad_output", { note: `${buf.length} bytes` });
          return ok(buf, { servedModel: data?.model, costUsd: xaiCost(data), units: { images: 1 } });
        },
      },
      { purpose: opts?.purpose, images: sources.length, units: { images: 1 } }
    );
    return res.ok ? res.value : null;
  } finally {
    for (const p of framePaths) fs.rmSync(p, { force: true });
  }
}

/**
 * Generate a scene still. The chain is xAI first, OpenAI as fallback —
 * `forceProvider: "openai"` skips straight to the fallback, which is the
 * multi-model escape hatch for scenes one model stubbornly gets wrong
 * (burned-in text is the classic): a different model breaks the rut where
 * ten re-rolls of the same one won't.
 */
export async function generateBackground(
  rawPrompt: string,
  forceProvider?: "openai"
): Promise<Buffer | null> {
  const prompt = (await import("./look")).applyLook(rawPrompt);
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  type Exec = import("./model-router").Executor<Buffer>;
  const xai: Exec = async (m) => {
    const resp = await fetch("https://api.x.ai/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resolveField("llm", "xaiApiKey")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model: m.model, prompt, response_format: "b64_json" }),
    });
    if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
    const data = await resp.json();
    const b64 = data?.data?.[0]?.b64_json;
    if (!b64) return fail("bad_output", { note: "no image" });
    return ok(Buffer.from(b64, "base64"), { servedModel: data?.model, costUsd: xaiCost(data) });
  };
  const openai: Exec = async (m) => {
    const resp = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resolveField("llm", "openaiApiKey")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: m.model,
        prompt,
        size: "1792x1024",
        response_format: "b64_json",
      }),
    });
    if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
    const data = await resp.json();
    const b64 = data?.data?.[0]?.b64_json;
    if (!b64) return fail("bad_output", { note: "no image" });
    return ok(Buffer.from(b64, "base64"));
  };
  // forceProvider "openai" = the escape hatch: only the other model may answer.
  const res = await routeCall<Buffer>(
    "image.generate",
    forceProvider === "openai" ? { openai } : { xai, openai },
    { purpose: forceProvider === "openai" ? "force-openai" : undefined, units: { images: 1 } }
  );
  return res.ok ? res.value : null;
}

function run(args: string[], cwd: string): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    let err = "";
    let child;
    try {
      child = spawn("ffmpeg", args, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, err: String(e) });
      return;
    }
    child.stderr?.on("data", (d) => {
      err += String(d);
      if (err.length > 4000) err = err.slice(-4000);
    });
    child.on("error", (e) => resolve({ code: -1, err: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? -1, err }));
  });
}

/** drawtext chokes on quotes/colons — keep the overlay title plain. */
function sanitizeTitle(title: string): string {
  return title.replace(/['":;\\%]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
}

/**
 * Generates a thumbnail: AI background + title text burned on via ffmpeg.
 * Returns the relative path of the finished 1280x720 PNG, or null.
 */
/**
 * Multi-image vision call returning parsed JSON — the engine behind render QA
 * and thumbnail scoring. Null on any failure; callers treat that as "no
 * verdict", never as a pass or a fail.
 */
export async function visionJson(
  images: Buffer[],
  instruction: string
): Promise<Record<string, unknown> | null> {
  const xaiKey = resolveField("llm", "xaiApiKey");
  if (!xaiKey || images.length === 0) return null;
  const { routeCall, ok, fail, httpFail, xaiCost } = await import("./model-router");
  const res = await routeCall<Record<string, unknown>>(
    "vision.judge",
    {
      xai: async (m) => {
        const resp = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${xaiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: m.model,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: instruction },
                  ...images.slice(0, 4).map((img) => ({
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${img.toString("base64")}` },
                  })),
                ],
              },
            ],
            max_tokens: 400,
          }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
        const data = await resp.json();
        try {
          const parsed = JSON.parse(String(data?.choices?.[0]?.message?.content ?? "")) as Record<string, unknown>;
          return ok(parsed, { servedModel: data?.model, costUsd: xaiCost(data) });
        } catch {
          return fail("bad_output", { note: "unparsable verdict" });
        }
      },
    },
    { purpose: "judge", images: Math.min(4, images.length) }
  );
  return res.ok ? res.value : null;
}

/**
 * Thumbnail art directions built on measured CTR practice: an expressive face
 * (faces measurably out-click facelessness), one oversized subject, and a
 * cinematic-muted variant for documentary/finance-flavored topics. All three
 * keep the lower-right corner quiet — YouTube draws the duration badge there —
 * and demand ONE subject with hard color separation so they read at 120px.
 * `face` uses the persona description when one is attached — a consistent
 * face IS the channel brand.
 */
export function thumbPrompts(topic: string, personaMeta?: string | null): string[] {
  const clean =
    "clean uncluttered composition with a single focal subject, strong complementary color separation between subject and background, lower-right corner of the frame left empty and quiet, absolutely no text or letters or words, no watermark";
  return [
    personaMeta
      ? `Photorealistic YouTube thumbnail: ${personaMeta} — face filling the left two-thirds of the frame with an extreme, exaggerated emotional expression (shock, awe, or delight), eyes toward the camera, bold rim light, reacting to: ${topic}. ${clean}.`
      : `Photorealistic close-up video thumbnail about: ${topic}. One person's face filling the left two-thirds of the frame with an extreme, exaggerated emotional expression, eyes toward the camera, warm rim light against deep shadow. ${clean}.`,
    `Bold video thumbnail: ONE single oversized object representing ${topic}, placed slightly left of center, dramatic studio lighting, vivid saturated colors against a dark background, extreme contrast. ${clean}.`,
    `Cinematic video thumbnail about: ${topic}. Muted desaturated film grade with ONE bright focal accent, dramatic directional light, documentary gravity. ${clean}.`,
  ];
}

export async function generateThumbnail(
  id: string,
  topic: string,
  title: string,
  /** "b" renders a deliberately different art direction for A/B tests. */
  variant: "a" | "b" = "a",
  /** Full prompt override (Thumbnail Lab variants). */
  promptOverride?: string
): Promise<{ path: string; error?: never } | { path?: never; error: string }> {
  const prompt =
    promptOverride ??
    (variant === "b"
      ? `Photorealistic close-up video thumbnail about: ${topic}. One clear human-scale subject filling the frame, warm golden rim light against deep shadow, strong emotional expression or tension, shallow depth of field, absolutely no text or letters or words, no watermark.`
      : `Bold, high-contrast video thumbnail background about: ${topic}. Dramatic cinematic lighting, vibrant purple and electric blue accents on near-black, abstract shapes suggesting the topic, absolutely no text or letters or words, no watermark.`);
  const bg = await generateBackground(prompt);
  if (!bg) {
    return { error: "no image provider — connect an xAI or OpenAI key in the Operator Console" };
  }

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const bgPath = path.join(RENDERS_DIR, `img-${id}-bg.png`);
  const outPath = path.join(RENDERS_DIR, `img-${id}.png`);
  fs.writeFileSync(bgPath, bg);

  // Practice: 1-5 words max, big and bold, anchored bottom-LEFT so the text
  // never collides with YouTube's duration badge in the lower-right.
  const text = sanitizeTitle(title.split(/\s+/).slice(0, 4).join(" ").toUpperCase());
  const vf = `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,drawtext=text=${text}:font=DejaVu Sans:fontsize=96:fontcolor=white:borderw=9:bordercolor=black:x=64:y=h-th-64`;
  const res = await run(["-y", "-i", bgPath, "-vf", vf, "-frames:v", "1", outPath], RENDERS_DIR);
  fs.rmSync(bgPath, { force: true });

  if (res.code !== 0 || !fs.existsSync(outPath)) {
    // Text overlay is polish; if drawtext fails (font quirks), ship the plain bg.
    fs.writeFileSync(outPath, bg);
  }
  return { path: path.relative(process.cwd(), outPath) };
}
