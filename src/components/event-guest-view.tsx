"use client";

/**
 * Event Gallery — the guest's side (/e/<code>). Take or choose a selfie and
 * see the photos you're in. The selfie is analysed in this browser and
 * compared with the gallery's face signatures right here; it is never
 * uploaded, stored or sent anywhere. The signatures themselves are fetched
 * from /api/e/<code>/faces only after the guest taps through the notice.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Zip, ZipPassThrough } from "fflate";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  ImageUp,
  Loader2,
  Lock,
  ScanFace,
  ShieldCheck,
  UserX,
  X,
} from "lucide-react";
import { describeSelfie, faceDistance, fileToCanvas, type QFace } from "@/lib/event-faces";

interface GuestPhoto {
  id: string;
  w: number;
  h: number;
}

/** Photos per ZIP: keeps each archive small enough to build on a phone. */
const ZIP_PART = 100;
/** Mirrors REMOVAL_HIDE_PER_REQUEST on the server. */
const HIDE_AT_ONCE = 30;

interface GuestEvent {
  title: string;
  date: string | null;
  faceSearch: boolean;
  preview: boolean;
  owner: boolean;
  expiresAt: string | null;
}

type Load =
  | { kind: "loading" }
  | { kind: "pin"; title?: string; date?: string | null }
  | { kind: "closed"; title?: string }
  | { kind: "missing" }
  | { kind: "error" }
  | { kind: "ready"; event: GuestEvent; photos: GuestPhoto[] };

const STRICT = 0.5;
const LOOSE = 0.55;
const PAGE = 60;

const fmtDate = (d: string | null | undefined) => {
  if (!d) return "";
  const t = Date.parse(d.length === 10 ? `${d}T12:00:00` : d);
  return Number.isFinite(t)
    ? new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
    : "";
};

const btnPrimary =
  "px-5 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300";
const btnGhost =
  "px-4 py-2 rounded-lg border border-neon-purple/50 text-sm text-foreground flex items-center justify-center gap-2 hover:border-neon-purple focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple disabled:opacity-50";

export default function EventGuestView({ code }: { code: string }) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  const base = `/api/e/${code}`;

  const load = useCallback(async () => {
    try {
      const r = await fetch(base, { cache: "no-store" });
      const d = await r.json().catch(() => null);
      if (r.status === 401) { setState({ kind: "pin", title: d?.event?.title, date: d?.event?.date }); return; }
      if (r.status === 410) { setState({ kind: "closed", title: d?.event?.title }); return; }
      if (r.status === 404) { setState({ kind: "missing" }); return; }
      if (!r.ok || !d?.event) { setState({ kind: "error" }); return; }
      setState({ kind: "ready", event: d.event as GuestEvent, photos: Array.isArray(d.photos) ? d.photos : [] });
    } catch {
      setState({ kind: "error" });
    }
  }, [base]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  if (state.kind === "loading") {
    return (
      <div className="py-24 flex justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-neon-purple" aria-label="Loading the gallery" />
      </div>
    );
  }
  if (state.kind === "pin") return <PinGate base={base} title={state.title} date={state.date} onOk={load} />;
  if (state.kind === "closed" || state.kind === "missing" || state.kind === "error") {
    return (
      <div className="max-w-md mx-auto text-center py-20">
        <h1 className="text-2xl font-bold text-foreground">
          {state.kind === "closed" ? "This gallery has closed" : state.kind === "missing" ? "Gallery not found" : "Something went wrong"}
        </h1>
        <p className="mt-3 text-sm text-cyber-muted">
          {state.kind === "closed"
            ? "Event galleries stay online for 90 days, and then the photos are deleted. Ask the organiser if you need a copy."
            : state.kind === "missing"
              ? "Check the link with the organiser. It may not be published yet."
              : "Please reload the page in a moment."}
        </p>
      </div>
    );
  }
  return <Gallery base={base} event={state.event} initialPhotos={state.photos} />;
}

// ---------------------------------------------------------------- PIN

function PinGate({ base, title, date, onOk }: { base: string; title?: string; date?: string | null; onOk: () => void }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{4}$/.test(pin) || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      const d = await r.json().catch(() => null);
      if (r.ok) { onOk(); return; }
      setErr(String(d?.error ?? "That PIN didn't work"));
      setPin("");
    } catch {
      setErr("Couldn't check the PIN — try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-sm mx-auto text-center py-16">
      <Lock className="w-8 h-8 text-amber-400 mx-auto mb-3" />
      <h1 className="text-2xl font-bold text-foreground">{title ?? "Event photos"}</h1>
      {date && <p className="text-sm text-cyber-muted mt-1">{fmtDate(date)}</p>}
      <p className="mt-4 text-sm text-cyber-muted">Enter the 4-digit PIN the hosts shared with you.</p>
      <label className="sr-only" htmlFor="event-pin">Gallery PIN</label>
      <input
        id="event-pin"
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        className="mt-4 w-40 mx-auto block text-center tracking-[0.6em] text-2xl px-3 py-3 bg-cyber-dark border-2 border-neon-purple/70 rounded-xl text-foreground focus:outline-none focus:border-neon-purple focus:ring-2 focus:ring-neon-purple/40"
      />
      <button type="submit" disabled={pin.length !== 4 || busy} className={`${btnPrimary} mt-5 w-full`}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Open the gallery
      </button>
      {err && <p className="mt-3 text-sm text-amber-300" role="alert">{err}</p>}
    </form>
  );
}

// ---------------------------------------------------------------- gallery

function Gallery({ base, event, initialPhotos }: { base: string; event: GuestEvent; initialPhotos: GuestPhoto[] }) {
  const [photos, setPhotos] = useState(initialPhotos);
  const [me, setMe] = useState<QFace | null>(null);
  const [faceIndex, setFaceIndex] = useState<Map<string, QFace[]> | null>(null);
  const facesRef = useRef<Promise<Map<string, QFace[]>> | null>(null);
  const [threshold, setThreshold] = useState(STRICT);
  const [stage, setStage] = useState<"idle" | "notice" | "camera" | "working">("idle");
  const [findErr, setFindErr] = useState<string | null>(null);
  const [allCount, setAllCount] = useState(PAGE);
  const [lightbox, setLightbox] = useState<{ list: GuestPhoto[]; i: number } | null>(null);
  const [zip, setZip] = useState<{ part: number; done: number; total: number } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selfieRef = useRef<HTMLInputElement>(null);

  const thumb = (id: string) => `${base}/photo/${id}?size=thumb`;
  const full = (id: string) => `${base}/photo/${id}?size=full`;

  const scored = useMemo(() => {
    if (!me || !faceIndex) return [];
    const out: { p: GuestPhoto; d: number }[] = [];
    for (const p of photos) {
      let best = Infinity;
      for (const f of faceIndex.get(p.id) ?? []) best = Math.min(best, faceDistance(me, f));
      if (best < LOOSE) out.push({ p, d: best });
    }
    return out.sort((a, b) => a.d - b.d);
  }, [me, faceIndex, photos]);
  const mine = useMemo(() => scored.filter((s) => s.d < threshold).map((s) => s.p), [scored, threshold]);
  const extraAvailable = threshold < LOOSE && scored.length > mine.length;
  const parts = Math.ceil(mine.length / ZIP_PART);

  /** Fetches the gallery's face signatures. Only called once the guest has
   *  read the notice and chosen to search (hence the header). */
  function loadFaces(): Promise<Map<string, QFace[]>> {
    if (!facesRef.current) {
      const p = (async () => {
        const r = await fetch(`${base}/faces`, { cache: "no-store", headers: { "x-face-notice": "accepted" } });
        if (!r.ok) throw new Error(`faces ${r.status}`);
        const d = (await r.json()) as { photos?: { id: string; f: QFace[] }[] };
        const m = new Map<string, QFace[]>();
        for (const ph of d.photos ?? []) if (Array.isArray(ph.f)) m.set(ph.id, ph.f);
        setFaceIndex(m);
        return m;
      })();
      p.catch(() => {
        if (facesRef.current === p) facesRef.current = null;
      });
      facesRef.current = p;
    }
    return facesRef.current;
  }

  function forgetSelfie() {
    setMe(null);
    setThreshold(STRICT);
    setFaceIndex(null);
    facesRef.current = null;
  }

  async function matchFrom(source: Blob | HTMLCanvasElement) {
    setStage("working");
    setFindErr(null);
    const facesP = loadFaces();
    try {
      const canvas = source instanceof HTMLCanvasElement ? source : await fileToCanvas(source, 1024);
      const d = await describeSelfie(canvas);
      // Wipe the pixels as soon as we have the numbers.
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      if (!d) {
        setFindErr("We couldn't see a face clearly. Face the camera in good light, without sunglasses, and try again.");
        setStage("idle");
        return;
      }
      try {
        await facesP;
      } catch {
        setFindErr("The gallery's face search didn't load. Check your connection and try again.");
        setStage("idle");
        return;
      }
      setMe(d);
      setThreshold(STRICT);
      setStage("idle");
      setTimeout(() => document.getElementById("my-photos")?.scrollIntoView({ behavior: "smooth" }), 50);
    } catch {
      setFindErr("Face search couldn't start on this device. You can still browse all the photos below.");
      setStage("idle");
    }
  }

  /** Builds one ZIP of up to 100 of the guest's photos (part is 0-based).
   *  Each photo is streamed into the archive as soon as it arrives, so its
   *  download buffer isn't kept twice; JPEGs are stored, not recompressed. */
  async function downloadPart(part: number) {
    if (zip) return;
    const slice = mine.slice(part * ZIP_PART, (part + 1) * ZIP_PART);
    if (slice.length === 0) return;
    setZip({ part, done: 0, total: slice.length });
    let chunks: Uint8Array[] = [];
    let failed = false;
    const archive = new Zip((err, data) => {
      if (err) failed = true;
      else chunks.push(data);
    });
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < slice.length) {
        const i = next++;
        try {
          const r = await fetch(full(slice[i].id));
          if (r.ok) {
            const buf = new Uint8Array(await r.arrayBuffer());
            // add + push run back to back (no await between), so entries
            // never interleave even with four downloads in flight.
            const entry = new ZipPassThrough(`photo-${String(part * ZIP_PART + i + 1).padStart(4, "0")}.jpg`);
            archive.add(entry);
            entry.push(buf, true);
          }
        } catch { /* skip this one */ }
        done++;
        setZip({ part, done, total: slice.length });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    try {
      archive.end();
      if (failed) throw new Error("zip");
      const blob = new Blob(chunks as BlobPart[], { type: "application/zip" });
      chunks = [];
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      const stem = event.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "event";
      a.download = parts > 1 ? `${stem}-my-photos-part-${part + 1}.zip` : `${stem}-my-photos.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch {
      chunks = [];
      setNotice("The download couldn't be built on this device. Try saving photos one at a time.");
    }
    setZip(null);
  }

  async function submitRemoval(note: string) {
    const ids = mine.map((p) => p.id).slice(0, 200);
    const r = await fetch(`${base}/removal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoIds: ids, note }),
    }).catch(() => null);
    setRemoveOpen(false);
    const d = r ? await r.json().catch(() => null) : null;
    if (!r?.ok) {
      setNotice(String(d?.error ?? "The request didn't go through — please try again."));
      return;
    }
    const hiddenIds: string[] = Array.isArray(d?.hiddenIds) ? d.hiddenIds : [];
    const flagged = Number(d?.flagged ?? 0);
    const gone = new Set(hiddenIds);
    setPhotos((ps) => ps.filter((p) => !gone.has(p.id)));
    const h = hiddenIds.length;
    setNotice(
      h === 0 && flagged === 0
        ? "Those photos were already sent to the organiser for review."
        : `Done. ${h > 0 ? `${h} photo${h === 1 ? " is" : "s are"} now hidden from the gallery. ` : ""}` +
            (flagged > 0
              ? `${flagged} more ${flagged === 1 ? "is" : "are"} flagged and stay${flagged === 1 ? "s" : ""} visible until the organiser reviews ${flagged === 1 ? "it" : "them"}. `
              : "") +
            "The organiser has been asked to review your request."
    );
  }

  return (
    <div className="space-y-10">
      {event.preview && (
        <p className="bg-amber-400/10 border border-amber-400/40 rounded-xl p-3 text-sm text-amber-200 text-center">
          Private preview: only you can see this page until the gallery is published.
        </p>
      )}

      <header className="text-center">
        <p className="text-xs text-amber-300 uppercase tracking-wider">Event photos</p>
        <h1 className="mt-2 text-3xl sm:text-4xl font-bold text-foreground">{event.title}</h1>
        <p className="mt-2 text-sm text-cyber-muted">
          {event.date ? `${fmtDate(event.date)} · ` : ""}
          {photos.length.toLocaleString()} photo{photos.length === 1 ? "" : "s"}
        </p>
      </header>

      {/* Find my photos */}
      {event.faceSearch ? (
        <section aria-labelledby="find-h" className="max-w-xl mx-auto">
          <div className="rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.05] shadow-[0_0_24px_rgba(168,85,247,0.22)] p-6 text-center">
            <ScanFace className="w-8 h-8 text-amber-400 mx-auto mb-2" />
            <h2 id="find-h" className="text-xl font-semibold text-foreground">Find my photos</h2>
            {stage === "notice" ? (
              <div className="mt-3 text-left">
                <p className="text-sm text-cyber-muted">
                  <ShieldCheck className="inline w-4 h-4 text-emerald-300 mr-1 -mt-0.5" />
                  Your selfie stays on this phone. It&apos;s compared with the faces in this gallery right
                  here in your browser and is never uploaded or saved. When you close this page, it&apos;s gone.
                </p>
                <p className="mt-2 text-xs text-cyber-muted">
                  To do that, when you continue this page downloads the gallery&apos;s face signatures
                  (numbers, not pictures) to your phone. They aren&apos;t sent to anyone who doesn&apos;t choose
                  to search.
                </p>
                <div className="mt-4 grid sm:grid-cols-2 gap-3">
                  <button onClick={() => { void loadFaces().catch(() => undefined); setStage("camera"); }} className={btnPrimary}>
                    <Camera className="w-4 h-4" /> Take a selfie
                  </button>
                  <button onClick={() => { void loadFaces().catch(() => undefined); selfieRef.current?.click(); }} className={btnGhost}>
                    <ImageUp className="w-4 h-4" /> Choose a photo of me
                  </button>
                </div>
                <button onClick={() => setStage("idle")} className="mt-3 text-xs text-cyber-muted hover:text-foreground block mx-auto">
                  Not now
                </button>
              </div>
            ) : stage === "working" ? (
              <p className="mt-3 text-sm text-cyber-muted flex items-center justify-center gap-2" aria-live="polite">
                <Loader2 className="w-4 h-4 animate-spin" /> Looking for you… (the first time takes a few seconds)
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-cyber-muted">
                  Take a quick selfie and see every photo you&apos;re in. It works on your phone, and
                  your selfie never leaves it.
                </p>
                <button onClick={() => setStage("notice")} className={`${btnPrimary} mt-4 w-full`}>
                  <ScanFace className="w-4 h-4" /> {me ? "Try another selfie" : "Find my photos"}
                </button>
              </>
            )}
            <input
              ref={selfieRef}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="Choose a photo of yourself"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void matchFrom(f);
              }}
            />
            {findErr && <p className="mt-3 text-sm text-amber-300" role="alert">{findErr}</p>}
          </div>
        </section>
      ) : (
        <p className="text-center text-sm text-cyber-muted">The organiser has shared these photos to browse.</p>
      )}

      {stage === "camera" && <CameraModal onClose={() => setStage("notice")} onCapture={(c) => void matchFrom(c)} />}

      {notice && <p className="text-sm text-amber-300 text-center" role="status">{notice}</p>}

      {/* Results */}
      {me && (
        <section id="my-photos" aria-labelledby="mine-h">
          <div className="flex items-end justify-between gap-3 flex-wrap mb-3">
            <div>
              <h2 id="mine-h" className="text-xl font-semibold text-foreground">
                {mine.length > 0 ? `You're in ${mine.length} photo${mine.length === 1 ? "" : "s"}` : "No matches yet"}
              </h2>
              <p className="text-xs text-cyber-muted">
                {mine.length > 0
                  ? "Closest matches first."
                  : "Try a selfie facing the light, or tap “Show more like me”."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: parts }, (_, part) => {
                const from = part * ZIP_PART + 1;
                const to = Math.min(mine.length, (part + 1) * ZIP_PART);
                const active = zip?.part === part;
                return (
                  <button key={part} onClick={() => void downloadPart(part)} disabled={!!zip} className={btnGhost}>
                    {active ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {active && zip
                      ? `Preparing ${zip.done} of ${zip.total}`
                      : parts > 1
                        ? `Part ${part + 1} (${from}–${to})`
                        : "Download all of mine"}
                  </button>
                );
              })}
              <button onClick={forgetSelfie} className="px-3 py-2 text-xs text-cyber-muted hover:text-foreground">
                Forget my selfie
              </button>
            </div>
          </div>
          {mine.length > 0 && (
            <PhotoGrid list={mine} thumb={thumb} onOpen={(i) => setLightbox({ list: mine, i })} />
          )}
          <div className="mt-4 flex flex-wrap gap-3 justify-center">
            {extraAvailable && (
              <button onClick={() => setThreshold(LOOSE)} className={btnGhost}>
                Show more like me ({scored.length - mine.length})
              </button>
            )}
            {mine.length > 0 && (
              <button onClick={() => setRemoveOpen(true)} className="px-4 py-2 rounded-lg border border-rose-400/40 text-sm text-rose-300 flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300">
                <UserX className="w-4 h-4" /> Remove photos of me
              </button>
            )}
          </div>
        </section>
      )}

      {/* All photos */}
      <section aria-labelledby="all-h">
        <h2 id="all-h" className="text-xl font-semibold text-foreground mb-3">All photos</h2>
        {photos.length === 0 ? (
          <p className="text-sm text-cyber-muted">No photos here yet. Check back soon.</p>
        ) : (
          <>
            <PhotoGrid list={photos.slice(0, allCount)} thumb={thumb} onOpen={(i) => setLightbox({ list: photos, i })} />
            {photos.length > allCount && (
              <button onClick={() => setAllCount((n) => n + PAGE)} className={`${btnGhost} mt-4 mx-auto`}>
                Show more ({(photos.length - allCount).toLocaleString()} left)
              </button>
            )}
          </>
        )}
      </section>

      {lightbox && (
        <Lightbox
          list={lightbox.list}
          index={lightbox.i}
          full={full}
          onIndex={(i) => setLightbox((l) => (l ? { ...l, i } : l))}
          onClose={() => setLightbox(null)}
        />
      )}
      {removeOpen && <RemoveDialog count={Math.min(200, mine.length)} onCancel={() => setRemoveOpen(false)} onConfirm={submitRemoval} />}
    </div>
  );
}

function PhotoGrid({ list, thumb, onOpen }: { list: GuestPhoto[]; thumb: (id: string) => string; onOpen: (i: number) => void }) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-1.5 sm:gap-2">
      {list.map((p, i) => (
        <button
          key={p.id}
          onClick={() => onOpen(i)}
          className="aspect-square rounded-md overflow-hidden bg-cyber-card focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          aria-label={`Open photo ${i + 1}`}
        >
          <RetryImg src={thumb(p.id)} className="w-full h-full object-cover" />
        </button>
      ))}
    </div>
  );
}

/** A lazy thumbnail that retries a few times, 2 s apart, when it fails to
 *  load (a brief 429 or network blip while scrolling a large gallery). */
function RetryImg({ src, className }: { src: string; className: string }) {
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={attempt ? `${src}&retry=${attempt}` : src}
      alt=""
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => {
        if (attempt >= 3 || timer.current) return;
        timer.current = setTimeout(() => {
          timer.current = null;
          setAttempt((a) => a + 1);
        }, 2000);
      }}
    />
  );
}

// ---------------------------------------------------------------- camera

function CameraModal({ onClose, onCapture }: { onClose: () => void; onCapture: (c: HTMLCanvasElement) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } },
          audio: false,
        });
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          await videoRef.current.play().catch(() => undefined);
          setReady(true);
        }
      } catch {
        setErr("The camera didn't open. Allow camera access for this site, or close this and choose a photo instead.");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  function snap() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const scale = Math.min(1, 1024 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    onCapture(c);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Take a selfie">
      <div className="relative w-full max-w-md aspect-[3/4] rounded-2xl overflow-hidden bg-black border-2 border-neon-purple/70">
        <video ref={videoRef} playsInline muted className="w-full h-full object-cover -scale-x-100" />
        <div className="pointer-events-none absolute inset-[18%_20%] rounded-[50%] border-2 border-white/60" aria-hidden />
        {!ready && !err && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="w-7 h-7 animate-spin text-white" aria-label="Opening the camera" />
          </div>
        )}
      </div>
      {err ? (
        <p className="mt-4 text-sm text-amber-300 text-center max-w-md" role="alert">{err}</p>
      ) : (
        <p className="mt-4 text-xs text-white/70 text-center">Fit your face in the oval. Nothing is recorded or uploaded.</p>
      )}
      <div className="mt-4 flex gap-3">
        <button onClick={onClose} className="px-4 py-3 rounded-xl border border-white/30 text-white text-sm">Cancel</button>
        <button onClick={snap} disabled={!ready} className={btnPrimary}>
          <Camera className="w-4 h-4" /> Use this selfie
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- lightbox

function Lightbox({
  list,
  index,
  full,
  onIndex,
  onClose,
}: {
  list: GuestPhoto[];
  index: number;
  full: (id: string) => string;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const p = list[index];
  const prev = useCallback(() => onIndex((index - 1 + list.length) % list.length), [index, list.length, onIndex]);
  const next = useCallback(() => onIndex((index + 1) % list.length), [index, list.length, onIndex]);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, prev, next]);

  const touchX = useRef<number | null>(null);
  if (!p) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/95 flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo ${index + 1} of ${list.length}`}
      onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
      onTouchEnd={(e) => {
        const x0 = touchX.current;
        const x1 = e.changedTouches[0]?.clientX;
        if (x0 != null && x1 != null && Math.abs(x1 - x0) > 50) (x1 < x0 ? next : prev)();
        touchX.current = null;
      }}
    >
      <div className="flex items-center justify-between p-3 text-white">
        <span className="text-sm text-white/70">{index + 1} / {list.length}</span>
        <div className="flex gap-2">
          <a href={`${full(p.id)}&dl=1`} download className="px-3 py-2 rounded-lg border border-white/30 text-sm flex items-center gap-2" aria-label="Download this photo">
            <Download className="w-4 h-4" /> Download
          </a>
          <button ref={closeRef} onClick={onClose} className="p-2 rounded-lg border border-white/30" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>
      <div className="flex-1 relative flex items-center justify-center px-2 pb-4 min-h-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={p.id} src={full(p.id)} alt={`Event photo ${index + 1}`} className="max-h-full max-w-full object-contain" />
        {list.length > 1 && (
          <>
            <button onClick={prev} className="absolute left-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/60 text-white" aria-label="Previous photo">
              <ChevronLeft className="w-6 h-6" />
            </button>
            <button onClick={next} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/60 text-white" aria-label="Next photo">
              <ChevronRight className="w-6 h-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- removal

function RemoveDialog({ count, onCancel, onConfirm }: { count: number; onCancel: () => void; onConfirm: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="rm-h">
      <div className="bg-cyber-card border border-neon-purple/40 rounded-2xl max-w-md w-full p-5">
        <h3 id="rm-h" className="font-semibold text-foreground flex items-center gap-2">
          <UserX className="w-4 h-4 text-rose-300" /> Remove photos of me
        </h3>
        <p className="mt-2 text-sm text-cyber-muted">
          {count <= HIDE_AT_ONCE
            ? `The ${count} photo${count === 1 ? "" : "s"} matched to you will be hidden from this gallery straight away, for everyone.`
            : `The first ${HIDE_AT_ONCE} of the ${count} photos matched to you will be hidden from this gallery straight away, for everyone. The rest stay visible until the organiser reviews them.`}{" "}
          The organiser will review the request and can delete them.
        </p>
        <label className="block mt-3">
          <span className="text-xs text-cyber-muted">Note to the organiser (optional)</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 300))}
            rows={2}
            className="mt-1 w-full px-3 py-2 bg-cyber-dark border border-neon-purple/60 rounded-lg text-sm text-foreground focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50"
          />
        </label>
        <div className="mt-4 flex gap-3 justify-end">
          <button onClick={onCancel} className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-cyber-muted">Cancel</button>
          <button
            onClick={async () => { setBusy(true); await onConfirm(note.trim()); setBusy(false); }}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-rose-500/80 text-white text-sm font-semibold flex items-center gap-2 disabled:opacity-50"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Hide {count === 1 ? "it" : "them"}
          </button>
        </div>
      </div>
    </div>
  );
}
