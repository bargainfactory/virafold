"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Copy, Download, KeyRound, Loader2, Play, Sparkles, XCircle } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import NeedsBox from "./needs-box";
import UpscaleChoice from "./upscale-choice";
import { useReadyClips, useSideJobs, type SideJobView } from "./use-ready-clips";

interface TokenInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

const HELPER_URL = "/helper/virafold-sharpen.mjs";
const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const primary = `inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${ring}`;
const quiet = `inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyber-border bg-cyber-dark px-3 py-1.5 text-xs text-white hover:bg-cyber-card disabled:opacity-50 ${ring}`;
const link = `text-electric-blue underline ${ring}`;

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="rounded-lg border border-cyber-border bg-cyber-dark/40 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-neon-purple/20 text-xs font-semibold text-white">{n}</span>
        <h4 className="text-sm font-semibold text-white">{title}</h4>
      </div>
      <div className="space-y-2 text-sm text-cyber-muted">{children}</div>
    </li>
  );
}

/**
 * Sharpen: AI upscaling done on the customer's own computer by a small helper
 * program, because it needs a graphics card. Three steps, in order: get the
 * helper and the two free programs, make a helper token, choose a video.
 */
export default function SharpenTool() {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const { clips, loading } = useReadyClips();
  const { jobs, reload } = useSideJobs("sharpen");

  const [token, setToken] = useState<TokenInfo | null>(null);
  const [tokenLoaded, setTokenLoaded] = useState(false);
  /** The token itself — only ever held here, straight after it is made. */
  const [fresh, setFresh] = useState("");
  const [tokenBusy, setTokenBusy] = useState(false);
  /** Refreshed with the token, so "is the helper running?" needs no clock read while drawing. */
  const [helperLive, setHelperLive] = useState(false);
  const loadToken = useCallback(() => {
    fetch("/api/sharpen/token")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        const tk = (d.token as TokenInfo | null) ?? null;
        setToken(tk);
        // Heard from in the last two minutes (it asks for work every 30 seconds).
        setHelperLive(Boolean(tk?.lastUsedAt && Date.now() - new Date(tk.lastUsedAt).getTime() < 120000));
      })
      .catch(() => {})
      .finally(() => setTokenLoaded(true));
  }, []);
  useEffect(() => {
    loadToken();
  }, [loadToken]);

  const open = jobs.filter((j) => j.status === "queued" || j.status === "running");
  // While something is waiting, keep "helper last seen" fresh too.
  const anyOpen = open.length > 0;
  useEffect(() => {
    if (!anyOpen) return;
    const id = setInterval(loadToken, 15000);
    return () => clearInterval(id);
  }, [anyOpen, loadToken]);

  // Say so once when a video finishes while the page is open.
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    for (const j of jobs) {
      const before = seen.current.get(j.id);
      if (before && before !== j.status && j.status === "done") addToast(t("finish.sharpen.doneToast"), "success");
      seen.current.set(j.id, j.status);
    }
  }, [jobs, addToast, t]);

  async function makeToken() {
    if (tokenBusy) return;
    if (token && !window.confirm(t("finish.sharpen.token.replaceConfirm"))) return;
    setTokenBusy(true);
    try {
      const res = await fetch("/api/sharpen/token", { method: "POST" });
      const d = (await res.json().catch(() => null)) as { value?: string; token?: TokenInfo; error?: string } | null;
      if (!res.ok || !d?.value) {
        addToast(d?.error === "rate_limited" ? t("finish.sharpen.token.rate") : t("finish.sharpen.token.failed"), "error");
        return;
      }
      setFresh(d.value);
      setToken(d.token ?? null);
      setHelperLive(false);
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    } finally {
      setTokenBusy(false);
    }
  }

  async function revokeToken() {
    if (tokenBusy || !window.confirm(t("finish.sharpen.token.revokeConfirm"))) return;
    setTokenBusy(true);
    try {
      const res = await fetch("/api/sharpen/token", { method: "DELETE" });
      if (!res.ok) {
        addToast(t("finish.sharpen.token.failed"), "error");
        return;
      }
      setFresh("");
      setToken(null);
      setHelperLive(false);
      addToast(t("finish.sharpen.token.revoked"), "success");
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    } finally {
      setTokenBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      addToast(t("finish.sharpen.copied"), "success");
    } catch {
      addToast(t("finish.sharpen.copyFailed"), "error");
    }
  }

  const [picked, setPicked] = useState("");
  const clipId = clips.some((c) => c.id === picked) ? picked : (clips[0]?.id ?? "");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const alreadyOpen = open.some((j) => j.clipId === clipId);

  async function start() {
    if (!clipId || busy || alreadyOpen) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clipId}/sharpen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(force ? { force: true } : {}),
      });
      const d = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) addToast(d?.error === "rate_limited" ? t("finish.sharpen.rate") : d?.error || t("finish.sharpen.startFailed"), "error");
      else addToast(t(token ? "finish.sharpen.started" : "finish.sharpen.startedNoToken"), "success");
      reload();
      loadToken();
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(job: SideJobView) {
    if (!job.clipId || !window.confirm(t("finish.sharpen.cancelConfirm"))) return;
    try {
      await fetch(`/api/clips/${job.clipId}/sharpen`, { method: "DELETE" });
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    }
    reload();
  }

  const command = `node virafold-sharpen.mjs --token ${fresh || t("finish.sharpen.tokenPlaceholder")}`;
  const when = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
  };

  function progressText(j: SideJobView): string {
    const p = j.progress;
    if (j.status === "queued") return t(helperLive ? "finish.sharpen.job.queuedLive" : "finish.sharpen.job.queued");
    if (p?.note === "downloading") return t("finish.sharpen.job.downloading");
    if (p?.note === "uploading") return t("finish.sharpen.job.uploading");
    if (p?.note === "sharpening" && p.total) {
      return t("finish.sharpen.job.sharpening", { pct: Math.round(((p.done ?? 0) / p.total) * 100) });
    }
    return t("finish.sharpen.job.running");
  }

  return (
    <div className="space-y-4">
      <UpscaleChoice />
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.sharpen.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.sharpen.intro")}</p>
        <p className="mt-1 text-sm text-cyber-muted">{t("finish.sharpen.honest")}</p>
      </div>

      <NeedsBox
        where="yours"
        items={[
          "finish.sharpen.need.computer",
          "finish.sharpen.need.programs",
          "finish.sharpen.need.disk",
          "finish.sharpen.need.time",
          "finish.sharpen.need.connection",
        ]}
      />

      <ol className="space-y-3">
        <Step n={1} title={t("finish.sharpen.step1.title")}>
          <p>{t("finish.sharpen.step1.body")}</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <a href={HELPER_URL} download="virafold-sharpen.mjs" className={link}>
                {t("finish.sharpen.step1.helper")}
              </a>{" "}
              {t("finish.sharpen.step1.helperNote")}
            </li>
            <li>
              <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer" className={link}>
                Node.js
              </a>{" "}
              {t("finish.sharpen.step1.node")}
            </li>
            <li>
              <a href="https://ffmpeg.org/download.html" target="_blank" rel="noopener noreferrer" className={link}>
                ffmpeg
              </a>{" "}
              {t("finish.sharpen.step1.ffmpeg")}
            </li>
            <li>
              <a href="https://github.com/xinntao/Real-ESRGAN/releases" target="_blank" rel="noopener noreferrer" className={link}>
                Real-ESRGAN
              </a>{" "}
              {t("finish.sharpen.step1.esrgan")}
            </li>
          </ul>
          <p>{t("finish.sharpen.step1.where")}</p>
        </Step>

        <Step n={2} title={t("finish.sharpen.step2.title")}>
          <p>{t("finish.sharpen.step2.body")}</p>
          {!tokenLoaded ? (
            <p className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.sharpen.loading")}
            </p>
          ) : (
            <>
              {token && (
                <p className="text-xs">
                  {t("finish.sharpen.token.made", { when: when(token.createdAt) })}{" "}
                  {token.lastUsedAt ? t("finish.sharpen.token.lastSeen", { when: when(token.lastUsedAt) }) : t("finish.sharpen.token.neverSeen")}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={makeToken} disabled={tokenBusy} className={token ? quiet : primary}>
                  {tokenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                  {t(token ? "finish.sharpen.token.replace" : "finish.sharpen.token.create")}
                </button>
                {token && (
                  <button type="button" onClick={revokeToken} disabled={tokenBusy} className={quiet}>
                    {t("finish.sharpen.token.revoke")}
                  </button>
                )}
              </div>
              {fresh && (
                <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
                  <p className="text-sm text-white">{t("finish.sharpen.token.once")}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="sharpen-token" className="sr-only">
                      {t("finish.sharpen.token.label")}
                    </label>
                    <input id="sharpen-token" readOnly value={fresh} onFocus={(e) => e.currentTarget.select()} className={`${field} min-w-0 flex-1 font-mono text-xs`} />
                    <button type="button" onClick={() => copy(fresh)} className={quiet}>
                      <Copy className="h-3.5 w-3.5" /> {t("finish.sharpen.token.copy")}
                    </button>
                  </div>
                </div>
              )}
              <p>{t("finish.sharpen.step2.run")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 font-mono text-xs text-white">
                  {command}
                </code>
                {fresh && (
                  <button type="button" onClick={() => copy(command)} className={quiet}>
                    <Copy className="h-3.5 w-3.5" /> {t("finish.sharpen.copyCommand")}
                  </button>
                )}
              </div>
              <p className="text-xs">{t("finish.sharpen.step2.safety")}</p>
            </>
          )}
        </Step>

        <Step n={3} title={t("finish.sharpen.step3.title")}>
          {loading ? (
            <p className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.sharpen.loading")}
            </p>
          ) : clips.length === 0 ? (
            <p>{t("finish.noVideos")}</p>
          ) : (
            <>
              <div>
                <label htmlFor="sharpen-clip" className="mb-1 block text-xs text-cyber-muted">
                  {t("finish.pickVideo")}
                </label>
                <select id="sharpen-clip" value={clipId} onChange={(e) => setPicked(e.target.value)} className={field}>
                  {clips.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className={`mt-0.5 accent-neon-purple ${ring}`} />
                <span>{t("finish.sharpen.force")}</span>
              </label>
              <button type="button" onClick={start} disabled={busy || alreadyOpen} className={primary}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {t("finish.sharpen.start")}
              </button>
              <p className="text-xs">{t(alreadyOpen ? "finish.sharpen.alreadyOpen" : "finish.sharpen.step3.after")}</p>
              <p className="text-xs">{t("finish.sharpen.cost")}</p>
            </>
          )}
        </Step>
      </ol>

      {jobs.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-white">{t("finish.sharpen.jobs")}</h4>
          <ul className="space-y-2">
            {jobs.map((j) => {
              const title = String(j.input.title ?? clips.find((c) => c.id === j.clipId)?.title ?? t("finish.sharpen.aVideo"));
              const newId = typeof j.result?.clipId === "string" ? j.result.clipId : "";
              const isOpen = j.status === "queued" || j.status === "running";
              return (
                <li key={j.id} className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-white">
                      {j.status === "done" ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                      ) : j.status === "failed" ? (
                        <XCircle className="h-4 w-4 shrink-0 text-danger" />
                      ) : (
                        <Loader2 className={`h-4 w-4 shrink-0 text-electric-blue ${j.status === "running" ? "animate-spin" : ""}`} />
                      )}
                      <span className="truncate">{title}</span>
                    </span>
                    <span className="text-xs text-cyber-muted">{when(j.createdAt)}</span>
                  </div>
                  {isOpen && (
                    <div className="mt-2 space-y-2">
                      <p className="text-xs text-cyber-muted" role="status">
                        {progressText(j)}
                      </p>
                      {j.status === "running" && j.progress?.note === "sharpening" && j.progress.total ? (
                        <div className="h-1.5 overflow-hidden rounded bg-cyber-card" aria-hidden="true">
                          <div
                            className="h-full bg-gradient-to-r from-neon-purple to-electric-blue"
                            style={{ width: `${Math.round(((j.progress.done ?? 0) / j.progress.total) * 100)}%` }}
                          />
                        </div>
                      ) : null}
                      <button type="button" onClick={() => cancel(j)} className={quiet}>
                        {t("finish.sharpen.cancel")}
                      </button>
                    </div>
                  )}
                  {j.status === "failed" && <p className="mt-2 text-xs text-danger">{j.error || t("finish.sharpen.failed")}</p>}
                  {j.status === "done" && newId && (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                      <span className="text-cyber-muted">{t("finish.sharpen.job.done", { title: String(j.result?.title ?? "") })}</span>
                      <a href={`/api/clips/${newId}/file`} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 ${link}`}>
                        <Play className="h-3.5 w-3.5" /> {t("finish.sharpen.watch")}
                      </a>
                      <a href={`/api/clips/${newId}/file?download=1`} className={`inline-flex items-center gap-1 ${link}`}>
                        <Download className="h-3.5 w-3.5" /> {t("finish.sharpen.download")}
                      </a>
                      <a href="#Clips" className={link}>
                        {t("finish.sharpen.openLibrary")}
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
