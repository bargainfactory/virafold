"use client";

/**
 * Family archive: albums of likeness-checked restorations.
 *
 * Create an album → drop in a whole folder of scans → each photo is uploaded
 * untouched (only scans over 15 MB are downscaled in the browser first), one
 * at a time, and queued as an ordinary
 * restoration (one credit each, refunded if it can't be certified). Then the
 * family captions, orders and shares it, and downloads the whole album as a
 * ZIP built right here in the browser.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FolderOpen,
  ImageUp,
  Images,
  Link2,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { track } from "@/lib/track";
import { buildAlbumZip, saveBlob, slugify, zipParts } from "@/lib/archive-zip";

type Status = "queued" | "processing" | "ready" | "rejected" | "failed";

interface AlbumSummary {
  id: string;
  title: string;
  decade: string | null;
  colorize: boolean;
  shared: boolean;
  total: number;
  certified: number;
  inFlight: number;
  coverId: string | null;
}

interface Item {
  id: string;
  position: number;
  fileName: string | null;
  who: string;
  when: string;
  where: string;
  story: string;
  status: Status;
  colorize: boolean;
  likeness: number | null;
  error: string | null;
}

interface AlbumDetail {
  id: string;
  title: string;
  decade: string | null;
  colorize: boolean;
  shareToken: string | null;
}

interface UploadJob {
  key: string;
  albumId: string;
  file: File;
  name: string;
  thumb: string;
  state: "waiting" | "uploading" | "failed";
  error?: string;
}

const MAX_PHOTOS = 200;
const MAX_EDGE = 3000;
const MAX_BYTES = 15 * 1024 * 1024;
const NEXT = "/family-archive";

const PACKS = [
  { id: "restorePack10", photos: 10, price: "$49", per: "$4.90 a photo" },
  { id: "restorePack50", photos: 50, price: "$149", per: "$2.98 a photo", best: true },
  { id: "restorePack100", photos: 100, price: "$249", per: "$2.49 a photo" },
];

const DECADES = ["1880s", "1890s", "1900s", "1910s", "1920s", "1930s", "1940s", "1950s", "1960s", "1970s", "1980s", "1990s", "2000s", "2010s", "2020s", "Mixed years"];

const IMG_EXT = /\.(jpe?g|png|webp|tiff?)$/i;
const isImage = (f: File) =>
  !f.name.startsWith(".") && (IMG_EXT.test(f.name) || /^image\/(jpeg|png|webp|tiff)$/.test(f.type));

const naturalSort = (a: File, b: File) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Year for "arrange by year": a 4-digit year in the caption, else the decade. */
function yearOf(when: string, decade: string | null): number {
  const m = when.match(/\b(1[89]\d{2}|20\d{2})\b/);
  if (m) return Number(m[1]);
  const d = (when || decade || "").match(/\b(1[89]\d0|20\d0)s\b/);
  if (d) return Number(d[1]) + 5;
  return Number.POSITIVE_INFINITY;
}

/** Any JPG/PNG/WebP/TIFF up to 15 MB goes up untouched, so the archival
 *  original is stored byte-for-byte and the server does all normalising.
 *  Only scans over 15 MB are re-encoded here, as a high-quality JPEG of at
 *  most 3000 px on the long side. */
async function prepareImage(file: File): Promise<File> {
  if (file.size <= MAX_BYTES) return file;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("This scan is over 15 MB and your browser can't open it to shrink it — export it as a JPG");
  }
  try {
    const { width: w, height: h } = bmp;
    const s = Math.min(1, MAX_EDGE / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * s);
    canvas.height = Math.round(h * s);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Your browser couldn't prepare this photo");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.92));
    if (!blob) throw new Error("Your browser couldn't prepare this photo");
    if (blob.size > MAX_BYTES) throw new Error("This scan is still over 15 MB after shrinking — export it as a JPG");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bmp.close();
  }
}

/** Every image in a drop — loose files and whole folders (webkitGetAsEntry). */
async function filesFromEntries(entries: FileSystemEntry[], fallback: File[]): Promise<File[]> {
  if (!entries.length) return fallback;
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry, depth: number): Promise<void> => {
    if (out.length > MAX_PHOTOS * 2) return;
    if (entry.isFile) {
      try {
        out.push(await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)));
      } catch { /* unreadable entry — skip */ }
    } else if (entry.isDirectory && depth < 8) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res) => reader.readEntries(res, () => res([])));
        if (!batch.length) break;
        for (const e of batch) await walk(e, depth + 1);
      }
    }
  };
  for (const e of entries) await walk(e, 0);
  return out;
}

const chip = (s: Status | UploadJob["state"]) => {
  const map: Record<string, [string, string]> = {
    waiting: ["Waiting to upload", "bg-cyber-dark/80 text-cyber-muted border-neon-purple/30"],
    uploading: ["Uploading…", "bg-electric-blue/15 text-electric-blue border-electric-blue/30"],
    queued: ["Queued", "bg-amber-500/15 text-amber-300 border-amber-500/30"],
    processing: ["Restoring…", "bg-electric-blue/15 text-electric-blue border-electric-blue/30"],
    ready: ["Certified ✓", "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"],
    rejected: ["Not certified", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
    failed: ["Failed", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
  };
  const [label, cls] = map[s] ?? map.failed;
  return <span className={`text-[11px] px-2 py-0.5 rounded-full border backdrop-blur ${cls}`}>{label}</span>;
};

const inputCls =
  "w-full px-3 py-2 bg-cyber-dark border border-neon-purple/50 rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50";
const btnGhost =
  "px-3 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground hover:border-neon-purple hover:bg-neon-purple/10 transition-colors flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple disabled:opacity-50";

export default function FamilyArchiveTool() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [credits, setCredits] = useState(0);
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [album, setAlbum] = useState<AlbumDetail | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [newDecade, setNewDecade] = useState("");
  const [creating, setCreating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const [jobs, setJobsState] = useState<UploadJob[]>([]);
  const jobsRef = useRef<UploadJob[]>([]);
  const runningRef = useRef(false);
  const [batch, setBatch] = useState({ total: 0, sent: 0 });
  const [paused, setPaused] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [slider, setSlider] = useState(55);
  const [draft, setDraft] = useState({ who: "", when: "", where: "", story: "" });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [dragId, setDragId] = useState<string | null>(null);
  const [zipProg, setZipProg] = useState<{ done: number; total: number; part: number; parts: number } | null>(null);
  const [includeOriginals, setIncludeOriginals] = useState(true);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const setJobs = useCallback((fn: (j: UploadJob[]) => UploadJob[]) => {
    jobsRef.current = fn(jobsRef.current);
    setJobsState(jobsRef.current);
  }, []);

  // React's types don't know the folder-picker attribute; set it directly.
  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
    folderRef.current?.setAttribute("directory", "");
  }, [signedIn, activeId]);

  const loadAlbums = useCallback(async () => {
    try {
      const r = await fetch("/api/archive");
      if (r.status === 401) { setSignedIn(false); return; }
      const d = await r.json();
      setSignedIn(true);
      setCredits(Number(d?.credits ?? 0));
      const list: AlbumSummary[] = Array.isArray(d?.albums) ? d.albums : [];
      setAlbums(list);
      setActiveId((cur) => {
        if (cur && list.some((a) => a.id === cur)) return cur;
        const fromUrl = new URLSearchParams(window.location.search).get("album");
        if (fromUrl && list.some((a) => a.id === fromUrl)) return fromUrl;
        return list[0]?.id ?? null;
      });
    } catch { /* transient */ }
  }, []);

  const loadAlbum = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/archive/${id}`);
      if (r.status === 404) { setActiveId(null); setAlbum(null); setItems([]); return; }
      if (!r.ok) return;
      const d = await r.json();
      setCredits(Number(d?.credits ?? 0));
      setAlbum(d.album as AlbumDetail);
      setItems(Array.isArray(d.items) ? d.items : []);
    } catch { /* transient */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(loadAlbums, 0); // defer past the effect body (react-hooks/immutability)
    return () => clearTimeout(t);
  }, [loadAlbums]);

  useEffect(() => {
    if (!activeId) return;
    const t = setTimeout(() => {
      loadAlbum(activeId);
      const u = new URL(window.location.href);
      u.searchParams.set("album", activeId);
      window.history.replaceState(null, "", u.toString());
    }, 0);
    return () => clearTimeout(t);
  }, [activeId, loadAlbum]);

  // Poll only while something is in flight.
  useEffect(() => {
    if (!activeId || !items.some((i) => i.status === "queued" || i.status === "processing")) return;
    const t = setInterval(() => loadAlbum(activeId), 8000);
    return () => clearInterval(t);
  }, [items, activeId, loadAlbum]);

  const albumJobs = jobs.filter((j) => j.albumId === activeId);
  const room = MAX_PHOTOS - items.length - albumJobs.filter((j) => j.state !== "failed").length;
  const certified = items.filter((i) => i.status === "ready");
  const inFlight = items.filter((i) => i.status === "queued" || i.status === "processing").length;

  // ---- uploads ------------------------------------------------------------

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setPaused(null);
    try {
      for (;;) {
        const job = jobsRef.current.find((j) => j.state === "waiting");
        if (!job) break;
        setJobs((js) => js.map((j) => (j.key === job.key ? { ...j, state: "uploading", error: undefined } : j)));
        let res: Response;
        try {
          const prepared = await prepareImage(job.file);
          const fd = new FormData();
          fd.append("photo", prepared);
          fd.append("fileName", job.name);
          res = await fetch(`/api/archive/${job.albumId}/photos`, { method: "POST", body: fd });
        } catch (e) {
          const err = e instanceof Error && e.message ? e.message : "Upload failed — check your connection";
          setJobs((js) => js.map((j) => (j.key === job.key ? { ...j, state: "failed", error: err } : j)));
          continue;
        }
        const d = await res.json().catch(() => null);
        if (res.status === 401) { window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`); return; }
        if (res.status === 402 || d?.error === "no_credits") {
          setJobs((js) => js.map((j) => (j.key === job.key ? { ...j, state: "waiting" } : j)));
          setCredits(0);
          setPaused("no_credits");
          break;
        }
        if (res.status === 429) {
          setJobs((js) => js.map((j) => (j.key === job.key ? { ...j, state: "waiting" } : j)));
          setPaused("rate");
          break;
        }
        if (d?.error === "album_full") {
          setJobs((js) =>
            js.map((j) =>
              j.albumId === job.albumId && j.state !== "failed"
                ? { ...j, state: "failed", error: `This album is full (${MAX_PHOTOS} photos) — start a second album for the rest` }
                : j
            )
          );
          continue;
        }
        if (!res.ok) {
          setJobs((js) => js.map((j) => (j.key === job.key ? { ...j, state: "failed", error: String(d?.error ?? "Upload failed") } : j)));
          continue;
        }
        URL.revokeObjectURL(job.thumb);
        setJobs((js) => js.filter((j) => j.key !== job.key));
        setBatch((b) => ({ ...b, sent: b.sent + 1 }));
        setCredits(Number(d?.credits ?? 0));
        await loadAlbum(job.albumId);
      }
    } finally {
      runningRef.current = false;
      loadAlbums();
    }
  }, [loadAlbum, loadAlbums, setJobs]);

  const addFiles = useCallback(
    (files: File[]) => {
      if (!activeId) return;
      if (signedIn === false) { window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`); return; }
      const imgs = files.filter(isImage).sort(naturalSort);
      const skipped = files.length - imgs.length;
      const take = imgs.slice(0, Math.max(0, room));
      const over = imgs.length - take.length;
      const notes: string[] = [];
      if (skipped) notes.push(`${skipped} file${skipped === 1 ? " wasn't a photo" : "s weren't photos"} and ${skipped === 1 ? "was" : "were"} skipped`);
      if (over) notes.push(`${over} didn't fit — an album holds ${MAX_PHOTOS} photos, so start a second album for the rest`);
      setMsg(notes.length ? notes.join(". ") + "." : null);
      if (!take.length) return;
      track("archive_upload", { count: take.length });
      const fresh: UploadJob[] = take.map((f) => ({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        albumId: activeId,
        file: f,
        name: f.name,
        thumb: URL.createObjectURL(f),
        state: "waiting",
      }));
      setJobs((js) => [...js, ...fresh]);
      setBatch((b) => (runningRef.current ? { ...b, total: b.total + fresh.length } : { total: fresh.length, sent: 0 }));
      runQueue();
    },
    [activeId, room, runQueue, setJobs, signedIn]
  );

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    // Entries must be captured synchronously — the DataTransfer empties after the handler.
    const entries = Array.from(e.dataTransfer.items ?? [])
      .map((i) => (typeof i.webkitGetAsEntry === "function" ? i.webkitGetAsEntry() : null))
      .filter((x): x is FileSystemEntry => Boolean(x));
    const fallback = Array.from(e.dataTransfer.files ?? []);
    filesFromEntries(entries, fallback).then(addFiles);
  };

  const retryFailed = () => {
    setJobs((js) => js.map((j) => (j.albumId === activeId && j.state === "failed" ? { ...j, state: "waiting", error: undefined } : j)));
    setBatch((b) => ({ total: b.sent + jobsRef.current.filter((j) => j.state === "waiting").length, sent: b.sent }));
    runQueue();
  };
  const clearFailed = () => {
    setJobs((js) =>
      js.filter((j) => {
        const drop = j.albumId === activeId && j.state === "failed";
        if (drop) URL.revokeObjectURL(j.thumb);
        return !drop;
      })
    );
  };

  // ---- albums ---------------------------------------------------------------

  async function createAlbum(e: React.FormEvent) {
    e.preventDefault();
    if (signedIn === false) { window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`); return; }
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    setMsg(null);
    try {
      const r = await fetch("/api/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle.trim(), decade: newDecade || null }),
      });
      const d = await r.json().catch(() => null);
      if (r.status === 401) { window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`); return; }
      if (!r.ok) { setMsg(String(d?.error ?? "Couldn't create the album — try again")); return; }
      track("archive_create");
      setNewTitle("");
      setNewDecade("");
      setShowCreate(false);
      setActiveId(String(d.id));
      await loadAlbums();
    } finally {
      setCreating(false);
    }
  }

  const patch = useCallback(
    async (body: Record<string, unknown>) => {
      if (!activeId) return null;
      try {
        const r = await fetch(`/api/archive/${activeId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok) { setMsg(String(d?.error ?? "Couldn't save — try again")); return null; }
        return d as { ok: boolean; shareToken: string | null };
      } catch {
        setMsg("Couldn't save — check your connection");
        return null;
      }
    },
    [activeId]
  );

  async function saveSettings(fields: { title?: string; decade?: string | null; colorize?: boolean }) {
    if (!album) return;
    setAlbum({ ...album, ...fields } as AlbumDetail);
    await patch(fields);
    loadAlbums();
  }

  async function toggleShare() {
    if (!album) return;
    const d = await patch({ share: !album.shareToken });
    if (d) {
      setAlbum({ ...album, shareToken: d.shareToken });
      track("archive_share", { on: Boolean(d.shareToken) });
      loadAlbums();
    }
  }

  const shareUrl =
    album?.shareToken && typeof window !== "undefined"
      ? `${window.location.origin}/family-archive/view/${album.shareToken}`
      : "";

  async function copyShare() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked — the field is selectable */ }
  }

  async function removeAlbum(withPhotos: boolean) {
    if (!album || deleting) return;
    setDeleting(true);
    try {
      const r = await fetch(`/api/archive/${album.id}${withPhotos ? "?photos=1" : ""}`, { method: "DELETE" });
      const d = await r.json().catch(() => null);
      if (!r.ok) { setMsg(String(d?.error ?? "Couldn't delete the album — try again")); return; }
      track("archive_delete", { photos: withPhotos });
      setConfirmDelete(false);
      setActiveId(null);
      setAlbum(null);
      setItems([]);
      if (typeof d?.credits === "number") setCredits(d.credits);
      const gone = Number(d?.photosDeleted ?? 0);
      const kept = Number(d?.kept ?? 0);
      setMsg(
        withPhotos
          ? `Album deleted, with ${gone} photo${gone === 1 ? "" : "s"}.` +
              (kept ? ` ${kept} being restored right now ${kept === 1 ? "was" : "were"} kept in your account.` : "")
          : "Album deleted. Its photos stay in your account."
      );
      await loadAlbums();
    } catch {
      setMsg("Couldn't delete the album — check your connection");
    } finally {
      setDeleting(false);
    }
  }

  async function removePhoto(id: string) {
    if (!activeId || removing) return;
    if (!window.confirm("Remove this photo from the album? Its caption here is removed; the photo stays in your Restore history.")) return;
    setRemoving(true);
    try {
      const r = await fetch(`/api/archive/${activeId}/photos/${id}`, { method: "DELETE" });
      const d = await r.json().catch(() => null);
      if (!r.ok) { setMsg(String(d?.error ?? "Couldn't remove it — try again")); return; }
      setOpenIdx(null);
      setDirty(false);
      setItems((its) => its.filter((i) => i.id !== id));
      setMsg("Removed from the album — the photo stays in your Restore history.");
      await loadAlbum(activeId);
      loadAlbums();
    } catch {
      setMsg("Couldn't remove it — check your connection");
    } finally {
      setRemoving(false);
    }
  }

  // ---- order ----------------------------------------------------------------

  async function saveOrder(next: Item[]) {
    setItems(next.map((it, i) => ({ ...it, position: i + 1 })));
    await patch({ order: next.map((i) => i.id) });
  }
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    saveOrder(next);
  };
  const arrangeByYear = () => {
    const next = items
      .map((it, i) => ({ it, i, y: yearOf(it.when, album?.decade ?? null) }))
      .sort((a, b) => a.y - b.y || a.i - b.i)
      .map((x) => x.it);
    track("archive_sort_year");
    saveOrder(next);
  };
  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    move(items.findIndex((i) => i.id === dragId), items.findIndex((i) => i.id === targetId));
    setDragId(null);
  };

  // ---- lightbox -------------------------------------------------------------

  const current = openIdx !== null ? items[openIdx] : null;

  const openAt = (i: number) => {
    const it = items[i];
    if (!it) return;
    setOpenIdx(i);
    setSlider(55);
    setDraft({ who: it.who, when: it.when, where: it.where, story: it.story });
    setDirty(false);
  };

  const saveDraft = useCallback(async () => {
    if (!current || !dirty) return;
    setSaving(true);
    const d = await patch({ captions: [{ id: current.id, ...draft }] });
    setSaving(false);
    if (d) {
      setItems((its) => its.map((i) => (i.id === current.id ? { ...i, ...draft } : i)));
      setDirty(false);
    }
  }, [current, dirty, draft, patch]);

  const go = useCallback(
    async (delta: number | null) => {
      await saveDraft();
      if (delta === null || openIdx === null) { setOpenIdx(null); return; }
      const n = openIdx + delta;
      if (n < 0 || n >= items.length) return;
      const it = items[n];
      setOpenIdx(n);
      setSlider(55);
      setDraft({ who: it.who, when: it.when, where: it.where, story: it.story });
      setDirty(false);
    },
    [items, openIdx, saveDraft]
  );

  useEffect(() => {
    if (openIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === "Escape") go(null);
      else if (!typing && e.key === "ArrowRight") go(1);
      else if (!typing && e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openIdx, go]);

  async function redo(id: string) {
    try {
      const r = await fetch(`/api/restore/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "redo" }),
      });
      const d = await r.json().catch(() => null);
      if (r.status === 402) { setMsg("You're out of credits — pick up a pack below and try again."); setOpenIdx(null); return; }
      if (!r.ok) { setMsg(String(d?.error ?? "Couldn't queue it again")); return; }
      setCredits(Number(d?.credits ?? credits));
      if (activeId) await loadAlbum(activeId);
    } catch { /* ignore */ }
  }

  // ---- ZIP ------------------------------------------------------------------

  async function downloadZip() {
    if (!album || !certified.length || zipProg) return;
    track("archive_zip", { count: certified.length });
    const parts = zipParts(
      certified.map((i) => ({ id: i.id, who: i.who, when: i.when, where: i.where, story: i.story, likeness: i.likeness }))
    );
    let missing = 0;
    try {
      for (const part of parts) {
        setZipProg({ done: 0, total: part.photos.length, part: part.index, parts: part.count });
        const res = await buildAlbumZip({
          title: album.title,
          decade: album.decade,
          photos: part.photos,
          includeOriginals,
          urlFor: (id, v) => `/api/restore/${id}?img=${v}`,
          startNumber: part.startNumber,
          part: { index: part.index, count: part.count },
          onProgress: (done, total) => setZipProg({ done, total, part: part.index, parts: part.count }),
        });
        missing += res.missing;
        const base = slugify(album.title) || "family-album";
        saveBlob(res.blob, part.count > 1 ? `${base}-part-${part.index}-of-${part.count}.zip` : `${base}.zip`);
      }
      if (missing) setMsg(`${missing} photo${missing === 1 ? "" : "s"} couldn't be fetched and ${missing === 1 ? "was" : "were"} left out — try the download again.`);
    } catch {
      setMsg("The ZIP couldn't be built — try again, or untick the originals to make it smaller.");
    } finally {
      setZipProg(null);
    }
  }

  // ---- packs ----------------------------------------------------------------

  async function buy(packId: string) {
    track("archive_pack_click", { pack: packId });
    const pending = jobsRef.current.filter((j) => j.state === "waiting" || j.state === "uploading").length;
    if (
      pending > 0 &&
      !window.confirm(
        `${pending} photo${pending === 1 ? " is" : "s are"} still waiting to upload. Checkout leaves this page, and ` +
          `${pending === 1 ? "it" : "they"} will need to be dropped in again when you come back. Go to checkout anyway?`
      )
    ) return;
    try {
      const r = await fetch("/api/checkout/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pack: packId, from: "family-archive", ...(activeId ? { album: activeId } : {}) }),
      });
      if (r.status === 401) { window.location.assign(`/signup?next=${encodeURIComponent(NEXT)}`); return; }
      const d = await r.json().catch(() => null);
      if (d?.checkoutUrl) { window.location.assign(String(d.checkoutUrl)); return; }
      if (d?.granted) {
        setMsg("Credits added.");
        await loadAlbums();
        if (activeId) await loadAlbum(activeId);
        return;
      }
      if (d?.demo) { setMsg(String(d.error ?? "Payments aren't live quite yet — your free photo still works.")); return; }
      setMsg(String(d?.error ?? "Checkout could not be started"));
    } catch {
      setMsg("Checkout could not be started");
    }
  }

  const waitingCount = albumJobs.filter((j) => j.state === "waiting").length;
  const failedCount = albumJobs.filter((j) => j.state === "failed").length;
  const uploading = albumJobs.some((j) => j.state === "uploading");
  const pct = batch.total ? Math.round((batch.sent / batch.total) * 100) : 0;

  // ---- render ---------------------------------------------------------------

  if (signedIn === null) {
    return (
      <div className="flex items-center justify-center py-16 text-cyber-muted text-sm gap-2" aria-live="polite">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading your albums…
      </div>
    );
  }

  if (signedIn === false) {
    return (
      <div className="space-y-10">
        <div className="rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_24px_rgba(168,85,247,0.22)] p-8 text-center">
          <Images className="w-8 h-8 text-amber-400 mx-auto mb-3" aria-hidden />
          <h3 className="text-xl font-semibold text-foreground">Start your family album</h3>
          <p className="mt-2 text-sm text-cyber-muted max-w-lg mx-auto">
            Albums live in your account so you can come back, add more scans and fill in captions over
            time. Your first photo is restored free when you sign up.
          </p>
          <a
            href={`/signup?next=${encodeURIComponent(NEXT)}`}
            className="mt-5 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <Plus className="w-4 h-4" /> Create a free account
          </a>
          <p className="mt-3 text-xs text-cyber-muted">
            Already have one? <a href={`/login?next=${encodeURIComponent(NEXT)}`} className="text-amber-300 underline">Sign in</a>
          </p>
        </div>
        <PackGrid onBuy={buy} />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Credit bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-cyber-card border border-neon-purple/30 rounded-xl px-4 py-3">
        <p className="text-sm text-cyber-muted">
          <span className="text-amber-300 font-semibold text-base">{credits}</span> photo credit{credits === 1 ? "" : "s"} left
          <span className="hidden sm:inline"> · 1 credit restores 1 photo · refunded if it can&apos;t be certified</span>
        </p>
        <a href="#archive-packs" className="text-xs font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-4">
          Get more photos
        </a>
      </div>

      <div className="grid lg:grid-cols-[240px_1fr] gap-6">
        {/* Album list */}
        <nav aria-label="Your albums" className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-foreground text-sm">Your albums</h3>
            <button
              onClick={() => setShowCreate((v) => !v)}
              className="text-xs text-amber-300 hover:text-amber-200 flex items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 rounded"
              aria-expanded={showCreate || !albums.length}
            >
              <Plus className="w-3.5 h-3.5" /> New album
            </button>
          </div>

          {(showCreate || !albums.length) && (
            <form onSubmit={createAlbum} className="bg-cyber-card border-2 border-neon-purple/60 rounded-xl p-3 space-y-2 shadow-[0_0_18px_rgba(168,85,247,0.15)]">
              <label className="block text-xs text-cyber-muted" htmlFor="fa-title">Album name</label>
              <input
                id="fa-title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Grandma Rose's shoebox"
                maxLength={120}
                className={inputCls}
                required
              />
              <label className="block text-xs text-cyber-muted" htmlFor="fa-decade">Roughly when? (optional)</label>
              <select id="fa-decade" value={newDecade} onChange={(e) => setNewDecade(e.target.value)} className={inputCls}>
                <option value="">Not sure</option>
                {DECADES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              <button
                type="submit"
                disabled={!newTitle.trim() || creating}
                className="w-full px-3 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Create album
              </button>
            </form>
          )}

          <ul className="flex lg:flex-col gap-2 overflow-x-auto lg:overflow-visible pb-1 -mx-1 px-1">
            {albums.map((a) => (
              <li key={a.id} className="shrink-0 lg:shrink">
                <button
                  onClick={() => { setActiveId(a.id); setOpenIdx(null); }}
                  aria-current={a.id === activeId ? "true" : undefined}
                  className={`w-56 lg:w-full text-left flex items-center gap-3 rounded-xl p-2 border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple ${
                    a.id === activeId ? "border-amber-400/70 bg-amber-500/[0.07]" : "border-neon-purple/20 bg-cyber-card hover:border-neon-purple/60"
                  }`}
                >
                  <span className="w-12 h-12 rounded-lg overflow-hidden bg-cyber-dark shrink-0 flex items-center justify-center">
                    {a.coverId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/archive/${a.id}?img=${a.coverId}&v=restored&thumb=1`} alt="" className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                      <Images className="w-5 h-5 text-cyber-muted" aria-hidden />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-foreground truncate">{a.title}</span>
                    <span className="block text-[11px] text-cyber-muted">
                      {a.total ? `${a.certified} of ${a.total} restored` : "Empty"}
                      {a.inFlight ? ` · ${a.inFlight} working` : ""}
                      {a.shared ? " · shared" : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        {/* Album workspace */}
        <section aria-label="Album" className="min-w-0 space-y-5">
          {!album ? (
            <div className="rounded-2xl border border-neon-purple/20 bg-cyber-card p-8 text-center text-sm text-cyber-muted">
              Name your first album on the left — then drop in every scan at once.
            </div>
          ) : (
            <>
              {/* Album header */}
              <div className="bg-cyber-card border border-neon-purple/30 rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                  <div className="flex-1 min-w-0">
                    <label htmlFor="fa-album-title" className="block text-xs text-cyber-muted mb-1">Album name</label>
                    <input
                      id="fa-album-title"
                      key={album.id}
                      defaultValue={album.title}
                      onBlur={(e) => {
                        const v = e.currentTarget.value.trim();
                        if (v && v !== album.title) saveSettings({ title: v });
                      }}
                      maxLength={120}
                      className={`${inputCls} text-base font-semibold`}
                    />
                  </div>
                  <div className="sm:w-40">
                    <label htmlFor="fa-album-decade" className="block text-xs text-cyber-muted mb-1">Decade</label>
                    <select
                      id="fa-album-decade"
                      value={album.decade ?? ""}
                      onChange={(e) => saveSettings({ decade: e.target.value || null })}
                      className={inputCls}
                    >
                      <option value="">Not sure</option>
                      {DECADES.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                  <label className="flex items-center gap-2 text-sm text-cyber-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={album.colorize}
                      onChange={(e) => saveSettings({ colorize: e.target.checked })}
                      className="accent-amber-400 w-4 h-4"
                    />
                    <Palette className="w-4 h-4 text-amber-400" aria-hidden /> Colorize all
                    <span className="text-[11px]">(photos you add from now on)</span>
                  </label>
                  <span className="text-xs text-cyber-muted">
                    {items.length} of {MAX_PHOTOS} photos · {certified.length} certified
                    {inFlight ? ` · ${inFlight} being restored` : ""}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button onClick={downloadZip} disabled={!certified.length || Boolean(zipProg)} className={btnGhost}>
                    {zipProg ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {zipProg
                      ? `Packing ${zipProg.parts > 1 ? `part ${zipProg.part} of ${zipProg.parts}: ` : ""}${zipProg.done} of ${zipProg.total}…`
                      : certified.length > 60
                        ? "Download album (ZIP, in parts of 60)"
                        : "Download album (ZIP)"}
                  </button>
                  <label className="flex items-center gap-2 text-xs text-cyber-muted px-1 cursor-pointer select-none">
                    <input type="checkbox" checked={includeOriginals} onChange={(e) => setIncludeOriginals(e.target.checked)} className="accent-amber-400" />
                    include untouched originals
                  </label>
                  <button onClick={toggleShare} className={`${btnGhost} ${album.shareToken ? "border-emerald-400/60 text-emerald-300" : ""}`} aria-pressed={Boolean(album.shareToken)}>
                    <Link2 className="w-4 h-4" /> {album.shareToken ? "Shared with family — turn off" : "Share with family"}
                  </button>
                  <button onClick={() => setConfirmDelete(true)} className={`${btnGhost} text-rose-300 border-rose-400/30 hover:border-rose-400 hover:bg-rose-500/10 sm:ml-auto`}>
                    <Trash2 className="w-4 h-4" /> Delete album
                  </button>
                </div>

                {album.shareToken && (
                  <div className="rounded-xl border border-emerald-400/40 bg-emerald-500/[0.05] p-3">
                    <label htmlFor="fa-share" className="block text-xs text-emerald-300 mb-1.5">
                      Private, read-only link — anyone with it can view and download the certified restored photos and their original scans, with your captions. Turn sharing off to cancel it.
                    </label>
                    <div className="flex gap-2">
                      <input id="fa-share" readOnly value={shareUrl} onFocus={(e) => e.target.select()} className={`${inputCls} font-mono text-xs`} />
                      <button onClick={copyShare} className={btnGhost} aria-label="Copy link">
                        {copied ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}
                        <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Drop zone */}
              <div
                onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center transition-all ${
                  dragOver
                    ? "border-amber-400 bg-amber-500/[0.08] shadow-[0_0_30px_rgba(245,158,11,0.3)]"
                    : "border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)]"
                }`}
              >
                <ImageUp className="w-7 h-7 text-amber-400 mx-auto mb-2" aria-hidden />
                <p className="text-foreground font-semibold">Drop every scan here — a whole folder works</p>
                <p className="text-xs text-cyber-muted mt-1">
                  JPG, PNG, WebP or TIFF · up to {MAX_PHOTOS} per album · scans are stored exactly as uploaded; very large scans over 15 MB are stored as a high-quality 3000 px copy
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button onClick={() => fileRef.current?.click()} disabled={room <= 0} className={btnGhost}>
                    <Images className="w-4 h-4" /> Choose photos
                  </button>
                  <button onClick={() => folderRef.current?.click()} disabled={room <= 0} className={btnGhost}>
                    <FolderOpen className="w-4 h-4" /> Choose a folder
                  </button>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,image/tiff,.tif,.tiff"
                  className="sr-only"
                  aria-label="Choose photos to add"
                  onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }}
                />
                <input
                  ref={folderRef}
                  type="file"
                  multiple
                  className="sr-only"
                  aria-label="Choose a folder of photos to add"
                  onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }}
                />
                <p className="mt-3 text-xs text-cyber-muted">
                  {credits} credit{credits === 1 ? "" : "s"} covers {credits} photo{credits === 1 ? "" : "s"}. Anything that can&apos;t be certified the same person is refunded automatically.
                </p>
              </div>

              {/* Upload progress */}
              {(batch.total > 0 && (uploading || waitingCount > 0 || failedCount > 0)) && (
                <div className="bg-cyber-card border border-neon-purple/30 rounded-xl p-4" aria-live="polite">
                  <div className="flex items-center justify-between text-sm mb-2 gap-2 flex-wrap">
                    <span className="text-foreground font-semibold flex items-center gap-2">
                      {uploading && <Loader2 className="w-4 h-4 animate-spin text-electric-blue" />}
                      Uploaded {batch.sent} of {batch.total}
                    </span>
                    <span className="text-xs text-cyber-muted">
                      {waitingCount ? `${waitingCount} waiting` : ""}
                      {failedCount ? ` · ${failedCount} failed` : ""}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-cyber-dark overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Upload progress">
                    <div className="h-full bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  {paused === "no_credits" && (
                    <div className="mt-3 rounded-lg border-2 border-amber-400/70 bg-amber-500/[0.07] p-3 text-sm text-amber-200">
                      You&apos;re out of credits with {waitingCount} photo{waitingCount === 1 ? "" : "s"} still waiting. Pick a pack below, then press
                      <button onClick={runQueue} className="mx-1 underline font-semibold">resume</button>
                      — nothing you dropped is lost while this page stays open.
                    </div>
                  )}
                  {paused === "rate" && (
                    <p className="mt-3 text-sm text-amber-300">
                      That&apos;s a lot of photos in one hour — uploads paused for a bit.
                      <button onClick={runQueue} className="ml-1 underline font-semibold">Resume</button>
                    </p>
                  )}
                  {failedCount > 0 && !uploading && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button onClick={retryFailed} className={btnGhost}><RefreshCw className="w-4 h-4" /> Retry failed uploads</button>
                      <button onClick={clearFailed} className={btnGhost}><X className="w-4 h-4" /> Clear them</button>
                    </div>
                  )}
                </div>
              )}

              {msg && <p className="text-sm text-amber-300" role="status">{msg}</p>}

              {/* Gallery */}
              {(items.length > 0 || albumJobs.length > 0) && (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h3 className="font-semibold text-foreground">Photos</h3>
                    <div className="flex items-center gap-2">
                      <span className="hidden sm:inline text-xs text-cyber-muted">Drag to reorder, or</span>
                      <button onClick={arrangeByYear} disabled={items.length < 2} className={`${btnGhost} text-xs py-1.5`}>
                        <CalendarRange className="w-4 h-4" /> Arrange by year
                      </button>
                    </div>
                  </div>
                  <ul className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
                    {items.map((it, idx) => (
                      <li
                        key={it.id}
                        draggable
                        onDragStart={(e) => { setDragId(it.id); e.dataTransfer.effectAllowed = "move"; }}
                        onDragOver={(e) => { if (dragId) e.preventDefault(); }}
                        onDrop={(e) => { if (dragId) { e.preventDefault(); e.stopPropagation(); dropOn(it.id); } }}
                        onDragEnd={() => setDragId(null)}
                        className={`group bg-cyber-card border rounded-xl overflow-hidden transition-colors ${
                          dragId === it.id ? "opacity-40 border-amber-400" : "border-neon-purple/20 hover:border-neon-purple/60"
                        }`}
                      >
                        <button
                          onClick={() => openAt(idx)}
                          className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
                          aria-label={`Open photo ${idx + 1}${it.who ? `, ${it.who}` : ""}`}
                        >
                          <span className="relative block aspect-[4/3] bg-cyber-dark">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`/api/archive/${album.id}?img=${it.id}&v=${it.status === "ready" ? "restored" : "original"}&thumb=1`}
                              alt={it.who || it.fileName || `Photo ${idx + 1}`}
                              className={`w-full h-full object-cover ${it.status === "ready" ? "" : "opacity-70"}`}
                              loading="lazy"
                              draggable={false}
                            />
                            <span className="absolute top-1.5 left-1.5">{chip(it.status)}</span>
                            <span className="absolute top-1.5 right-1.5 text-[10px] px-1.5 py-0.5 rounded bg-black/60 text-white">{idx + 1}</span>
                          </span>
                          <span className="block px-2.5 pt-2 text-xs">
                            <span className="block text-foreground truncate">{it.who || <span className="text-cyber-muted italic">Add who&apos;s in it</span>}</span>
                            <span className="block text-cyber-muted truncate">{[it.when, it.where].filter(Boolean).join(" · ") || " "}</span>
                          </span>
                        </button>
                        <span className="flex items-center justify-between px-2 pb-2 pt-1">
                          {it.status === "ready" && it.likeness !== null ? (
                            <span className="text-[11px] text-emerald-300 flex items-center gap-1"><BadgeCheck className="w-3 h-3" /> {it.likeness}/100</span>
                          ) : <span />}
                          <span className="flex">
                            <button onClick={() => move(idx, idx - 1)} disabled={idx === 0} className="p-1 text-cyber-muted hover:text-foreground disabled:opacity-30 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple" aria-label="Move earlier">
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => move(idx, idx + 1)} disabled={idx === items.length - 1} className="p-1 text-cyber-muted hover:text-foreground disabled:opacity-30 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple" aria-label="Move later">
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        </span>
                      </li>
                    ))}
                    {albumJobs.map((j) => (
                      <li key={j.key} className="bg-cyber-card border border-neon-purple/20 rounded-xl overflow-hidden">
                        <span className="relative block aspect-[4/3] bg-cyber-dark">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={j.thumb} alt={j.name} className="w-full h-full object-cover opacity-50" loading="lazy" />
                          <span className="absolute top-1.5 left-1.5">{chip(j.state)}</span>
                        </span>
                        <span className="block px-2.5 py-2 text-xs">
                          <span className="block text-cyber-muted truncate">{j.name}</span>
                          {j.error && <span className="block text-rose-300 mt-0.5">{j.error}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <PackGrid onBuy={buy} />

      {/* Delete album */}
      {confirmDelete && album && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4" onClick={() => { if (!deleting) setConfirmDelete(false); }}>
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="fa-del-title"
            className="bg-cyber-card rounded-2xl max-w-md w-full p-5 border border-rose-400/40 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 id="fa-del-title" className="font-semibold text-foreground">Delete “{album.title}”?</h4>
            <p className="text-sm text-cyber-muted">The album&apos;s captions, order and family link are removed either way.</p>
            <div className="space-y-2">
              <button onClick={() => removeAlbum(false)} disabled={deleting} className={`${btnGhost} w-full justify-center`}>
                {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Delete the album only
              </button>
              <p className="text-[11px] text-cyber-muted px-1">Each photo stays in your account.</p>
              <button
                onClick={() => removeAlbum(true)}
                disabled={deleting}
                className={`${btnGhost} w-full justify-center text-rose-300 border-rose-400/50 hover:border-rose-400 hover:bg-rose-500/10`}
              >
                {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Also delete the photos
              </button>
              <p className="text-[11px] text-cyber-muted px-1">
                Permanently deletes every restored photo, original scan and record in this album. Photos still waiting in line get their credit back. This can&apos;t be undone.
              </p>
            </div>
            <button onClick={() => setConfirmDelete(false)} disabled={deleting} className="w-full text-sm text-cyber-muted hover:text-foreground py-1">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {current && openIdx !== null && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-3 sm:p-4" onClick={() => go(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Photo ${openIdx + 1} of ${items.length}`}
            className="bg-cyber-card rounded-2xl max-w-5xl w-full max-h-[94vh] overflow-y-auto p-4 sm:p-5 border border-neon-purple/30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 gap-2">
              <div className="flex items-center gap-2">
                <button onClick={() => go(-1)} disabled={openIdx === 0} className="p-1.5 rounded-lg border border-neon-purple/30 text-foreground disabled:opacity-30" aria-label="Previous photo">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-sm text-cyber-muted">{openIdx + 1} / {items.length}</span>
                <button onClick={() => go(1)} disabled={openIdx === items.length - 1} className="p-1.5 rounded-lg border border-neon-purple/30 text-foreground disabled:opacity-30" aria-label="Next photo">
                  <ChevronRight className="w-4 h-4" />
                </button>
                {chip(current.status)}
              </div>
              <button onClick={() => go(null)} aria-label="Close" className="text-cyber-muted hover:text-foreground p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid md:grid-cols-[1fr_300px] gap-5">
              <div>
                {current.status === "ready" ? (
                  <>
                    <div className="relative rounded-xl overflow-hidden select-none bg-black">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/restore/${current.id}?img=restored`} alt="Restored" className="w-full block" draggable={false} />
                      <div className="absolute inset-0 overflow-hidden" style={{ width: `${slider}%` }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/restore/${current.id}?img=original`}
                          alt="Original"
                          className="max-w-none block h-full object-cover"
                          draggable={false}
                          style={{ width: `${10000 / slider}%` }}
                        />
                      </div>
                      <div className="absolute top-0 bottom-0 w-[2px] bg-amber-400" style={{ left: `${slider}%` }} />
                      <span className="absolute top-2 left-2 text-[10px] px-2 py-0.5 rounded bg-black/60 text-white">BEFORE</span>
                      <span className="absolute top-2 right-2 text-[10px] px-2 py-0.5 rounded bg-black/60 text-white">AFTER</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={slider}
                      onChange={(e) => setSlider(Number(e.target.value))}
                      className="w-full mt-3 accent-amber-400"
                      aria-label="Compare before and after"
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      <a href={`/api/restore/${current.id}?img=restored`} download className={btnGhost}><Download className="w-4 h-4" /> Restored</a>
                      <a href={`/api/restore/${current.id}?img=original`} download className={btnGhost}><Download className="w-4 h-4" /> Original</a>
                      {current.likeness !== null && (
                        <span className="text-xs text-emerald-300 flex items-center gap-1 px-1"><BadgeCheck className="w-3.5 h-3.5" /> Certified the same person · likeness {current.likeness}/100</span>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/restore/${current.id}?img=original`} alt="Original" className="w-full rounded-xl" />
                    <p className="mt-3 text-sm text-cyber-muted">
                      {current.status === "queued" && "Waiting its turn — photos are restored one at a time, and a big album takes a while. You can close this page; it keeps going."}
                      {current.status === "processing" && "Being restored and likeness-checked right now."}
                      {(current.status === "rejected" || current.status === "failed") && (current.error ?? "This one didn't make it through.")}
                    </p>
                    {(current.status === "rejected" || current.status === "failed") && (
                      <button onClick={() => redo(current.id)} className={`${btnGhost} mt-3`}>
                        <RefreshCw className="w-4 h-4" /> Try again (1 credit)
                      </button>
                    )}
                  </>
                )}
              </div>

              <form
                onSubmit={(e) => { e.preventDefault(); saveDraft(); }}
                className="space-y-3"
                aria-label="Caption"
              >
                <h4 className="font-semibold text-foreground">Caption</h4>
                {(
                  [
                    ["who", "Who's in it", "Rose and Albert, with baby June"],
                    ["when", "When", "Summer 1952"],
                    ["where", "Where", "Aunt Edie's porch, Scranton"],
                  ] as const
                ).map(([k, label, ph]) => (
                  <div key={k}>
                    <label htmlFor={`fa-cap-${k}`} className="block text-xs text-cyber-muted mb-1">{label}</label>
                    <input
                      id={`fa-cap-${k}`}
                      value={draft[k]}
                      onChange={(e) => { setDraft((d) => ({ ...d, [k]: e.target.value })); setDirty(true); }}
                      placeholder={ph}
                      maxLength={k === "when" ? 80 : 200}
                      className={inputCls}
                    />
                  </div>
                ))}
                <div>
                  <label htmlFor="fa-cap-story" className="block text-xs text-cyber-muted mb-1">The story</label>
                  <textarea
                    id="fa-cap-story"
                    value={draft.story}
                    onChange={(e) => { setDraft((d) => ({ ...d, story: e.target.value })); setDirty(true); }}
                    placeholder="What was happening, who took it, what the family says about it…"
                    rows={5}
                    maxLength={2000}
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={!dirty || saving}
                  className="w-full px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : dirty ? <Save className="w-4 h-4" /> : <Check className="w-4 h-4" />}
                  {dirty ? "Save caption" : "Saved"}
                </button>
                <p className="text-[11px] text-cyber-muted">Captions save on their own when you move to the next photo. They go into the ZIP and the family link.</p>
                <button
                  type="button"
                  onClick={() => removePhoto(current.id)}
                  disabled={removing}
                  className={`${btnGhost} w-full justify-center text-rose-300 border-rose-400/30 hover:border-rose-400 hover:bg-rose-500/10`}
                >
                  {removing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Remove from album
                </button>
                <p className="text-[11px] text-cyber-muted">Removing only takes it out of this album — the photo stays in your Restore history.</p>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PackGrid({ onBuy }: { onBuy: (id: string) => void }) {
  return (
    <div id="archive-packs" className="scroll-mt-24">
      <h3 className="font-semibold text-foreground mb-1">Photo packs for albums</h3>
      <p className="text-xs text-cyber-muted mb-3">1 credit = 1 photo. Credits never expire and work on single restorations too.</p>
      <div className="grid sm:grid-cols-3 gap-4">
        {PACKS.map((p) => (
          <div
            key={p.id}
            className={`bg-cyber-card rounded-xl p-5 border ${p.best ? "border-2 border-amber-400/70 shadow-[0_0_30px_rgba(245,158,11,0.18)]" : "border-neon-purple/30"}`}
          >
            {p.best && <p className="text-[11px] text-amber-300 mb-1">Most families pick this</p>}
            <p className="text-2xl font-bold text-foreground">{p.price}</p>
            <p className="text-sm text-cyber-muted">{p.photos} photos · {p.per}</p>
            <button
              onClick={() => onBuy(p.id)}
              className="mt-4 w-full px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            >
              Get {p.photos} photos
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
