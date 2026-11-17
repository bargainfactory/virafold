"use client";

/**
 * Passport & visa photo tool: choose the document → take a selfie or upload
 * a photo → on-device checks with plain-language fixes → the server makes a
 * watermarked preview (free, retake as often as you like) → $14.99 unlocks
 * the digital file and a printable 4 x 6 in sheet.
 *
 * Face analysis runs in the browser with self-hosted MediaPipe models, loaded
 * on demand. Signed-out visitors can do everything up to the preview; their
 * photo waits in sessionStorage while they create an account.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check as CheckIcon,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  ImageUp,
  Info,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Timer,
  X,
  XCircle,
} from "lucide-react";
import { track } from "@/lib/track";
import {
  PASSPORT_SPECS,
  defaultSpecForLocale,
  digitalLabel,
  fileLimitLabel,
  getSpec,
  printLabel,
  sheetLayout,
  specTitle,
  type PassportSpec,
} from "@/lib/photo/passport-specs";
import type { Analysis, Check, Crops, LiveHint } from "@/lib/photo/passport-client";

type Client = typeof import("@/lib/photo/passport-client");
let clientP: Promise<Client> | null = null;
const loadClient = () => (clientP ??= import("@/lib/photo/passport-client"));

const STORE_KEY = "vf_passport_state_v1";

interface OrderInfo {
  id: string;
  status: "preview" | "paid";
  specKey: string;
  digital: { widthPx: number; heightPx: number; bytes: number } | null;
  sheet: { copies: number } | null;
  expiresAt?: string;
}

interface Props {
  /** Spec key to start with (the country pages). */
  initialSpec?: string;
}

const kb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);

export default function PassportPhotoTool({ initialSpec }: Props) {
  const [specKey, setSpecKey] = useState<string>(initialSpec && getSpec(initialSpec) ? initialSpec : "us-passport");
  const spec = getSpec(specKey) ?? PASSPORT_SPECS[0];
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [paidOrders, setPaidOrders] = useState<{ id: string; specKey: string; paidAt: string | null }[]>([]);

  const srcRef = useRef<HTMLCanvasElement | null>(null);
  const [source, setSourceState] = useState<HTMLCanvasElement | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [background, setBackground] = useState<"replace" | "keep">("replace");
  const [nudge, setNudge] = useState(0);
  const [confirmGlasses, setConfirmGlasses] = useState(false);
  const [confirmCovering, setConfirmCovering] = useState(false);
  const [ackRestricted, setAckRestricted] = useState(false);
  const [override, setOverride] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderInfo | null>(null);
  const [orderCrops, setOrderCrops] = useState<Crops | null>(null);
  const [showGuides, setShowGuides] = useState(true);
  const [client, setClient] = useState<Client | null>(null);
  const [pendingOrder, setPendingOrder] = useState<string | null>(null);
  /** Back from checkout with ?paid=1: Buy is never offered while this is set. */
  const [paidReturn, setPaidReturn] = useState<"confirming" | "slow" | null>(null);
  const [buying, setBuying] = useState(false);
  const resumeRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const toolRef = useRef<HTMLDivElement>(null);

  // Default document from the browser's region, unless the page preset one.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!initialSpec) setSpecKey(defaultSpecForLocale(navigator.language).key);
    }, 0);
    return () => clearTimeout(t);
  }, [initialSpec]);

  useEffect(() => {
    // Documents whose rules forbid alteration start on "Keep my background".
    setTimeout(() => setBackground(spec.editPolicy === "no-edits" || spec.preferKeepBackground ? "keep" : "replace"), 0);
  }, [spec.editPolicy, spec.preferKeepBackground]);

  const loadAccount = useCallback(async () => {
    try {
      const r = await fetch("/api/passport");
      if (r.status === 401) { setSignedIn(false); return; }
      const d = await r.json();
      setSignedIn(true);
      const list = Array.isArray(d?.orders) ? d.orders : [];
      setPaidOrders(list.filter((o: { status: string }) => o.status === "paid"));
    } catch { /* transient */ }
  }, []);

  const loadOrder = useCallback(async (id: string): Promise<OrderInfo | null> => {
    try {
      const r = await fetch(`/api/passport/${encodeURIComponent(id)}`);
      if (r.status === 401) { setSignedIn(false); return null; }
      if (!r.ok) return null;
      const d = (await r.json()) as OrderInfo;
      setOrder(d);
      if (getSpec(d.specKey)) setSpecKey(d.specKey);
      return d;
    } catch {
      return null;
    }
  }, []);

  const runAnalysis = useCallback(async () => {
    const src = srcRef.current;
    if (!src) return;
    setAnalyzing(true);
    setAnalysis(null);
    setMsg(null);
    try {
      const c = await loadClient();
      setClient(c);
      const a = await c.analyzePhoto(src);
      setAnalysis(a);
    } catch {
      setMsg("The face checker couldn't start in this browser. Try a recent Chrome, Edge, Safari or Firefox.");
    } finally {
      setAnalyzing(false);
    }
  }, []);

  const setSource = useCallback(
    (canvas: HTMLCanvasElement) => {
      srcRef.current = canvas;
      setSourceState(canvas);
      setOrder(null);
      setOrderCrops(null);
      setNudge(0);
      setOverride(false);
      void runAnalysis();
      setTimeout(() => toolRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    },
    [runAnalysis]
  );

  // First load: account, ?order=, or a photo waiting from before sign-up.
  useEffect(() => {
    const t = setTimeout(async () => {
      void loadAccount();
      loadClient().then((c) => { setClient(c); c.preloadModels(); }).catch(() => {});
      const params = new URLSearchParams(window.location.search);
      const oid = params.get("order");
      if (oid) {
        setPendingOrder(oid);
        const paidFlag = params.get("paid") === "1";
        if (paidFlag) setPaidReturn("confirming");
        const o = await loadOrder(oid);
        if (paidFlag && o?.status !== "paid") {
          // Back from a completed checkout: the webhook can lag. Poll with
          // backoff for up to 3 minutes; Buy stays hidden the whole time.
          const until = Date.now() + 180_000;
          let wait = 2000;
          let done = false;
          while (!done && Date.now() < until) {
            await new Promise((r) => setTimeout(r, wait));
            wait = Math.min(15_000, Math.round(wait * 1.5));
            const n = await loadOrder(oid);
            if (n?.status === "paid") done = true;
          }
          if (!done) setPaidReturn("slow");
        }
        return;
      }
      let saved: { specKey?: string; photo?: string; background?: "replace" | "keep"; nudge?: number; ts?: number; confirms?: boolean[] } | null = null;
      try {
        saved = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "null");
      } catch { saved = null; }
      if (saved?.photo && saved.ts && Date.now() - saved.ts < 3 * 3600_000) {
        try { sessionStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
        if (saved.specKey && getSpec(saved.specKey)) setSpecKey(saved.specKey);
        if (saved.background) setTimeout(() => setBackground(saved!.background!), 10);
        const [g, cv, ack, ov] = Array.isArray(saved.confirms) ? saved.confirms : [];
        setConfirmGlasses(Boolean(g));
        setConfirmCovering(Boolean(cv));
        setAckRestricted(Boolean(ack));
        try {
          const c = await loadClient();
          // Decode by hand: connect-src 'self' blocks fetch() of data: URLs.
          const bin = atob(saved.photo.split(",")[1] ?? "");
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: "image/jpeg" });
          const canvas = await c.loadImageFile(blob);
          resumeRef.current = true;
          setSource(canvas);
          if (typeof saved.nudge === "number") setNudge(saved.nudge);
          setOverride(Boolean(ov));
        } catch { /* start fresh */ }
      }
    }, 0);
    return () => clearTimeout(t);
  }, [loadAccount, loadOrder, setSource]);

  const crops: Crops | null = useMemo(
    () => (client && analysis ? client.cropsFor(analysis, spec, nudge) : null),
    [client, analysis, spec, nudge]
  );
  const checks: Check[] = useMemo(
    () => (client && analysis && crops ? client.buildChecks(analysis, spec, crops, background) : []),
    [client, analysis, crops, spec, background]
  );
  const critical = checks.some((c) => c.status === "fail" && c.critical);
  const softFails = checks.some((c) => c.status === "fail" && !c.critical);
  const needConfirm = !confirmGlasses || !confirmCovering || (spec.acceptance === "restricted" && !ackRestricted);
  const canMake = Boolean(analysis && crops?.digital) && !critical && (!softFails || override) && !needConfirm && spec.sellable;

  async function pickFile(f: File | undefined | null) {
    if (!f) return;
    if (f.size > 40 * 1024 * 1024) { setMsg("That file is very large. Try a photo under 40 MB."); return; }
    setMsg(null);
    try {
      const c = await loadClient();
      setClient(c);
      setSource(await c.loadImageFile(f));
      track("passport_upload", { spec: specKey });
    } catch {
      setMsg("We couldn't open that image. Use a JPG, PNG or WebP photo (on iPhone, HEIC works in Safari).");
    }
  }

  async function savePending() {
    const src = srcRef.current;
    if (!src) return;
    try {
      const s = Math.min(1, 1600 / Math.max(src.width, src.height));
      const c = document.createElement("canvas");
      c.width = Math.round(src.width * s);
      c.height = Math.round(src.height * s);
      c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
      const photo = c.toDataURL("image/jpeg", 0.9);
      sessionStorage.setItem(STORE_KEY, JSON.stringify({ specKey, photo, background, nudge, ts: Date.now(), confirms: [confirmGlasses, confirmCovering, ackRestricted, override] }));
    } catch { /* storage full or blocked: they'll retake */ }
  }

  function goSignup(path?: string) {
    window.location.assign(`/signup?next=${encodeURIComponent(path ?? window.location.pathname)}`);
  }

  async function makePhoto() {
    const src = srcRef.current;
    if (!src || !analysis || !crops?.digital || !client || busy) return;
    if (signedIn === false) {
      await savePending();
      goSignup();
      return;
    }
    setBusy(true);
    setMsg(null);
    track("passport_make", { spec: specKey });
    try {
      const fd = new FormData();
      fd.append("photo", await client.canvasToBlob(src, "image/jpeg", 0.92), "photo.jpg");
      if (background === "replace" && analysis.mask) {
        fd.append("mask", await client.canvasToBlob(analysis.mask, "image/png"), "mask.png");
      }
      fd.append("crop", JSON.stringify(crops.digital.rect));
      if (crops.print) fd.append("printCrop", JSON.stringify(crops.print.rect));
      if (analysis.faceBox) fd.append("face", JSON.stringify(analysis.faceBox));
      fd.append("spec", specKey);
      fd.append("background", background === "replace" && analysis.mask ? "replace" : "keep");
      fd.append("checks", JSON.stringify(checks.map((c) => ({ id: c.id, status: c.status }))));
      const r = await fetch("/api/passport", { method: "POST", body: fd });
      if (r.status === 401) {
        await savePending();
        goSignup();
        return;
      }
      const d = await r.json().catch(() => null);
      if (!r.ok) { setMsg(String(d?.error ?? "Something went wrong; try again.")); return; }
      setOrder({ id: d.id, status: "preview", specKey, digital: d.digital, sheet: d.sheet });
      setOrderCrops(crops);
      setTimeout(() => document.getElementById("passport-preview")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } catch {
      setMsg("Something went wrong; try again.");
    } finally {
      setBusy(false);
    }
  }

  // After sign-up, carry straight on to the preview when nothing blocks it.
  useEffect(() => {
    if (!resumeRef.current || !analysis || signedIn !== true) return;
    resumeRef.current = false;
    if (!critical && (!softFails || override) && !needConfirm) setTimeout(() => void makePhoto(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, signedIn]);

  async function buy() {
    if (!order || buying || paidReturn) return;
    track("passport_buy_click", { spec: order.specKey });
    setMsg(null);
    setBuying(true);
    let leaving = false;
    try {
      const r = await fetch("/api/checkout/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pack: "passportPhoto", ref: order.id }),
      });
      if (r.status === 401) { leaving = true; goSignup(`${window.location.pathname}?order=${order.id}`); return; }
      const d = await r.json().catch(() => null);
      // Keep the button disabled while the browser leaves for checkout.
      if (d?.checkoutUrl) { leaving = true; window.location.assign(String(d.checkoutUrl)); return; }
      if (d?.granted) { await loadOrder(order.id); void loadAccount(); return; }
      if (d?.demo) { setMsg(String(d?.error ?? "Payments aren't switched on yet. Please check back soon.")); return; }
      setMsg(String(d?.error ?? "Checkout couldn't start; try again."));
    } catch {
      setMsg("Checkout couldn't start; try again.");
    } finally {
      if (!leaving) setBuying(false);
    }
  }

  function retake() {
    srcRef.current = null;
    setSourceState(null);
    setAnalysis(null);
    setOrder(null);
    setOrderCrops(null);
    setMsg(null);
    setPaidReturn(null);
    setPendingOrder(null);
    if (window.location.search.includes("order=")) window.history.replaceState(null, "", window.location.pathname);
  }

  const hasSource = Boolean(source);

  return (
    <div className="space-y-6" ref={toolRef} id="passport-tool">
      {/* 1. Document */}
      <section aria-labelledby="pp-step1" className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-5 sm:p-6">
        <h2 id="pp-step1" className="font-semibold text-foreground flex items-center gap-2">
          <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 text-xs flex items-center justify-center">1</span>
          Which document is it for?
        </h2>
        <SpecPicker value={specKey} onChange={(k) => { setSpecKey(k); setAckRestricted(false); }} />
        <SpecSummary spec={spec} />
      </section>

      {/* 2. Photo */}
      <section aria-labelledby="pp-step2" className="rounded-2xl bg-gradient-to-r from-amber-500/80 via-neon-purple to-electric-blue p-[1.5px]">
        <div className="bg-cyber-card rounded-2xl p-5 sm:p-6">
          <h2 id="pp-step2" className="font-semibold text-foreground flex items-center gap-2 mb-1">
            <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 text-xs flex items-center justify-center">2</span>
            Take or upload a photo
          </h2>
          <p className="text-sm text-cyber-muted mb-4">
            Face a window in daylight, against a plain light wall. Ask someone to take it, or prop
            your phone about 1 to 1.5 m away and use the timer: arm&apos;s-length selfies make noses look bigger.
          </p>

          {!spec.sellable ? (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/[0.06] p-4 text-sm text-cyber-muted">
              <p className="text-foreground font-semibold flex items-center gap-2 mb-1">
                <AlertTriangle className="w-4 h-4 text-amber-400" /> We don&apos;t make photos for this document
              </p>
              {spec.acceptanceNote}
            </div>
          ) : cameraOpen ? (
            <CameraCapture
              spec={spec}
              onClose={() => setCameraOpen(false)}
              onCapture={(c) => { setCameraOpen(false); setSource(c); track("passport_camera_capture", { spec: specKey }); }}
            />
          ) : (
            <div className="grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => { setMsg(null); setCameraOpen(true); }}
                className="rounded-xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] hover:border-neon-purple hover:bg-neon-purple/[0.08] hover:shadow-[0_0_24px_rgba(168,85,247,0.3)] focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple transition-all p-6 text-center"
              >
                <Camera className="w-7 h-7 text-amber-400 mx-auto mb-2" />
                <span className="block font-semibold text-foreground">Use my camera</span>
                <span className="block text-xs text-cyber-muted mt-1">Live hints while you line up</span>
              </button>
              <div
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); void pickFile(e.dataTransfer.files?.[0]); }}
                className="cursor-pointer rounded-xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] hover:border-neon-purple hover:bg-neon-purple/[0.08] hover:shadow-[0_0_24px_rgba(168,85,247,0.3)] focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple transition-all p-6 text-center"
              >
                <ImageUp className="w-7 h-7 text-amber-400 mx-auto mb-2" />
                <span className="block font-semibold text-foreground">Upload a photo</span>
                <span className="block text-xs text-cyber-muted mt-1">Front-facing · JPG, PNG or WebP · drop it here</span>
                <label htmlFor="pp-file" className="sr-only">Choose a photo to upload</label>
                <input
                  id="pp-file"
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  className="hidden"
                  onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ""; }}
                />
              </div>
            </div>
          )}
          {!hasSource && msg && <p className="mt-3 text-sm text-amber-300" role="alert">{msg}</p>}
        </div>
      </section>

      {/* 3. Check */}
      {hasSource && !order && (
        <section aria-labelledby="pp-step3" className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
            <h2 id="pp-step3" className="font-semibold text-foreground flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 text-xs flex items-center justify-center">3</span>
              Check the photo
            </h2>
            <button type="button" onClick={retake} className="text-xs text-cyber-muted hover:text-foreground flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> Use a different photo
            </button>
          </div>

          <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-6">
            <div>
              <CropOverlay source={source} crops={crops} analysis={analysis} />
              {analysis?.geometry && (
                <div className="mt-3">
                  <label htmlFor="pp-nudge" className="text-xs text-cyber-muted flex justify-between">
                    <span>Top of head line</span>
                    <span>{nudge === 0 ? "auto" : nudge > 0 ? "higher" : "lower"}</span>
                  </label>
                  <input
                    id="pp-nudge"
                    type="range"
                    min={-12}
                    max={12}
                    value={Math.round(nudge * 100)}
                    onChange={(e) => setNudge(Number(e.target.value) / 100)}
                    className="w-full accent-amber-400"
                  />
                  <p className="text-[11px] text-cyber-muted">
                    If the amber line isn&apos;t at the top of your head (hair included), slide it there.
                  </p>
                </div>
              )}
            </div>

            <div>
              {analyzing && (
                <p className="text-sm text-cyber-muted flex items-center gap-2" role="status">
                  <Loader2 className="w-4 h-4 animate-spin" /> Checking your photo on this device…
                </p>
              )}
              {checks.length > 0 && (
                <ul className="space-y-2" aria-label="Photo checks">
                  {checks.map((c) => (
                    <li key={c.id} className="flex gap-2.5 text-sm">
                      {c.status === "pass" ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-label="Passed" />
                      ) : c.status === "warn" ? (
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-label="Worth a look" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-label="Needs fixing" />
                      )}
                      <span>
                        <span className="text-foreground">{c.label}</span>
                        {c.fix && <span className="block text-xs text-cyber-muted mt-0.5">{c.fix}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {analysis && analysis.faceCount === 1 && (
                <div className="mt-5 space-y-4">
                  {spec.editPolicy !== "no-edits" && analysis.mask && (
                    <fieldset>
                      <legend className="text-xs font-semibold text-foreground mb-2">Background</legend>
                      <div className="grid grid-cols-2 gap-2">
                        {(["replace", "keep"] as const).map((b) => (
                          <label
                            key={b}
                            className={`cursor-pointer rounded-lg border px-3 py-2 text-xs transition-colors focus-within:ring-2 focus-within:ring-neon-purple ${background === b ? "border-amber-400/70 bg-amber-500/10 text-foreground" : "border-neon-purple/30 text-cyber-muted hover:border-neon-purple/60"}`}
                          >
                            <input type="radio" name="pp-bg" value={b} checked={background === b} onChange={() => setBackground(b)} className="sr-only" />
                            <span className="flex items-center gap-2">
                              {b === "replace" && <span className="w-3.5 h-3.5 rounded-sm border border-white/30" style={{ background: spec.backgroundHex }} aria-hidden />}
                              {b === "replace" ? "Plain background" : "Keep my background"}
                            </span>
                          </label>
                        ))}
                      </div>
                      <p className="text-[11px] text-cyber-muted mt-1.5">
                        {background === "replace"
                          ? "We replace the background with a plain colour and only gently fix the brightness if your face is clearly too dark or too bright. Your face is never retouched or generated."
                          : spec.preferKeepBackground
                            ? "We only crop and size your photo. Nothing behind you and nothing about your face is changed."
                            : "Nothing behind you is changed. We crop, size and, only if your face is clearly too dark or too bright, gently fix the brightness."}
                      </p>
                      {spec.preferKeepBackground && background === "replace" && (
                        <p className="text-[11px] text-amber-200 mt-1.5">
                          This document&apos;s rules say the photo must not be digitally altered, and a background change is an edit. Keeping your background is the safer choice.
                        </p>
                      )}
                      {spec.preferKeepBackground && (
                      <p className="text-[11px] text-cyber-muted mt-1.5">
                        If your document&apos;s rules forbid any background change, use a plain white wall and choose &lsquo;Keep my background&rsquo; — we then only crop and size.
                      </p>
                      )}
                    </fieldset>
                  )}

                  <fieldset className="space-y-2">
                    <legend className="text-xs font-semibold text-foreground mb-1">Please confirm</legend>
                    <label className="flex gap-2 text-xs text-cyber-muted cursor-pointer">
                      <input type="checkbox" checked={confirmGlasses} onChange={(e) => setConfirmGlasses(e.target.checked)} className="accent-amber-400 mt-0.5" />
                      {spec.glassesAllowed
                        ? "If I'm wearing glasses: no tint, no glare, and the frames don't cover my eyes."
                        : "I'm not wearing glasses (this office doesn't allow them)."}
                    </label>
                    <label className="flex gap-2 text-xs text-cyber-muted cursor-pointer">
                      <input type="checkbox" checked={confirmCovering} onChange={(e) => setConfirmCovering(e.target.checked)} className="accent-amber-400 mt-0.5" />
                      No hat or head covering, unless I wear it daily for religious or medical reasons, and my whole face is visible.
                    </label>
                    {spec.acceptance === "restricted" && (
                      <label className="flex gap-2 text-xs text-amber-200 cursor-pointer">
                        <input type="checkbox" checked={ackRestricted} onChange={(e) => setAckRestricted(e.target.checked)} className="accent-amber-400 mt-0.5" />
                        I&apos;ve read the note about this document and my office accepts a photo I bring.
                      </label>
                    )}
                    {softFails && !critical && (
                      <label className="flex gap-2 text-xs text-cyber-muted cursor-pointer">
                        <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} className="accent-amber-400 mt-0.5" />
                        Make the preview anyway. These checks are automatic and can be wrong; I&apos;ll look carefully.
                      </label>
                    )}
                  </fieldset>
                </div>
              )}

              <button
                type="button"
                onClick={() => void makePhoto()}
                disabled={!canMake || busy}
                className="mt-5 w-full px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                {signedIn === false ? "Create a free account to see your photo" : "Make my photo (free preview)"}
              </button>
              <p className="mt-2 text-[11px] text-cyber-muted text-center">
                The preview is free and retakes are free. You only pay to download.
              </p>
              {msg && <p className="mt-3 text-sm text-amber-300 text-center" role="alert">{msg}</p>}
            </div>
          </div>
        </section>
      )}

      {/* 4. Preview / paid */}
      {order && (
        <OrderPanel
          order={order}
          crops={orderCrops}
          showGuides={showGuides}
          setShowGuides={setShowGuides}
          onBuy={() => void buy()}
          buying={buying}
          paidReturn={paidReturn}
          onRetake={retake}
          onAdjust={hasSource ? () => { setOrder(null); setOrderCrops(null); } : undefined}
          msg={msg}
        />
      )}

      {signedIn === false && pendingOrder && !order && (
        <section className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-5 text-center">
          <p className="text-sm text-cyber-muted mb-3">Sign in to see your passport photo order.</p>
          <a
            href={`/login?next=${encodeURIComponent(`/passport-photo?order=${pendingOrder}`)}`}
            className="inline-flex px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold"
          >
            Sign in
          </a>
        </section>
      )}

      {signedIn && paidOrders.length > 0 && !order && (
        <section className="bg-cyber-card border border-neon-purple/20 rounded-2xl p-5">
          <h2 className="font-semibold text-foreground mb-3 text-sm">Your photos</h2>
          <ul className="space-y-2">
            {paidOrders.slice(0, 6).map((o) => {
              const s = getSpec(o.specKey);
              return (
                <li key={o.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-cyber-muted">
                    {s ? specTitle(s) : o.specKey}
                    {o.paidAt && <span className="text-xs"> · {new Date(o.paidAt).toLocaleDateString()}</span>}
                  </span>
                  <button type="button" onClick={() => void loadOrder(o.id)} className="text-xs text-amber-300 hover:text-amber-200">
                    Open downloads
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---- Document picker --------------------------------------------------------

function SpecPicker({ value, onChange }: { value: string; onChange: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const current = getSpec(value);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const all = [...PASSPORT_SPECS].sort((a, b) => a.country.localeCompare(b.country) || a.document.localeCompare(b.document));
    return t ? all.filter((s) => `${s.country} ${s.document} ${specTitle(s)}`.toLowerCase().includes(t)) : all;
  }, [q]);

  return (
    <div className="relative mt-3">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-cyber-dark border border-neon-purple/60 text-left hover:border-neon-purple focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
      >
        <span>
          <span className="block text-foreground font-semibold">{current ? specTitle(current) : "Choose a document"}</span>
          {current && (
            <span className="block text-xs text-cyber-muted">
              {[printLabel(current), current.digital || !current.print ? digitalLabel(current) : null].filter(Boolean).join(" · ")}
            </span>
          )}
        </span>
        <ChevronDown className={`w-4 h-4 text-cyber-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="absolute z-30 mt-2 w-full bg-cyber-card border border-neon-purple/50 rounded-xl shadow-2xl shadow-black/50 p-2">
          <div className="relative">
            <Search className="w-4 h-4 text-cyber-muted absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
            <label htmlFor="pp-search" className="sr-only">Search countries</label>
            <input
              id="pp-search"
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setOpen(false);
                if (e.key === "Enter" && list[0]) { onChange(list[0].key); setOpen(false); setQ(""); }
              }}
              placeholder="Search a country, e.g. India or Schengen"
              className="w-full pl-9 pr-3 py-2 bg-cyber-dark border border-neon-purple/40 rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50"
            />
          </div>
          <ul role="listbox" aria-label="Documents" className="mt-2 max-h-72 overflow-y-auto">
            {list.map((s) => (
              <li key={s.key} role="option" aria-selected={s.key === value}>
                <button
                  type="button"
                  onClick={() => { onChange(s.key); setOpen(false); setQ(""); }}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm flex items-center justify-between gap-2 hover:bg-neon-purple/10 focus:outline-none focus-visible:bg-neon-purple/15 ${s.key === value ? "text-amber-300" : "text-foreground"}`}
                >
                  <span>
                    {specTitle(s)}
                    <span className="block text-[11px] text-cyber-muted">{printLabel(s) ?? digitalLabel(s)}</span>
                  </span>
                  {!s.sellable ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full border border-rose-400/30 text-rose-300">Studio only</span>
                  ) : s.acceptance !== "accepted" ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full border border-amber-400/30 text-amber-300">Read first</span>
                  ) : null}
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="px-3 py-2 text-sm text-cyber-muted">No match. Try the country name in English.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function SpecSummary({ spec }: { spec: PassportSpec }) {
  const layout = sheetLayout(spec);
  const limit = fileLimitLabel(spec);
  return (
    <div className="mt-4 space-y-3">
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="bg-cyber-dark rounded-lg p-2.5">
          <dt className="text-cyber-muted">Print</dt>
          <dd className="text-foreground font-semibold">{printLabel(spec) ?? "Digital only"}</dd>
        </div>
        <div className="bg-cyber-dark rounded-lg p-2.5">
          <dt className="text-cyber-muted">Digital file</dt>
          <dd className="text-foreground font-semibold">{digitalLabel(spec)}</dd>
        </div>
        <div className="bg-cyber-dark rounded-lg p-2.5">
          <dt className="text-cyber-muted">Background</dt>
          <dd className="text-foreground font-semibold flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm border border-white/30" style={{ background: spec.backgroundHex }} aria-hidden />
            {spec.backgroundHex.toUpperCase() === "#FFFFFF" ? "White" : "Light grey"}
          </dd>
        </div>
        <div className="bg-cyber-dark rounded-lg p-2.5">
          <dt className="text-cyber-muted">{layout ? "Print sheet" : "File size"}</dt>
          <dd className="text-foreground font-semibold">{layout ? `${layout.cols * layout.rows} on 4 x 6 in` : limit ?? "Any"}</dd>
        </div>
      </dl>
      {spec.acceptance !== "accepted" && (
        <p className={`text-xs rounded-lg p-3 flex gap-2 ${spec.sellable ? "bg-amber-500/[0.07] border border-amber-400/30 text-amber-100" : "bg-rose-500/[0.07] border border-rose-400/30 text-rose-100"}`}>
          <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
          <span>{spec.acceptanceNote}</span>
        </p>
      )}
    </div>
  );
}

// ---- Crop overlay on the customer's own photo --------------------------------

function CropOverlay({ source, crops, analysis }: { source: HTMLCanvasElement | null; crops: Crops | null; analysis: Analysis | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !source) return;
    const maxW = 560;
    const s = Math.min(1, maxW / source.width, 640 / source.height);
    cv.width = Math.round(source.width * s);
    cv.height = Math.round(source.height * s);
    const ctx = cv.getContext("2d")!;
    ctx.drawImage(source, 0, 0, cv.width, cv.height);
    const r = crops?.digital?.rect;
    if (!r || !analysis?.geometry) return;
    const x = r.x * s, y = r.y * s, w = r.w * s, h = r.h * s;
    ctx.fillStyle = "rgba(5,5,8,0.62)";
    ctx.fillRect(0, 0, cv.width, y);
    ctx.fillRect(0, y + h, cv.width, cv.height - y - h);
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, cv.width - x - w, h);
    ctx.strokeStyle = crops?.digital?.fits ? "rgba(52,211,153,0.95)" : "rgba(251,113,133,0.95)";
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    const line = (yy: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, yy);
      ctx.lineTo(x + w, yy);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const c = crops!.digital!;
    line(y + c.crownAt * h, "rgba(251,191,36,0.95)");
    line(y + c.chinAt * h, "rgba(251,191,36,0.95)");
    line(y + c.eyeAt * h, "rgba(96,165,250,0.9)");
  }, [source, crops, analysis]);

  return (
    <div>
      <canvas
        ref={ref}
        className="w-full h-auto rounded-xl bg-cyber-dark"
        role="img"
        aria-label="Your photo with the crop frame for this document, and lines at the top of your head, your chin and your eyes"
      />
      <p className="mt-2 text-[11px] text-cyber-muted flex flex-wrap gap-x-3 gap-y-1">
        <span><span className="text-emerald-300">Frame</span> = what we keep</span>
        <span><span className="text-amber-300">Amber</span> = top of head and chin</span>
        <span><span className="text-electric-blue-light">Blue</span> = eye line</span>
      </p>
    </div>
  );
}

// ---- Server preview and the paid order ---------------------------------------

function OrderPanel(props: {
  order: OrderInfo;
  crops: Crops | null;
  showGuides: boolean;
  setShowGuides: (v: boolean) => void;
  onBuy: () => void;
  buying: boolean;
  paidReturn: "confirming" | "slow" | null;
  onRetake: () => void;
  onAdjust?: () => void;
  msg: string | null;
}) {
  const { order, crops, showGuides, setShowGuides } = props;
  const spec = getSpec(order.specKey);
  const paid = order.status === "paid";
  const c = crops?.digital ?? null;
  const frame = spec ? (spec.digitalHeadPct ? null : spec.eyeLineFromBottomPct ?? spec.eyeLineFromBottomMm) : null;
  const printH = spec?.print?.heightMm ?? null;
  const eyeBand =
    spec && frame
      ? spec.eyeLineFromBottomPct
        ? [spec.eyeLineFromBottomPct[0] / 100, spec.eyeLineFromBottomPct[1] / 100]
        : printH && spec.eyeLineFromBottomMm
          ? [spec.eyeLineFromBottomMm[0] / printH, spec.eyeLineFromBottomMm[1] / printH]
          : null
      : null;

  return (
    <section id="passport-preview" aria-labelledby="pp-step4" className="rounded-2xl bg-gradient-to-r from-amber-500/80 via-neon-purple to-electric-blue p-[1.5px]">
      <div className="bg-cyber-card rounded-2xl p-5 sm:p-6">
        <h2 id="pp-step4" className="font-semibold text-foreground flex items-center gap-2 mb-4">
          <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 text-xs flex items-center justify-center">
            {paid ? <CheckIcon className="w-3.5 h-3.5" /> : 4}
          </span>
          {paid ? "Your photo is ready" : "Your preview"}
          {spec && <span className="text-cyber-muted font-normal text-sm">· {specTitle(spec)}</span>}
        </h2>

        <div className="grid md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] gap-6 items-start">
          <div>
            <div className="relative mx-auto max-w-[260px] rounded-lg overflow-hidden border border-neon-purple/30 bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/passport/${order.id}?file=preview`}
                alt={`Preview of your ${spec ? specTitle(spec) : "passport"} photo, marked PREVIEW`}
                className="block w-full h-auto"
              />
              {showGuides && c && (
                <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
                  {eyeBand && (
                    <rect x="0" width="100" y={(1 - eyeBand[1]) * 100} height={(eyeBand[1] - eyeBand[0]) * 100} fill="rgba(59,130,246,0.18)" />
                  )}
                  <line x1="0" x2="100" y1={c.crownAt * 100} y2={c.crownAt * 100} stroke="rgba(245,158,11,0.95)" strokeWidth="0.6" strokeDasharray="2 1.5" />
                  <line x1="0" x2="100" y1={c.chinAt * 100} y2={c.chinAt * 100} stroke="rgba(245,158,11,0.95)" strokeWidth="0.6" strokeDasharray="2 1.5" />
                  <line x1="0" x2="100" y1={c.eyeAt * 100} y2={c.eyeAt * 100} stroke="rgba(59,130,246,0.95)" strokeWidth="0.5" />
                  <line x1="50" x2="50" y1="0" y2="100" stroke="rgba(255,255,255,0.35)" strokeWidth="0.3" />
                </svg>
              )}
            </div>
            {c && (
              <button
                type="button"
                onClick={() => setShowGuides(!showGuides)}
                className="mt-2 mx-auto text-xs text-cyber-muted hover:text-foreground flex items-center gap-1.5"
                aria-pressed={showGuides}
              >
                {showGuides ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showGuides ? "Hide guide lines" : "Show guide lines"}
              </button>
            )}
          </div>

          <div className="space-y-4">
            {c && (
              <ul className="text-xs text-cyber-muted space-y-1">
                <li>
                  Head height: <span className="text-foreground">{Math.round(c.headFrac * 100)}%</span> of the photo
                </li>
                <li>
                  Eye line: <span className="text-foreground">{Math.round(c.eyeFrac * 100)}%</span> up from the bottom
                  {eyeBand && <> (allowed {Math.round(eyeBand[0] * 100)}–{Math.round(eyeBand[1] * 100)}%)</>}
                </li>
              </ul>
            )}
            <ul className="text-sm space-y-2">
              <li className="flex gap-2">
                <Download className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span className="text-cyber-muted">
                  <span className="text-foreground">Digital file</span>
                  {order.digital && <> · {order.digital.widthPx} x {order.digital.heightPx} px, {kb(order.digital.bytes)}</>}
                  {spec && fileLimitLabel(spec) && <> (office limit {fileLimitLabel(spec)})</>}
                </span>
              </li>
              {order.sheet && (
                <li className="flex gap-2">
                  <Printer className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span className="text-cyber-muted">
                    <span className="text-foreground">Print sheet</span> · {order.sheet.copies} copies on one 4 x 6 in photo, with cut lines
                  </span>
                </li>
              )}
            </ul>

            {paid ? (
              <>
                <div className="flex flex-col sm:flex-row gap-3">
                  <a
                    href={`/api/passport/${order.id}?file=digital`}
                    download
                    className="flex-1 px-4 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold flex items-center justify-center gap-2 hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    <Download className="w-4 h-4" /> Download digital file
                  </a>
                  {order.sheet && (
                    <a
                      href={`/api/passport/${order.id}?file=sheet`}
                      download
                      className="flex-1 px-4 py-3 rounded-xl border border-neon-purple/60 text-foreground text-sm font-semibold flex items-center justify-center gap-2 hover:border-neon-purple focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
                    >
                      <Printer className="w-4 h-4" /> Download print sheet
                    </a>
                  )}
                </div>
                {order.sheet && (
                  <p className="text-xs text-cyber-muted">
                    To print: order a standard 4 x 6 in (10 x 15 cm) photo print of the sheet at any photo
                    lab or pharmacy kiosk, or print at home at 100% scale (not &quot;fit to page&quot;) on photo
                    paper. Cut along the grey lines.
                  </p>
                )}
                {order.expiresAt && (
                  <p className="text-[11px] text-cyber-muted">
                    Your files stay here until {new Date(order.expiresAt).toLocaleDateString()}. Save them somewhere safe.
                  </p>
                )}
              </>
            ) : props.paidReturn ? (
              <div className="rounded-xl border border-amber-400/40 bg-amber-500/[0.06] p-4 text-sm" role="status" aria-live="polite">
                {props.paidReturn === "confirming" ? (
                  <p className="text-foreground flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-amber-400" /> Confirming your payment…
                  </p>
                ) : (
                  <p className="text-cyber-muted">
                    <span className="text-foreground font-semibold">Payment received? It can take a minute</span> — refresh this
                    page, or contact support with order <span className="font-mono text-foreground break-all">{order.id}</span>.
                  </p>
                )}
              </div>
            ) : (
              <>
                <div className="rounded-xl border-2 border-dashed border-neon-purple/80 shadow-[0_0_18px_rgba(168,85,247,0.2)] p-4">
                  <button
                    type="button"
                    onClick={props.onBuy}
                    disabled={props.buying}
                    aria-busy={props.buying}
                    className="w-full px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 disabled:opacity-60 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 flex items-center justify-center gap-2"
                  >
                    {props.buying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                    {props.buying ? "Opening secure checkout…" : "Get my photo — $14.99"}
                  </button>
                  <p className="mt-2 text-[11px] text-cyber-muted text-center">
                    Digital file{order.sheet ? " and printable 4 x 6 in sheet" : ""}. One-time payment, no subscription.
                  </p>
                </div>
                <div className="flex flex-wrap gap-3">
                  {props.onAdjust && (
                    <button type="button" onClick={props.onAdjust} className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground hover:border-neon-purple flex items-center gap-2">
                      Adjust this photo
                    </button>
                  )}
                  <button type="button" onClick={props.onRetake} className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-cyber-muted hover:text-foreground flex items-center gap-2">
                    <RefreshCw className="w-4 h-4" /> Retake (free)
                  </button>
                </div>
              </>
            )}
            {props.msg && <p className="text-sm text-amber-300" role="alert">{props.msg}</p>}
            <p className="text-[11px] text-cyber-muted">
              We check the measurable rules. The issuing office makes the final decision on every photo.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---- Camera with face-oval guide and live hints ------------------------------

function CameraCapture({ spec, onCapture, onClose }: { spec: PassportSpec; onCapture: (c: HTMLCanvasElement) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [hint, setHint] = useState<LiveHint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [hintsOff, setHintsOff] = useState(false);
  const [useTimer, setUseTimer] = useState(false);
  const [count, setCount] = useState<number | null>(null);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    let alive = true;
    let raf = 0;
    let last = 0;
    let lastLight = 0;
    let light: { left: number; right: number; mean: number } | null = null;
    const scratch = document.createElement("canvas");

    (async () => {
      // 1. The camera itself. Only a failure here shows the camera error.
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
      } catch (e) {
        if (!alive) return;
        const name = (e as { name?: string })?.name;
        stopTracks();
        setError(
          name === "NotAllowedError"
            ? "Camera access was blocked. Allow the camera in your browser's address bar, or upload a photo instead."
            : "We couldn't open a camera on this device. You can upload a photo instead."
        );
        return;
      }
      if (!alive) { stream.getTracks().forEach((t) => t.stop()); return; }
      streamRef.current = stream;
      const v = videoRef.current;
      if (!v) { stopTracks(); return; }
      v.srcObject = stream;
      await v.play().catch(() => {});
      if (!alive) return;
      setReady(true);

      // 2. Live hints are a bonus: if the face model can't load, the video
      // and "Take photo" keep working.
      try {
        const c = await loadClient();
        const lm = await c.getLiveLandmarker();
        if (!alive) return;
        const loop = (t: number) => {
          if (!alive) return;
          raf = requestAnimationFrame(loop);
          if (t - last < 140 || v.readyState < 2 || !v.videoWidth) return;
          last = t;
          try {
            const res = lm.detectForVideo(v, t);
            const box = res.faceLandmarks?.length === 1 ? (() => {
              let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
              for (const p of res.faceLandmarks[0]) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
              return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
            })() : null;
            if (box && t - lastLight > 500) { light = c.liveLight(v, box, scratch); lastLight = t; }
            setHint(c.liveHint(res, spec, light));
          } catch { /* skip a frame */ }
        };
        raf = requestAnimationFrame(loop);
      } catch {
        if (alive) setHintsOff(true);
      }
    })();

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stopTracks();
    };
  }, [spec, stopTracks]);

  const grab = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const c = await loadClient();
    const canvas = c.drawScaled(v, v.videoWidth, v.videoHeight); // unmirrored: how others see you
    stopTracks();
    onCapture(canvas);
  }, [onCapture, stopTracks]);

  function shoot() {
    if (!useTimer) { void grab(); return; }
    let n = 3;
    setCount(n);
    const t = setInterval(() => {
      n -= 1;
      if (n <= 0) { clearInterval(t); setCount(null); void grab(); }
      else setCount(n);
    }, 1000);
  }

  if (error) {
    return (
      <div className="rounded-xl border border-amber-400/40 p-4 text-sm text-cyber-muted">
        <p className="text-amber-200 mb-3" role="alert">{error}</p>
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-neon-purple/40 text-foreground text-sm">
          Back
        </button>
      </div>
    );
  }

  const good = !hintsOff && (hint?.good ?? false);
  return (
    <div>
      <div className="relative mx-auto max-w-md aspect-[3/4] rounded-2xl overflow-hidden bg-black">
        <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100" aria-label="Camera preview" />
        <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden>
          <defs>
            <mask id="pp-oval">
              <rect width="300" height="400" fill="white" />
              <ellipse cx="150" cy="185" rx="78" ry="104" fill="black" />
            </mask>
          </defs>
          <rect width="300" height="400" fill="rgba(5,5,8,0.5)" mask="url(#pp-oval)" />
          <ellipse cx="150" cy="185" rx="78" ry="104" fill="none" stroke={good ? "rgba(52,211,153,0.95)" : "rgba(251,191,36,0.9)"} strokeWidth="3" strokeDasharray={good ? "0" : "8 6"} />
        </svg>
        {count !== null && (
          <div className="absolute inset-0 flex items-center justify-center text-7xl font-bold text-white drop-shadow-lg" aria-live="assertive">{count}</div>
        )}
        <p
          className={`absolute bottom-3 left-3 right-3 text-center text-sm font-semibold rounded-lg px-3 py-2 ${good ? "bg-emerald-500/85 text-white" : "bg-black/70 text-amber-200"}`}
          aria-live="polite"
        >
          {hintsOff ? "Live hints unavailable — line up with the oval" : hint?.text ?? (ready ? "Looking for your face…" : "Starting the camera…")}
        </p>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={shoot}
          disabled={count !== null || !ready}
          className="px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 flex items-center gap-2"
        >
          <Camera className="w-4 h-4" /> Take photo
        </button>
        <label className="flex items-center gap-2 text-sm text-cyber-muted cursor-pointer">
          <input type="checkbox" checked={useTimer} onChange={(e) => setUseTimer(e.target.checked)} className="accent-amber-400" />
          <Timer className="w-4 h-4" /> 3-second timer
        </label>
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-cyber-muted hover:text-foreground flex items-center gap-1.5">
          <X className="w-4 h-4" /> Close camera
        </button>
      </div>
    </div>
  );
}
