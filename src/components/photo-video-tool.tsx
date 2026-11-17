"use client";

/**
 * Photo-to-video tool: choose Old photo / New photo → upload → pick a gentle
 * motion style → likeness-checked video (mp4 + GIF preview). Guests can set
 * everything up and are sent to signup on submit; one credit per video,
 * returned when the result can't be certified.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Camera,
  Clapperboard,
  Download,
  FileCheck2,
  HeartHandshake,
  ImageUp,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { track } from "@/lib/track";
import {
  DEFAULT_PRESET,
  MOTION_PRESETS,
  looksMonochrome,
  type PhotoVideoKindKey,
} from "@/lib/photo-video-presets";

type Status = "queued" | "processing" | "ready" | "rejected" | "failed" | "expired";

interface JobItem {
  id: string;
  status: Status;
  kind: PhotoVideoKindKey;
  preset: string;
  durationSec: number;
  likeness: number | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

interface JobDetail extends JobItem {
  qa: {
    method?: "ai-motion" | "push-in" | "colour-dissolve";
    attempts?: number;
    fallbackNote?: string;
    restore?: { used: boolean; likeness: number | null; notes: string };
    colour?: { likeness: number | null };
    video?: { frameLikeness?: number[]; likeness?: number; nothingAdded?: boolean; noSpeech?: boolean } | null;
  } | null;
  provenance: unknown | null;
}

const PACKS = [
  { id: "restoreSingle", n: 1, price: "$9", per: "$9 a video" },
  { id: "restorePack10", n: 10, price: "$49", per: "$4.90 a video", best: true },
  { id: "restorePack50", n: 50, price: "$149", per: "$2.98 a video" },
  { id: "restorePack100", n: 100, price: "$249", per: "$2.49 a video" },
];

const NEXT = "/photo-to-video";
const presetLabel = (key: string) => MOTION_PRESETS.find((p) => p.key === key)?.label ?? key;

/** Browser-side prep: apply the photo's EXIF orientation (phone pictures),
 *  cap at 2048 px, and check whether it's black-and-white. TIFF and other
 *  formats the browser can't draw are sent as they are. */
async function prepare(file: File): Promise<{ blob: Blob; mono: boolean | null; preview: string | null }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bmp, 0, 0, w, h);
    const s = document.createElement("canvas");
    s.width = 64;
    s.height = 64;
    const sctx = s.getContext("2d");
    let mono: boolean | null = null;
    if (sctx) {
      sctx.drawImage(bmp, 0, 0, 64, 64);
      mono = looksMonochrome(sctx.getImageData(0, 0, 64, 64).data, 4);
    }
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.95));
    if (!blob) throw new Error("encode failed");
    return { blob, mono, preview: c.toDataURL("image/jpeg", 0.8) };
  } catch {
    return { blob: file, mono: null, preview: null };
  }
}

export default function PhotoVideoTool() {
  const [mode, setMode] = useState<PhotoVideoKindKey>("old");
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [credits, setCredits] = useState(0);
  const [items, setItems] = useState<JobItem[]>([]);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [mono, setMono] = useState<boolean | null>(null);
  const [preset, setPreset] = useState<string>(DEFAULT_PRESET.old);
  const [duration, setDuration] = useState<6 | 10>(6);
  const [restoreFirst, setRestoreFirst] = useState(true);
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<JobDetail | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);

  const switchMode = useCallback((m: PhotoVideoKindKey) => {
    setMode(m);
    setPreset(DEFAULT_PRESET[m]);
    setMsg(null);
  }, []);

  // The page's "Old photo / New photo" links use #old / #new.
  useEffect(() => {
    const sync = () => {
      const h = window.location.hash.replace("#", "");
      if (h === "new" || h === "old") switchMode(h);
    };
    const t = setTimeout(sync, 0);
    window.addEventListener("hashchange", sync);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", sync);
    };
  }, [switchMode]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/photo-video");
      if (r.status === 401) { setSignedIn(false); return; }
      const d = await r.json();
      setSignedIn(true);
      setCredits(Number(d?.credits ?? 0));
      setItems(Array.isArray(d?.jobs) ? d.jobs : []);
    } catch { /* transient */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    if (!items.some((i) => i.status === "queued" || i.status === "processing")) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [items, load]);

  async function pick(f: File | undefined | null) {
    if (!f) return;
    setMsg(null);
    setFileName(f.name);
    const p = await prepare(f);
    setFile(p.blob);
    setPreview(p.preview);
    setMono(p.mono);
    if (p.mono === false && preset === "colour-bloom") setPreset(DEFAULT_PRESET.old);
  }

  const presets = MOTION_PRESETS.filter((p) => p.kind === mode);
  const canSubmit = !!file && consent && !busy;

  async function submit() {
    if (!file || busy) return;
    if (!consent) { setMsg("Please tick the box to confirm you have the right to use this photo."); return; }
    if (signedIn === false) {
      window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`);
      return;
    }
    setBusy(true);
    setMsg(null);
    track("photo_video_submit", { kind: mode, preset, duration });
    try {
      const fd = new FormData();
      fd.append("photo", file, fileName || "photo.jpg");
      fd.append("kind", mode);
      fd.append("preset", preset);
      fd.append("duration", String(duration));
      fd.append("consent", "1");
      if (mode === "old" && restoreFirst) fd.append("restoreFirst", "1");
      if (note.trim()) fd.append("note", note.trim());
      const r = await fetch("/api/photo-video", { method: "POST", body: fd });
      const d = await r.json().catch(() => null);
      if (r.status === 401) {
        window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`);
        return;
      }
      if (r.status === 402 || d?.error === "no_credits") {
        setMsg("You're out of credits. Pick up a pack below and your video is one click away.");
        document.getElementById("video-packs")?.scrollIntoView({ behavior: "smooth" });
        return;
      }
      if (!r.ok) { setMsg(String(d?.error ?? "Upload failed — please try again")); return; }
      setFile(null);
      setPreview(null);
      setFileName("");
      setNote("");
      setConsent(false);
      setCredits(Number(d?.credits ?? 0));
      setMsg("Your video is in line. It usually takes a few minutes — you can leave this page and come back.");
      await load();
    } catch {
      setMsg("Upload failed — please try again");
    } finally {
      setBusy(false);
    }
  }

  async function buy(packId: string) {
    track("photo_video_pack_click", { pack: packId });
    if (
      (busy || file) &&
      !window.confirm(
        busy
          ? "Your photo is still uploading. Leave for checkout anyway? You may need to add it again when you come back."
          : "The photo you chose hasn't been sent yet. Leave for checkout anyway? You'll need to choose it again when you come back."
      )
    ) return;
    try {
      const r = await fetch("/api/checkout/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pack: packId, from: "photo-to-video" }),
      });
      if (r.status === 401) {
        window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`);
        return;
      }
      const d = await r.json().catch(() => null);
      if (d?.checkoutUrl) { window.location.assign(String(d.checkoutUrl)); return; }
      if (d?.granted) { setMsg("Credits added."); await load(); return; }
      if (d?.demo) { setMsg(String(d?.error ?? "Payments aren't live quite yet.")); return; }
      setMsg(String(d?.error ?? "Checkout couldn't be started"));
    } catch {
      setMsg("Checkout couldn't be started");
    }
  }

  async function openJob(id: string) {
    try {
      const r = await fetch(`/api/photo-video/${id}`);
      if (!r.ok) return;
      setOpen((await r.json()) as JobDetail);
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const chip = (s: Status) => {
    const map: Record<Status, [string, string]> = {
      queued: ["In line", "bg-amber-500/15 text-amber-300 border-amber-500/30"],
      processing: ["Making & checking…", "bg-electric-blue/15 text-electric-blue border-electric-blue/30"],
      ready: ["Ready ✓", "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"],
      rejected: ["Not delivered — refunded", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
      failed: ["Didn't finish — refunded", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
      expired: ["Files removed after 90 days", "bg-cyber-dark text-cyber-muted border-neon-purple/20"],
    };
    const [label, cls] = map[s] ?? map.failed;
    return <span className={`text-[11px] px-2 py-0.5 rounded-full border ${cls}`}>{label}</span>;
  };

  const tabCls = (on: boolean) =>
    `flex-1 sm:flex-none px-4 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple ${
      on ? "bg-amber-500/20 text-amber-300" : "text-cyber-muted hover:text-foreground"
    }`;

  return (
    <div className="space-y-10">
      <div className="rounded-2xl bg-gradient-to-r from-amber-500/80 via-neon-purple to-electric-blue p-[1.5px]">
        <div className="bg-cyber-card rounded-2xl p-5 sm:p-6">
          <div className="flex items-center justify-between mb-5 gap-3 flex-wrap">
            <div role="tablist" aria-label="Kind of photo" className="flex w-full sm:w-auto rounded-lg border border-neon-purple/40 overflow-hidden">
              <button role="tab" aria-selected={mode === "old"} onClick={() => switchMode("old")} className={tabCls(mode === "old")}>
                Old photo
              </button>
              <button role="tab" aria-selected={mode === "new"} onClick={() => switchMode("new")} className={tabCls(mode === "new")}>
                New photo
              </button>
            </div>
            {signedIn && (
              <span className="text-xs text-cyber-muted">
                <span className="text-amber-300 font-semibold">{credits}</span> credit{credits === 1 ? "" : "s"} left
              </span>
            )}
          </div>

          <h3 className="font-semibold text-foreground flex items-center gap-2 mb-3">
            <ImageUp className="w-4 h-4 text-amber-400" aria-hidden />
            {mode === "old" ? "1. Add an old photo (a scan or a phone picture of the print)" : "1. Add a photo you took"}
          </h3>

          <div
            role="button"
            tabIndex={0}
            aria-label="Choose a photo to animate"
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files?.[0]); }}
            onClick={() => fileRef.current?.click()}
            className="cursor-pointer rounded-xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] hover:border-neon-purple hover:bg-neon-purple/[0.08] hover:shadow-[0_0_24px_rgba(168,85,247,0.3)] focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple transition-all p-6 text-center"
          >
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="The photo you chose, ready to animate" className="max-h-60 mx-auto rounded-lg" />
            ) : file ? (
              <p className="text-sm text-foreground">{fileName} is ready.</p>
            ) : (
              <p className="text-sm text-cyber-muted">
                Drop a photo here, or click to choose one.
                <br />
                <span className="text-xs">JPG, PNG, WebP or TIFF · up to 15 MB · at least 200 px on each side</span>
              </p>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/tiff"
              className="hidden"
              onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }}
            />
          </div>
          <div className="mt-2 flex justify-center sm:hidden">
            <button
              type="button"
              onClick={() => camRef.current?.click()}
              className="text-xs text-cyber-muted hover:text-foreground flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neon-purple/30"
            >
              <Camera className="w-3.5 h-3.5" aria-hidden /> Take a picture with your camera
            </button>
            <input
              ref={camRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }}
            />
          </div>

          <fieldset className="mt-6">
            <legend className="font-semibold text-foreground mb-3 flex items-center gap-2">
              <Clapperboard className="w-4 h-4 text-amber-400" aria-hidden /> 2. Choose how it moves
            </legend>
            <div className="grid sm:grid-cols-3 gap-3">
              {presets.map((p) => {
                const disabled = !!p.monochromeOnly && mono === false;
                const on = preset === p.key;
                return (
                  <label
                    key={p.key}
                    className={`rounded-xl border p-4 transition-colors ${
                      disabled
                        ? "opacity-50 cursor-not-allowed border-neon-purple/15"
                        : on
                          ? "cursor-pointer border-amber-400/80 bg-amber-500/[0.06] shadow-[0_0_18px_rgba(245,158,11,0.15)]"
                          : "cursor-pointer border-neon-purple/30 hover:border-neon-purple/60"
                    } focus-within:ring-2 focus-within:ring-neon-purple`}
                  >
                    <input
                      type="radio"
                      name="preset"
                      value={p.key}
                      checked={on}
                      disabled={disabled}
                      onChange={() => setPreset(p.key)}
                      className="sr-only"
                    />
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{p.label}</span>
                      {p.key === DEFAULT_PRESET[mode] && (
                        <span className="text-[10px] text-amber-300 border border-amber-400/30 rounded-full px-2 py-0.5">
                          {mode === "old" ? "Suggested" : "Most loved"}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block text-xs text-cyber-muted">{p.blurb}</span>
                    {disabled && (
                      <span className="mt-1 block text-[11px] text-amber-300">This photo already has colour.</span>
                    )}
                  </label>
                );
              })}
            </div>
            {mode === "old" && (
              <p className="mt-3 text-xs text-cyber-muted flex gap-2">
                <HeartHandshake className="w-4 h-4 text-amber-400 shrink-0" aria-hidden />
                If the photo is of someone who has passed, we suggest Slow memory: only the camera moves, so
                their face stays exactly as you remember it.
              </p>
            )}
          </fieldset>

          <div className="mt-6 grid sm:grid-cols-2 gap-4">
            <fieldset>
              <legend className="text-sm font-semibold text-foreground mb-2">3. Length</legend>
              <div className="flex gap-2">
                {([6, 10] as const).map((d) => (
                  <label
                    key={d}
                    className={`flex-1 text-center cursor-pointer rounded-lg border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-neon-purple ${
                      duration === d ? "border-amber-400/80 text-amber-300 bg-amber-500/[0.06]" : "border-neon-purple/30 text-cyber-muted"
                    }`}
                  >
                    <input type="radio" name="duration" className="sr-only" checked={duration === d} onChange={() => setDuration(d)} />
                    {d} seconds
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="pv-note" className="text-sm font-semibold text-foreground mb-2 block">
                A note about the photo <span className="font-normal text-cyber-muted">(optional)</span>
              </label>
              <input
                id="pv-note"
                type="text"
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={mode === "old" ? "e.g. “my grandparents, 1958, on their wedding day”" : "e.g. “the lake at sunset, last summer”"}
                className="w-full px-3 py-2 bg-cyber-dark border border-neon-purple/60 rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50"
              />
              <p className="mt-1 text-[11px] text-cyber-muted">Used only as background. It can&apos;t add anything to the picture.</p>
            </div>
          </div>

          {mode === "old" && (
            <label className="mt-4 flex items-start gap-2 text-sm text-cyber-muted cursor-pointer select-none">
              <input
                type="checkbox"
                checked={restoreFirst}
                onChange={(e) => setRestoreFirst(e.target.checked)}
                className="mt-0.5 accent-amber-400"
              />
              <span>
                Gently repair scratches and fading first. We only use the repair if it passes our likeness
                check; otherwise we animate your photo as it is.
              </span>
            </label>
          )}

          <label className="mt-4 flex items-start gap-2 text-sm text-foreground cursor-pointer select-none rounded-lg border border-amber-400/40 bg-amber-500/[0.04] p-3">
            <input
              type="checkbox"
              required
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5 accent-amber-400"
            />
            <span>
              I have the right to use this photo, and the people in it (or their family) would be comfortable
              seeing it move.
            </span>
          </label>

          <button
            onClick={submit}
            disabled={!canSubmit}
            className="mt-5 w-full px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Sparkles className="w-4 h-4" aria-hidden />}
            {signedIn === false ? "Create a free account to make the video" : "Make my video — 1 credit"}
          </button>
          <p className="mt-2 text-xs text-cyber-muted text-center">
            Silent, gentle motion only. If the result doesn&apos;t pass our likeness check, we don&apos;t send it and your
            credit comes back.
          </p>
          {msg && <p role="status" className="mt-3 text-sm text-amber-300 text-center">{msg}</p>}
        </div>
      </div>

      {signedIn && items.length > 0 && (
        <div>
          <h3 className="font-semibold text-foreground mb-3">Your videos</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {items.map((it) => (
              <button
                key={it.id}
                onClick={() => openJob(it.id)}
                className="text-left bg-cyber-card border border-neon-purple/20 hover:border-neon-purple/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple rounded-xl p-3 transition-colors"
              >
                <div className="aspect-[4/3] rounded-lg overflow-hidden bg-cyber-dark mb-2">
                  {it.status !== "expired" && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/photo-video/${it.id}?file=${it.status === "ready" ? "gif" : "still"}`}
                      alt={it.status === "ready" ? "Preview of your video" : "Your photo"}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  {chip(it.status)}
                  <span className="text-[11px] text-cyber-muted">
                    {presetLabel(it.preset)} · {it.durationSec}s
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div id="video-packs">
        <h3 className="font-semibold text-foreground mb-1">Credits</h3>
        <p className="text-xs text-cyber-muted mb-3">
          One credit makes one video. Credits are shared with photo restoration and headshots, and never expire.
        </p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {PACKS.map((p) => (
            <div
              key={p.id}
              className={`bg-cyber-card rounded-xl p-4 sm:p-5 border ${p.best ? "border-amber-400/60 shadow-[0_0_30px_rgba(245,158,11,0.15)]" : "border-neon-purple/20"}`}
            >
              {p.best && <p className="text-[11px] text-amber-300 mb-1">Most popular</p>}
              <p className="text-2xl font-bold text-foreground">{p.price}</p>
              <p className="text-xs sm:text-sm text-cyber-muted">
                {p.n} video{p.n > 1 ? "s" : ""} · {p.per}
              </p>
              <button
                onClick={() => buy(p.id)}
                className="mt-4 w-full px-3 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Get {p.n === 1 ? "1 credit" : `${p.n} credits`}
              </button>
            </div>
          ))}
        </div>
      </div>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Your video"
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setOpen(null)}
        >
          <div
            className="bg-cyber-card rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-5 border border-neon-purple/30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h4 className="font-semibold text-foreground">
                {presetLabel(open.preset)} · {open.durationSec} seconds
              </h4>
              <button onClick={() => setOpen(null)} aria-label="Close" className="text-cyber-muted hover:text-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>

            {open.status === "ready" ? (
              <>
                <video
                  src={`/api/photo-video/${open.id}?file=mp4`}
                  controls
                  autoPlay
                  muted
                  loop
                  playsInline
                  className="w-full rounded-xl bg-black"
                  aria-label="Your photo, gently moving"
                />
                {open.qa?.fallbackNote && <p className="mt-3 text-sm text-amber-300">{open.qa.fallbackNote}</p>}
                <div className="mt-4 bg-cyber-dark rounded-xl p-4 text-sm">
                  <p className="flex items-center gap-2 text-emerald-300 font-semibold">
                    <BadgeCheck className="w-4 h-4" aria-hidden />
                    {open.qa?.method === "push-in"
                      ? "Your photo, untouched — only the camera moves"
                      : `Likeness checked: ${open.likeness ?? "—"}/100 on its weakest frame`}
                  </p>
                  <ul className="mt-2 grid sm:grid-cols-2 gap-1 text-xs text-cyber-muted">
                    {open.qa?.video?.frameLikeness && (
                      <li>Start / middle / end: {open.qa.video.frameLikeness.join(" / ")}</li>
                    )}
                    {open.qa?.method === "ai-motion" && <li>Nothing added: verified</li>}
                    {open.qa?.method === "ai-motion" && <li>No talking: verified</li>}
                    {open.qa?.method === "colour-dissolve" && <li>Colour version checked: {open.qa.colour?.likeness}/100</li>}
                    {open.qa?.restore && (
                      <li>{open.qa.restore.used ? `Repaired first (likeness ${open.qa.restore.likeness}/100)` : "Animated as uploaded (repair not used)"}</li>
                    )}
                    {open.qa?.attempts ? <li>Tries used: {open.qa.attempts} of 2</li> : null}
                  </ul>
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <a
                    href={`/api/photo-video/${open.id}?file=mp4&download=1`}
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" aria-hidden /> Video (MP4)
                  </a>
                  <a
                    href={`/api/photo-video/${open.id}?file=gif&download=1`}
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" aria-hidden /> GIF for sharing
                  </a>
                  <a
                    href={`/api/photo-video/${open.id}?file=original&download=1`}
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" aria-hidden /> Your original
                  </a>
                  {open.provenance != null && (
                    <button
                      onClick={() => {
                        const blob = new Blob([JSON.stringify(open.provenance, null, 2)], { type: "application/json" });
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = `video-record-${open.id.slice(3, 11)}.json`;
                        a.click();
                        URL.revokeObjectURL(a.href);
                      }}
                      className="px-4 py-2 rounded-lg border border-emerald-400/40 text-sm text-emerald-300 flex items-center gap-2"
                    >
                      <FileCheck2 className="w-4 h-4" aria-hidden /> Signed record
                    </button>
                  )}
                </div>
                <p className="mt-3 text-[11px] text-cyber-muted">
                  Files are kept for 90 days, then deleted. Download anything you want to keep.
                </p>
              </>
            ) : (
              <div>
                {open.status !== "expired" && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/photo-video/${open.id}?file=still`} alt="Your photo" className="w-full rounded-xl" />
                )}
                <p className="mt-3 text-sm text-cyber-muted">
                  {open.status === "queued" && "Waiting its turn. Videos are made one at a time, usually within a few minutes."}
                  {open.status === "processing" && "Being made and checked frame by frame right now."}
                  {(open.status === "rejected" || open.status === "failed") && (open.error ?? "This one didn't make it through.")}
                  {open.status === "expired" && "This video's files were deleted after 90 days, as promised."}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
