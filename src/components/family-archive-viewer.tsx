"use client";

/**
 * Read-only family view of a shared album: captioned grid, a before/after
 * lightbox, and the same offline ZIP the owner gets. Images come only from
 * /api/archive/shared/<token>, which serves certified photos of this album.
 */

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Loader2, X } from "lucide-react";
import { buildAlbumZip, saveBlob, slugify, zipParts, type ZipPhoto } from "@/lib/archive-zip";

export default function FamilyArchiveViewer({
  token,
  title,
  decade,
  items,
}: {
  token: string;
  title: string;
  decade: string | null;
  items: ZipPhoto[];
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [slider, setSlider] = useState(55);
  const [zip, setZip] = useState<{ done: number; total: number; part: number; parts: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [includeOriginals, setIncludeOriginals] = useState(true);
  const src = (id: string, v: "restored" | "original") =>
    `/api/archive/shared/${encodeURIComponent(token)}?img=${encodeURIComponent(id)}&v=${v}`;
  const thumb = (id: string) => `${src(id, "restored")}&thumb=1`;

  const go = useCallback(
    (d: number | null) => {
      if (d === null) { setOpen(null); return; }
      setOpen((o) => (o === null ? o : Math.min(items.length - 1, Math.max(0, o + d))));
      setSlider(55);
    },
    [items.length]
  );

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") go(null);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, go]);

  async function download() {
    if (zip || !items.length) return;
    setMsg(null);
    const parts = zipParts(items);
    let missing = 0;
    try {
      for (const part of parts) {
        setZip({ done: 0, total: part.photos.length, part: part.index, parts: part.count });
        const res = await buildAlbumZip({
          title,
          decade,
          photos: part.photos,
          includeOriginals,
          urlFor: src,
          startNumber: part.startNumber,
          part: { index: part.index, count: part.count },
          onProgress: (done, total) => setZip({ done, total, part: part.index, parts: part.count }),
        });
        missing += res.missing;
        const base = slugify(title) || "family-album";
        saveBlob(res.blob, part.count > 1 ? `${base}-part-${part.index}-of-${part.count}.zip` : `${base}.zip`);
      }
      if (missing) setMsg(`${missing} photo${missing === 1 ? "" : "s"} couldn't be fetched — try again in a moment.`);
    } catch {
      setMsg("The download couldn't be built — try again.");
    } finally {
      setZip(null);
    }
  }

  if (!items.length) {
    return <p className="text-center text-sm text-cyber-muted">The photos in this album are still being restored — check back soon.</p>;
  }

  const cur = open !== null ? items[open] : null;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 mb-8">
        <button
          onClick={download}
          disabled={Boolean(zip)}
          className="px-5 py-2.5 rounded-xl border-2 border-neon-purple/80 shadow-[0_0_18px_rgba(168,85,247,0.2)] text-foreground text-sm font-semibold hover:bg-neon-purple/10 flex items-center gap-2 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
        >
          {zip ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          {zip
            ? `Packing ${zip.parts > 1 ? `part ${zip.part} of ${zip.parts}: ` : ""}${zip.done} of ${zip.total}…`
            : "Download the whole album (ZIP)"}
        </button>
        <label className="flex items-center gap-2 text-xs text-cyber-muted cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeOriginals}
            onChange={(e) => setIncludeOriginals(e.target.checked)}
            className="accent-amber-400"
          />
          include the original scans
        </label>
      </div>
      {items.length > 60 && (
        <p className="text-center text-xs text-cyber-muted -mt-5 mb-6">
          Big albums download as numbered parts of 60 photos each.
        </p>
      )}
      {msg && <p className="text-center text-sm text-amber-300 mb-6" role="status">{msg}</p>}

      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map((p, i) => (
          <li key={p.id}>
            <figure className="bg-cyber-card border border-neon-purple/20 rounded-2xl overflow-hidden h-full">
              <button onClick={() => { setOpen(i); setSlider(55); }} className="block w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple" aria-label={`Open photo ${i + 1}${p.who ? `, ${p.who}` : ""}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={thumb(p.id)} alt={p.who || `Photo ${i + 1}`} className="w-full aspect-[4/3] object-cover bg-black" loading="lazy" />
              </button>
              <figcaption className="p-4">
                <p className="text-[11px] uppercase tracking-wider text-cyber-muted">No. {i + 1}</p>
                {p.who && <p className="font-semibold text-foreground mt-0.5">{p.who}</p>}
                {(p.when || p.where) && <p className="text-sm text-cyber-muted">{[p.when, p.where].filter(Boolean).join(" · ")}</p>}
                {p.story && <p className="mt-2 text-sm text-foreground/90 whitespace-pre-line line-clamp-4">{p.story}</p>}
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>

      {cur && open !== null && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-3 sm:p-4" onClick={() => go(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Photo ${open + 1} of ${items.length}`}
            className="bg-cyber-card rounded-2xl max-w-4xl w-full max-h-[94vh] overflow-y-auto p-4 sm:p-5 border border-neon-purple/30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <button onClick={() => go(-1)} disabled={open === 0} className="p-1.5 rounded-lg border border-neon-purple/30 text-foreground disabled:opacity-30" aria-label="Previous photo">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-sm text-cyber-muted">{open + 1} / {items.length}</span>
                <button onClick={() => go(1)} disabled={open === items.length - 1} className="p-1.5 rounded-lg border border-neon-purple/30 text-foreground disabled:opacity-30" aria-label="Next photo">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <button onClick={() => go(null)} aria-label="Close" className="text-cyber-muted hover:text-foreground p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="relative rounded-xl overflow-hidden select-none bg-black">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src(cur.id, "restored")} alt="Restored" className="w-full block" draggable={false} />
              <div className="absolute inset-0 overflow-hidden" style={{ width: `${slider}%` }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src(cur.id, "original")} alt="Original scan" className="max-w-none block h-full object-cover" draggable={false} style={{ width: `${10000 / slider}%` }} />
              </div>
              <div className="absolute top-0 bottom-0 w-[2px] bg-amber-400" style={{ left: `${slider}%` }} />
              <span className="absolute top-2 left-2 text-[10px] px-2 py-0.5 rounded bg-black/60 text-white">BEFORE</span>
              <span className="absolute top-2 right-2 text-[10px] px-2 py-0.5 rounded bg-black/60 text-white">AFTER</span>
            </div>
            <input type="range" min={5} max={95} value={slider} onChange={(e) => setSlider(Number(e.target.value))} className="w-full mt-3 accent-amber-400" aria-label="Compare before and after" />
            <div className="mt-3">
              {cur.who && <p className="font-semibold text-foreground">{cur.who}</p>}
              {(cur.when || cur.where) && <p className="text-sm text-cyber-muted">{[cur.when, cur.where].filter(Boolean).join(" · ")}</p>}
              {cur.story && <p className="mt-2 text-sm text-foreground/90 whitespace-pre-line">{cur.story}</p>}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href={src(cur.id, "restored")} download className="px-3 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"><Download className="w-4 h-4" /> Restored</a>
              <a href={src(cur.id, "original")} download className="px-3 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"><Download className="w-4 h-4" /> Original scan</a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
