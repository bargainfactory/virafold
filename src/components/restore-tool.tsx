"use client";

/**
 * The faithful photo restoration tool: upload → likeness-gated restore →
 * before/after compare with the fidelity report and signed provenance.
 * Guests see the uploader and are routed to signup on first use; every new
 * account includes one free restoration.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Download,
  FileCheck2,
  ImageUp,
  Loader2,
  Palette,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { track } from "@/lib/track";

interface RestoreItem {
  id: string;
  status: "queued" | "processing" | "ready" | "rejected" | "failed";
  kind?: "restore" | "headshot";
  colorize: boolean;
  likeness: number | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

interface StyleResult {
  key: string;
  label: string;
  certified: boolean;
  likeness: number | null;
  notes: string;
}

interface JobDetail extends RestoreItem {
  qa: {
    kind?: string;
    styles?: StyleResult[];
    likeness?: number;
    nothingAdded?: boolean;
    nothingRemoved?: boolean;
    damageRemoved?: boolean;
    colorizedFaithfully?: boolean | null;
    notes?: string;
    attempts?: number;
  } | null;
  provenance: unknown | null;
}

const PACKS = [
  { id: "restoreSingle", photos: 1, price: "$9", per: "$9 / photo" },
  { id: "restorePack10", photos: 10, price: "$49", per: "$4.90 / photo", best: true },
  { id: "restorePack50", photos: 50, price: "$149", per: "$2.98 / photo" },
];

export default function RestoreTool() {
  const [mode, setMode] = useState<"restore" | "headshot">("restore");
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [credits, setCredits] = useState(0);
  const [items, setItems] = useState<RestoreItem[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [colorize, setColorize] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<JobDetail | null>(null);
  const [slider, setSlider] = useState(55);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/restore");
      if (r.status === 401) { setSignedIn(false); return; }
      const d = await r.json();
      setSignedIn(true);
      setCredits(Number(d?.credits ?? 0));
      setItems(Array.isArray(d.restorations) ? d.restorations : []);
    } catch { /* transient */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0); // defer past the effect body (react-hooks/immutability)
    return () => clearTimeout(t);
  }, [load]);
  // Poll only while something is in flight.
  useEffect(() => {
    if (!items.some((i) => i.status === "queued" || i.status === "processing")) return;
    const t = setInterval(load, 7000);
    return () => clearInterval(t);
  }, [items, load]);

  const pick = (f: File | undefined | null) => {
    if (!f) return;
    setFile(f);
    setMsg(null);
    const r = new FileReader();
    r.onload = () => setPreview(String(r.result));
    r.readAsDataURL(f);
  };

  async function submit() {
    if (!file || busy) return;
    if (signedIn === false) {
      window.location.assign(`/signup?next=${encodeURIComponent("/restore")}`);
      return;
    }
    setBusy(true);
    setMsg(null);
    track("restore_submit");
    try {
      const fd = new FormData();
      fd.append("photo", file);
      if (mode === "headshot") fd.append("kind", "headshot");
      else if (colorize) fd.append("colorize", "1");
      if (note.trim()) fd.append("note", note.trim());
      const r = await fetch("/api/restore", { method: "POST", body: fd });
      const d = await r.json().catch(() => null);
      if (r.status === 401) {
        window.location.assign(`/signup?next=${encodeURIComponent("/restore")}`);
        return;
      }
      if (r.status === 402 || d?.error === "no_credits") {
        setMsg("You're out of restoration credits — pick up a pack below and your photo is one click away.");
        return;
      }
      if (!r.ok) { setMsg(String(d?.error ?? "Upload failed — try again")); return; }
      setFile(null);
      setPreview(null);
      setNote("");
      setCredits(Number(d?.credits ?? 0));
      await load();
    } catch {
      setMsg("Upload failed — try again");
    } finally {
      setBusy(false);
    }
  }

  async function buy(packId: string) {
    track("restore_pack_click", { pack: packId });
    try {
      const r = await fetch("/api/checkout/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pack: packId }),
      });
      if (r.status === 401) {
        window.location.assign(`/signup?next=${encodeURIComponent("/restore")}`);
        return;
      }
      const d = await r.json().catch(() => null);
      if (d?.checkoutUrl) { window.location.assign(String(d.checkoutUrl)); return; }
      if (d?.granted) { setMsg("Credits added."); await load(); return; }
      if (d?.demo) { setMsg("Payments aren't live quite yet — your free restoration still works."); return; }
      setMsg(String(d?.error ?? "Checkout could not be started"));
    } catch {
      setMsg("Checkout could not be started");
    }
  }

  async function openJob(id: string) {
    try {
      const r = await fetch(`/api/restore/${id}`);
      if (!r.ok) return;
      setSlider(55);
      setOpen((await r.json()) as JobDetail);
    } catch { /* ignore */ }
  }

  async function redo(id: string) {
    try {
      const r = await fetch(`/api/restore/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "redo" }),
      });
      const d = await r.json().catch(() => null);
      if (r.status === 402) { setMsg("You're out of credits — pick up a pack below."); setOpen(null); return; }
      if (r.ok) { setCredits(Number(d?.credits ?? credits)); setOpen(null); await load(); }
    } catch { /* ignore */ }
  }

  const statusChip = (s: RestoreItem["status"]) => {
    const map: Record<RestoreItem["status"], [string, string]> = {
      queued: ["In line", "bg-amber-500/15 text-amber-300 border-amber-500/30"],
      processing: ["Restoring…", "bg-electric-blue/15 text-electric-blue border-electric-blue/30"],
      ready: ["Certified ✓", "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"],
      rejected: ["Not certified — refunded", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
      failed: ["Failed — not charged twice", "bg-rose-500/15 text-rose-300 border-rose-500/30"],
    };
    const [label, cls] = map[s];
    return <span className={`text-[11px] px-2 py-0.5 rounded-full border ${cls}`}>{label}</span>;
  };

  return (
    <div className="space-y-10">
      {/* Uploader */}
      <div className="rounded-2xl bg-gradient-to-r from-amber-500/80 via-neon-purple to-electric-blue p-[1.5px]">
        <div className="bg-cyber-card rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
            <div className="flex rounded-lg border border-neon-purple/30 overflow-hidden">
              <button
                onClick={() => setMode("restore")}
                className={`px-3 py-1.5 text-xs font-semibold transition-colors ${mode === "restore" ? "bg-amber-500/20 text-amber-300" : "text-cyber-muted hover:text-foreground"}`}
              >
                Restore a damaged photo
              </button>
              <button
                onClick={() => setMode("headshot")}
                className={`px-3 py-1.5 text-xs font-semibold transition-colors ${mode === "headshot" ? "bg-amber-500/20 text-amber-300" : "text-cyber-muted hover:text-foreground"}`}
              >
                Professional headshots
              </button>
            </div>
            {signedIn && (
              <span className="text-xs text-cyber-muted">
                <span className="text-amber-300 font-semibold">{credits}</span> credit{credits === 1 ? "" : "s"} left
              </span>
            )}
          </div>
          <h3 className="font-semibold text-foreground flex items-center gap-2 mb-3">
            <ImageUp className="w-4 h-4 text-amber-400" />
            {mode === "restore" ? "Upload a damaged photo" : "Upload one clear photo of yourself"}
          </h3>
          {mode === "headshot" && (
            <p className="text-xs text-cyber-muted -mt-2 mb-3">
              You&apos;ll get four studio styles — corporate, LinkedIn, creative, warm — and each one
              must pass the same likeness check as a restoration, or it isn&apos;t delivered.
            </p>
          )}

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files?.[0]); }}
            onClick={() => fileRef.current?.click()}
            className="cursor-pointer rounded-xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_18px_rgba(168,85,247,0.18)] hover:border-neon-purple hover:bg-neon-purple/[0.08] hover:shadow-[0_0_24px_rgba(168,85,247,0.3)] transition-all p-6 text-center"
          >
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="Your photo, ready to process" className="max-h-56 mx-auto rounded-lg" />
            ) : (
              <p className="text-sm text-cyber-muted">
                {mode === "restore"
                  ? "Drop a scan or photo of the damaged print here, or click to choose one."
                  : "Drop a sharp, front-facing photo here — even lighting, no sunglasses."}
                <br />
                <span className="text-xs">JPG, PNG, WebP or TIFF · up to 15MB</span>
              </p>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/tiff"
              className="hidden"
              onChange={(e) => pick(e.target.files?.[0])}
            />
          </div>

          <div className="mt-4 flex flex-col sm:flex-row gap-3">
            {mode === "restore" && (
              <label className="flex items-center gap-2 text-sm text-cyber-muted cursor-pointer select-none">
                <input type="checkbox" checked={colorize} onChange={(e) => setColorize(e.target.checked)} className="accent-amber-400" />
                <Palette className="w-4 h-4 text-amber-400" /> Also colorize (period-appropriate, identity untouched)
              </label>
            )}
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                mode === "restore"
                  ? "Optional note — e.g. “my grandmother, 1952, the tear crosses her face”"
                  : "Optional note — e.g. “keep the beard exactly as it is”"
              }
              className="flex-1 px-3 py-2 bg-cyber-dark border border-neon-purple/60 rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple focus:ring-1 focus:ring-neon-purple/50"
            />
          </div>

          <button
            onClick={submit}
            disabled={!file || busy}
            className="mt-4 w-full px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            {signedIn === false
              ? "Create a free account — first credit on us"
              : mode === "restore"
                ? "Restore with likeness guarantee"
                : "Make my headshots — likeness guaranteed"}
          </button>
          <p className="mt-2 text-xs text-cyber-muted text-center">
            {mode === "restore"
              ? "If our fidelity check can't certify the result, you aren't charged — the credit comes straight back."
              : "One credit per session of four styles. If none can be certified as you, you aren't charged."}
          </p>
          {msg && <p className="mt-3 text-sm text-amber-300 text-center">{msg}</p>}
        </div>
      </div>

      {/* My restorations */}
      {signedIn && items.length > 0 && (
        <div>
          <h3 className="font-semibold text-foreground mb-3">Your restorations</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {items.map((it) => (
              <button
                key={it.id}
                onClick={() => openJob(it.id)}
                className="text-left bg-cyber-card border border-neon-purple/20 hover:border-neon-purple/60 rounded-xl p-3 transition-colors"
              >
                <div className="aspect-[4/3] rounded-lg overflow-hidden bg-cyber-dark mb-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/restore/${it.id}?img=${it.status === "ready" ? "restored" : "original"}`}
                    alt={it.status === "ready" ? "Restored photo" : "Original photo"}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="flex items-center gap-1.5">
                    {statusChip(it.status)}
                    {it.kind === "headshot" && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full border border-neon-purple/30 text-cyber-muted">Headshots</span>
                    )}
                  </span>
                  {it.status === "ready" && it.likeness !== null && (
                    <span className="text-[11px] text-emerald-300 flex items-center gap-1">
                      <BadgeCheck className="w-3 h-3" /> likeness {it.likeness}/100
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Packs */}
      <div id="restore-packs">
        <h3 className="font-semibold text-foreground mb-3">Restoration packs</h3>
        <div className="grid sm:grid-cols-3 gap-4">
          {PACKS.map((p) => (
            <div
              key={p.id}
              className={`bg-cyber-card rounded-xl p-5 border ${p.best ? "border-amber-400/60 shadow-[0_0_30px_rgba(245,158,11,0.15)]" : "border-neon-purple/20"}`}
            >
              {p.best && <p className="text-[11px] text-amber-300 mb-1">Most popular</p>}
              <p className="text-2xl font-bold text-foreground">{p.price}</p>
              <p className="text-sm text-cyber-muted">{p.photos} photo{p.photos > 1 ? "s" : ""} · {p.per}</p>
              <ul className="mt-3 space-y-1 text-xs text-cyber-muted">
                <li>1 credit = 1 restoration or 1 headshot set (4 styles)</li>
                <li>Likeness check on everything delivered</li>
                <li>Not certified → credit refunded</li>
              </ul>
              <button
                onClick={() => buy(p.id)}
                className="mt-4 w-full px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 transition-all"
              >
                Get {p.photos === 1 ? "one restoration" : `${p.photos} restorations`}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Compare modal */}
      {open && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setOpen(null)}>
          <div
            className="bg-cyber-card rounded-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto p-5 border border-neon-purple/30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h4 className="font-semibold text-foreground">
                {open.status !== "ready" ? "This photo" : open.kind === "headshot" ? "Your certified headshots" : "Before / after"}
              </h4>
              <button onClick={() => setOpen(null)} aria-label="Close" className="text-cyber-muted hover:text-foreground">
                <X className="w-5 h-5" />
              </button>
            </div>

            {open.status === "ready" && open.kind === "headshot" ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  {(open.qa?.styles ?? []).map((s) =>
                    s.certified ? (
                      <div key={s.key} className="bg-cyber-dark rounded-xl overflow-hidden border border-neon-purple/20">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/restore/${open.id}?img=${s.key}`} alt={s.label} className="w-full" loading="lazy" />
                        <div className="p-2.5 flex items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold text-foreground">{s.label}</p>
                            <p className="text-[11px] text-emerald-300 flex items-center gap-1">
                              <BadgeCheck className="w-3 h-3" /> likeness {s.likeness}/100
                            </p>
                          </div>
                          <a
                            href={`/api/restore/${open.id}?img=${s.key}`}
                            download
                            aria-label={`Download ${s.label}`}
                            className="p-2 rounded-lg border border-neon-purple/40 text-foreground"
                          >
                            <Download className="w-4 h-4" />
                          </a>
                        </div>
                      </div>
                    ) : (
                      <div key={s.key} className="bg-cyber-dark rounded-xl border border-neon-purple/10 p-3 flex flex-col justify-center">
                        <p className="text-xs font-semibold text-cyber-muted">{s.label}</p>
                        <p className="text-[11px] text-cyber-muted mt-1">
                          Didn&apos;t pass the likeness check{s.likeness !== null ? ` (${s.likeness}/100)` : ""} — not delivered.
                        </p>
                      </div>
                    )
                  )}
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <a
                    href={`/api/restore/${open.id}?img=original`}
                    download
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" /> Your original
                  </a>
                  {open.provenance != null && (
                    <button
                      onClick={() => {
                        const blob = new Blob([JSON.stringify(open.provenance, null, 2)], { type: "application/json" });
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = `fidelity-record-${open.id.slice(0, 12)}.json`;
                        a.click();
                        URL.revokeObjectURL(a.href);
                      }}
                      className="px-4 py-2 rounded-lg border border-emerald-400/40 text-sm text-emerald-300 flex items-center gap-2"
                    >
                      <FileCheck2 className="w-4 h-4" /> Signed fidelity record
                    </button>
                  )}
                  <button
                    onClick={() => redo(open.id)}
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-cyber-muted flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" /> New set (1 credit)
                  </button>
                </div>
              </>
            ) : open.status === "ready" ? (
              <>
                <div className="relative rounded-xl overflow-hidden select-none">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/restore/${open.id}?img=restored`} alt="Restored" className="w-full block" draggable={false} />
                  <div className="absolute inset-0 overflow-hidden" style={{ width: `${slider}%` }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/restore/${open.id}?img=original`}
                      alt="Original"
                      className="max-w-none block"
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

                {open.qa && (
                  <div className="mt-4 bg-cyber-dark rounded-xl p-4 text-sm">
                    <p className="flex items-center gap-2 text-emerald-300 font-semibold">
                      <BadgeCheck className="w-4 h-4" /> Likeness {open.qa.likeness ?? open.likeness}/100 — certified the same {(open.qa.likeness ?? 0) >= 95 ? "person, indistinguishable" : "person"}
                    </p>
                    <ul className="mt-2 grid sm:grid-cols-2 gap-1 text-xs text-cyber-muted">
                      <li>Nothing added: {open.qa.nothingAdded ? "verified" : "flagged"}</li>
                      <li>Nothing removed: {open.qa.nothingRemoved ? "verified" : "flagged"}</li>
                      <li>Damage repaired: {open.qa.damageRemoved ? "yes" : "partially"}</li>
                      <li>Passes used: {open.qa.attempts} of 2</li>
                    </ul>
                  </div>
                )}

                <div className="mt-4 flex flex-wrap gap-3">
                  <a
                    href={`/api/restore/${open.id}?img=restored`}
                    download
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" /> Download restored
                  </a>
                  <a
                    href={`/api/restore/${open.id}?img=original`}
                    download
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" /> Original (untouched)
                  </a>
                  {open.provenance != null && (
                    <button
                      onClick={() => {
                        const blob = new Blob([JSON.stringify(open.provenance, null, 2)], { type: "application/json" });
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = `fidelity-record-${open.id.slice(0, 12)}.json`;
                        a.click();
                        URL.revokeObjectURL(a.href);
                      }}
                      className="px-4 py-2 rounded-lg border border-emerald-400/40 text-sm text-emerald-300 flex items-center gap-2"
                    >
                      <FileCheck2 className="w-4 h-4" /> Signed fidelity record
                    </button>
                  )}
                  <button
                    onClick={() => redo(open.id)}
                    className="px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-cyber-muted flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" /> Redo (1 credit)
                  </button>
                </div>
              </>
            ) : (
              <div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/restore/${open.id}?img=original`} alt="Original" className="w-full rounded-xl" />
                <p className="mt-3 text-sm text-cyber-muted">
                  {open.status === "queued" && "Waiting its turn — restorations run one at a time, usually within a few minutes."}
                  {open.status === "processing" && "Being restored and likeness-checked right now."}
                  {(open.status === "rejected" || open.status === "failed") && (open.error ?? "This one didn't make it through.")}
                </p>
                {(open.status === "rejected" || open.status === "failed") && (
                  <button
                    onClick={() => redo(open.id)}
                    className="mt-3 px-4 py-2 rounded-lg border border-neon-purple/40 text-sm text-foreground flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" /> Try again (1 credit)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
