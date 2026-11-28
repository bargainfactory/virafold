"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, Eye, ImageUp, Loader2, SkipForward } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
// Pure constants (no server code): the same presets and limits the route checks.
import { THUMB_COLORS, THUMB_LIMITS, css } from "@/lib/server/finish/thumb-style";
import NeedsBox from "./needs-box";
import { useReadyClips, type ReadyClip } from "./use-ready-clips";

type Mode = "frame" | "still" | "upload";
type Band = "top" | "bottom";
interface Upload {
  id: string;
  width: number;
  height: number;
  small: boolean;
}

const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Thumbnail maker: your own words, in the channel lettering, over a frame, a still or your own picture. */
export default function ThumbnailTool() {
  const { t } = useTranslation();
  const { clips, loading } = useReadyClips();
  const [picked, setPicked] = useState("");
  const clip = useMemo(() => clips.find((c) => c.id === picked) ?? clips[0] ?? null, [clips, picked]);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.thumbnail.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.thumbnail.intro")}</p>
      </div>

      <NeedsBox where="server" items={["finish.thumbnail.need.install", "finish.thumbnail.need.picture", "finish.thumbnail.need.words"]} />

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.thumbnail.loading")}
        </p>
      ) : !clip ? (
        <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-cyber-muted">{t("finish.noVideos")}</p>
      ) : (
        <div className="space-y-4">
          {/* 1 — the video */}
          <div>
            <label htmlFor="thumb-video" className="mb-1 block text-xs text-cyber-muted">
              {t("finish.pickVideo")}
            </label>
            <select id="thumb-video" value={clip.id} onChange={(e) => setPicked(e.target.value)} className={field}>
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          {/* Everything below belongs to ONE video: choosing another starts it clean. */}
          <Maker key={clip.id} clip={clip} />
        </div>
      )}
    </div>
  );
}

function Maker({ clip }: { clip: ReadyClip }) {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const clipId = clip.id;
  const [mode, setMode] = useState<Mode>("frame");
  const [stills, setStills] = useState(0);
  const [pick, setPick] = useState(0);
  const [at, setAt] = useState(0);
  const [duration, setDuration] = useState(0);
  const [upload, setUpload] = useState<Upload | null>(null);
  const [uploading, setUploading] = useState(false);
  const [words, setWords] = useState("");
  const [color, setColor] = useState<string>(THUMB_COLORS[0].id);
  const [band, setBand] = useState<Band>("top");
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<{ id: string; of: string } | null>(null);
  const [applied, setApplied] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);

  // What this video offers: painted stills, and words to start from.
  useEffect(() => {
    let live = true;
    fetch(`/api/clips/${clipId}/thumb-compose`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { stills?: number; words?: string } | null) => {
        if (!live || !d) return;
        setStills(Number(d.stills) || 0);
        setWords(String(d.words ?? ""));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [clipId]);

  const chars = Array.from(words.trim()).length;
  const wordCount = words.trim() ? words.trim().split(/\s+/).length : 0;
  const wordsOk = chars > 0 && chars <= THUMB_LIMITS.maxChars && wordCount <= THUMB_LIMITS.maxWords;
  const source =
    mode === "frame"
      ? { kind: "frame", at: Math.round(at * 10) / 10 }
      : mode === "still"
        ? { kind: "still", pick }
        : upload
          ? { kind: "upload", imageId: upload.id }
          : null;
  const settings = JSON.stringify({ clipId, words: words.trim().toUpperCase(), color, band, source });
  const canPreview = wordsOk && !!source && !busy && (mode !== "frame" || duration > 0);

  function seek(v: number) {
    setAt(v);
    const el = videoRef.current;
    if (el) {
      try {
        el.currentTime = v;
      } catch {
        /* not seekable yet: onLoadedMetadata seeks */
      }
    }
  }

  async function onFile(file: File | undefined) {
    if (!file || !clipId) return;
    if (!/^image\/(jpeg|png)$/.test(file.type)) {
      addToast(t("finish.thumbnail.upload.wrongType"), "error");
      return;
    }
    if (file.size > THUMB_LIMITS.maxUploadBytes) {
      addToast(t("finish.thumbnail.upload.tooBig"), "error");
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/clips/${clipId}/thumb-compose/upload`, { method: "POST", body: form });
      const d = (await res.json().catch(() => null)) as (Upload & { error?: string }) | null;
      if (!res.ok || !d?.id) addToast(d?.error || t("finish.thumbnail.upload.failed"), "error");
      else setUpload({ id: d.id, width: d.width, height: d.height, small: !!d.small });
    } catch {
      addToast(t("finish.thumbnail.upload.failed"), "error");
    } finally {
      setUploading(false);
    }
  }

  async function makePreview() {
    if (!canPreview) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/thumb-compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ words, color, band, source }),
      });
      const d = (await res.json().catch(() => null)) as { id?: string; error?: string } | null;
      if (!res.ok || !d?.id) addToast(d?.error || t("finish.thumbnail.previewFailed"), "error");
      else setPreview({ id: d.id, of: settings });
    } catch {
      addToast(t("finish.thumbnail.previewFailed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function applyThumb() {
    if (!preview || applying) return;
    setApplying(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/thumb`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageId: preview.id }),
      });
      const d = (await res.json().catch(() => null)) as { youtube?: string | null; error?: string } | null;
      if (!res.ok) addToast(d?.error || t("finish.thumbnail.useFailed"), "error");
      else {
        setApplied(preview.id);
        addToast(d?.youtube === "updated" ? t("finish.thumbnail.usedYouTube") : t("finish.thumbnail.used"), "success");
      }
    } catch {
      addToast(t("finish.thumbnail.useFailed"), "error");
    } finally {
      setApplying(false);
    }
  }

  const modes: Mode[] = stills > 0 ? ["frame", "still", "upload"] : ["frame", "upload"];
  const tab = (on: boolean) =>
    `rounded-lg border px-3 py-1.5 text-xs font-medium ${ring} ${
      on ? "border-neon-purple bg-cyber-dark text-white" : "border-cyber-border bg-cyber-dark/50 text-cyber-muted hover:text-white"
    }`;

  return (
    <>
          {/* 2 — the picture */}
          <div className="space-y-2">
            <p className="text-xs text-cyber-muted">{t("finish.thumbnail.picture")}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("finish.thumbnail.picture")}>
              {modes.map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={tab(mode === m)}>
                  {t(`finish.thumbnail.mode.${m}`)}
                </button>
              ))}
            </div>

            <div className="max-w-xl">
              <div className="relative aspect-video overflow-hidden rounded-lg border border-cyber-border bg-black">
                {mode === "frame" && clip && (
                  <video
                    key={clip.id}
                    ref={videoRef}
                    src={`/api/clips/${clip.id}/file${clip.fileV ? `?v=${clip.fileV}` : ""}`}
                    muted
                    playsInline
                    preload="metadata"
                    aria-label={t("finish.thumbnail.frameAlt")}
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (!Number.isFinite(d) || d <= 0) return;
                      setDuration(d);
                      const start = Math.round(Math.min(d * 0.3, Math.max(0, d - 0.5)) * 10) / 10;
                      setAt(start);
                      e.currentTarget.currentTime = start;
                    }}
                    className="h-full w-full object-cover"
                  />
                )}
                {mode === "still" && clip && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/clips/${clip.id}/thumb-compose?still=${pick}`} alt={t("finish.thumbnail.stillAlt", { n: pick + 1, total: stills })} className="h-full w-full object-cover" />
                )}
                {mode === "upload" &&
                  (upload ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/images/${upload.id}`} alt={t("finish.thumbnail.uploadAlt")} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center p-4 text-center text-xs text-cyber-muted">{t("finish.thumbnail.upload.empty")}</div>
                  ))}
              </div>

              {mode === "frame" && (
                <div className="mt-2">
                  <label htmlFor="thumb-at" className="mb-1 flex items-baseline justify-between text-xs text-cyber-muted">
                    <span>{t("finish.thumbnail.frameLabel")}</span>
                    <span className="text-white">{duration > 0 ? `${clock(at)} / ${clock(duration)}` : t("finish.thumbnail.frameLoading")}</span>
                  </label>
                  <input
                    id="thumb-at"
                    type="range"
                    min={0}
                    max={Math.max(0, Math.floor((duration - 0.2) * 10) / 10)}
                    step={0.1}
                    value={at}
                    disabled={duration <= 0}
                    onChange={(e) => seek(Number(e.target.value))}
                    className={`w-full accent-neon-purple ${ring}`}
                  />
                  <p className="mt-1 text-xs text-cyber-muted">{t("finish.thumbnail.frameHint")}</p>
                </div>
              )}
              {mode === "still" && (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setPick((p) => (p + 1) % Math.max(1, stills))}
                    className={`flex items-center gap-1.5 rounded-lg border border-cyber-border bg-cyber-dark px-3 py-1.5 text-xs text-white hover:bg-cyber-card ${ring}`}
                  >
                    <SkipForward className="h-3.5 w-3.5" /> {t("finish.thumbnail.nextStill")}
                  </button>
                  <span className="text-xs text-cyber-muted">{t("finish.thumbnail.stillCount", { n: pick + 1, total: stills })}</span>
                </div>
              )}
              {mode === "upload" && (
                <div className="mt-2 space-y-1">
                  <label
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyber-border bg-cyber-dark px-3 py-1.5 text-xs text-white hover:bg-cyber-card focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue`}
                  >
                    {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageUp className="h-3.5 w-3.5" />}
                    {upload ? t("finish.thumbnail.upload.change") : t("finish.thumbnail.upload.choose")}
                    <input
                      type="file"
                      accept="image/jpeg,image/png"
                      className="sr-only"
                      disabled={uploading}
                      onChange={(e) => {
                        void onFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {upload && (
                    <p className={`text-xs ${upload.small ? "text-warning" : "text-cyber-muted"}`}>
                      {upload.small
                        ? t("finish.thumbnail.upload.small", { w: upload.width, h: upload.height })
                        : t("finish.thumbnail.upload.size", { w: upload.width, h: upload.height })}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 3 — the words */}
          <div className="max-w-xl">
            <label htmlFor="thumb-words" className="mb-1 flex items-baseline justify-between text-xs text-cyber-muted">
              <span>{t("finish.thumbnail.words")}</span>
              <span className={wordsOk || chars === 0 ? "text-cyber-muted" : "text-red-400"} aria-live="polite">
                {t("finish.thumbnail.wordsCount", { chars, max: THUMB_LIMITS.maxChars, words: wordCount, maxWords: THUMB_LIMITS.maxWords })}
              </span>
            </label>
            <input
              id="thumb-words"
              type="text"
              value={words}
              maxLength={THUMB_LIMITS.maxChars}
              onChange={(e) => setWords(e.target.value)}
              placeholder={t("finish.thumbnail.wordsPlaceholder")}
              autoComplete="off"
              className={`${field} uppercase placeholder:normal-case`}
            />
            <p className="mt-1 text-xs text-cyber-muted">{t("finish.thumbnail.wordsTip")}</p>
          </div>

          {/* 4 — colour and band */}
          <div className="grid max-w-xl gap-4 sm:grid-cols-2">
            <fieldset>
              <legend className="mb-1 text-xs text-cyber-muted">{t("finish.thumbnail.color")}</legend>
              <div className="flex flex-wrap gap-2">
                {THUMB_COLORS.map((c) => (
                  <label
                    key={c.id}
                    title={t(`finish.thumbnail.color.${c.id}`)}
                    className={`cursor-pointer rounded-lg border-2 p-0.5 focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue ${
                      color === c.id ? "border-neon-purple" : "border-transparent"
                    }`}
                  >
                    <input type="radio" name="thumb-color" value={c.id} checked={color === c.id} onChange={() => setColor(c.id)} className="sr-only" />
                    <span
                      className="flex h-9 w-12 items-center justify-center rounded-md bg-neutral-500 text-lg font-black leading-none"
                      style={{ color: css(c.ink), WebkitTextStroke: `1.5px ${css(c.outline)}`, paintOrder: "stroke fill" }}
                      aria-hidden
                    >
                      Aa
                    </span>
                    <span className="sr-only">{t(`finish.thumbnail.color.${c.id}`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="mb-1 text-xs text-cyber-muted">{t("finish.thumbnail.band")}</legend>
              <div className="flex flex-wrap gap-2">
                {(["top", "bottom"] as Band[]).map((b) => (
                  <label
                    key={b}
                    className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue ${
                      band === b ? "border-neon-purple bg-cyber-dark text-white" : "border-cyber-border bg-cyber-dark/50 text-cyber-muted"
                    }`}
                  >
                    <input type="radio" name="thumb-band" value={b} checked={band === b} onChange={() => setBand(b)} className="sr-only" />
                    {t(`finish.thumbnail.band.${b}`)}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-cyber-muted">{t(`finish.thumbnail.band.${band}Hint`)}</p>
            </fieldset>
          </div>

          {/* 5 — preview */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={makePreview}
              disabled={!canPreview}
              className={`flex items-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
              {t("finish.thumbnail.preview")}
            </button>
            <p className="text-xs text-cyber-muted">{t("finish.thumbnail.cost")}</p>
          </div>

          {preview && (
            <div className="space-y-3 rounded-lg border border-cyber-border bg-cyber-dark/60 p-3">
              {preview.of !== settings && <p className="text-xs text-warning">{t("finish.thumbnail.stale")}</p>}
              <div className="flex flex-wrap items-start gap-4">
                <div className="min-w-0 flex-1 basis-80">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/images/${preview.id}`}
                    alt={t("finish.thumbnail.previewAlt")}
                    width={1280}
                    height={720}
                    className="aspect-video w-full max-w-[640px] rounded-lg border border-cyber-border"
                  />
                  <p className="mt-1 text-xs text-cyber-muted">{t("finish.thumbnail.fullSize")}</p>
                </div>
                <div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/images/${preview.id}`} alt="" width={168} height={94} className="h-[94px] w-[168px] rounded border border-cyber-border" />
                  <p className="mt-1 w-[168px] text-xs text-cyber-muted">{t("finish.thumbnail.feedSize")}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={applyThumb}
                  disabled={applying || applied === preview.id}
                  className={`flex items-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${ring}`}
                >
                  {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {applied === preview.id ? t("finish.thumbnail.inUse") : t("finish.thumbnail.use")}
                </button>
                <a
                  href={`/api/images/${preview.id}?download=1`}
                  className={`flex items-center gap-2 rounded-lg border border-cyber-border bg-cyber-dark px-4 py-2 text-sm text-white hover:bg-cyber-card ${ring}`}
                >
                  <Download className="h-4 w-4" /> {t("finish.thumbnail.download")}
                </a>
              </div>
              <p className="text-xs text-cyber-muted">{t("finish.thumbnail.useHint")}</p>
            </div>
          )}
    </>
  );
}
