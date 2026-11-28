"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, ScanSearch, XCircle } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import NeedsBox from "./needs-box";
import { useReadyClips, type SideJobView } from "./use-ready-clips";

type Status = "pass" | "warn" | "fail";
type Group = "picture" | "sound" | "captions" | "notes";
interface Check {
  id: string;
  group: Group;
  label: string;
  status: Status;
  detail: string;
  params?: Record<string, string | number>;
  times?: { from: number; to: number }[];
  fix?: { key: string; tool?: string };
}
interface Report {
  checks: Check[];
  verdict: "ready" | "look" | "fix";
  counts: { pass: number; warn: number; fail: number };
  file: { duration: number };
  sampling: { mode: "all" | "keyframes"; step: number };
  at: string;
}

const GROUPS: Group[] = ["picture", "sound", "captions", "notes"];
const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";

/** 83.4 → "1:23"; over an hour → "1:02:03". */
function clock(s: number): string {
  const n = Math.max(0, Math.floor(s));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = String(n % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Quality check: a measured report on a finished video before it is published (side job `quality`). */
export default function QualityTool() {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const { clips, loading } = useReadyClips();
  const [picked, setPicked] = useState("");
  const clipId = clips.some((c) => c.id === picked) ? picked : (clips[0]?.id ?? "");
  const [job, setJob] = useState<SideJobView | null>(null);
  const [stale, setStale] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fetched, setFetched] = useState("");

  const load = useCallback((id: string) => {
    if (!id) return;
    fetch(`/api/clips/${id}/quality`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { job?: SideJobView | null; stale?: boolean; waiting?: boolean } | null) => {
        setJob(d?.job ?? null);
        setStale(!!d?.stale);
        setWaiting(!!d?.waiting);
        setFetched(id);
      })
      .catch(() => setFetched(id));
  }, []);
  useEffect(() => {
    load(clipId);
  }, [clipId, load]);

  const shown = fetched === clipId ? job : null;
  const open = shown?.status === "queued" || shown?.status === "running";
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => load(clipId), 4000);
    return () => clearInterval(id);
  }, [open, clipId, load]);

  // Say so once when the report arrives while the page is open.
  const last = useRef("");
  useEffect(() => {
    const key = shown ? `${shown.id}:${shown.status}` : "";
    if (shown && last.current.startsWith(`${shown.id}:`) && last.current !== key && shown.status === "done") {
      addToast(t("finish.quality.doneToast"), "success");
    }
    last.current = key;
  }, [shown, addToast, t]);

  async function start() {
    if (!clipId || busy || open) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/quality`, { method: "POST" });
      const data = (await res.json().catch(() => null)) as { error?: string; waiting?: boolean } | null;
      if (!res.ok) addToast(data?.error || t("finish.quality.startFailed"), "error");
      else addToast(data?.waiting ? t("finish.quality.startedWaiting") : t("finish.quality.started"), "success");
      load(clipId);
    } catch {
      addToast(t("finish.quality.startFailed"), "error");
    } finally {
      setBusy(false);
    }
  }

  const result = shown?.status === "done" ? (shown.result as unknown as Report | null) : null;
  const report = result && Array.isArray(result.checks) ? result : null;
  const done = Number(shown?.progress?.done ?? 0);
  const total = Number(shown?.progress?.total ?? 4) || 4;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.quality.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.quality.intro")}</p>
      </div>

      <NeedsBox
        where="server"
        items={["finish.quality.need.install", "finish.quality.need.again", "finish.quality.need.limits", "finish.quality.need.time", "finish.waitsForRender"]}
      />

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.quality.loading")}
        </p>
      ) : clips.length === 0 ? (
        <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-cyber-muted">{t("finish.noVideos")}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <label htmlFor="quality-film" className="mb-1 block text-xs text-cyber-muted">
              {t("finish.pickVideo")}
            </label>
            <select id="quality-film" value={clipId} onChange={(e) => setPicked(e.target.value)} className={field}>
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={start}
            disabled={busy || open || !clipId}
            className={`flex items-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`}
          >
            {busy || open ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
            {report ? t("finish.quality.checkAgain") : t("finish.quality.check")}
          </button>
          <p className="basis-full text-xs text-cyber-muted">{t("finish.quality.cost")}</p>
        </div>
      )}

      <div aria-live="polite" className="space-y-3">
        {open && shown && (
          <div className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3">
            <p className="flex items-center gap-2 text-sm text-white">
              <Loader2 className="h-4 w-4 animate-spin text-electric-blue" />
              {shown.status === "queued"
                ? waiting
                  ? t("finish.waitsForRender")
                  : t("finish.quality.queued")
                : t(`finish.quality.step.${Math.min(3, Math.max(0, done))}`)}
            </p>
            {shown.status === "running" && (
              <div
                className="mt-2 h-1.5 overflow-hidden rounded bg-cyber-card"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={total}
                aria-valuenow={done}
                aria-label={t("finish.quality.progress")}
              >
                <div className="h-full bg-electric-blue transition-all" style={{ width: `${Math.round((done / total) * 100)}%` }} />
              </div>
            )}
          </div>
        )}

        {shown?.status === "failed" && (
          <p className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{shown.error || t("finish.quality.failed")}</span>
          </p>
        )}

        {fetched === clipId && !shown && clips.length > 0 && <p className="text-sm text-cyber-muted">{t("finish.quality.none")}</p>}

        {report && <ReportView report={report} stale={stale} />}
      </div>
    </div>
  );
}

function Mark({ status }: { status: Status }) {
  const { t } = useTranslation();
  const Icon = status === "pass" ? CheckCircle2 : status === "warn" ? AlertTriangle : XCircle;
  const tone = status === "pass" ? "text-success" : status === "warn" ? "text-warning" : "text-red-400";
  return (
    <span className={`mt-0.5 shrink-0 ${tone}`}>
      <Icon className="h-4 w-4" aria-hidden />
      <span className="sr-only">{t(`finish.quality.status.${status}`)}</span>
    </span>
  );
}

function ReportView({ report, stale }: { report: Report; stale: boolean }) {
  const { t } = useTranslation();
  const v = report.verdict;
  const tone = v === "ready" ? "border-success/40 bg-success/10" : v === "look" ? "border-warning/40 bg-warning/10" : "border-red-500/40 bg-red-500/10";
  return (
    <div className="space-y-3">
      <div className={`rounded-lg border p-3 ${tone}`}>
        <p className="flex items-start gap-2 text-sm font-medium text-white">
          <Mark status={v === "ready" ? "pass" : v === "look" ? "warn" : "fail"} />
          <span>{t(`finish.quality.verdict.${v}`, { pass: report.counts.pass, warn: report.counts.warn, fail: report.counts.fail })}</span>
        </p>
        <p className="mt-1 pl-6 text-xs text-cyber-muted">
          {t("finish.quality.measured", { when: new Date(report.at).toLocaleString(), length: clock(report.file.duration) })}
          {report.sampling.mode === "keyframes" && <> {t("finish.quality.sampled", { s: report.sampling.step })}</>}
        </p>
        {stale && <p className="mt-1 pl-6 text-xs text-warning">{t("finish.quality.stale")}</p>}
      </div>

      {GROUPS.map((g) => {
        const rows = report.checks.filter((c) => c.group === g);
        if (!rows.length) return null;
        return (
          <section key={g} aria-label={t(`finish.quality.group.${g}`)}>
            <h4 className="mb-1 text-sm font-medium text-white">{t(`finish.quality.group.${g}`)}</h4>
            <ul className="divide-y divide-cyber-border rounded-lg border border-cyber-border bg-cyber-dark/60">
              {rows.map((c) => (
                <li key={c.id} className="flex gap-2 p-3">
                  <Mark status={c.status} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-white">{t(c.label)}</p>
                    <p className="break-words text-xs text-cyber-muted">{t(c.detail, c.params)}</p>
                    {c.times && c.times.length > 0 && (
                      <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-cyber-muted">
                        <span>{t("finish.quality.where")}</span>
                        {c.times.slice(0, 8).map((x, i) => (
                          <span key={i} className="rounded bg-cyber-card px-1.5 py-0.5 font-mono text-[11px] text-white">
                            {clock(x.from)}–{clock(x.to)}
                          </span>
                        ))}
                        {c.times.length > 8 && <span>{t("finish.quality.more", { n: c.times.length - 8 })}</span>}
                      </p>
                    )}
                    {c.status !== "pass" && c.fix && (
                      <p className="mt-1 text-xs text-electric-blue">
                        <span className="font-medium">{t("finish.quality.todo")}</span> {t(c.fix.key)}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <p className="text-xs text-cyber-muted">{t("finish.quality.cannot")}</p>
    </div>
  );
}
