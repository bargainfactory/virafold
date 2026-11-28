"use client";

/**
 * Clip Studio: audit-informed highlight detection + rendered vertical clips.
 * Suggestions are picked to match the creator's own proven winners (post
 * metrics + audit history), then rendered server-side with burned captions
 * and scheduled straight to YouTube/TikTok.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import { orderEpisodes } from "@/lib/clip-order";
import {
  useConnections,
  isConnected,
  nextMorning,
  lastPlatform,
  rememberPlatform,
  toInstant,
} from "@/lib/use-connections";
import SceneEditor from "@/components/scene-editor";
import CuttingRoom from "@/components/cutting-room";
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Upload,
  Cpu,
  Download,
  Film,
  FileVideo,
  Globe,
  Loader2,
  Moon,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from "lucide-react";

/** Click-to-edit video title: pencil → input → check. PATCHes the clip, so
 *  the new title rides into YouTube/TikTok at publish time. */
function EditableTitle({ id, title, onSaved }: { id: string; title: string; onSaved: () => void }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(title);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy || val.trim().length < 3) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: val.trim() }),
      });
      if (res.ok) {
        setEditing(false);
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  };
  if (!editing) {
    return (
      <span className="flex items-start gap-1.5 min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <button
          onClick={() => {
            setVal(title);
            setEditing(true);
          }}
          aria-label={t("clips.rename")}
          title={t("clips.rename")}
          className="shrink-0 mt-0.5 text-cyber-muted hover:text-neon-purple"
        >
          <Pencil className="w-3 h-3" />
        </button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 flex-1 min-w-0">
      <input
        type="text"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(false);
        }}
        maxLength={120}
        autoFocus
        className="flex-1 min-w-0 px-2 py-1 bg-cyber-dark border border-neon-purple/50 rounded-lg text-sm text-foreground focus:outline-none"
      />
      <button
        onClick={save}
        disabled={busy || val.trim().length < 3}
        aria-label={t("clips.rename")}
        className="shrink-0 p-1 rounded bg-gradient-to-r from-neon-purple to-electric-blue text-white disabled:opacity-50"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
      </button>
    </span>
  );
}

/** The director's frame review: every painted beat of a finished render in
 *  one grid, the render QA note up top, and "fix this frame" on each still —
 *  the operator repaint loop, productized. A fix becomes a new take of that
 *  scene and reaches the film at once (server cut) and/or through the GPU
 *  re-master, and the window says which. */
function FrameReview({
  clipId,
  title,
  versions,
  onClose,
}: {
  clipId: string;
  title: string;
  /** Sibling iterations of the same episode — sources for frame cherry-picks. */
  versions: { id: string; createdAt?: string }[];
  onClose: () => void;
}) {
  const [beats, setBeats] = useState<{ i: number; text?: string }[]>([]);
  // "loading" until the list answered; "error" when it could not be loaded.
  // Both used to look exactly like a film with no painted frames.
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [noPlan, setNoPlan] = useState(false);
  const [qaNote, setQaNote] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  // One draft per frame, so moving between frames never loses or misplaces a prompt.
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const note = sel === null ? "" : drafts[sel] ?? "";
  const setNote = (v: string) => sel !== null && setDrafts((p) => ({ ...p, [sel]: v }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [bust, setBust] = useState<Record<number, number>>({});
  // Cherry-pick source: another version's frame grid, matched by CONTENT —
  // re-renders re-segment the script, so indices never line up across
  // iterations; the narration snippet under each frame is the real key.
  const [srcId, setSrcId] = useState("");
  const [srcBeats, setSrcBeats] = useState<{ i: number; text?: string }[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(`/api/clips/${clipId}/beats`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!alive) return;
        setBeats(d.beats ?? []);
        setQaNote(d.qaNote ?? null);
        setNoPlan(Boolean(d.noPlan));
        setState("ready");
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [clipId]);
  useEffect(() => {
    if (!srcId) return;
    let alive = true;
    fetch(`/api/clips/${srcId}/beats`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => alive && setSrcBeats(d.beats ?? []))
      .catch(() => alive && setSrcBeats([]));
    return () => {
      alive = false;
    };
  }, [srcId]);

  /** One change to one frame; `body` is the repaint or the copy. */
  const change = async (frame: number, body: Record<string, unknown>, onDone: () => void) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/clips/${clipId}/beats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ beat: frame, ...body }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok) {
        setBust((p) => ({ ...p, [frame]: Date.now() }));
        setMsg({
          text: d?.inFilmNow
            ? `Frame #${frame} changed — it is in the film now.`
            : `Frame #${frame} changed. It appears in the film after the next GPU master pass, which is queued now and runs when the studio laptop is online.`,
        });
        onDone();
      } else {
        setMsg({ text: d?.error ?? "The change did not go through — try again.", bad: true });
      }
    } catch {
      // The request died, not necessarily the work: a repaint takes a minute
      // or more and the server finishes it even if this window lost contact.
      setMsg({
        text: "The connection dropped while the frame was being changed. It may still have gone through — close this window and open Frames again to see.",
        bad: true,
      });
    } finally {
      setBusy(false);
    }
  };
  const fix = () => {
    if (sel === null || note.trim().length < 5 || busy) return;
    const frame = sel;
    const sent = note.trim();
    // Clear that frame's draft only if it still holds what was sent.
    void change(frame, { instruction: sent }, () =>
      setDrafts((p) => ((p[frame] ?? "").trim() === sent ? { ...p, [frame]: "" } : p)),
    );
  };
  const importFrame = (fromBeat: number) => {
    if (sel === null || busy || !srcId) return;
    void change(sel, { fromClip: srcId, fromBeat }, () => {});
  };
  const pos = sel === null ? -1 : beats.findIndex((b) => b.i === sel);
  const cur = pos >= 0 ? beats[pos] : null;
  const open = (i: number | null) => {
    setSel(i);
    if (!busy) setMsg(null);
  };
  const step = (d: number) => {
    if (pos < 0) return;
    const n = beats[pos + d];
    if (n) open(n.i);
  };
  // Esc steps back (editor → grid → closed); ←/→ move between frames when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.("textarea, input, select");
      if (e.key === "Escape") {
        e.preventDefault();
        if (sel !== null) open(null);
        else onClose();
      } else if (!typing && sel !== null && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        step(e.key === "ArrowLeft" ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const SUGGESTIONS = [
    "Remove the extra person",
    "Remove all writing and letters",
    "Make the scene brighter and warmer",
    "Change the background to ",
  ];
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-cyber-darker border border-cyber-border rounded-2xl w-full max-w-5xl max-h-[88vh] overflow-y-auto p-5"
        onClick={(e) => e.stopPropagation()}
        data-modal="frames"
        data-state={state}
      >
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-foreground">Frame review — {title}</h3>
          <button onClick={onClose} aria-label="Close" className="text-cyber-muted hover:text-foreground"><X className="w-4 h-4" /></button>
        </div>
        {qaNote && <p className="text-[11px] text-success mb-3">{qaNote}</p>}
        {msg && (
          <p className={`text-[11px] mb-2 ${msg.bad ? "text-danger" : "text-electric-blue"}`} data-frames-msg={msg.bad ? "error" : "ok"}>
            {msg.text}
          </p>
        )}
        {busy && (
          <p className="text-[11px] text-cyber-muted mb-2 flex items-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin" /> Working on the frame — a repaint takes a minute or two. Keep this window open.
          </p>
        )}
        {cur && (
          <div data-frame-editor={cur.i} className="mb-3">
            <div className="flex items-center justify-between gap-2 mb-2">
              <button
                onClick={() => open(null)}
                data-act="frames-back"
                className="flex items-center gap-1 text-xs text-cyber-muted hover:text-foreground"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> All frames
              </button>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => step(-1)}
                  disabled={pos <= 0}
                  aria-label="Previous frame"
                  className="p-1.5 rounded-lg border border-cyber-border text-cyber-muted hover:text-foreground disabled:opacity-30"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] text-cyber-muted tabular-nums px-1">
                  Frame #{cur.i} · {pos + 1} of {beats.length}
                </span>
                <button
                  onClick={() => step(1)}
                  disabled={pos >= beats.length - 1}
                  aria-label="Next frame"
                  className="p-1.5 rounded-lg border border-cyber-border text-cyber-muted hover:text-foreground disabled:opacity-30"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="grid md:grid-cols-[3fr_2fr] gap-3">
              <div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/clips/${clipId}/beats?img=${cur.i}${bust[cur.i] ? `&v=${bust[cur.i]}` : ""}`}
                  alt={`frame ${cur.i}`}
                  className={`w-full aspect-video object-contain bg-black rounded-lg border border-cyber-border ${busy ? "opacity-60" : ""}`}
                />
                {cur.text && <p className="text-[11px] text-cyber-muted italic mt-1.5 line-clamp-3">“{cur.text}”</p>}
              </div>
              <div className="flex flex-col gap-2">
                <label htmlFor="frame-prompt" className="text-xs font-medium text-foreground">
                  How should this frame change?
                </label>
                <textarea
                  id="frame-prompt"
                  key={cur.i}
                  autoFocus
                  rows={4}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      fix();
                    }
                  }}
                  placeholder={`e.g. "Remove the second boy on the right" or "Give the man a white beard"`}
                  data-act="frame-prompt"
                  className="w-full px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground resize-y focus:outline-none focus:border-electric-blue/50"
                />
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setNote(note.trim() ? `${note.trim()}. ${s}` : s)}
                      className="px-2 py-1 rounded-full border border-cyber-border text-[10px] text-cyber-muted hover:text-foreground hover:border-electric-blue/40"
                    >
                      {s.trim()}
                      {s.endsWith(" ") ? "…" : ""}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-cyber-muted/80">
                  Say what to change; everything you don&apos;t mention stays as it is. Ctrl+Enter sends.
                </p>
                <button
                  onClick={fix}
                  disabled={busy || note.trim().length < 5}
                  data-act="fix-frame"
                  className="self-start px-4 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium disabled:opacity-50 flex items-center gap-1.5"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />} Apply edit
                </button>
              </div>
            </div>
          </div>
        )}
        {cur && versions.length > 0 && (
          <div className="mb-3 border border-cyber-border rounded-lg p-3 bg-cyber-dark/50">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-[11px] text-cyber-muted">Or replace frame #{sel} from another version:</span>
              <select
                value={srcId}
                onChange={(e) => {
                  setSrcBeats([]);
                  setSrcId(e.target.value);
                }}
                data-act="frames-version"
                className="px-2 py-1 bg-cyber-dark border border-cyber-border rounded text-[11px] text-foreground focus:outline-none"
              >
                <option value="">Pick a version…</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.createdAt ? `Rendered ${new Date(v.createdAt).toLocaleString()}` : v.id.slice(0, 11)}
                  </option>
                ))}
              </select>
            </div>
            {srcId && (
              srcBeats.length ? (
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5 max-h-56 overflow-y-auto">
                  {srcBeats.map((b) => (
                    <button
                      key={b.i}
                      onClick={() => importFrame(b.i)}
                      disabled={busy}
                      title={b.text ? `#${b.i} — ${b.text}` : `#${b.i}`}
                      data-src-frame={b.i}
                      className="relative rounded overflow-hidden border border-cyber-border hover:border-neon-green/60 disabled:opacity-50"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/clips/${srcId}/beats?img=${b.i}`} alt={`src frame ${b.i}`} className="w-full aspect-video object-cover" loading="lazy" />
                      <span className="absolute bottom-0.5 right-1 text-[9px] text-white/90 bg-black/50 rounded px-0.5">#{b.i}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-cyber-muted">No painted frames in that version.</p>
              )
            )}
            <p className="text-[10px] text-cyber-muted/70 mt-1.5">
              Match by content, not number — other versions segment the story differently. Hover a frame for its narration.
            </p>
          </div>
        )}
        {!cur && beats.length > 0 && (
          <p className="text-[11px] text-cyber-muted mb-2">Click a frame to describe an edit to it.</p>
        )}
        <div className={`grid grid-cols-3 sm:grid-cols-4 gap-2 ${cur ? "hidden" : ""}`}>
          {beats.map((b) => (
            <button
              key={b.i}
              onClick={() => open(b.i)}
              title={b.text ? `#${b.i} — ${b.text}` : `#${b.i}`}
              data-frame={b.i}
              className={`group relative rounded-lg overflow-hidden border ${sel === b.i ? "border-electric-blue ring-2 ring-electric-blue/50" : "border-cyber-border hover:border-electric-blue/40"}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/clips/${clipId}/beats?img=${b.i}${bust[b.i] ? `&v=${bust[b.i]}` : ""}`} alt={`frame ${b.i}`} className="w-full aspect-video object-cover" loading="lazy" />
              <span className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity text-[11px] text-white font-medium gap-1">
                <Pencil className="w-3 h-3" /> Edit
              </span>
              <span className="absolute bottom-1 right-1.5 text-[10px] text-white/90 bg-black/50 rounded px-1">#{b.i}</span>
              {drafts[b.i]?.trim() && <span className="absolute top-1 left-1.5 w-1.5 h-1.5 rounded-full bg-electric-blue" aria-label="draft" />}
            </button>
          ))}
        </div>
        {state === "loading" && (
          <p className="text-xs text-cyber-muted py-8 text-center flex items-center justify-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading the frames…
          </p>
        )}
        {state === "error" && (
          <p className="text-xs text-danger py-8 text-center">The frames could not be loaded — close this window and try again.</p>
        )}
        {state === "ready" && !beats.length && (
          <p className="text-xs text-cyber-muted py-8 text-center">
            {noPlan
              ? "This film's painted frames are no longer on the server (they are kept for 30 days)."
              : "No painted frames on this video — every scene is animated footage."}
          </p>
        )}
      </div>
    </div>
  );
}

/** Dub target languages — labels stay in their native names on purpose
 *  (universally recognizable, no translation needed). */
/** Native name of a clip's own language for the "original" option. */
const LANG_NAMES: Record<string, string> = {
  en: "English", es: "Español", pt: "Português", fr: "Français", de: "Deutsch",
  it: "Italiano", hi: "हिन्दी", id: "Indonesia", ja: "日本語", ko: "한국어", tr: "Türkçe",
};

const DUB_LANGS: [string, string][] = [
  ["es", "Español"],
  ["pt", "Português"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["it", "Italiano"],
  ["hi", "हिन्दी"],
  ["id", "Indonesia"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["tr", "Türkçe"],
  ["nl", "Nederlands"],
  ["pl", "Polski"],
  ["ru", "Русский"],
  ["th", "ไทย"],
  ["vi", "Tiếng Việt"],
  ["zh", "中文(简体)"],
  ["zh-TW", "中文(繁體)"],
  ["ar", "العربية"],
];

/** Where a finished video can be sent from its card. */
const CARD_PLATFORMS = ["YouTube", "TikTok"] as const;

/** A thumbnail made for a video but not applied to it yet. */
type ThumbCand = { id: string; kind: string; pick: number };
const THUMB_CANDS_KEY = "vf_thumb_cands";

/** What became of a video's most recent post. */
type PostOutcome = {
  status: "published" | "failed";
  platform: string;
  when: string;
  externalId: string | null;
  note: string | null;
};

/** Date → the local value a datetime-local input expects. */
function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Schedule-time picker with a visible "this is editable" chevron. The native
 *  calendar indicator is stretched invisibly across the whole field, so
 *  clicking anywhere opens the picker; the chevron is the affordance. */
function SchedTimeField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="relative">
      <input
        type="datetime-local"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="pl-3 pr-8 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground cursor-pointer focus:outline-none focus:border-neon-purple/50 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer"
      />
      <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-neon-purple pointer-events-none" />
    </div>
  );
}

interface ClipRow {
  id: string;
  projectId: string;
  title: string;
  startSec: number;
  endSec: number;
  tight?: number;
  score: number;
  reason: string;
  matched: string | null;
  status: "suggested" | "queued" | "rendering" | "ready" | "failed";
  hasPlan?: number;
  lang?: string | null;
  thumbPath?: string | null;
  /** 'landscape' = a 16:9 film; otherwise a 9:16 vertical video. */
  orient?: string | null;
  createdAt?: string;
  /** Version stamp of the film file — changes whenever the film is rebuilt. */
  fileV?: number | null;
  /** Where the GPU master stands; null = never queued. `stale` = the film
   *  was re-cut on the server after the last finished master. */
  master?: { status: string; updatedAt: string; note: string | null; stale: boolean } | null;
  style: string;
  position: string;
  focus: string;
  kind: string;
  outputPath: string | null;
  error: string | null;
  /** Live render progress JSON ({stage, done, total}); null when idle. */
  progress?: string | null;
}

/** The render's heartbeat: which stage a long render is in, with a counter
 *  and a thin bar — hours of "rendering…" reads as a hang; "painting 41/121"
 *  reads as a machine at work. */
function RenderProgress({ raw }: { raw?: string | null }) {
  const { t } = useTranslation();
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { stage?: string; done?: number; total?: number };
    if (!p.stage) return null;
    const pct = p.done && p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
    return (
      <span className="flex items-center gap-2 text-cyber-muted">
        · {t(`clips.stage.${p.stage}`)}
        {p.done !== undefined && p.total !== undefined && (
          <span className="tabular-nums">
            {p.done}/{p.total}
          </span>
        )}
        {pct !== null && (
          <span className="inline-block w-20 h-1.5 rounded-full bg-cyber-dark border border-cyber-border overflow-hidden align-middle">
            <span
              className="block h-full bg-gradient-to-r from-neon-purple to-electric-blue transition-all"
              style={{ width: `${pct}%` }}
            />
          </span>
        )}
      </span>
    );
  } catch {
    return null;
  }
}

const CLIP_POSITIONS = [
  { key: "top", label: "Top" },
  { key: "middle", label: "Middle" },
  { key: "bottom", label: "Bottom" },
];

const CLIP_FOCUSES = [
  { key: "left", label: "Left" },
  { key: "center", label: "Center" },
  { key: "right", label: "Right" },
];

// Caption overlay placement per position (bottom varies by style density).
function capPosClass(position: string, style: string): string {
  if (position === "top") return "top-[8%]";
  if (position === "middle") return "top-1/2 -translate-y-1/2";
  return style === "clean" ? "bottom-[12%]" : "bottom-[30%]";
}

const CLIP_STYLES = [
  { key: "bold", label: "Bold" },
  { key: "neon", label: "Neon" },
  { key: "clean", label: "Clean" },
];

interface PreviewWord {
  w: string;
  s: number;
  e: number;
  sp?: number;
}

interface CaptionChunk {
  s: number;
  e: number;
  text: string;
}

// Mirrors the server-side ASS chunking (render.ts) so the browser preview
// shows the same caption grouping the final render will burn in.
const CAP_STYLE: Record<string, { cls: string; up: boolean; n: number }> = {
  bold: {
    cls: "text-white font-black text-2xl uppercase leading-tight [text-shadow:-2px_-2px_0_#000,2px_-2px_0_#000,-2px_2px_0_#000,2px_2px_0_#000,0_3px_8px_rgba(0,0,0,0.6)]",
    up: true,
    n: 3,
  },
  neon: {
    cls: "text-white font-bold text-2xl leading-tight [text-shadow:0_0_12px_#a855f7,0_0_26px_#a855f7,1px_1px_2px_#000]",
    up: false,
    n: 3,
  },
  clean: {
    cls: "text-white text-base font-medium [text-shadow:1px_1px_3px_#000,-1px_-1px_3px_#000]",
    up: false,
    n: 4,
  },
};

function chunkWords(words: PreviewWord[], clip: ClipRow, style: string): CaptionChunk[] {
  const cfg = CAP_STYLE[style] ?? CAP_STYLE.bold;
  const inRange = words.filter((w) => w.e > clip.startSec && w.s < clip.endSec);
  const chunks: CaptionChunk[] = [];
  let cur: PreviewWord[] = [];
  const flush = () => {
    if (!cur.length) return;
    let text = cur.map((w) => w.w).join(" ");
    if (cfg.up) text = text.toUpperCase();
    chunks.push({ s: cur[0].s, e: cur[cur.length - 1].e, text });
    cur = [];
  };
  for (const w of inRange) {
    // Speaker turns (diarized interviews) always start a fresh caption —
    // same rule as the server renderer.
    if (cur.length && w.sp !== undefined && w.sp !== cur[cur.length - 1].sp) flush();
    cur.push(w);
    if (cur.length >= cfg.n || cur[cur.length - 1].e - cur[0].s >= 2.2) flush();
  }
  flush();
  return chunks;
}

/** Instant clip preview, rendered entirely in the browser: the real source
 *  video center-cropped to 9:16 with live caption overlay — no server render
 *  spent until the creator likes what they see. */
/** Client replica of the server's tight-cut segmenting (render.ts) so the
 *  preview plays the same cuts the final render will make. Constants must
 *  match the server's TIGHT_GAP / TIGHT_PAD. */
function previewTightSegments(
  words: PreviewWord[],
  start: number,
  end: number
): { a: number; b: number }[] | null {
  const GAP = 0.5;
  const PAD = 0.12;
  const inWin = words.filter((w) => w.e > start && w.s < end).sort((x, y) => x.s - y.s);
  if (inWin.length < 3) return null;
  const runs: { a: number; b: number }[] = [];
  let cur = { a: inWin[0].s, b: inWin[0].e };
  for (let i = 1; i < inWin.length; i++) {
    const w = inWin[i];
    if (w.s - cur.b > GAP) {
      runs.push(cur);
      cur = { a: w.s, b: w.e };
    } else cur.b = Math.max(cur.b, w.e);
  }
  runs.push(cur);
  const merged: { a: number; b: number }[] = [];
  for (const r of runs.map((x) => ({ a: Math.max(start, x.a - PAD), b: Math.min(end, x.b + PAD) }))) {
    const last = merged[merged.length - 1];
    if (last && r.a <= last.b + 0.01) last.b = Math.max(last.b, r.b);
    else merged.push({ ...r });
  }
  const removed = end - start - merged.reduce((s, r) => s + (r.b - r.a), 0);
  return removed < 0.25 ? null : merged;
}

function ClipPreviewModal({
  clip,
  words,
  style,
  position,
  focus,
  tight,
  onStyleChange,
  onPositionChange,
  onFocusChange,
  onRender,
  onClose,
}: {
  clip: ClipRow;
  tight: boolean;
  words: PreviewWord[];
  style: string;
  position: string;
  focus: string;
  onStyleChange: (s: string) => void;
  onPositionChange: (p: string) => void;
  onFocusChange: (f: string) => void;
  onRender: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [caption, setCaption] = useState("");
  const chunks = useMemo(() => chunkWords(words, clip, style), [words, clip, style]);
  const cfg = CAP_STYLE[style] ?? CAP_STYLE.bold;

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const seekAndPlay = () => {
      v.currentTime = clip.startSec;
      v.play().catch(() => {
        /* autoplay may need a tap on mobile — controls are visible */
      });
    };
    if (v.readyState >= 1) seekAndPlay();
    v.addEventListener("loadedmetadata", seekAndPlay);
    // Preview parity: when tight cut is on, skip playback over the same
    // gaps the render will remove — captions stay keyed to source time, so
    // they remain in sync through the jumps.
    const segs = tight ? previewTightSegments(words, clip.startSec, clip.endSec) : null;
    let raf = 0;
    const tick = () => {
      // Loop the clip window and keep the caption in sync with playback.
      if (v.currentTime >= clip.endSec) v.currentTime = clip.startSec;
      if (segs) {
        const now0 = v.currentTime;
        const inSeg = segs.some((s) => now0 >= s.a && now0 <= s.b);
        if (!inSeg) {
          const next = segs.find((s) => s.a > now0);
          v.currentTime = next ? next.a : segs[0].a;
        }
      }
      const now = v.currentTime;
      setCaption(chunks.find((c) => now >= c.s && now <= c.e)?.text ?? "");
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      v.removeEventListener("loadedmetadata", seekAndPlay);
      cancelAnimationFrame(raf);
      v.pause();
    };
  }, [clip, chunks, tight, words]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-cyber-card border border-cyber-border rounded-2xl p-4 w-full max-w-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground line-clamp-1">{clip.title}</p>
            <p className="text-[11px] text-cyber-muted mt-0.5">{t("clips.previewNote")}</p>
          </div>
          <button
            onClick={onClose}
            className="text-cyber-muted hover:text-foreground transition-colors shrink-0"
            title={t("clips.close")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative mx-auto aspect-[9/16] max-h-[60vh] rounded-xl overflow-hidden bg-black">
          <video
            ref={videoRef}
            src={`/api/projects/${clip.projectId}/media`}
            className="absolute inset-0 w-full h-full object-cover"
            style={{ objectPosition: `${focus} center` }}
            playsInline
            muted={false}
            controls={false}
          />
          {caption && (
            <div className={`absolute inset-x-3 text-center ${capPosClass(position, style)}`}>
              <span className={cfg.cls}>{caption}</span>
            </div>
          )}
          {!words.length && (
            <p className="absolute bottom-3 inset-x-3 text-center text-[11px] text-white/70">
              {t("clips.previewNoWords")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 mt-4">
          <select
            value={style}
            onChange={(e) => onStyleChange(e.target.value)}
            className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
          >
            {CLIP_STYLES.map((s) => (
              <option key={s.key} value={s.key}>
                {t("clips.captions")}: {s.label}
              </option>
            ))}
          </select>
          <select
            value={position}
            onChange={(e) => onPositionChange(e.target.value)}
            className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
          >
            {CLIP_POSITIONS.map((p) => (
              <option key={p.key} value={p.key}>
                {t("clips.position")}: {p.label}
              </option>
            ))}
          </select>
          <select
            value={focus}
            onChange={(e) => onFocusChange(e.target.value)}
            className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
          >
            {CLIP_FOCUSES.map((f) => (
              <option key={f.key} value={f.key}>
                {t("clips.focus")}: {f.label}
              </option>
            ))}
          </select>
          <button
            onClick={onRender}
            className="flex-1 min-w-[140px] px-4 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-1.5"
          >
            <Film className="w-3.5 h-3.5" /> {t("clips.previewRender")}
          </button>
        </div>
      </div>
    </div>
  );
}

function fmtClipTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function scoreColor(score: number): string {
  if (score >= 70) return "text-success border-success/40 bg-success/10";
  if (score >= 45) return "text-warning border-warning/40 bg-warning/10";
  return "text-cyber-muted border-cyber-border bg-cyber-dark";
}

export default function ClipsTab({
  initialProject = "",
  onNavigate,
  onUpload,
}: {
  /** Preselects a project when arriving from the Projects tab's clip button. */
  initialProject?: string;
  /** Navigates to Settings for the connect-account nudge. */
  onNavigate?: () => void;
  /** Opens the upload modal — the empty state's primary CTA. */
  onUpload?: () => void;
}) {
  const { addToast } = useApp();
  const { t } = useTranslation();
  const connections = useConnections();
  // "Tomorrow 9:00" has to stay in the future. This tab is often left open
  // for days (the installed app especially), and a default worked out once,
  // when the tab opened, went stale: the picker showed a date already past
  // and Schedule sent it.
  const [defaultAt, setDefaultAt] = useState(() => nextMorning());
  useEffect(() => {
    const refresh = () => setDefaultAt(nextMorning());
    const iv = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(iv);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const [projects, setProjects] = useState<{ id: string; title: string }[]>([]);
  const [clips, setClips] = useState<ClipRow[]>([]);
  const [selProject, setSelProject] = useState(initialProject);
  const [detecting, setDetecting] = useState(false);
  const [engine, setEngine] = useState<string | null>(null);
  const [styleSel, setStyleSel] = useState<Record<string, string>>({});
  const [posSel, setPosSel] = useState<Record<string, string>>({});
  const [focusSel, setFocusSel] = useState<Record<string, string>>({});
  const [schedAt, setSchedAt] = useState<Record<string, string>>({});
  const [schedPlatform, setSchedPlatform] = useState<Record<string, string>>({});
  // clipId → its live scheduled post, so the card edits the time in place
  // instead of stacking duplicate posts.
  const [schedPosts, setSchedPosts] = useState<
    Record<string, { id: string; scheduledAt: string; platform: string }>
  >({});
  const [schedBusy, setSchedBusy] = useState<Record<string, boolean>>({});
  // clipId → what became of its latest post (published / not delivered), so
  // the card still says so after a reload.
  const [lastPosts, setLastPosts] = useState<Record<string, PostOutcome>>({});
  // YouTube cloud-saves: the video sits PRIVATE on the channel.
  const [ytSaves, setYtSaves] = useState<Record<string, { id: string; externalId: string }>>({});
  // Videos that are public on the channel right now.
  const [ytLive, setYtLive] = useState<Record<string, { externalId: string }>>({});
  // clipId → platform, while the scheduler is delivering that video this minute.
  const [publishingNow, setPublishingNow] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ clip: ClipRow; words: PreviewWord[] } | null>(null);
  const [tightSel, setTightSel] = useState<Record<string, boolean>>({});
  const [ambTheme, setAmbTheme] = useState("");
  const [ambMinutes, setAmbMinutes] = useState(30);
  const [ambScape, setAmbScape] = useState("ocean");
  const [ambBusy, setAmbBusy] = useState(false);
  const [eta, setEta] = useState<Record<string, { ahead: number; etaMin: number }>>({});
  const [dubSel, setDubSel] = useState<Record<string, string>>({});
  const [cutFor, setCutFor] = useState<{ id: string; title: string } | null>(null);
  const [editorFor, setEditorFor] = useState<string | null>(null);
  const [dubBusy, setDubBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/clips", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setProjects(d.projects ?? []);
        setClips(d.clips ?? []);
        setEta(d.eta ?? {});
        setSelProject((cur) => cur || d.projects?.[0]?.id || "");
      })
      .catch(() => {});
    // Existing scheduled posts, so a scheduled clip's time stays editable here.
    fetch("/api/schedule", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.posts) return;
        const map: Record<string, { id: string; scheduledAt: string; platform: string }> = {};
        const saves: Record<string, { id: string; externalId: string }> = {};
        const outcomes: Record<string, PostOutcome> = {};
        const live: Record<string, { externalId: string }> = {};
        const delivering: Record<string, string> = {};
        // Newest first, so the first one seen per video is its latest.
        for (const p of d.posts as {
          id: string;
          clipId?: string | null;
          status: string;
          scheduledAt: string;
          platform: string;
          externalId?: string | null;
          note?: string | null;
        }[]) {
          if (p.clipId && p.status === "scheduled" && !map[p.clipId]) {
            map[p.clipId] = { id: p.id, scheduledAt: p.scheduledAt, platform: p.platform };
          }
          // Cloud-saves: uploaded to YouTube as private, publish = one flip.
          if (p.clipId && p.status === "saved" && p.externalId && !saves[p.clipId]) {
            saves[p.clipId] = { id: p.id, externalId: p.externalId };
          }
          if (p.clipId && (p.status === "published" || p.status === "failed") && !outcomes[p.clipId]) {
            outcomes[p.clipId] = {
              status: p.status,
              platform: p.platform,
              when: p.scheduledAt,
              externalId: p.externalId ?? null,
              note: p.note ?? null,
            };
          }
          if (p.clipId && p.status === "published" && p.platform === "YouTube" && p.externalId && !live[p.clipId]) {
            live[p.clipId] = { externalId: p.externalId };
          }
          if (p.clipId && p.status === "publishing") delivering[p.clipId] = p.platform;
        }
        setSchedPosts(map);
        setYtSaves(saves);
        setLastPosts(outcomes);
        setYtLive(live);
        setPublishingNow(delivering);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const createAmbient = useCallback(async () => {
    if (ambBusy || ambTheme.trim().length < 3) return;
    setAmbBusy(true);
    try {
      const res = await fetch("/api/ambient", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: ambTheme.trim(), minutes: ambMinutes, soundscape: ambScape }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok) {
        setAmbTheme("");
        addToast(t("amb.queued"));
        load();
      } else {
        addToast(d?.error ?? t("clips.renderFailed"), "error");
      }
    } finally {
      setAmbBusy(false);
    }
  }, [ambBusy, ambTheme, ambMinutes, ambScape, addToast, t, load]);

  const dub = useCallback(
    async (clip: ClipRow) => {
      const lang = dubSel[clip.id];
      // No language picked = the video stays in its original language. The
      // button says what to do instead of sitting there greyed out.
      if (!lang) {
        addToast(t("clips.dubPickFirst"), "error");
        return;
      }
      if (dubBusy) {
        addToast(t("clips.dubWait"), "error");
        return;
      }
      const label = DUB_LANGS.find(([code]) => code === lang)?.[1] ?? lang;
      // A dub is a complete, paid render: one click must not start it unasked.
      if (!window.confirm(t("clips.dubConfirm", { lang: label }))) return;
      setDubBusy(clip.id);
      addToast(t("clips.dubTranslating", { lang: label }));
      const send = (again: boolean) =>
        fetch(`/api/clips/${clip.id}/dub`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(again ? { language: lang, again: true } : { language: lang }),
        });
      try {
        let res = await send(false);
        let d = await res.json().catch(() => null);
        if (res.status === 409 && d?.code === "duplicate") {
          // One already exists (or is rendering): a second is a second render.
          if (!window.confirm(`${d.error}\n\n${t("clips.dubAgainConfirm")}`)) return;
          res = await send(true);
          d = await res.json().catch(() => null);
        }
        if (res.ok) {
          addToast(t("clips.dubQueued"));
          setDubSel((prev) => ({ ...prev, [clip.id]: "" }));
          load();
        } else {
          addToast(d?.error === "rate_limited" ? t("clips.dubRate") : d?.error ?? t("clips.renderFailed"), "error");
        }
      } catch {
        addToast(t("clips.networkError"), "error");
      } finally {
        setDubBusy(null);
      }
    },
    [dubBusy, dubSel, addToast, t, load]
  );

  // Poll while anything is in the render queue so status flips live.
  const hasActive = clips.some((c) => c.status === "queued" || c.status === "rendering");
  // A GPU master waits for the studio laptop — minutes or hours. Its card
  // follows along too, but only once a minute.
  const masterWaiting = clips.some((c) => c.master?.status === "queued" || c.master?.status === "running");
  // ...and a video being delivered right now flips to published (or not
  // delivered) within minutes.
  const delivering = Object.keys(publishingNow).length > 0;
  useEffect(() => {
    if (!hasActive && !masterWaiting && !delivering) return;
    // 15s: progress only changes per finished segment, and a multi-hour
    // render with an open dashboard at 5s was 720 dynamic hits/hour on the
    // box exactly while it is busiest.
    const iv = setInterval(load, hasActive || delivering ? 15000 : 60000);
    return () => clearInterval(iv);
  }, [hasActive, masterWaiting, delivering, load]);
  // A post about to go out is watched too: without this a tab left open kept
  // showing "Scheduled … Cancel" while the video was already uploading.
  const waitingPosts = Object.keys(schedPosts).length > 0;
  useEffect(() => {
    if (!waitingPosts) return;
    const iv = setInterval(() => {
      const soon = Date.now() + 75_000;
      if (Object.values(schedPosts).some((p) => new Date(p.scheduledAt).getTime() < soon)) load();
    }, 30_000);
    return () => clearInterval(iv);
  }, [waitingPosts, schedPosts, load]);

  const detect = useCallback(async () => {
    if (!selProject || detecting) return;
    setDetecting(true);
    setEngine(null);
    try {
      const res = await fetch(`/api/projects/${selProject}/highlights`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        setEngine(data?.engine ?? null);
        addToast(t("clips.found").replace("{n}", String(data?.clips?.length ?? 0)));
        load();
      } else {
        addToast(data?.error || t("clips.detectFailed"), "error");
      }
    } catch {
      addToast(t("clips.detectFailed"), "error");
    } finally {
      setDetecting(false);
    }
  }, [selProject, detecting, addToast, t, load]);

  const render = useCallback(
    async (clip: ClipRow) => {
      const style = styleSel[clip.id] ?? "bold";
      const position = posSel[clip.id] ?? clip.position ?? "bottom";
      const focus = focusSel[clip.id] ?? clip.focus ?? "center";
      const tight = tightSel[clip.id] ?? clip.tight !== 0;
      const res = await fetch(`/api/clips/${clip.id}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ style, position, focus, tight }),
      });
      if (res.ok) {
        addToast(t("clips.queued"));
        load();
      } else {
        const data = await res.json().catch(() => null);
        addToast(data?.error || t("clips.renderFailed"), "error");
      }
    },
    [styleSel, posSel, focusSel, tightSel, addToast, t, load]
  );

  /** True when the picker/platform differ from the saved scheduled post —
   *  the button then becomes an emphasized "Apply new time". */
  const hasPendingChange = useCallback(
    (clipId: string): boolean => {
      const post = schedPosts[clipId];
      if (!post) return false;
      const at = schedAt[clipId];
      const platform = schedPlatform[clipId];
      const timeChanged =
        at !== undefined && at !== toLocalInput(new Date(post.scheduledAt));
      const platformChanged = platform !== undefined && platform !== post.platform;
      return timeChanged || platformChanged;
    },
    [schedPosts, schedAt, schedPlatform]
  );

  /** The platform this card will send to: what its picker shows. */
  const cardPlatform = useCallback(
    (clip: ClipRow): string =>
      {
        if (clip.kind === "ambient") return "YouTube"; // long-form: Shorts/TikTok duration caps rule them out
        const wanted =
          schedPlatform[clip.id] ?? schedPosts[clip.id]?.platform ?? lastPlatform("YouTube", CARD_PLATFORMS);
        // Whatever is sent is something the picker can show (an old post made
        // for X would otherwise SHOW YouTube and SEND X).
        return (CARD_PLATFORMS as readonly string[]).includes(wanted) ? wanted : "YouTube";
      },
    [schedPlatform, schedPosts]
  );

  const schedule = useCallback(
    async (clip: ClipRow) => {
      if (schedBusy[clip.id]) return;
      const existing = schedPosts[clip.id];
      const at =
        schedAt[clip.id] ??
        (existing ? toLocalInput(new Date(existing.scheduledAt)) : defaultAt);
      const when = at ? new Date(at).getTime() : NaN;
      if (!at || Number.isNaN(when)) {
        addToast(t("clips.schedPickTime"), "error");
        return;
      }
      // A time already past was published on the scheduler's next tick —
      // "Schedule" meaning "publish this minute".
      if (when < Date.now() - 60_000) {
        addToast(t("clips.schedPast"), "error");
        return;
      }
      const platform = cardPlatform(clip);
      // Nothing can be delivered to an account that is not connected: say so
      // now, instead of a "published" later that never left this site.
      if (connections && !isConnected(connections, platform)) {
        addToast(
          t("clips.schedNotConnected", { p: platform }),
          "error",
          onNavigate ? { label: t("clips.openSettings"), run: onNavigate } : undefined
        );
        return;
      }
      // Already out on this platform: a second post uploads a second copy.
      const prior = lastPosts[clip.id];
      if (
        !existing &&
        prior?.status === "published" &&
        prior.platform === platform &&
        !window.confirm(
          t("clips.schedAgainConfirm", {
            p: platform,
            when: new Date(prior.when).toLocaleString(undefined, { month: "short", day: "numeric" }),
          })
        )
      ) {
        return;
      }
      const instant = toInstant(at);
      const settle = () =>
        setSchedAt((prev) => {
          const n = { ...prev };
          delete n[clip.id];
          return n;
        });

      setSchedBusy((p) => ({ ...p, [clip.id]: true }));
      try {
        // An already-scheduled clip edits its post in place — no duplicates.
        if (existing) {
          const res = await fetch(`/api/schedule/${existing.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ platform, scheduledAt: instant }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok) {
            setSchedPosts((prev) => ({
              ...prev,
              [clip.id]: { ...existing, scheduledAt: instant, platform },
            }));
            settle();
            addToast(t("clips.timeUpdated"));
          } else {
            addToast(data?.error || t("clips.scheduleFailed"), "error");
            // It went out, or was cancelled, in the meantime: show the truth.
            if (res.status === 409 || res.status === 404) load();
          }
          return;
        }

        const res = await fetch("/api/schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clipId: clip.id,
            assetName: clip.title,
            platform,
            scheduledAt: instant,
          }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok) {
          rememberPlatform(platform);
          if (data?.post?.id) {
            setSchedPosts((prev) => ({
              ...prev,
              [clip.id]: { id: data.post.id, scheduledAt: instant, platform },
            }));
          }
          settle();
          addToast(t("clips.scheduled").replace("{p}", platform));
        } else {
          addToast(
            data?.error || t("clips.scheduleFailed"),
            "error",
            data?.code === "not_connected" && onNavigate ? { label: t("clips.openSettings"), run: onNavigate } : undefined
          );
        }
      } catch {
        addToast(t("clips.networkError"), "error");
      } finally {
        setSchedBusy((p) => ({ ...p, [clip.id]: false }));
      }
    },
    [schedBusy, schedAt, schedPosts, lastPosts, defaultAt, cardPlatform, connections, onNavigate, addToast, t, load]
  );

  const remove = useCallback(
    async (clip: ClipRow) => {
      // One stray click on the bin used to delete a finished film for good.
      if (clip.status === "ready" && !window.confirm(t("clips.deleteConfirm", { title: clip.title }))) return;
      const res = await fetch(`/api/clips/${clip.id}`, { method: "DELETE" }).catch(() => null);
      if (res?.ok) setClips((prev) => prev.filter((c) => c.id !== clip.id));
      else addToast(t("clips.deleteFailed"), "error");
    },
    [addToast, t]
  );

  const openPreview = useCallback(
    async (clip: ClipRow) => {
      try {
        const res = await fetch(`/api/clips/${clip.id}`, { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.clip) {
          setPreview({ clip: data.clip, words: data.words ?? [] });
        } else {
          addToast(t("clips.previewFailed"), "error");
        }
      } catch {
        addToast(t("clips.previewFailed"), "error");
      }
    },
    [addToast, t]
  );

  const projClips = clips.filter(
    (c) => c.kind !== "script" && c.kind !== "ambient" && (!selProject || c.projectId === selProject)
  );
  // Newest first as the server sends them - except that the episodes of a
  // season stay together, in episode order (see lib/clip-order.ts).
  const svClips = orderEpisodes(clips.filter((c) => c.kind === "script" || c.kind === "caption"));
  const ambClips = clips.filter((c) => c.kind === "ambient");

  // Caption-only render of the selected project's full source video.
  const [captioning, setCaptioning] = useState(false);
  const captionFull = useCallback(async () => {
    if (!selProject || captioning) return;
    setCaptioning(true);
    try {
      const res = await fetch(`/api/projects/${selProject}/caption`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const d = await res.json().catch(() => null);
      if (res.ok) {
        addToast(t("clips.captionQueued"));
        load();
      } else {
        addToast(d?.error ?? t("clips.renderFailed"), "error");
      }
    } finally {
      setCaptioning(false);
    }
  }, [selProject, captioning, addToast, t, load]);

  // Thumbnail candidates: made on request, shown under the card, and only
  // become the video's thumbnail when the person says so. The one being
  // considered is remembered on this device, so a reload does not lose it.
  const [thumbs, setThumbs] = useState<
    Record<string, { cand?: ThumbCand; busy?: boolean; applying?: boolean }>
  >(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(THUMB_CANDS_KEY) || "{}") as Record<string, ThumbCand>;
      return Object.fromEntries(
        Object.entries(saved)
          .filter(([, c]) => c && typeof c.id === "string")
          .map(([k, cand]) => [k, { cand }])
      );
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      const keep = Object.fromEntries(
        Object.entries(thumbs)
          .filter(([, v]) => v.cand)
          .map(([k, v]) => [k, v.cand])
      );
      localStorage.setItem(THUMB_CANDS_KEY, JSON.stringify(keep));
    } catch {
      /* storage blocked — the candidate just does not survive a reload */
    }
  }, [thumbs]);
  // Bumped when a thumbnail is applied, so the poster is fetched again.
  const [thumbV, setThumbV] = useState<Record<string, number>>({});

  const genThumb = useCallback(
    async (clip: ClipRow, another = false) => {
      const cur = thumbs[clip.id];
      if (cur?.busy || cur?.applying) return;
      const pick = another && cur?.cand ? cur.cand.pick + 1 : 0;
      setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], busy: true } }));
      try {
        const res = await fetch("/api/images", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clipId: clip.id, pick }),
        });
        const d = await res.json().catch(() => null);
        if (res.ok && d?.id) {
          setThumbs((p) => ({
            ...p,
            [clip.id]: {
              cand: {
                id: d.id as string,
                kind: (d.kind as string) ?? "ai",
                pick: typeof d.pick === "number" ? d.pick : pick,
              },
              busy: false,
            },
          }));
          // One painted scene to choose from: "another" is the same picture.
          if (another && d.kind === "keyart" && d.candidates === 1) addToast(t("clips.thumbOnlyOne"));
          // The candidate it replaces is of no further use.
          if (cur?.cand?.id) fetch(`/api/images/${cur.cand.id}`, { method: "DELETE" }).catch(() => {});
        } else {
          setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], busy: false } }));
          addToast(d?.error ?? t("clips.thumbFailed"), "error");
        }
      } catch {
        setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], busy: false } }));
        addToast(t("clips.networkError"), "error");
      }
    },
    [thumbs, addToast, t]
  );

  const dropThumb = useCallback(
    (clip: ClipRow) => {
      const id = thumbs[clip.id]?.cand?.id;
      setThumbs((p) => {
        const n = { ...p };
        delete n[clip.id];
        return n;
      });
      if (id) fetch(`/api/images/${id}`, { method: "DELETE" }).catch(() => {});
    },
    [thumbs]
  );

  const applyThumb = useCallback(
    async (clip: ClipRow) => {
      const cur = thumbs[clip.id];
      if (!cur?.cand || cur.applying || cur.busy) return;
      if (clip.thumbPath && !window.confirm(t("clips.thumbReplaceConfirm"))) return;
      setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], applying: true } }));
      try {
        const res = await fetch(`/api/clips/${clip.id}/thumb`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageId: cur.cand.id }),
        });
        const d = await res.json().catch(() => null);
        if (res.ok) {
          setThumbs((p) => {
            const n = { ...p };
            delete n[clip.id];
            return n;
          });
          setThumbV((p) => ({ ...p, [clip.id]: Date.now() }));
          addToast(d?.youtube === "updated" ? t("clips.thumbAppliedYt") : t("clips.thumbApplied"), "success");
          if (d?.youtube && d.youtube !== "updated") {
            addToast(t("clips.thumbYtNote", { why: String(d.youtube) }), "error");
          }
          load();
        } else {
          setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], applying: false } }));
          addToast(d?.error ?? t("clips.thumbFailed"), "error");
        }
      } catch {
        setThumbs((p) => ({ ...p, [clip.id]: { ...p[clip.id], applying: false } }));
        addToast(t("clips.networkError"), "error");
      }
    },
    [thumbs, addToast, t, load]
  );

  // The GPU master queue: works from ANY device — the job waits for the
  // studio laptop's master-agent, which runs the actual GPU pass. Where the
  // job stands comes from the server with every refresh of the list (it used
  // to live in this tab's memory only: gone on reload, never "done", never
  // "failed").
  const [masterBusy, setMasterBusy] = useState<Record<string, boolean>>({});
  const [reviewClip, setReviewClip] = useState<ClipRow | null>(null);
  // YouTube cloud-saves: the video sits PRIVATE on the channel (visible only
  // to the owner in YouTube Studio); publishing later is a one-call flip.
  const [ytBusy, setYtBusy] = useState<Record<string, boolean>>({});
  const ytSave = useCallback(
    async (clip: ClipRow, action?: "publish") => {
      if (ytBusy[clip.id]) return;
      // Already public on the channel: another save is another copy there.
      if (!action && ytLive[clip.id] && !window.confirm(t("clips.ytAgainConfirm"))) return;
      // Going public is not undone by a second click — ask once.
      if (action === "publish" && !window.confirm(t("clips.ytPublishConfirm", { title: clip.title }))) return;
      setYtBusy((p) => ({ ...p, [clip.id]: true }));
      if (!action) addToast(t("clips.ytUploading"));
      try {
        const res = await fetch(`/api/clips/${clip.id}/yt-save`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action ? { action } : {}),
        });
        const d = await res.json().catch(() => null);
        if (!res.ok) {
          const toSettings =
            onNavigate && (d?.code === "not_connected" || d?.code === "permission" || d?.code === "auth")
              ? { label: t("clips.openSettings"), run: onNavigate }
              : undefined;
          addToast(d?.error ?? t("clips.ytSaveFailed"), "error", toSettings);
          // The saved copy turned out to be gone, or an upload is under way:
          // show what the server knows.
          if (d?.code === "save_gone" || d?.code === "uploading") load();
          return;
        }
        if (action === "publish") {
          setYtSaves((p) => {
            const n = { ...p };
            delete n[clip.id];
            return n;
          });
          if (d?.post?.externalId) {
            setYtLive((p) => ({
              ...p,
              [clip.id]: { externalId: d.post.externalId as string },
            }));
          }
          addToast(d?.canceledScheduled ? t("clips.ytPublishedCanceled") : t("clips.ytPublished"), "success");
          load();
        } else {
          setYtSaves((p) => ({
            ...p,
            [clip.id]: { id: d.post.id as string, externalId: d.post.externalId as string },
          }));
          addToast(t("clips.ytSaved"), "success");
          // The video is saved; a thumbnail or caption track that did not
          // attach is said plainly rather than swallowed.
          for (const note of (d?.notes as string[] | undefined) ?? []) addToast(note, "error");
        }
      } catch {
        // The request died, not necessarily the upload: the server may still
        // be sending the film. A second click is refused there while it is.
        addToast(t("clips.ytNetwork"), "error");
        load();
      } finally {
        setYtBusy((p) => ({ ...p, [clip.id]: false }));
      }
    },
    [ytBusy, ytLive, onNavigate, addToast, t, load]
  );
  // Shared per-clip YouTube cloud-save controls (used by every ready row).
  const ytControls = (clip: ClipRow) =>
    ytSaves[clip.id] ? (
      <>
        <a
          href={`https://studio.youtube.com/video/${ytSaves[clip.id].externalId}/edit`}
          target="_blank"
          rel="noreferrer"
          title={t("clips.ytSavedTip")}
          className="px-3 py-2 rounded-lg bg-cyber-dark border border-neon-green/40 text-xs text-neon-green hover:border-neon-green transition-colors flex items-center gap-1.5"
        >
          <CloudUpload className="w-3.5 h-3.5" /> {t("clips.ytSavedShort")}
        </a>
        <button
          onClick={() => ytSave(clip, "publish")}
          disabled={ytBusy[clip.id]}
          title={t("clips.ytPublishTip")}
          data-yt="publish"
          className="px-3 py-2 rounded-lg bg-cyber-dark border border-cyber-border text-xs text-cyber-muted hover:text-foreground hover:border-electric-blue/50 transition-colors disabled:opacity-50 flex items-center gap-1.5"
        >
          {ytBusy[clip.id] ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          {t("clips.ytPublish")}
        </button>
      </>
    ) : (
      <>
        {ytLive[clip.id] && (
          <a
            href={`https://www.youtube.com/watch?v=${ytLive[clip.id].externalId}`}
            target="_blank"
            rel="noreferrer"
            title={t("clips.ytLiveTip")}
            data-yt="live"
            className="px-3 py-2 rounded-lg bg-cyber-dark border border-neon-green/40 text-xs text-neon-green hover:border-neon-green transition-colors flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" /> {t("clips.ytLive")}
          </a>
        )}
        <button
          onClick={() => ytSave(clip)}
          disabled={ytBusy[clip.id]}
          title={t("clips.ytSaveTip")}
          data-yt="save"
          className="px-3 py-2 rounded-lg bg-cyber-dark border border-cyber-border text-xs text-cyber-muted hover:text-foreground hover:border-electric-blue/50 transition-colors disabled:opacity-50 flex items-center gap-1.5"
        >
          {ytBusy[clip.id] ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
          {ytBusy[clip.id] ? t("clips.ytBusy") : ytLive[clip.id] ? t("clips.ytSaveAgain") : t("clips.ytSave")}
        </button>
      </>
    );

  const queueMaster = useCallback(
    async (clip: ClipRow) => {
      if (masterBusy[clip.id]) return;
      setMasterBusy((p) => ({ ...p, [clip.id]: true }));
      try {
        const res = await fetch(`/api/clips/${clip.id}/master`, { method: "POST" });
        const d = await res.json().catch(() => null);
        if (res.ok && d?.job) {
          addToast(t("clips.masterQueued"));
          load();
        } else {
          addToast(d?.error ?? t("clips.masterFailed"), "error");
        }
      } catch {
        addToast(t("clips.networkError"), "error");
      } finally {
        setMasterBusy((p) => ({ ...p, [clip.id]: false }));
      }
    },
    [masterBusy, addToast, t, load]
  );

  const cancelSchedule = useCallback(
    async (clip: ClipRow) => {
      const post = schedPosts[clip.id];
      if (!post || schedBusy[clip.id]) return;
      setSchedBusy((p) => ({ ...p, [clip.id]: true }));
      try {
        const res = await fetch(`/api/schedule/${post.id}?action=cancel`, { method: "POST" });
        if (res.ok) {
          setSchedPosts((p) => {
            const n = { ...p };
            delete n[clip.id];
            return n;
          });
          setSchedAt((p) => {
            const n = { ...p };
            delete n[clip.id];
            return n;
          });
          addToast(t("clips.schedCanceled"));
        } else {
          addToast(t("clips.scheduleFailed"), "error");
          load();
        }
      } catch {
        addToast(t("clips.networkError"), "error");
      } finally {
        setSchedBusy((p) => ({ ...p, [clip.id]: false }));
      }
    },
    [schedPosts, schedBusy, addToast, t, load]
  );

  // ---- The pieces every finished video's card is built from. ----------------

  const fmtWhen = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

  const quiet =
    "px-3 py-2 rounded-lg bg-cyber-dark border border-cyber-border text-xs text-cyber-muted hover:text-foreground hover:border-electric-blue/50 transition-colors disabled:opacity-50 flex items-center gap-1.5";

  /** The film itself. The address carries the film file's own version stamp,
   *  so a re-cut or a finished GPU master shows up instead of the old copy. */
  const filmPreview = (clip: ClipRow, wide: boolean) => (
    <video
      key={`${clip.id}-${clip.fileV ?? 0}`}
      src={`/api/clips/${clip.id}/file?v=${clip.fileV ?? 0}`}
      poster={
        clip.thumbPath ? `/api/clips/${clip.id}/thumb?v=${thumbV[clip.id] ?? 0}-${clip.fileV ?? 0}` : undefined
      }
      controls
      preload="metadata"
      className={`w-full rounded-lg border border-cyber-border bg-black ${
        wide ? "max-w-[480px] aspect-video" : "max-w-[240px] aspect-[9/16]"
      }`}
    />
  );

  const downloadLink = (clip: ClipRow) => (
    <a
      href={`/api/clips/${clip.id}/file?download=1`}
      data-act="download"
      className="px-3 py-2 rounded-lg bg-cyber-dark border border-cyber-border text-xs text-cyber-muted hover:text-foreground transition-colors flex items-center gap-1.5"
    >
      <Download className="w-3.5 h-3.5" /> {t("clips.download")}
    </a>
  );

  const scheduleControls = (clip: ClipRow) => (
    <>
      {clip.kind === "ambient" ? (
        /* Long-form goes to YouTube only (Shorts/TikTok caps are minutes, not
           hours) — uploaded without #Shorts. */
        <span className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-cyber-muted">
          YouTube
        </span>
      ) : (
        <select
          value={cardPlatform(clip)}
          onChange={(e) => setSchedPlatform((prev) => ({ ...prev, [clip.id]: e.target.value }))}
          aria-label={t("clips.schedPlatformLabel")}
          data-act="platform"
          className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
        >
          {CARD_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}
      <SchedTimeField
        value={
          schedAt[clip.id] ??
          (schedPosts[clip.id] ? toLocalInput(new Date(schedPosts[clip.id].scheduledAt)) : defaultAt)
        }
        onChange={(v) => setSchedAt((prev) => ({ ...prev, [clip.id]: v }))}
      />
      {publishingNow[clip.id] ? (
        <button disabled data-act="publishing" className={quiet}>
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> {t("clips.publishingBtn")}
        </button>
      ) : !schedPosts[clip.id] ? (
        <button
          onClick={() => schedule(clip)}
          disabled={schedBusy[clip.id]}
          data-act="schedule"
          className="px-4 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center gap-1.5"
        >
          {schedBusy[clip.id] ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Calendar className="w-3.5 h-3.5" />}{" "}
          {t("clips.schedule")}
        </button>
      ) : hasPendingChange(clip.id) ? (
        /* Appears the moment the time or platform is edited. */
        <button
          onClick={() => schedule(clip)}
          disabled={schedBusy[clip.id]}
          data-act="apply-time"
          className="px-4 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium ring-2 ring-neon-purple/60 animate-pulse hover:animate-none hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
        >
          <Check className="w-3.5 h-3.5" /> {t("clips.apply")}
        </button>
      ) : (
        <button
          onClick={() => cancelSchedule(clip)}
          disabled={schedBusy[clip.id]}
          data-act="cancel-schedule"
          className={quiet}
        >
          <X className="w-3.5 h-3.5" /> {t("clips.schedCancel")}
        </button>
      )}
    </>
  );

  /** What is planned for this video, and what became of the last post. */
  const scheduleStatus = (clip: ClipRow) => {
    const post = schedPosts[clip.id];
    const last = lastPosts[clip.id];
    const platform = cardPlatform(clip);
    return (
      <>
        {publishingNow[clip.id] && (
          <p className="text-[11px] text-electric-blue" data-sched="publishing">
            {t("clips.publishingNow", { p: publishingNow[clip.id] })}
          </p>
        )}
        {post && (
          <p className="text-[11px] text-success" data-sched="pending">
            {t("clips.scheduledFor", { when: fmtWhen(post.scheduledAt), p: post.platform })}
          </p>
        )}
        {!post && !publishingNow[clip.id] && last?.status === "published" && (
          <p className="text-[11px] text-cyber-muted" data-sched="published">
            {t("clips.lastPublished", { when: fmtWhen(last.when), p: last.platform })}
            {last.platform === "YouTube" && last.externalId && (
              <>
                {" · "}
                <a
                  href={`https://www.youtube.com/watch?v=${last.externalId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-foreground"
                >
                  {t("clips.openOnYoutube")}
                </a>
              </>
            )}
          </p>
        )}
        {!post && !publishingNow[clip.id] && last?.status === "failed" && (
          <p className="text-[11px] text-danger" data-sched="failed">
            {t("clips.lastFailed", { when: fmtWhen(last.when), p: last.platform })} {last.note ?? ""}
          </p>
        )}
        {connections && !isConnected(connections, platform) && (
          <p className="text-[11px] text-warning flex flex-wrap items-center gap-1.5" data-sched="not-connected">
            {t("clips.notConnectedNote", { p: platform })}
            <button onClick={() => onNavigate?.()} className="underline hover:text-foreground transition-colors">
              {t("sched.connectNow")}
            </button>
          </p>
        )}
      </>
    );
  };

  const thumbButton = (clip: ClipRow) => (
    <button
      onClick={() => genThumb(clip)}
      disabled={thumbs[clip.id]?.busy || thumbs[clip.id]?.applying}
      title={t("clips.thumbTip")}
      data-act="thumbnail"
      className={quiet}
    >
      {thumbs[clip.id]?.busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
      {t("clips.thumb")}
    </button>
  );

  /** The candidate just made: look at it, then use it, try another, keep the
   *  file, or drop it. Nothing about the video changes until "Use". */
  const thumbPanel = (clip: ClipRow) => {
    const cur = thumbs[clip.id];
    if (!cur?.cand) return null;
    return (
      <div className="space-y-2 max-w-[360px]" data-thumb-panel={clip.id}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/images/${cur.cand.id}`}
          alt=""
          // Purged on the server since it was made: nothing left to show.
          onError={() => dropThumb(clip)}
          className="w-full rounded-lg border border-cyber-border"
        />
        <p className="text-[11px] text-cyber-muted">
          {t(cur.cand.kind === "keyart" ? "clips.thumbCandKeyart" : "clips.thumbCandAi")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => applyThumb(clip)}
            disabled={cur.applying || cur.busy}
            data-act="thumb-use"
            className="px-3 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
          >
            {cur.applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            {t("clips.thumbUse")}
          </button>
          <button
            onClick={() => genThumb(clip, true)}
            disabled={cur.applying || cur.busy}
            data-act="thumb-another"
            className={quiet}
          >
            {cur.busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {t("clips.thumbAnother")}
          </button>
          <a href={`/api/images/${cur.cand.id}?download=1`} data-act="thumb-download" className={quiet}>
            <Download className="w-3.5 h-3.5" /> {t("clips.thumbDownload")}
          </a>
          <button onClick={() => dropThumb(clip)} disabled={cur.applying || cur.busy} data-act="thumb-discard" className={quiet}>
            <X className="w-3.5 h-3.5" /> {t("clips.thumbDiscard")}
          </button>
        </div>
      </div>
    );
  };

  const masterButton = (clip: ClipRow) => {
    const m = clip.master;
    const waiting = m?.status === "queued";
    const running = m?.status === "running";
    const label = waiting
      ? t("clips.masterWaiting")
      : running
        ? t("clips.masterRunning")
        : m?.status === "failed"
          ? t("clips.masterRetry")
          : m?.status === "done"
            ? m.stale
              ? t("clips.masterStale")
              : t("clips.masterDone")
            : t("clips.masterGo");
    return (
      <button
        onClick={() => queueMaster(clip)}
        disabled={masterBusy[clip.id] || waiting || running}
        title={
          m?.status === "done" && !m.stale
            ? t("clips.masterTipDone", { when: fmtWhen(m.updatedAt) })
            : t("clips.masterTipGo")
        }
        data-act="master"
        data-master={m ? (m.status === "done" && m.stale ? "stale" : m.status) : "none"}
        className={`${quiet} ${m?.status === "done" && !m.stale ? "!text-neon-green !border-neon-green/40" : ""} ${
          m?.status === "failed" || (m?.status === "done" && m.stale) ? "!text-warning !border-warning/40" : ""
        }`}
      >
        {masterBusy[clip.id] || running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
        {label}
      </button>
    );
  };

  /** One line under the card whenever the master needs explaining. */
  const masterNote = (clip: ClipRow) => {
    const m = clip.master;
    if (!m) return null;
    const text =
      m.status === "queued"
        ? t("clips.masterNoteQueued", { when: fmtWhen(m.updatedAt) })
        : m.status === "running"
          ? t("clips.masterNoteRunning", { when: fmtWhen(m.updatedAt) })
          : m.status === "failed"
            ? t("clips.masterNoteFailed", { why: m.note ? ` (${m.note.slice(0, 140)})` : "" })
            : m.status === "done" && m.stale
              ? t("clips.masterNoteStale")
              : null;
    if (!text) return null;
    return (
      <p
        className={`text-[11px] ${m.status === "failed" || m.status === "done" ? "text-warning" : "text-cyber-muted"}`}
        data-master-note={m.status}
      >
        {text}
      </p>
    );
  };

  const framesButton = (clip: ClipRow) => (
    <button
      onClick={() => setReviewClip(clip)}
      title="Review every painted frame — and fix any of them"
      data-act="frames"
      className={quiet}
    >
      <Film className="w-3.5 h-3.5" /> Frames
    </button>
  );

  /** One-click dub: same video, another language. The language menu and its
   *  button sit together — they are one control. */
  const dubControls = (clip: ClipRow) => (
    <span className="inline-flex items-stretch">
      <select
        value={dubSel[clip.id] ?? ""}
        onChange={(e) => setDubSel((prev) => ({ ...prev, [clip.id]: e.target.value }))}
        title={t("clips.dubTitle")}
        aria-label={t("clips.dubTitle")}
        data-act="dub-lang"
        className="px-2.5 py-2 bg-cyber-dark border border-cyber-border border-r-0 rounded-l-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
      >
        <option value="">{`${LANG_NAMES[clip.lang || "en"] ?? clip.lang} — ${t("clips.original")}`}</option>
        {DUB_LANGS.filter(([code]) => code !== (clip.lang || "en")).map(([code, label]) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </select>
      <button
        onClick={() => dub(clip)}
        disabled={dubBusy === clip.id}
        // Never dead: without a language it says what to do first.
        title={dubSel[clip.id] ? t("clips.dubTitle") : t("clips.dubPickFirst")}
        data-act="dub"
        className={`px-3 py-2 rounded-r-lg bg-cyber-dark border border-cyber-border text-xs hover:text-foreground hover:border-neon-purple/50 transition-colors disabled:opacity-50 flex items-center gap-1.5 ${
          dubSel[clip.id] ? "text-foreground" : "text-cyber-muted"
        }`}
      >
        {dubBusy === clip.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
        {t("clips.dub")}
      </button>
    </span>
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-foreground flex items-center gap-2">
          <Scissors className="w-5 h-5 text-neon-purple" /> {t("clips.title")}
        </h2>
        <p className="text-sm text-cyber-muted mt-1">{t("clips.sub")}</p>
        <p className="text-[11px] text-warning mt-1.5">{t("clips.retentionNote")}</p>
      </div>

      {projects.length === 0 ? (
        /* Empty state as a pitch: show what comes out, explain the three
           steps, and put the upload CTA right here instead of a dead end. */
        <div className="rounded-2xl bg-gradient-to-r from-neon-purple via-fuchsia-500 to-electric-blue p-[1.5px] shadow-[0_0_45px_rgba(168,85,247,0.18)]">
          <div className="bg-cyber-card rounded-2xl p-6 sm:p-10">
            <div className="grid lg:grid-cols-2 gap-10 items-center">
              <div>
                <h3 className="text-2xl font-bold text-foreground mb-3">
                  {t("clips.emptyTitle")}
                </h3>
                <p className="text-sm text-cyber-muted leading-relaxed mb-6">
                  {t("clips.emptySub")}
                </p>

                <div className="space-y-4 mb-8">
                  {[
                    { icon: FileVideo, tKey: "clips.emptyS1t", dKey: "clips.emptyS1d" },
                    { icon: Sparkles, tKey: "clips.emptyS2t", dKey: "clips.emptyS2d" },
                    { icon: Film, tKey: "clips.emptyS3t", dKey: "clips.emptyS3d" },
                  ].map((s, i) => (
                    <div key={s.tKey} className="flex gap-3">
                      <span className="w-8 h-8 rounded-lg bg-neon-purple/15 border border-neon-purple/30 flex items-center justify-center shrink-0">
                        <s.icon className="w-4 h-4 text-neon-purple" />
                      </span>
                      <div>
                        <p className="text-sm font-medium text-foreground">
                          {i + 1}. {t(s.tKey)}
                        </p>
                        <p className="text-xs text-cyber-muted mt-0.5 leading-relaxed">
                          {t(s.dKey)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => onUpload?.()}
                  className="px-6 py-3 rounded-xl bg-gradient-to-r from-fuchsia-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/40 hover:brightness-110 transition-all flex items-center gap-2"
                >
                  <FileVideo className="w-4 h-4" /> {t("clips.emptyCta")}
                </button>
                <p className="text-[11px] text-cyber-muted mt-2">{t("clips.emptyHint")}</p>
              </div>

              {/* What comes out: three scored 9:16 clip mockups */}
              <div className="hidden sm:flex items-end justify-center gap-4 select-none" aria-hidden="true">
                {[
                  { score: 87, h: "h-48", glow: false },
                  { score: 94, h: "h-60", glow: true },
                  { score: 81, h: "h-44", glow: false },
                ].map((m, i) => (
                  <div
                    key={i}
                    className={`relative w-28 ${m.h} rounded-2xl overflow-hidden border ${
                      m.glow
                        ? "border-neon-purple/60 shadow-[0_0_30px_rgba(168,85,247,0.35)]"
                        : "border-cyber-border"
                    } bg-gradient-to-b from-neon-purple/40 via-purple-900/40 to-cyber-dark`}
                  >
                    <span
                      className={`absolute top-2 left-2 px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                        m.glow
                          ? "bg-success/20 text-success border border-success/40"
                          : "bg-black/40 text-white/80"
                      }`}
                    >
                      {m.score}
                    </span>
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div className="w-9 h-9 rounded-full border-2 border-white/80 flex items-center justify-center">
                        <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                      </div>
                    </div>
                    <div className="absolute bottom-3 inset-x-2.5 space-y-1">
                      <div className="mx-auto w-4/5 h-1.5 rounded-full bg-white/90" />
                      <div className="mx-auto w-1/2 h-1.5 rounded-full bg-white/50" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-gradient-to-r from-neon-purple/60 to-electric-blue/60 p-[1px]">
        <div className="bg-cyber-card rounded-xl p-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label className="block text-[11px] text-cyber-muted mb-1">{t("clips.project")}</label>
            <select
              value={selProject}
              onChange={(e) => setSelProject(e.target.value)}
              className="w-full px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-sm text-foreground focus:outline-none focus:border-neon-purple/50"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
          <button
            onClick={detect}
            disabled={detecting || !selProject}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-neon-purple to-electric-blue text-white text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center gap-2"
          >
            {detecting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {detecting ? t("clips.detecting") : t("clips.detect")}
          </button>
          <button
            onClick={captionFull}
            disabled={captioning || !selProject}
            title={t("clips.captionHint")}
            className="px-4 py-2.5 rounded-xl bg-cyber-dark border border-electric-blue/40 text-electric-blue text-sm font-medium hover:bg-electric-blue/10 transition-colors disabled:opacity-50 flex items-center gap-2"
          >
            {captioning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Film className="w-4 h-4" />}
            {t("clips.captionFull")}
          </button>
        </div>
        </div>
      )}

      {engine && (
        <p className="text-[11px] text-cyber-muted">
          {t("clips.engine")}: {engine}
        </p>
      )}

      {projClips.length > 0 && (
        <div className="grid gap-4">
          {projClips.map((clip) => (
            <div
              key={clip.id}
              className="bg-cyber-card border border-cyber-border rounded-xl p-4 space-y-3 hover:border-neon-purple/40 transition-colors"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className={`shrink-0 px-2 py-1 rounded-lg border text-xs font-bold ${scoreColor(clip.score)}`}
                  >
                    {clip.score}
                  </span>
                  <div className="min-w-0">
                    <EditableTitle id={clip.id} title={clip.title} onSaved={load} />
                    <p className="text-[11px] text-cyber-muted mt-0.5">
                      {fmtClipTime(clip.startSec)}–{fmtClipTime(clip.endSec)} ·{" "}
                      {Math.round(clip.endSec - clip.startSec)}s
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => remove(clip)}
                  className="text-cyber-muted hover:text-danger transition-colors"
                  title={t("clips.delete")}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-cyber-muted leading-relaxed">{clip.reason}</p>
              {clip.matched && (
                <p className="text-[11px] text-neon-purple bg-neon-purple/10 border border-neon-purple/30 rounded-lg px-2.5 py-1.5 inline-flex items-center gap-1.5">
                  <TrendingUp className="w-3 h-3 shrink-0" />
                  {t("clips.matched")}: {clip.matched}
                </p>
              )}

              {clip.status === "suggested" || clip.status === "failed" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={styleSel[clip.id] ?? clip.style ?? "bold"}
                    onChange={(e) =>
                      setStyleSel((prev) => ({ ...prev, [clip.id]: e.target.value }))
                    }
                    className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
                  >
                    {CLIP_STYLES.map((s) => (
                      <option key={s.key} value={s.key}>
                        {t("clips.captions")}: {s.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={posSel[clip.id] ?? clip.position ?? "bottom"}
                    onChange={(e) =>
                      setPosSel((prev) => ({ ...prev, [clip.id]: e.target.value }))
                    }
                    className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
                  >
                    {CLIP_POSITIONS.map((p) => (
                      <option key={p.key} value={p.key}>
                        {t("clips.position")}: {p.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={focusSel[clip.id] ?? clip.focus ?? "center"}
                    onChange={(e) =>
                      setFocusSel((prev) => ({ ...prev, [clip.id]: e.target.value }))
                    }
                    className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
                  >
                    {CLIP_FOCUSES.map((f) => (
                      <option key={f.key} value={f.key}>
                        {t("clips.focus")}: {f.label}
                      </option>
                    ))}
                  </select>
                  <label
                    className="flex items-center gap-1.5 px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground cursor-pointer select-none"
                    title={t("clips.tightHint")}
                  >
                    <input
                      type="checkbox"
                      checked={tightSel[clip.id] ?? clip.tight !== 0}
                      onChange={(e) =>
                        setTightSel((prev) => ({ ...prev, [clip.id]: e.target.checked }))
                      }
                      className="accent-purple-500"
                    />
                    {t("clips.tight")}
                  </label>
                  <button
                    onClick={() => openPreview(clip)}
                    className="px-4 py-2 rounded-lg bg-cyber-dark border border-cyber-border text-xs font-medium text-foreground hover:border-electric-blue/60 transition-colors flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5" /> {t("clips.livePreview")}
                  </button>
                  <button
                    onClick={() => render(clip)}
                    className="px-4 py-2 rounded-lg bg-cyber-dark border border-neon-purple/40 text-xs font-medium text-neon-purple hover:bg-neon-purple/10 transition-colors flex items-center gap-1.5"
                  >
                    <Film className="w-3.5 h-3.5" />
                    {clip.status === "failed" ? t("clips.retry") : t("clips.render")}
                  </button>
                  {clip.status === "failed" && clip.error && (
                    <span className="text-[11px] text-danger">{clip.error}</span>
                  )}
                </div>
              ) : clip.status === "ready" ? (
                <div className="space-y-3" data-card={clip.id}>
                  {filmPreview(clip, false)}
                  <div className="flex flex-wrap items-end gap-2">
                    {downloadLink(clip)}
                    {scheduleControls(clip)}
                    {thumbButton(clip)}
                    {Boolean(clip.hasPlan) && masterButton(clip)}
                    {Boolean(clip.hasPlan) && framesButton(clip)}
                    {ytControls(clip)}
                  </div>
                  {scheduleStatus(clip)}
                  {masterNote(clip)}
                  {thumbPanel(clip)}
                </div>
              ) : (
                <p className="text-xs text-electric-blue flex flex-wrap items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {clip.status === "queued" ? t("clips.queuedStatus") : t("clips.rendering")}
                  {clip.status === "rendering" && <RenderProgress raw={clip.progress} />}
                  {eta[clip.id] && (
                    <span className="text-cyber-muted">
                      · {t("clips.eta").replace("{m}", String(eta[clip.id].etaMin)).replace("{n}", String(eta[clip.id].ahead))}
                    </span>
                  )}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Script videos: TTS-narrated, caption-burned — no recording involved */}
      {svClips.length > 0 && (
        <div className="pt-4">
          <h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
            <Film className="w-4 h-4 text-electric-blue" /> {t("clips.svTitle")}
          </h3>
          <div className="grid gap-4">
            {svClips.map((clip) => (
              <div
                key={clip.id}
                className="bg-cyber-card border border-cyber-border rounded-xl p-4 space-y-3 hover:border-neon-purple/40 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <EditableTitle id={clip.id} title={clip.title} onSaved={load} />
                  <button
                    onClick={() => remove(clip)}
                    className="text-cyber-muted hover:text-danger transition-colors shrink-0"
                    title={t("clips.delete")}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                {clip.status === "ready" ? (
                  <div className="space-y-3" data-card={clip.id}>
                    {filmPreview(clip, clip.orient === "landscape")}
                    <div className="flex flex-wrap items-end gap-2">
                      {downloadLink(clip)}
                      {scheduleControls(clip)}
                      {thumbButton(clip)}
                      {Boolean(clip.hasPlan) && masterButton(clip)}
                      {Boolean(clip.hasPlan) && framesButton(clip)}
                      {ytControls(clip)}
                      {clip.kind === "script" && dubControls(clip)}
                      {Boolean(clip.hasPlan) && (
                        <button
                          onClick={() => setEditorFor(clip.id)}
                          data-act="edit-scenes"
                          className="px-3 py-2 rounded-lg bg-cyber-dark border border-fuchsia-500/40 text-xs text-fuchsia-300 hover:bg-fuchsia-500/10 transition-colors flex items-center gap-1.5"
                        >
                          <Film className="w-3.5 h-3.5" /> {t("ed.open")}
                        </button>
                      )}
                      {Boolean(clip.hasPlan) && (
                        <button
                          onClick={() => setCutFor({ id: clip.id, title: clip.title })}
                          data-act="cutting-room"
                          className="px-3 py-2 rounded-lg bg-cyber-dark border border-neon-purple/40 text-xs text-neon-purple hover:bg-neon-purple/10 transition-colors flex items-center gap-1.5"
                        >
                          <Scissors className="w-3.5 h-3.5" /> {t("cut.open")}
                        </button>
                      )}
                    </div>
                    {scheduleStatus(clip)}
                    {masterNote(clip)}
                    {thumbPanel(clip)}
                  </div>
                ) : clip.status === "failed" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-danger">{clip.error}</span>
                    <button
                      onClick={() => render(clip)}
                      className="px-3 py-1.5 rounded-lg bg-cyber-dark border border-neon-purple/40 text-xs font-medium text-neon-purple hover:bg-neon-purple/10 transition-colors"
                    >
                      {t("clips.retry")}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-electric-blue flex flex-wrap items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {clip.status === "queued" ? t("clips.svQueued") : t("clips.svRendering")}
                    {clip.status === "rendering" && <RenderProgress raw={clip.progress} />}
                    {eta[clip.id] && (
                      <span className="text-cyber-muted">
                        · {t("clips.eta").replace("{m}", String(eta[clip.id].etaMin)).replace("{n}", String(eta[clip.id].ahead))}
                      </span>
                    )}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {cutFor && (
        <CuttingRoom
          clipId={cutFor.id}
          title={cutFor.title}
          onClose={() => {
            setCutFor(null);
            load();
          }}
          onEdited={load}
        />
      )}
      {editorFor && (
        <SceneEditor
          clipId={editorFor}
          onClose={() => {
            setEditorFor(null);
            load();
          }}
          onEdited={load}
        />
      )}

      {/* Ambient loops: sleep-length seamless renders — still + glacial
          drift + synthesized soundscape. The anti-documentary style. */}
      <div className="pt-4">
        <h3 className="text-sm font-semibold text-foreground mb-1 flex items-center gap-2">
          <Moon className="w-4 h-4 text-electric-blue" /> {t("amb.title")}
        </h3>
        <p className="text-xs text-cyber-muted mb-3">{t("amb.sub")}</p>
        <div className="flex flex-wrap items-end gap-2 mb-4">
          <input
            type="text"
            value={ambTheme}
            onChange={(e) => setAmbTheme(e.target.value)}
            placeholder={t("amb.themePh")}
            className="flex-1 min-w-[220px] px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-sm text-foreground placeholder:text-cyber-muted focus:outline-none focus:border-neon-purple/50"
          />
          <select
            value={ambMinutes}
            onChange={(e) => setAmbMinutes(Number(e.target.value))}
            className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
          >
            {[15, 30, 45, 60].map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
          <select
            value={ambScape}
            onChange={(e) => setAmbScape(e.target.value)}
            className="px-3 py-2 bg-cyber-dark border border-cyber-border rounded-lg text-xs text-foreground focus:outline-none focus:border-neon-purple/50"
          >
            <option value="ocean">{t("amb.ocean")}</option>
            <option value="thunder">{t("amb.thunder")}</option>
            <option value="rain">{t("amb.rain")}</option>
            <option value="waterfall">{t("amb.waterfall")}</option>
            <option value="brown-noise">{t("amb.brownNoise")}</option>
            <option value="wind">{t("amb.wind")}</option>
            <option value="binaural">{t("amb.binaural")}</option>
            <option value="purr">{t("amb.purr")}</option>
          </select>
          <button
            onClick={createAmbient}
            disabled={ambBusy || ambTheme.trim().length < 3}
            className="px-4 py-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
          >
            {ambBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Moon className="w-3.5 h-3.5" />}
            {t("amb.create")}
          </button>
        </div>

        {ambClips.length > 0 && (
          <div className="grid gap-4">
            {ambClips.map((clip) => (
              <div
                key={clip.id}
                className="bg-cyber-card border border-cyber-border rounded-xl p-4 space-y-3 hover:border-electric-blue/40 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <EditableTitle id={clip.id} title={clip.title} onSaved={load} />
                  <button
                    onClick={() => remove(clip)}
                    className="text-cyber-muted hover:text-danger transition-colors shrink-0"
                    title={t("clips.delete")}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                {clip.status === "ready" ? (
                  <div className="space-y-3" data-card={clip.id}>
                    {filmPreview(clip, true)}
                    <div className="flex flex-wrap items-end gap-2">
                      {downloadLink(clip)}
                      {scheduleControls(clip)}
                    </div>
                    {scheduleStatus(clip)}
                  </div>
                ) : clip.status === "failed" ? (
                  <span className="text-[11px] text-danger">{clip.error}</span>
                ) : (
                  <p className="text-xs text-electric-blue flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {t("amb.rendering")}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {reviewClip && (
        <FrameReview
          clipId={reviewClip.id}
          title={reviewClip.title}
          // Sibling iterations of the same episode (same title) — including
          // failed drafts, whose painted frames are still worth salvaging.
          versions={clips
            .filter(
              (c) =>
                c.id !== reviewClip.id &&
                c.title === reviewClip.title &&
                (c.status === "ready" || c.status === "failed")
            )
            .map((c) => ({ id: c.id, createdAt: c.createdAt }))}
          onClose={() => {
            setReviewClip(null);
            load();
          }}
        />
      )}

      {preview && (
        <ClipPreviewModal
          clip={preview.clip}
          words={preview.words}
          style={styleSel[preview.clip.id] ?? preview.clip.style ?? "bold"}
          position={posSel[preview.clip.id] ?? preview.clip.position ?? "bottom"}
          focus={focusSel[preview.clip.id] ?? preview.clip.focus ?? "center"}
          tight={tightSel[preview.clip.id] ?? preview.clip.tight !== 0}
          onStyleChange={(s) =>
            setStyleSel((prev) => ({ ...prev, [preview.clip.id]: s }))
          }
          onPositionChange={(p) =>
            setPosSel((prev) => ({ ...prev, [preview.clip.id]: p }))
          }
          onFocusChange={(f) =>
            setFocusSel((prev) => ({ ...prev, [preview.clip.id]: f }))
          }
          onRender={() => {
            render(preview.clip);
            setPreview(null);
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
