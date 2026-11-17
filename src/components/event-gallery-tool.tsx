"use client";

/**
 * Event Gallery — the organiser's side. Create an event, drop in up to 1,000
 * photos (files or whole folders), and share one link. Each photo is resized
 * in this browser (≤ 2560 px JPEG + 480 px thumbnail, which also strips GPS
 * and camera data) and, when face search is on, the faces in it are turned
 * into numeric descriptors here too. Only those numbers and the photos are
 * uploaded; guests match against them on their own phones.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import {
  CalendarDays,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderUp,
  ImageUp,
  Loader2,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  ScanFace,
  Settings2,
  ShieldCheck,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { track } from "@/lib/track";
import { bitmapToCanvas, canvasToJpeg, describeAllFaces, fileToCanvas, loadFaceApi } from "@/lib/event-faces";

interface EventItem {
  id: string;
  code: string;
  title: string;
  date: string | null;
  hasPin: boolean;
  faceSearch: boolean;
  paid: boolean;
  live: boolean;
  expired: boolean;
  expiresAt: string | null;
  createdAt: string;
  photoLimit: number;
  photoCount?: number;
  openRemovals?: number;
}

interface PhotoItem {
  id: string;
  name: string | null;
  width: number;
  height: number;
  hidden: boolean;
  removalPending: boolean;
  scanned: boolean;
  faceCount: number;
}

interface Removal {
  id: string;
  photoIds: string[];
  note: string | null;
  status: "open" | "restored" | "deleted";
  createdAt: string;
}

interface Detail {
  event: EventItem;
  photos: PhotoItem[];
  removals: Removal[];
}

interface QueueItem {
  key: string;
  file: File;
  status: "waiting" | "working" | "done" | "failed";
  error?: string;
}

const MAX_PHOTOS = 1000;
const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i;
const isImage = (f: File) => f.type.startsWith("image/") || IMAGE_EXT.test(f.name);

const inputCls =
  "w-full px-3 py-2 bg-cyber-dark border border-neon-purple/60 rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50";

const fmtDate = (d: string | null) => {
  if (!d) return "";
  const t = Date.parse(d.length === 10 ? `${d}T12:00:00` : d);
  return Number.isFinite(t)
    ? new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
    : "";
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** After Stripe returns with paid=1, poll this often, for this long. */
const PAY_POLL_MS = 5000;
const PAY_POLL_FOR_MS = 3 * 60 * 1000;
type PayState = "idle" | "confirming" | "slow";

/** A lazy thumbnail that retries a few times, 2 s apart, if it fails to load. */
function RetryImg({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={attempt ? `${src}&retry=${attempt}` : src}
      alt={alt}
      loading="lazy"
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

/** Walks dropped folders (Chrome/Edge/Safari/Firefox all expose webkitGetAsEntry). */
async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items ?? []);
  const entries = items
    .map((i) => (typeof i.webkitGetAsEntry === "function" ? i.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return Array.from(dt.files ?? []);
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (out.length > MAX_PHOTOS * 2) return;
    if (entry.isFile) {
      const f = await new Promise<File | null>((res) => (entry as FileSystemFileEntry).file(res, () => res(null)));
      if (f) out.push(f);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res) => reader.readEntries(res, () => res([])));
        if (batch.length === 0) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/** WebGL face detection runs one photo at a time; uploads overlap around it. */
let faceLock: Promise<unknown> = Promise.resolve();
function withFaceLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = faceLock.then(fn, fn);
  faceLock = run.catch(() => undefined);
  return run;
}

/** Resizes a photo and, when asked, reads its faces. If the face model can't
 *  run here, the photo still uploads, unscanned (faceFailed = true). */
async function preparePhoto(file: File, withFaces: boolean) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  let full: HTMLCanvasElement, thumb: HTMLCanvasElement, det: HTMLCanvasElement | null;
  try {
    full = bitmapToCanvas(bmp, 2560);
    thumb = bitmapToCanvas(bmp, 480);
    det = withFaces ? bitmapToCanvas(bmp, 1600) : null;
  } finally {
    bmp.close();
  }
  const [fullB, thumbB] = await Promise.all([canvasToJpeg(full, 0.88), canvasToJpeg(thumb, 0.8)]);
  let faces: number[][] | null = null;
  let faceFailed = false;
  if (det) {
    try {
      faces = await withFaceLock(() => describeAllFaces(det!));
    } catch {
      faces = null;
      faceFailed = true;
    }
  }
  return { fullB, thumbB, faces, faceFailed };
}

export default function EventGalleryTool() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pay, setPay] = useState<PayState>("idle");
  const pollRun = useRef(0);

  const loadEvents = useCallback(async () => {
    try {
      const r = await fetch("/api/events");
      if (r.status === 401) { setSignedIn(false); return; }
      const d = await r.json();
      setSignedIn(true);
      setEvents(Array.isArray(d.events) ? d.events : []);
    } catch { /* transient */ }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/events/${id}`);
      if (!r.ok) { setDetail(null); return null; }
      const d = (await r.json()) as Detail;
      setDetail(d);
      return d;
    } catch { return null; }
  }, []);

  /** Back from a successful checkout the webhook may land a little after the
   *  redirect: poll every 5 s for up to 3 minutes, showing "Confirming
   *  payment…" (never the Publish button) until the event reads as paid. */
  const confirmPayment = useCallback(
    async (id: string) => {
      const run = ++pollRun.current;
      setPay("confirming");
      const until = Date.now() + PAY_POLL_FOR_MS;
      for (;;) {
        const d = await loadDetail(id);
        if (run !== pollRun.current) return;
        if (!d) { setPay("idle"); return; }
        if (d.event.paid) {
          setPay("idle");
          const u = new URL(window.location.href);
          u.searchParams.delete("paid");
          window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
          void loadEvents();
          return;
        }
        if (Date.now() + PAY_POLL_MS > until) { setPay("slow"); return; }
        await sleep(PAY_POLL_MS);
        if (run !== pollRun.current) return;
      }
    },
    [loadDetail, loadEvents]
  );

  useEffect(() => {
    const runs = pollRun;
    const t = setTimeout(async () => {
      await loadEvents();
      // Back from checkout: /event-gallery?event=<id>[&paid=1]
      const qs = new URLSearchParams(window.location.search);
      const id = qs.get("event");
      if (id) {
        setSelected(id);
        if (qs.get("paid") === "1") void confirmPayment(id);
        document.getElementById("event-tool")?.scrollIntoView({ behavior: "smooth" });
      }
    }, 0);
    return () => {
      clearTimeout(t);
      runs.current++; // stops any payment poll still running

    };
  }, [loadEvents, confirmPayment]);

  useEffect(() => {
    if (!selected) return;
    const t = setTimeout(() => { void loadDetail(selected); }, 0);
    return () => clearTimeout(t);
  }, [selected, loadDetail]);

  if (signedIn === false) {
    return (
      <div className="rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_24px_rgba(168,85,247,0.22)] p-8 text-center">
        <ScanFace className="w-8 h-8 text-amber-400 mx-auto mb-3" />
        <h3 className="text-lg font-semibold text-foreground">Set up your event gallery</h3>
        <p className="mt-2 text-sm text-cyber-muted max-w-md mx-auto">
          Create a free account to start. You can upload 25 photos and try the guest view before
          you pay anything.
        </p>
        <a
          href={`/signup?next=${encodeURIComponent("/event-gallery")}`}
          className="mt-5 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          <Plus className="w-4 h-4" /> Create a free account
        </a>
      </div>
    );
  }

  if (signedIn === null) {
    return (
      <div className="bg-cyber-card border border-neon-purple/20 rounded-2xl p-10 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-neon-purple" aria-label="Loading" />
      </div>
    );
  }

  if (selected && detail && detail.event.id === selected) {
    return (
      <EventManager
        detail={detail}
        pay={pay}
        onRecheckPayment={() => void confirmPayment(selected)}
        reload={() => loadDetail(selected)}
        onBack={() => {
          pollRun.current++;
          setPay("idle");
          setSelected(null);
          setDetail(null);
          window.history.replaceState(null, "", "/event-gallery#event-tool");
          void loadEvents();
        }}
        onDeleted={() => {
          setSelected(null);
          setDetail(null);
          void loadEvents();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      {creating || events.length === 0 ? (
        <CreateEventForm
          onCancel={events.length > 0 ? () => setCreating(false) : undefined}
          onCreated={(ev) => {
            setCreating(false);
            setEvents((x) => [ev, ...x]);
            setSelected(ev.id);
            track("event_create");
          }}
        />
      ) : (
        <button
          onClick={() => setCreating(true)}
          className="w-full rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] hover:bg-neon-purple/[0.08] p-5 text-foreground font-semibold flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
        >
          <Plus className="w-4 h-4 text-amber-400" /> New event
        </button>
      )}

      {events.length > 0 && (
        <div>
          <h3 className="font-semibold text-foreground mb-3">Your events</h3>
          <div className="grid sm:grid-cols-2 gap-4">
            {events.map((ev) => (
              <button
                key={ev.id}
                onClick={() => { setMsg(null); setSelected(ev.id); }}
                className="text-left bg-cyber-card border border-neon-purple/20 hover:border-neon-purple/60 rounded-xl p-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-foreground">{ev.title}</p>
                  <StatusChip ev={ev} />
                </div>
                <p className="mt-1 text-xs text-cyber-muted">
                  {ev.date ? `${fmtDate(ev.date)} · ` : ""}
                  {ev.photoCount ?? 0} photo{ev.photoCount === 1 ? "" : "s"}
                  {ev.openRemovals ? ` · ${ev.openRemovals} removal request${ev.openRemovals === 1 ? "" : "s"}` : ""}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}
      {msg && <p className="text-sm text-amber-300 text-center">{msg}</p>}
    </div>
  );
}

function StatusChip({ ev }: { ev: EventItem }) {
  const [label, cls] = ev.expired
    ? ["Closed", "bg-rose-500/15 text-rose-300 border-rose-500/30"]
    : ev.live
      ? ["Live", "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"]
      : ["Private preview", "bg-amber-500/15 text-amber-300 border-amber-500/30"];
  return <span className={`shrink-0 text-[11px] px-2 py-0.5 rounded-full border ${cls}`}>{label}</span>;
}

// ---------------------------------------------------------------- create

function CreateEventForm({
  onCreated,
  onCancel,
}: {
  onCreated: (ev: EventItem) => void;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [pin, setPin] = useState("");
  const [faceSearch, setFaceSearch] = useState(true);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErr(null);
    if (!title.trim()) { setErr("Give your event a name."); return; }
    if (pin && !/^\d{4}$/.test(pin)) { setErr("The PIN must be exactly 4 digits, or leave it empty."); return; }
    if (faceSearch && !consent) { setErr("Please tick the box to confirm guests know about face search."); return; }
    setBusy(true);
    try {
      const r = await fetch("/api/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), date, pin, faceSearch, consent }),
      });
      const d = await r.json().catch(() => null);
      if (r.status === 401) { window.location.assign(`/signup?next=${encodeURIComponent("/event-gallery")}`); return; }
      if (!r.ok || !d?.event) { setErr(String(d?.error ?? "Could not create the event")); return; }
      onCreated(d.event as EventItem);
    } catch {
      setErr("Could not create the event — try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="rounded-2xl bg-gradient-to-r from-amber-500/80 via-neon-purple to-electric-blue p-[1.5px]"
    >
      <div className="bg-cyber-card rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold text-foreground flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-amber-400" /> New event
          </h3>
          {onCancel && (
            <button type="button" onClick={onCancel} className="text-cyber-muted hover:text-foreground" aria-label="Cancel">
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="block sm:col-span-2">
            <span className="text-xs text-cyber-muted">Event name</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Maya & Sam's wedding" className={`${inputCls} mt-1`} required />
          </label>
          <label className="block">
            <span className="text-xs text-cyber-muted">Date (optional)</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} mt-1`} />
          </label>
          <label className="block">
            <span className="text-xs text-cyber-muted">Guest PIN (optional, 4 digits)</span>
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
              inputMode="numeric"
              autoComplete="off"
              placeholder="No PIN"
              className={`${inputCls} mt-1`}
            />
          </label>
        </div>

        <fieldset className="bg-cyber-dark rounded-xl p-4 space-y-3 border border-neon-purple/20">
          <legend className="sr-only">Face search</legend>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" checked={faceSearch} onChange={(e) => setFaceSearch(e.target.checked)} className="mt-1 accent-amber-400" />
            <span className="text-sm">
              <span className="text-foreground font-semibold">Let guests find their photos with a selfie</span>
              <span className="block text-xs text-cyber-muted">
                Turn this off to share a browse-only gallery. You can change it later.
              </span>
            </span>
          </label>
          {faceSearch && (
            <label className="flex items-start gap-3 cursor-pointer">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 accent-amber-400" />
              <span className="text-xs text-cyber-muted">
                I&apos;ve told guests (on the invitation, a sign at the venue, or by message) that the
                event photos can be searched by face, and that anyone can ask for photos of them to be
                taken down.
              </span>
            </label>
          )}
        </fieldset>

        <button
          type="submit"
          disabled={busy}
          className="w-full px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create event
        </button>
        <p className="text-xs text-cyber-muted text-center">
          Free to set up. Upload 25 photos and test the guest page, then publish for $29.
        </p>
        {err && <p className="text-sm text-amber-300 text-center" role="alert">{err}</p>}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- manage

function EventManager({
  detail,
  pay,
  onRecheckPayment,
  reload,
  onBack,
  onDeleted,
}: {
  detail: Detail;
  pay: PayState;
  onRecheckPayment: () => void;
  reload: () => Promise<Detail | null>;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const ev = detail.event;
  const photos = detail.photos;
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [showCount, setShowCount] = useState(120);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scan, setScan] = useState<{ done: number; total: number } | null>(null);
  const [publishing, setPublishing] = useState(false);
  /** The face model failed in this browser: upload the rest unscanned and say so once. */
  const [faceFailed, setFaceFailed] = useState(false);
  const faceFailRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const stopRef = useRef(false);

  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
    folderRef.current?.setAttribute("directory", "");
  }, []);

  const remaining = Math.max(0, ev.photoLimit - photos.length);
  const unscanned = ev.faceSearch ? photos.filter((p) => !p.scanned).length : 0;
  const openRemovals = detail.removals.filter((r) => r.status === "open");
  const counts = useMemo(() => {
    const c = { waiting: 0, working: 0, done: 0, failed: 0 };
    for (const q of queue) c[q.status]++;
    return c;
  }, [queue]);

  const thumbUrl = (id: string) => `/api/e/${ev.code}/photo/${id}?size=thumb`;

  function enqueue(list: File[]) {
    setMsg(null);
    if (ev.expired) { setMsg("This gallery has closed."); return; }
    const imgs = list.filter(isImage);
    const pending = queue.filter((q) => q.status === "waiting" || q.status === "working").length;
    const room = Math.max(0, remaining - pending);
    if (imgs.length === 0) { setMsg("No photos found in that selection."); return; }
    if (room === 0) {
      setMsg(ev.paid ? "This gallery is full (1,000 photos)." : "The private preview holds 25 photos. Publish the gallery to add up to 1,000.");
      return;
    }
    const take = imgs.slice(0, room);
    if (imgs.length > take.length) {
      setMsg(
        ev.paid
          ? `Only ${take.length} more photos fit (1,000 per event). The rest were skipped.`
          : `The private preview holds 25 photos, so ${take.length} were added. Publish to add up to 1,000.`
      );
    }
    setPaused(false);
    setQueue((q) => [
      ...q.filter((x) => x.status !== "done"),
      ...take.map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file, status: "waiting" as const })),
    ]);
  }

  const update = (key: string, patch: Partial<QueueItem>) =>
    setQueue((q) => q.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const uploadOne = useCallback(
    async (item: QueueItem): Promise<"ok" | "limit" | "fail"> => {
      update(item.key, { status: "working", error: undefined });
      let prepared: Awaited<ReturnType<typeof preparePhoto>>;
      try {
        prepared = await preparePhoto(item.file, ev.faceSearch && !faceFailRef.current);
      } catch {
        update(item.key, { status: "failed", error: "This browser couldn't open that file" });
        return "fail";
      }
      if (prepared.faceFailed && !faceFailRef.current) {
        faceFailRef.current = true;
        setFaceFailed(true);
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        if (stopRef.current) { update(item.key, { status: "waiting" }); return "fail"; }
        try {
          const fd = new FormData();
          fd.append("photo", prepared.fullB, "photo.jpg");
          fd.append("thumb", prepared.thumbB, "thumb.jpg");
          if (prepared.faces) fd.append("faces", JSON.stringify(prepared.faces));
          fd.append("name", item.file.name);
          const r = await fetch(`/api/events/${ev.id}/photos`, { method: "POST", body: fd });
          if (r.ok) { update(item.key, { status: "done" }); return "ok"; }
          const d = await r.json().catch(() => null);
          if (r.status === 402) { update(item.key, { status: "waiting" }); return "limit"; }
          if (r.status >= 400 && r.status < 500 && r.status !== 429) {
            update(item.key, { status: "failed", error: String(d?.error ?? "Rejected") });
            return "fail";
          }
        } catch { /* network — retry */ }
        await sleep(1000 * (attempt + 1) * 2);
      }
      update(item.key, { status: "failed", error: "Upload failed after 3 tries" });
      return "fail";
    },
    [ev.id, ev.faceSearch]
  );

  // Runs the queue three at a time whenever there's waiting work.
  useEffect(() => {
    if (running || paused) return;
    const waiting = queue.filter((q) => q.status === "waiting");
    if (waiting.length === 0) return;
    const t = setTimeout(async () => {
      setRunning(true);
      stopRef.current = false;
      let hitLimit = false;
      let next = 0;
      const worker = async () => {
        while (!hitLimit && !stopRef.current && next < waiting.length) {
          const item = waiting[next++];
          const res = await uploadOne(item);
          if (res === "limit") hitLimit = true;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (hitLimit) {
        stopRef.current = true;
        setQueue((q) => q.filter((x) => x.status !== "waiting"));
        setMsg(ev.paid ? "This gallery is full (1,000 photos)." : "The private preview is full at 25 photos. Publish to add the rest.");
      }
      await reload();
      setRunning(false);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, running, paused]);

  async function patchPhoto(id: string, body: Record<string, unknown>) {
    await fetch(`/api/events/${ev.id}/photos/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
  }

  async function removePhoto(id: string) {
    if (!window.confirm("Delete this photo for good? Guests will no longer see it.")) return;
    await fetch(`/api/events/${ev.id}/photos/${id}`, { method: "DELETE" }).catch(() => null);
    await reload();
  }

  async function resolve(removalId: string, action: "restore" | "delete") {
    if (action === "delete" && !window.confirm("Delete these photos for good?")) return;
    await fetch(`/api/events/${ev.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ removal: { id: removalId, action } }),
    }).catch(() => null);
    await reload();
  }

  async function rescan() {
    const todo = photos.filter((p) => !p.scanned);
    if (todo.length === 0 || scan) return;
    try {
      await loadFaceApi();
    } catch {
      faceFailRef.current = true;
      setFaceFailed(true);
      return;
    }
    faceFailRef.current = false;
    setFaceFailed(false);
    setScan({ done: 0, total: todo.length });
    for (let i = 0; i < todo.length; i++) {
      try {
        const r = await fetch(`/api/e/${ev.code}/photo/${todo[i].id}?size=full`);
        if (r.ok) {
          const c = await fileToCanvas(await r.blob(), 1600);
          const faces = await withFaceLock(() => describeAllFaces(c));
          await patchPhoto(todo[i].id, { faces });
        }
      } catch { /* skip this one */ }
      setScan({ done: i + 1, total: todo.length });
    }
    setScan(null);
    await reload();
  }

  async function publish() {
    if (publishing || pay !== "idle") return;
    track("event_publish_click");
    setMsg(null);
    setPublishing(true);
    let leaving = false;
    try {
      const r = await fetch("/api/checkout/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pack: "eventGallery", ref: ev.id }),
      });
      if (r.status === 401) {
        leaving = true;
        window.location.assign(`/signup?next=${encodeURIComponent("/event-gallery")}`);
        return;
      }
      const d = await r.json().catch(() => null);
      if (d?.checkoutUrl) { leaving = true; window.location.assign(String(d.checkoutUrl)); return; }
      if (d?.granted) { setMsg("Published. Your gallery is live for 90 days."); await reload(); return; }
      if (d?.demo) { setMsg(String(d.error ?? "Payments aren't live quite yet.")); return; }
      setMsg(String(d?.error ?? "Checkout could not be started"));
    } catch {
      setMsg("Checkout could not be started");
    } finally {
      // Stay busy while the browser navigates to checkout, so it can't be clicked twice.
      if (!leaving) setPublishing(false);
    }
  }

  const busyQueue = counts.waiting + counts.working;

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <button onClick={onBack} className="text-sm text-cyber-muted hover:text-foreground focus:outline-none focus-visible:underline">
          ← All events
        </button>
        <button
          onClick={() => setSettingsOpen((s) => !s)}
          className="px-3 py-1.5 rounded-lg border border-neon-purple/40 text-xs text-foreground flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
          aria-expanded={settingsOpen}
        >
          <Settings2 className="w-3.5 h-3.5" /> Settings
        </button>
      </div>

      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h3 className="text-2xl font-bold text-foreground">{ev.title}</h3>
          <StatusChip ev={ev} />
        </div>
        <p className="mt-1 text-sm text-cyber-muted">
          {ev.date ? `${fmtDate(ev.date)} · ` : ""}
          {photos.length} of {ev.photoLimit.toLocaleString()} photos
          {ev.hasPin ? " · PIN protected" : ""}
          {ev.faceSearch ? " · face search on" : " · browse only"}
          {ev.live && ev.expiresAt ? ` · online until ${fmtDate(ev.expiresAt)}` : ""}
        </p>
      </div>

      {settingsOpen && <EventSettings ev={ev} onSaved={reload} onDeleted={onDeleted} />}

      {/* Publish */}
      {!ev.paid && !ev.expired && pay === "confirming" && (
        <div className="rounded-2xl border-2 border-dashed border-emerald-400/70 bg-emerald-400/[0.04] p-5 flex items-center gap-3" role="status" aria-live="polite">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-300 shrink-0" />
          <div>
            <p className="font-semibold text-foreground">Confirming payment…</p>
            <p className="text-sm text-cyber-muted mt-1">
              This usually takes a few seconds. Your gallery goes live as soon as the payment is confirmed.
            </p>
          </div>
        </div>
      )}
      {!ev.paid && !ev.expired && pay === "slow" && (
        <div className="rounded-2xl border-2 border-dashed border-amber-400/80 bg-amber-400/[0.04] p-5 flex flex-col sm:flex-row sm:items-center gap-4" role="status">
          <div className="flex-1">
            <p className="font-semibold text-foreground">Payment still being confirmed</p>
            <p className="text-sm text-cyber-muted mt-1">
              We haven&apos;t heard back from the payment provider yet. If you were charged, there&apos;s no need
              to pay again: the gallery will go live on its own shortly.
            </p>
          </div>
          <button
            onClick={onRecheckPayment}
            className="px-5 py-2.5 rounded-xl border border-amber-400/60 text-sm text-foreground flex items-center gap-2 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <RefreshCw className="w-4 h-4" /> Check again
          </button>
        </div>
      )}
      {!ev.paid && !ev.expired && pay === "idle" && (
        <div className="rounded-2xl border-2 border-dashed border-amber-400/80 bg-amber-400/[0.04] shadow-[0_0_24px_rgba(245,158,11,0.18)] p-5 flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="flex-1">
            <p className="font-semibold text-foreground">This is a private preview</p>
            <p className="text-sm text-cyber-muted mt-1">
              Only you can open the guest link right now, with up to 25 photos. Publish to share it with
              everyone: up to 1,000 photos, unlimited guests, online for 90 days.
            </p>
          </div>
          <button
            onClick={publish}
            disabled={publishing}
            aria-busy={publishing}
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-neon-purple text-white font-semibold text-sm hover:brightness-110 disabled:opacity-60 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 shrink-0 flex items-center justify-center gap-2"
          >
            {publishing && <Loader2 className="w-4 h-4 animate-spin" />}
            {publishing ? "Opening checkout…" : "Publish for $29"}
          </button>
        </div>
      )}
      {ev.expired && (
        <p className="bg-cyber-card border border-rose-500/30 rounded-xl p-4 text-sm text-cyber-muted">
          This gallery&apos;s 90 days are over. The photos and face data have been deleted.
        </p>
      )}

      {!ev.expired && <SharePanel ev={ev} />}

      {/* Uploader */}
      {!ev.expired && (
        <div>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={async (e) => {
              e.preventDefault();
              enqueue(await filesFromDrop(e.dataTransfer));
            }}
            className="rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] p-6 text-center"
          >
            <ImageUp className="w-7 h-7 text-amber-400 mx-auto mb-2" />
            <p className="text-sm text-foreground font-semibold">Drop photos or a whole folder here</p>
            <p className="text-xs text-cyber-muted mt-1">
              {remaining > 0
                ? `Room for ${remaining.toLocaleString()} more. Photos are resized on this computer before they upload.`
                : ev.paid ? "This gallery is full." : "The preview is full. Publish to add up to 1,000."}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-3">
              <button
                onClick={() => fileRef.current?.click()}
                className="px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                <ImageUp className="w-4 h-4" /> Choose photos
              </button>
              <button
                onClick={() => folderRef.current?.click()}
                className="px-4 py-2 rounded-lg border border-neon-purple/60 text-sm text-foreground flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
              >
                <FolderUp className="w-4 h-4" /> Choose a folder
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/*"
              className="hidden"
              aria-label="Choose photos"
              onChange={(e) => { enqueue(Array.from(e.target.files ?? [])); e.target.value = ""; }}
            />
            <input
              ref={folderRef}
              type="file"
              multiple
              className="hidden"
              aria-label="Choose a folder of photos"
              onChange={(e) => { enqueue(Array.from(e.target.files ?? [])); e.target.value = ""; }}
            />
          </div>

          {queue.length > 0 && (
            <div className="mt-4 bg-cyber-card border border-neon-purple/20 rounded-xl p-4" aria-live="polite">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-foreground flex items-center gap-2">
                  {busyQueue > 0 && !paused && <Loader2 className="w-4 h-4 animate-spin text-neon-purple" />}
                  {paused && counts.working === 0 && counts.waiting > 0
                    ? `Paused · ${counts.done} of ${queue.length} uploaded`
                    : busyQueue > 0
                    ? `Uploading ${counts.done} of ${queue.length}${ev.faceSearch ? " · finding faces on this computer" : ""}`
                    : `${counts.done} uploaded${counts.failed ? ` · ${counts.failed} failed` : ""}`}
                </span>
                {paused && counts.waiting > 0 ? (
                  <button onClick={() => setPaused(false)} className="text-xs text-amber-300">Resume</button>
                ) : busyQueue > 0 ? (
                  <button onClick={() => { stopRef.current = true; setPaused(true); }} className="text-xs text-cyber-muted hover:text-foreground">Pause</button>
                ) : counts.failed > 0 ? (
                  <button
                    onClick={() => setQueue((q) => q.map((x) => (x.status === "failed" ? { ...x, status: "waiting", error: undefined } : x)))}
                    className="text-xs text-amber-300 flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" /> Retry failed
                  </button>
                ) : (
                  <button onClick={() => setQueue([])} className="text-xs text-cyber-muted hover:text-foreground">Clear</button>
                )}
              </div>
              <div className="mt-3 h-2 rounded-full bg-cyber-dark overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-neon-purple transition-all"
                  style={{ width: `${queue.length ? ((counts.done + counts.failed) / queue.length) * 100 : 0}%` }}
                />
              </div>
              {counts.failed > 0 && (
                <ul className="mt-3 max-h-32 overflow-y-auto text-xs text-rose-300 space-y-1">
                  {queue.filter((q) => q.status === "failed").slice(0, 50).map((q) => (
                    <li key={q.key}>{q.file.name}: {q.error}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {msg && <p className="mt-3 text-sm text-amber-300 text-center" role="status">{msg}</p>}
        </div>
      )}

      {/* Face model unavailable in this browser */}
      {faceFailed && ev.faceSearch && !ev.expired && (
        <p className="bg-amber-400/10 border border-amber-400/40 rounded-xl p-4 text-sm text-amber-200" role="status">
          Face search couldn&apos;t start in this browser, so photos are uploading without face data.
          Guests can still browse them. When the uploads finish, try &ldquo;Scan faces now&rdquo; below, or
          open this page in an up-to-date Chrome, Edge or Safari on a computer.
        </p>
      )}

      {/* Face index catch-up */}
      {unscanned > 0 && !ev.expired && (
        <div className="bg-cyber-card border border-electric-blue/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <p className="text-sm text-cyber-muted flex-1">
            {unscanned} photo{unscanned === 1 ? " hasn't" : "s haven't"} been scanned for faces yet
            (added while face search was off, or when it couldn&apos;t start), so guests can&apos;t find{" "}
            {unscanned === 1 ? "it" : "them"} with a selfie yet.
          </p>
          <button
            onClick={rescan}
            disabled={!!scan || busyQueue > 0}
            className="px-4 py-2 rounded-lg border border-electric-blue/50 text-sm text-foreground flex items-center gap-2 disabled:opacity-60"
          >
            {scan ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanFace className="w-4 h-4" />}
            {scan ? `Scanning ${scan.done} of ${scan.total}` : "Scan faces now"}
          </button>
        </div>
      )}

      {/* Removal requests */}
      {openRemovals.length > 0 && (
        <div>
          <h4 className="font-semibold text-foreground mb-1">Removal requests</h4>
          <p className="text-xs text-cyber-muted mb-3">
            A guest asked for these photos to come down. Up to 30 per request are hidden from the
            gallery straight away; any beyond that are marked &ldquo;Removal asked&rdquo; and stay visible
            until you decide. Put them back only if you&apos;re sure they were matched by mistake.
          </p>
          <div className="space-y-3">
            {openRemovals.map((r) => (
              <div key={r.id} className="bg-cyber-card border border-amber-400/30 rounded-xl p-4">
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {r.photoIds.slice(0, 12).map((pid) => (
                    <RetryImg key={pid} src={thumbUrl(pid)} alt="Photo a guest asked to remove" className="h-16 w-16 object-cover rounded-md shrink-0" />
                  ))}
                  {r.photoIds.length > 12 && <span className="text-xs text-cyber-muted self-center">+{r.photoIds.length - 12}</span>}
                </div>
                {r.note && <p className="mt-2 text-xs text-cyber-muted">&ldquo;{r.note}&rdquo;</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => resolve(r.id, "delete")} className="px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-xs text-rose-200 flex items-center gap-1.5">
                    <Trash2 className="w-3.5 h-3.5" /> Delete {r.photoIds.length === 1 ? "photo" : `${r.photoIds.length} photos`}
                  </button>
                  <button onClick={() => resolve(r.id, "restore")} className="px-3 py-1.5 rounded-lg border border-neon-purple/40 text-xs text-cyber-muted flex items-center gap-1.5">
                    <Undo2 className="w-3.5 h-3.5" /> Put back
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Photos */}
      {photos.length > 0 && (
        <div>
          <h4 className="font-semibold text-foreground mb-3">Photos ({photos.length})</h4>
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">
            {photos.slice(0, showCount).map((p) => (
              <div key={p.id} className="relative group aspect-square rounded-lg overflow-hidden bg-cyber-dark">
                <RetryImg
                  src={thumbUrl(p.id)}
                  alt={p.name ?? "Event photo"}
                  className={`w-full h-full object-cover ${p.hidden ? "opacity-30" : ""}`}
                />
                {(p.hidden || p.removalPending) && (
                  <span className="absolute top-1 left-1 text-[10px] px-1.5 py-0.5 rounded bg-black/70 text-amber-300">
                    {p.removalPending ? "Removal asked" : "Hidden"}
                  </span>
                )}
                <div className="absolute inset-x-0 bottom-0 flex justify-end gap-1 p-1 bg-gradient-to-t from-black/70 to-transparent opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
                  <button
                    onClick={async () => { await patchPhoto(p.id, { hidden: !p.hidden }); await reload(); }}
                    className="p-1.5 rounded bg-black/60 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                    aria-label={p.hidden ? "Show this photo to guests" : "Hide this photo from guests"}
                  >
                    {p.hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    onClick={() => removePhoto(p.id)}
                    className="p-1.5 rounded bg-black/60 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                    aria-label="Delete this photo"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {photos.length > showCount && (
            <button onClick={() => setShowCount((n) => n + 120)} className="mt-4 mx-auto block px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground">
              Show more
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- settings

function EventSettings({ ev, onSaved, onDeleted }: { ev: EventItem; onSaved: () => Promise<unknown>; onDeleted: () => void }) {
  const [title, setTitle] = useState(ev.title);
  const [date, setDate] = useState(ev.date ?? "");
  const [pin, setPin] = useState("");
  const [clearPin, setClearPin] = useState(false);
  const [faceSearch, setFaceSearch] = useState(ev.faceSearch);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function save() {
    setNote(null);
    if (pin && !/^\d{4}$/.test(pin)) { setNote("The PIN must be exactly 4 digits."); return; }
    if (faceSearch && !ev.faceSearch && !consent) { setNote("Please confirm guests know about face search."); return; }
    if (!faceSearch && ev.faceSearch && !window.confirm("Turn face search off? The face data for every photo in this event will be deleted. Guests will be able to browse only.")) return;
    setBusy(true);
    const body: Record<string, unknown> = { title, date, faceSearch, consent };
    if (pin) body.pin = pin;
    else if (clearPin) body.pin = "";
    const r = await fetch(`/api/events/${ev.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const d = r ? await r.json().catch(() => null) : null;
    setBusy(false);
    if (!r?.ok) { setNote(String(d?.error ?? "Could not save")); return; }
    setPin("");
    setClearPin(false);
    setNote("Saved.");
    await onSaved();
  }

  async function remove() {
    if (!window.confirm(`Delete "${ev.title}"? Every photo, thumbnail and face record is deleted and the guest link stops working. This can't be undone.`)) return;
    const r = await fetch(`/api/events/${ev.id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) onDeleted();
  }

  return (
    <div className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-5 space-y-4">
      <div className="grid sm:grid-cols-2 gap-4">
        <label className="block sm:col-span-2">
          <span className="text-xs text-cyber-muted">Event name</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className={`${inputCls} mt-1`} />
        </label>
        <label className="block">
          <span className="text-xs text-cyber-muted">Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} mt-1`} />
        </label>
        <label className="block">
          <span className="text-xs text-cyber-muted">{ev.hasPin ? "New guest PIN (leave empty to keep)" : "Guest PIN (optional)"}</span>
          <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" autoComplete="off" className={`${inputCls} mt-1`} />
        </label>
      </div>
      {ev.hasPin && (
        <label className="flex items-center gap-2 text-xs text-cyber-muted">
          <input type="checkbox" checked={clearPin} onChange={(e) => setClearPin(e.target.checked)} className="accent-amber-400" />
          Remove the PIN (anyone with the link can open the gallery)
        </label>
      )}
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" checked={faceSearch} onChange={(e) => setFaceSearch(e.target.checked)} className="mt-1 accent-amber-400" />
        <span>
          <span className="text-foreground">Face search</span>
          <span className="block text-xs text-cyber-muted">Off means guests browse every photo; all face data is deleted.</span>
        </span>
      </label>
      {faceSearch && !ev.faceSearch && (
        <label className="flex items-start gap-3 text-xs text-cyber-muted">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-amber-400" />
          I&apos;ve told guests the photos can be searched by face and that they can ask for photos of them to be removed.
        </label>
      )}
      <div className="flex flex-wrap gap-3 items-center">
        <button onClick={save} disabled={busy} className="px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save
        </button>
        <button onClick={remove} className="px-4 py-2 rounded-lg border border-rose-400/40 text-sm text-rose-300 flex items-center gap-2">
          <Trash2 className="w-4 h-4" /> Delete event
        </button>
        {note && <span className="text-sm text-amber-300" role="status">{note}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- share

function drawQr(canvas: HTMLCanvasElement, text: string, px: number) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 4;
  const cell = Math.max(1, Math.floor(px / (n + margin * 2)));
  const size = cell * (n + margin * 2);
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
    }
  }
}

function downloadCanvas(c: HTMLCanvasElement, name: string) {
  c.toBlob((b) => {
    if (!b) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "image/png");
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

function SharePanel({ ev }: { ev: EventItem }) {
  const [origin, setOrigin] = useState("https://virafold.ai");
  const [copied, setCopied] = useState(false);
  const qrRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setOrigin(window.location.origin), 0);
    return () => clearTimeout(t);
  }, []);
  const link = `${origin}/e/${ev.code}`;
  const pretty = link.replace(/^https?:\/\//, "");

  useEffect(() => {
    if (qrRef.current) drawQr(qrRef.current, link, 240);
  }, [link]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard blocked */ }
  }

  function downloadQr() {
    const c = document.createElement("canvas");
    drawQr(c, link, 1024);
    downloadCanvas(c, `${ev.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "event"}-qr.png`);
  }

  /** A5-ish portrait card at print resolution: title, date, QR, short link. */
  function downloadCard() {
    const W = 1240, H = 1748;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#a855f7";
    ctx.lineWidth = 10;
    ctx.strokeRect(40, 40, W - 80, H - 80);
    ctx.textAlign = "center";
    ctx.fillStyle = "#111118";
    ctx.font = "600 44px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText("FIND YOUR PHOTOS", W / 2, 170);
    ctx.font = "700 76px system-ui, -apple-system, Segoe UI, sans-serif";
    const lines = wrapText(ctx, ev.title, W - 200);
    lines.forEach((l, i) => ctx.fillText(l, W / 2, 290 + i * 90));
    let y = 290 + lines.length * 90;
    if (ev.date) {
      ctx.font = "400 40px system-ui, -apple-system, Segoe UI, sans-serif";
      ctx.fillStyle = "#555560";
      ctx.fillText(fmtDate(ev.date), W / 2, y);
      y += 40;
    }
    const q = document.createElement("canvas");
    drawQr(q, link, 760);
    ctx.drawImage(q, (W - q.width) / 2, y + 20);
    y += q.width + 90;
    ctx.fillStyle = "#111118";
    ctx.font = "500 40px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(
      ev.faceSearch ? "Scan with your phone camera, take a selfie," : "Scan with your phone camera",
      W / 2,
      y
    );
    if (ev.faceSearch) ctx.fillText("and see every photo you're in.", W / 2, y + 54);
    ctx.font = "600 42px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillStyle = "#7c3aed";
    ctx.fillText(pretty, W / 2, H - 170);
    if (ev.hasPin) {
      ctx.font = "400 34px system-ui, -apple-system, Segoe UI, sans-serif";
      ctx.fillStyle = "#555560";
      ctx.fillText("PIN: ______   (ask the hosts)", W / 2, H - 110);
    }
    downloadCanvas(c, `${ev.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "event"}-table-card.png`);
  }

  return (
    <div className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-5">
      <h4 className="font-semibold text-foreground flex items-center gap-2 mb-1">
        <QrCode className="w-4 h-4 text-amber-400" /> Share with guests
      </h4>
      <p className="text-xs text-cyber-muted mb-4">
        {ev.live
          ? "Anyone with this link can open the gallery" + (ev.hasPin ? " once they enter the PIN." : ".")
          : "Guests can open this link once you publish. You can preview it yourself now."}
      </p>
      <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
        <canvas ref={qrRef} className="w-40 h-40 rounded-lg bg-white shrink-0" aria-label={`QR code for ${pretty}`} role="img" />
        <div className="flex-1 w-full space-y-3">
          <div className="flex gap-2">
            <input readOnly value={link} className={`${inputCls} font-mono text-xs`} aria-label="Guest link" onFocus={(e) => e.currentTarget.select()} />
            <button onClick={copy} className="px-3 rounded-lg border border-neon-purple/60 text-foreground shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple" aria-label="Copy guest link">
              {copied ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={`/e/${ev.code}`} target="_blank" rel="noopener" className="px-3 py-2 rounded-lg border border-neon-purple/40 text-xs text-foreground flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" /> Open guest page
            </a>
            <button onClick={downloadQr} className="px-3 py-2 rounded-lg border border-neon-purple/40 text-xs text-foreground flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5" /> QR code (PNG)
            </button>
            <button onClick={downloadCard} className="px-3 py-2 rounded-lg border border-neon-purple/40 text-xs text-foreground flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5" /> Printable table card
            </button>
          </div>
          {ev.hasPin && (
            <p className="text-xs text-cyber-muted flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-400" /> Share the PIN with guests separately: on the
              card by hand, in your message, or at the door.
            </p>
          )}
          {ev.faceSearch && (
            <p className="text-xs text-cyber-muted flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" /> Guest selfies are matched on their own
              phones and never uploaded.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
