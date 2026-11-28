"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Loader2, Music, Play, Square, XCircle } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import NeedsBox from "./needs-box";
import { useReadyClips, useSideJobs, type SideJobView } from "./use-ready-clips";

interface Tune {
  id: string;
  title: string;
  part: string;
  composer: string;
  year: string;
  source: string;
  publicDomain: string;
  seconds: number;
}
interface Limits {
  minWindow: number;
  maxWindow: number;
  maxFilm: number;
}
type Level = "soft" | "medium";

const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const small = `flex items-center gap-1 rounded border border-cyber-border px-2 py-1 text-xs text-electric-blue hover:bg-cyber-dark disabled:cursor-not-allowed disabled:opacity-50 ${ring}`;

function clock(s: number): string {
  const n = Math.max(0, Math.floor(s));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = String(n % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
/** "1:23", "83", "1:02:03", "0:07.5" → seconds; null when it is not a time. */
function parseClock(v: string): number | null {
  const s = v.trim();
  if (!/^\d{1,3}(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return null;
  const parts = s.split(":").map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return null;
  if (parts.length > 1 && parts.slice(1).some((p) => p >= 60)) return null;
  return parts.reduce((a, p) => a * 60 + p, 0);
}

/** Melodies: a public-domain tune laid under one moment of a finished video (side job `melody`). */
export default function MelodiesTool() {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const { clips, loading, reload: reloadClips } = useReadyClips();
  const { jobs, reload } = useSideJobs("melody");
  const [tunes, setTunes] = useState<Tune[]>([]);
  const [limits, setLimits] = useState<Limits>({ minWindow: 8, maxWindow: 180, maxFilm: 1800 });
  const [paid, setPaid] = useState(true);
  const [picked, setPicked] = useState("");
  const clipId = clips.some((c) => c.id === picked) ? picked : (clips[0]?.id ?? "");
  const [tunePick, setTunePick] = useState("");
  const tune = tunes.some((x) => x.id === tunePick) ? tunePick : (tunes[0]?.id ?? "");
  const [fromText, setFromText] = useState("0:00");
  const [toText, setToText] = useState("0:30");
  const [level, setLevel] = useState<Level>("soft");
  const [busy, setBusy] = useState(false);
  // The length of the chosen video, read from the player; keyed by video so a stale length is never used.
  const [length, setLength] = useState<{ id: string; s: number } | null>(null);
  const duration = length && length.id === clipId ? length.s : null;
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    fetch("/api/melodies")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tunes?: Tune[]; limits?: Limits; paid?: boolean } | null) => {
        if (!d) return;
        setTunes(d.tunes ?? []);
        if (d.limits) setLimits(d.limits);
        setPaid(d.paid !== false);
      })
      .catch(() => {});
  }, []);

  // ── previews: one tune plays at a time ──
  const audio = useRef<HTMLAudioElement | null>(null);
  const urls = useRef<Map<string, string>>(new Map());
  const [playing, setPlaying] = useState("");
  const [fetching, setFetching] = useState("");
  function stop() {
    audio.current?.pause();
    audio.current = null;
    setPlaying("");
  }
  async function preview(id: string) {
    if (playing === id) return stop();
    stop();
    try {
      let url = urls.current.get(id);
      if (!url) {
        setFetching(id);
        const res = await fetch(`/api/melodies/${id}/preview?v=1`);
        if (!res.ok) {
          const d = (await res.json().catch(() => null)) as { error?: string } | null;
          addToast(d?.error || t("finish.melodies.previewFailed"), "error");
          return;
        }
        url = URL.createObjectURL(await res.blob());
        urls.current.set(id, url);
      }
      const a = new Audio(url);
      a.onended = () => setPlaying((p) => (p === id ? "" : p));
      audio.current = a;
      setPlaying(id);
      await a.play();
    } catch {
      setPlaying("");
      addToast(t("finish.melodies.previewFailed"), "error");
    } finally {
      setFetching("");
    }
  }
  useEffect(() => {
    const made = urls.current;
    return () => {
      audio.current?.pause();
      for (const u of made.values()) URL.revokeObjectURL(u);
    };
  }, []);

  // ── the moment ──
  const from = parseClock(fromText);
  const to = parseClock(toText);
  const problem = useMemo(() => {
    if (duration !== null && duration > limits.maxFilm) return t("finish.melodies.err.tooLong", { min: Math.round(limits.maxFilm / 60) });
    if (from === null || to === null) return t("finish.melodies.err.format");
    if (to <= from) return t("finish.melodies.err.order");
    if (duration !== null && to > duration + 0.25) return t("finish.melodies.err.pastEnd", { length: clock(duration) });
    if (to - from < limits.minWindow) return t("finish.melodies.err.short", { s: limits.minWindow });
    if (to - from > limits.maxWindow) return t("finish.melodies.err.long", { min: Math.round(limits.maxWindow / 60) });
    return "";
  }, [from, to, duration, limits, t]);
  const here = () => clock(video.current?.currentTime ?? 0);

  const open = jobs.some((j) => j.status === "queued" || j.status === "running");
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    for (const j of jobs) {
      const before = seen.current.get(j.id);
      if (before && before !== j.status && j.status === "done") {
        addToast(t("finish.melodies.doneToast"), "success");
        reloadClips();
      }
      seen.current.set(j.id, j.status);
    }
  }, [jobs, addToast, t, reloadClips]);

  async function start() {
    if (!clipId || !tune || busy || open || problem || from === null || to === null) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/melody`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tune, from, to, level }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; waiting?: boolean; code?: string } | null;
      if (!res.ok) {
        if (data?.code === "paid_only") setPaid(false);
        addToast(data?.error || t("finish.melodies.startFailed"), "error");
      } else {
        addToast(data?.waiting ? t("finish.melodies.startedWaiting") : t("finish.melodies.started"), "success");
      }
      reload();
    } catch {
      addToast(t("finish.melodies.startFailed"), "error");
    } finally {
      setBusy(false);
    }
  }

  const titleOf = (id: string | null) => clips.find((c) => c.id === id)?.title ?? t("finish.melodies.aVideo");
  const film = clips.find((c) => c.id === clipId);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.melodies.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.melodies.intro")}</p>
      </div>

      <NeedsBox
        where="server"
        items={["finish.melodies.need.install", "finish.melodies.need.listen", "finish.melodies.need.licence", "finish.melodies.need.time", "finish.waitsForRender"]}
      />

      <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-white/90">{t("finish.melodies.honest")}</p>
      {!paid && <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-white">{t("finish.melodies.paidOnly")}</p>}

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.melodies.loading")}
        </p>
      ) : clips.length === 0 ? (
        <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-cyber-muted">{t("finish.noVideos")}</p>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="melody-film" className="mb-1 block text-xs text-cyber-muted">
              {t("finish.pickVideo")}
            </label>
            <select id="melody-film" value={clipId} onChange={(e) => setPicked(e.target.value)} className={field}>
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>

          <fieldset>
            <legend className="mb-1 text-xs text-cyber-muted">{t("finish.melodies.pickTune")}</legend>
            {tunes.length === 0 ? (
              <p className="text-sm text-cyber-muted">{t("finish.melodies.noTunes")}</p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {tunes.map((x) => (
                  <li
                    key={x.id}
                    className={`rounded-lg border p-3 focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue ${
                      tune === x.id ? "border-neon-purple bg-cyber-dark" : "border-cyber-border bg-cyber-dark/50"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <label className="min-w-0 flex-1 cursor-pointer">
                        <input type="radio" name="melody-tune" value={x.id} checked={tune === x.id} onChange={() => setTunePick(x.id)} className="sr-only" />
                        <span className="block text-sm font-medium text-white">{x.title}</span>
                        <span className="block text-xs text-cyber-muted">
                          {x.composer}, {x.year}
                        </span>
                        <span className="block text-xs text-cyber-muted">
                          {x.part} · {t("finish.melodies.tuneLength", { s: Math.round(x.seconds) })}
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => preview(x.id)}
                        disabled={fetching !== "" && fetching !== x.id}
                        aria-label={playing === x.id ? t("finish.melodies.stopNamed", { title: x.title }) : t("finish.melodies.playNamed", { title: x.title })}
                        className={small}
                      >
                        {fetching === x.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : playing === x.id ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        {playing === x.id ? t("finish.melodies.stop") : t("finish.melodies.play")}
                      </button>
                    </div>
                    <details className="mt-1 text-xs text-cyber-muted">
                      <summary className={`cursor-pointer rounded ${ring}`}>{t("finish.melodies.provenance")}</summary>
                      <p className="mt-1">{x.publicDomain}</p>
                      <p className="mt-1">{x.source}</p>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs text-cyber-muted">{t("finish.melodies.moment")}</legend>
            {film && (
              <video
                key={clipId}
                ref={video}
                src={`/api/clips/${clipId}/file${film.fileV ? `?v=${film.fileV}` : ""}`}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d)) setLength({ id: clipId, s: d });
                }}
                className="max-h-64 w-full rounded-lg border border-cyber-border bg-black"
              />
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="melody-from" className="mb-1 block text-xs text-cyber-muted">
                  {t("finish.melodies.from")}
                </label>
                <div className="flex gap-2">
                  <input
                    id="melody-from"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0:00"
                    value={fromText}
                    onChange={(e) => setFromText(e.target.value)}
                    aria-invalid={from === null}
                    aria-describedby="melody-moment-note"
                    className={field}
                  />
                  <button type="button" onClick={() => setFromText(here())} className={`${small} shrink-0`}>
                    {t("finish.melodies.useHere")}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="melody-to" className="mb-1 block text-xs text-cyber-muted">
                  {t("finish.melodies.to")}
                </label>
                <div className="flex gap-2">
                  <input
                    id="melody-to"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0:30"
                    value={toText}
                    onChange={(e) => setToText(e.target.value)}
                    aria-invalid={to === null}
                    aria-describedby="melody-moment-note"
                    className={field}
                  />
                  <button type="button" onClick={() => setToText(here())} className={`${small} shrink-0`}>
                    {t("finish.melodies.useHere")}
                  </button>
                </div>
              </div>
            </div>
            <p id="melody-moment-note" role={problem ? "alert" : undefined} className={`text-xs ${problem ? "text-red-300" : "text-cyber-muted"}`}>
              {problem ||
                t("finish.melodies.window", {
                  s: Math.round((to ?? 0) - (from ?? 0)),
                  length: duration !== null ? clock(duration) : "…",
                })}
            </p>
            <p className="text-xs text-cyber-muted">{t("finish.melodies.momentHint", { min: limits.minWindow, max: Math.round(limits.maxWindow / 60) })}</p>
          </fieldset>

          <fieldset>
            <legend className="mb-1 text-xs text-cyber-muted">{t("finish.melodies.level")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(["soft", "medium"] as Level[]).map((l) => (
                <label
                  key={l}
                  className={`cursor-pointer rounded-lg border p-3 focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue ${
                    level === l ? "border-neon-purple bg-cyber-dark" : "border-cyber-border bg-cyber-dark/50"
                  }`}
                >
                  <input type="radio" name="melody-level" value={l} checked={level === l} onChange={() => setLevel(l)} className="sr-only" />
                  <span className="block text-sm font-medium text-white">{t(`finish.melodies.level.${l}`)}</span>
                  <span className="block text-xs text-cyber-muted">{t(`finish.melodies.level.${l}Hint`)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={start}
              disabled={busy || open || !clipId || !tune || !!problem || !paid}
              className={`flex items-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}
              {t("finish.melodies.add")}
            </button>
            <p className="text-xs text-cyber-muted">{open ? t("finish.melodies.oneAtATime") : paid ? t("finish.melodies.cost") : t("finish.melodies.paidOnly")}</p>
          </div>
        </div>
      )}

      {jobs.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-white">{t("finish.melodies.jobs")}</h4>
          <ul className="space-y-2" aria-live="polite">
            {jobs.slice(0, 8).map((j) => (
              <JobRow key={j.id} job={j} film={titleOf(j.clipId)} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function JobRow({ job, film }: { job: SideJobView; film: string }) {
  const { t } = useTranslation();
  const r = (job.result ?? {}) as {
    clipId?: string;
    title?: string;
    tuneTitle?: string;
    fit?: { repeats?: number; extraNotes?: number; stretch?: number; endsEarly?: boolean };
    after?: { i?: number | null; tp?: number | null };
    lowered?: boolean;
  };
  const done = Number(job.progress?.done ?? 0);
  const total = Number(job.progress?.total ?? 5) || 5;
  const tone =
    job.status === "done" ? "text-success" : job.status === "failed" ? "text-red-400" : job.status === "running" ? "text-electric-blue" : "text-warning";
  const tuneName = r.tuneTitle || String(job.input?.tune ?? "");
  const lvl = job.input?.level === "medium" ? "medium" : "soft";
  return (
    <li className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-white">{job.status === "done" && r.title ? r.title : film}</p>
        <span className={`flex items-center gap-1 text-xs font-medium ${tone}`}>
          {job.status === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {job.status === "done" && <CheckCircle2 className="h-3.5 w-3.5" />}
          {job.status === "failed" && <XCircle className="h-3.5 w-3.5" />}
          {t(`finish.status.${job.status}`)}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-cyber-muted">
        {t("finish.melodies.jobLine", {
          tune: tuneName,
          from: clock(Number(job.input?.from) || 0),
          to: clock(Number(job.input?.to) || 0),
          level: t(`finish.melodies.level.${lvl}`),
        })}
      </p>
      {job.status === "queued" && <p className="mt-1 text-xs text-cyber-muted">{t("finish.melodies.queuedNote")}</p>}
      {job.status === "running" && (
        <div className="mt-2">
          <div
            className="h-1.5 overflow-hidden rounded bg-cyber-card"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-label={t("finish.melodies.progress")}
          >
            <div className="h-full bg-electric-blue transition-all" style={{ width: `${Math.round((done / total) * 100)}%` }} />
          </div>
          <p className="mt-1 text-xs text-cyber-muted">{t(`finish.melodies.step.${Math.min(4, Math.max(0, done))}`)}</p>
        </div>
      )}
      {job.status === "failed" && <p className="mt-1 text-xs text-red-300">{job.error || t("finish.melodies.failed")}</p>}
      {job.status === "done" && r.clipId && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-cyber-muted">
            {r.fit
              ? t(r.fit.endsEarly ? "finish.melodies.fitEarly" : "finish.melodies.fitWhole", {
                  n: r.fit.repeats ?? 0,
                  pct: Math.round(100 / (r.fit.stretch || 1)),
                })
              : ""}{" "}
            {typeof r.after?.i === "number" ? t("finish.melodies.loudAfter", { lufs: r.after.i }) : ""}
            {r.lowered ? ` ${t("finish.melodies.lowered")}` : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <a href={`/api/clips/${r.clipId}/file`} target="_blank" rel="noreferrer" className={small}>
              <Play className="h-3.5 w-3.5" /> {t("finish.melodies.watch")}
            </a>
            <a href={`/api/clips/${r.clipId}/file?download=1`} className={small}>
              <Download className="h-3.5 w-3.5" /> {t("finish.melodies.download")}
            </a>
          </div>
          <p className="text-xs text-cyber-muted">{t("finish.melodies.inLibrary")}</p>
        </div>
      )}
    </li>
  );
}
