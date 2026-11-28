"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Loader2, Play, Scissors, XCircle } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import NeedsBox from "./needs-box";
import { useReadyClips, useSideJobs, type SideJobView } from "./use-ready-clips";

type Layout = "fit" | "fill";
interface MadeShort {
  id: string;
  title: string;
  seconds: number;
}

const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";

/** Shorts: cut vertical clips from a finished landscape video (side job `shorts`). */
export default function ShortsTool() {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const { clips, loading } = useReadyClips();
  const { jobs, reload } = useSideJobs("shorts");
  // Shorts are cut from wide videos; a vertical one already is a Short.
  const films = useMemo(() => clips.filter((c) => c.orient === "landscape"), [clips]);
  const [picked, setPicked] = useState("");
  const clipId = films.some((c) => c.id === picked) ? picked : (films[0]?.id ?? "");
  const [count, setCount] = useState(3);
  const [seconds, setSeconds] = useState(30);
  const [layout, setLayout] = useState<Layout>("fit");
  const [busy, setBusy] = useState(false);

  const open = jobs.some((j) => j.status === "queued" || j.status === "running");
  // Say so once when a set finishes while the page is open.
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    for (const j of jobs) {
      const before = seen.current.get(j.id);
      if (before && before !== j.status && j.status === "done") addToast(t("finish.shorts.doneToast"), "success");
      seen.current.set(j.id, j.status);
    }
  }, [jobs, addToast, t]);

  async function start() {
    if (!clipId || busy || open) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/shorts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count, seconds, layout }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; waiting?: boolean } | null;
      if (!res.ok) {
        addToast(data?.error || t("finish.shorts.startFailed"), "error");
      } else {
        addToast(data?.waiting ? t("finish.shorts.startedWaiting") : t("finish.shorts.started"), "success");
      }
      reload();
    } catch {
      addToast(t("finish.shorts.startFailed"), "error");
    } finally {
      setBusy(false);
    }
  }

  const titleOf = (id: string | null) => clips.find((c) => c.id === id)?.title ?? t("finish.shorts.aVideo");

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.shorts.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.shorts.intro")}</p>
      </div>

      <NeedsBox
        where="server"
        items={["finish.shorts.need.install", "finish.shorts.need.source", "finish.shorts.need.time", "finish.waitsForRender"]}
      />

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.shorts.loading")}
        </p>
      ) : films.length === 0 ? (
        <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-cyber-muted">
          {clips.length === 0 ? t("finish.noVideos") : t("finish.shorts.noLandscape")}
        </p>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="shorts-film" className="mb-1 block text-xs text-cyber-muted">
              {t("finish.pickVideo")}
            </label>
            <select id="shorts-film" value={clipId} onChange={(e) => setPicked(e.target.value)} className={field}>
              {films.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="shorts-count" className="mb-1 block text-xs text-cyber-muted">
                {t("finish.shorts.count")}
              </label>
              <select id="shorts-count" value={count} onChange={(e) => setCount(Number(e.target.value))} className={field}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="shorts-seconds" className="mb-1 flex items-baseline justify-between text-xs text-cyber-muted">
                <span>{t("finish.shorts.length")}</span>
                <span className="text-white">{t("finish.shorts.upTo", { s: seconds })}</span>
              </label>
              <input
                id="shorts-seconds"
                type="range"
                min={20}
                max={60}
                step={5}
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
                className={`w-full accent-neon-purple ${ring}`}
              />
              <p className="mt-1 text-xs text-cyber-muted">{t("finish.shorts.lengthHint")}</p>
            </div>
          </div>

          <fieldset>
            <legend className="mb-1 text-xs text-cyber-muted">{t("finish.shorts.layout")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(["fit", "fill"] as Layout[]).map((l) => (
                <label
                  key={l}
                  className={`flex cursor-pointer gap-3 rounded-lg border p-3 focus-within:outline focus-within:outline-2 focus-within:outline-electric-blue ${
                    layout === l ? "border-neon-purple bg-cyber-dark" : "border-cyber-border bg-cyber-dark/50"
                  }`}
                >
                  <input type="radio" name="shorts-layout" value={l} checked={layout === l} onChange={() => setLayout(l)} className="sr-only" />
                  {/* A small picture of the layout: a phone screen with the wide frame in it. */}
                  <span aria-hidden className="relative h-16 w-9 shrink-0 overflow-hidden rounded border border-cyber-border bg-black">
                    {l === "fit" ? (
                      <>
                        <span className="absolute inset-0 bg-electric-blue/20" />
                        <span className="absolute inset-x-0 top-1/2 h-5 -translate-y-1/2 bg-electric-blue/80" />
                      </>
                    ) : (
                      <span className="absolute inset-0 bg-electric-blue/80" />
                    )}
                  </span>
                  <span>
                    <span className="block text-sm font-medium text-white">{t(`finish.shorts.layout.${l}`)}</span>
                    <span className="block text-xs text-cyber-muted">{t(`finish.shorts.layout.${l}Hint`)}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={start}
              disabled={busy || open || !clipId}
              className={`flex items-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
              {t("finish.shorts.make", { n: count })}
            </button>
            <p className="text-xs text-cyber-muted">{open ? t("finish.shorts.oneAtATime") : t("finish.shorts.cost")}</p>
          </div>
        </div>
      )}

      {jobs.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-white">{t("finish.shorts.jobs")}</h4>
          <ul className="space-y-2">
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
  const made = (Array.isArray(job.result?.clips) ? job.result?.clips : []) as MadeShort[];
  const asked = Number(job.input?.count) || made.length;
  const done = Number(job.progress?.done ?? 0);
  const total = Number(job.progress?.total ?? asked) || asked;
  const layout = job.input?.layout === "fill" ? "fill" : "fit";
  const tone =
    job.status === "done" ? "text-success" : job.status === "failed" ? "text-red-400" : job.status === "running" ? "text-electric-blue" : "text-warning";
  const link = `flex items-center gap-1 rounded border border-cyber-border px-2 py-1 text-xs text-electric-blue hover:bg-cyber-dark ${ring}`;
  return (
    <li className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-white">{film}</p>
        <span className={`flex items-center gap-1 text-xs font-medium ${tone}`}>
          {job.status === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {job.status === "done" && <CheckCircle2 className="h-3.5 w-3.5" />}
          {job.status === "failed" && <XCircle className="h-3.5 w-3.5" />}
          {t(`finish.status.${job.status}`)}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-cyber-muted">
        {t("finish.shorts.jobLine", { n: asked, s: Number(job.input?.seconds) || 0, layout: t(`finish.shorts.layout.${layout}`) })}
      </p>
      {job.status === "queued" && <p className="mt-1 text-xs text-cyber-muted">{t("finish.shorts.queuedNote")}</p>}
      {job.status === "running" && (
        <div className="mt-2">
          <div
            className="h-1.5 overflow-hidden rounded bg-cyber-card"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-label={t("finish.shorts.progress", { done, total })}
          >
            <div
              className="h-full bg-gradient-to-r from-neon-purple to-electric-blue transition-all"
              style={{ width: `${Math.max(4, (done / Math.max(1, total)) * 100)}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-cyber-muted">{t("finish.shorts.progress", { done, total })}</p>
        </div>
      )}
      {job.status === "failed" && <p className="mt-1 text-xs text-red-400">{job.error || t("finish.shorts.failed")}</p>}
      {job.status === "done" && (
        <div className="mt-2 space-y-1.5">
          {made.length < asked && <p className="text-xs text-warning">{t("finish.shorts.fewer", { made: made.length, asked })}</p>}
          <ul className="space-y-1.5">
            {made.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-cyber-border bg-cyber-card px-2.5 py-1.5">
                <span className="min-w-0 flex-1 truncate text-xs text-white">
                  {m.title} <span className="text-cyber-muted">· {t("finish.shorts.secs", { s: Math.round(m.seconds) })}</span>
                </span>
                <span className="flex gap-2">
                  <a href={`/api/clips/${m.id}/file`} target="_blank" rel="noreferrer" className={link}>
                    <Play className="h-3 w-3" /> {t("finish.shorts.watch")}
                  </a>
                  <a href={`/api/clips/${m.id}/file?download=1`} className={link}>
                    <Download className="h-3 w-3" /> {t("finish.shorts.download")}
                  </a>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-cyber-muted">{t("finish.shorts.inClips")}</p>
        </div>
      )}
    </li>
  );
}
