"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Languages, Loader2, RotateCcw, XCircle } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";
import { applySpokenEdits, spokenRows, type SpokenRow } from "@/lib/dub-script";
import NeedsBox from "./needs-box";

/** The languages the dub route accepts, by the name their speakers use. */
const LANGS: [string, string][] = [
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
const langName = (code: string) => LANGS.find(([c]) => c === code)?.[1] ?? code;

interface LibClip {
  id: string;
  title: string;
  kind?: string;
  status: string;
  lang?: string | null;
  script?: string | null;
}
interface DraftLine {
  id: string;
  language: string;
  status: "queued" | "running" | "done" | "failed";
  progress: { done?: number; total?: number } | null;
  error: string | null;
  createdAt: string;
}
interface FilmInfo {
  film: { id: string; title: string; lang: string; dubbable: boolean; animated: boolean };
  paid: boolean;
  animSecondsLeft: number | "unlimited" | null;
  drafts: DraftLine[];
}
interface OpenDraft {
  id: string;
  language: string;
  script: string;
  original: SpokenRow[];
}

const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const primary = `inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-neon-purple to-electric-blue px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${ring}`;
const quiet = `inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyber-border bg-cyber-dark px-3 py-1.5 text-xs text-white hover:bg-cyber-card disabled:opacity-50 ${ring}`;

const editsKey = (draftId: string) => `vf_dub_edits_${draftId}`;

/**
 * Dub: a script film made again in another language. The translation is made
 * first and shown line by line beside the original, so it can be corrected
 * before a full render is spent on it.
 */
export default function DubTool() {
  const { t } = useTranslation();
  const { addToast } = useApp();

  // Every video, in every state: the films to choose from, and the dubs being made.
  const [lib, setLib] = useState<LibClip[]>([]);
  const [loading, setLoading] = useState(true);
  const loadLib = useCallback(() => {
    fetch("/api/clips")
      .then((r) => (r.ok ? r.json() : { clips: [] }))
      .then((d) => setLib((d.clips ?? []) as LibClip[]))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    loadLib();
  }, [loadLib]);

  const films = useMemo(() => lib.filter((c) => c.kind === "script" && c.status === "ready" && c.script), [lib]);
  const [picked, setPicked] = useState("");
  const filmId = films.some((c) => c.id === picked) ? picked : (films[0]?.id ?? "");
  const film = films.find((c) => c.id === filmId) ?? null;

  const [info, setInfo] = useState<FilmInfo | null>(null);
  const loadInfo = useCallback(() => {
    if (!filmId) return;
    fetch(`/api/clips/${filmId}/dub/draft`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.film?.id === filmId) setInfo(d as FilmInfo);
      })
      .catch(() => {});
  }, [filmId]);
  useEffect(() => {
    loadInfo();
  }, [loadInfo]);
  const drafts = useMemo(() => (info?.film.id === filmId ? info.drafts : []), [info, filmId]);
  const translating = drafts.some((d) => d.status === "queued" || d.status === "running");
  useEffect(() => {
    if (!translating) return;
    const id = setInterval(loadInfo, 4000);
    return () => clearInterval(id);
  }, [translating, loadInfo]);

  const [lang, setLang] = useState("");
  const choices = LANGS.filter(([c]) => c !== (film?.lang || "en"));
  const language = choices.some(([c]) => c === lang) ? lang : "";
  const [starting, setStarting] = useState(false);

  // The newest translation of this film into the chosen language, if any.
  const current = language ? drafts.find((d) => d.language === language) ?? null : null;

  // Say so once when a translation finishes while the page is open.
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    for (const d of drafts) {
      const before = seen.current.get(d.id);
      if (before && before !== d.status && d.status === "done") addToast(t("finish.dub.draftReady"), "success");
      seen.current.set(d.id, d.status);
    }
  }, [drafts, addToast, t]);

  async function translate() {
    if (!filmId || !language || starting) return;
    setStarting(true);
    try {
      const res = await fetch(`/api/clips/${filmId}/dub/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language }),
      });
      const d = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) addToast(d?.error === "rate_limited" ? t("finish.dub.rate") : d?.error || t("finish.dub.translateFailed"), "error");
      loadInfo();
    } catch {
      addToast(t("finish.dub.network"), "error");
    } finally {
      setStarting(false);
    }
  }

  // ── reading and correcting one translation ──
  const [opened, setOpened] = useState<OpenDraft | null>(null);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [openFailed, setOpenFailed] = useState("");
  const wantId = current?.status === "done" ? current.id : "";
  useEffect(() => {
    if (!wantId) return;
    let live = true;
    fetch(`/api/side-jobs/${wantId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live) return;
        const r = d?.job?.result as { language?: string; script?: string; original?: SpokenRow[] } | undefined;
        if (!r || typeof r.script !== "string") {
          setOpenFailed(wantId);
          return;
        }
        let saved: Record<number, string> = {};
        try {
          saved = JSON.parse(localStorage.getItem(editsKey(wantId)) ?? "{}") as Record<number, string>;
        } catch {
          /* no saved corrections */
        }
        setEdits(saved && typeof saved === "object" ? saved : {});
        setOpened({ id: wantId, language: String(r.language ?? ""), script: r.script, original: Array.isArray(r.original) ? r.original : [] });
      })
      .catch(() => live && setOpenFailed(wantId));
    return () => {
      live = false;
    };
  }, [wantId]);

  const opening = Boolean(wantId) && opened?.id !== wantId && openFailed !== wantId;
  const rows = useMemo(() => (opened ? spokenRows(opened.script) : []), [opened]);
  const originalAt = useMemo(() => new Map((opened?.original ?? []).map((r) => [r.i, r.text])), [opened]);
  const changed = rows.filter((r) => edits[r.i] !== undefined && edits[r.i].trim() !== "" && edits[r.i] !== r.text).length;
  const emptied = rows.some((r) => edits[r.i] !== undefined && edits[r.i].trim() === "");

  function setLine(i: number, text: string | undefined) {
    if (!opened) return;
    const next = { ...edits };
    if (text === undefined) delete next[i];
    else next[i] = text;
    setEdits(next);
    // A long read-through should survive a closed tab.
    try {
      localStorage.setItem(editsKey(opened.id), JSON.stringify(next));
    } catch {
      /* private mode: corrections last until the page is left */
    }
  }

  // ── making the film ──
  const [making, setMaking] = useState(false);
  const dubTitle = film && language ? `${film.title} [${language.toUpperCase()}]` : "";
  const dubs = useMemo(
    () => (film ? lib.filter((c) => c.kind === "script" && c.title.startsWith(`${film.title} [`) && /\[[A-Za-z-]{2,5}\]$/.test(c.title)) : []),
    [lib, film]
  );
  const dubsOpen = dubs.some((c) => c.status === "queued" || c.status === "rendering");
  useEffect(() => {
    if (!dubsOpen) return;
    const id = setInterval(loadLib, 20000);
    return () => clearInterval(id);
  }, [dubsOpen, loadLib]);

  async function make() {
    if (!opened || !film || making || emptied) return;
    if (!window.confirm(t("finish.dub.confirm", { lang: langName(opened.language), title: film.title }))) return;
    setMaking(true);
    const script = applySpokenEdits(opened.script, edits);
    const send = (again: boolean) =>
      fetch(`/api/clips/${film.id}/dub`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: opened.language, draftId: opened.id, script, ...(again ? { again: true } : {}) }),
      });
    try {
      let res = await send(false);
      let d = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      if (res.status === 409 && d?.code === "duplicate") {
        // One already exists or is being made: a second is a second full render.
        if (!window.confirm(`${d.error}\n\n${t("finish.dub.againConfirm")}`)) return;
        res = await send(true);
        d = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      }
      if (res.ok) {
        addToast(t("finish.dub.started", { title: dubTitle }), "success");
        loadLib();
        loadInfo();
      } else {
        addToast(d?.error === "rate_limited" ? t("finish.dub.rate") : d?.error || t("finish.dub.makeFailed"), "error");
        if (d?.code === "stale_draft" || d?.code === "no_draft") loadInfo();
      }
    } catch {
      addToast(t("finish.dub.network"), "error");
    } finally {
      setMaking(false);
    }
  }

  const left = info?.animSecondsLeft ?? null;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-white">{t("finish.dub.heading")}</h3>
        <p className="text-sm text-cyber-muted">{t("finish.dub.intro")}</p>
      </div>

      <NeedsBox where="server" items={["finish.dub.need.install", "finish.dub.need.reader", "finish.dub.need.separate", "finish.dub.need.time"]} />

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.dub.loading")}
        </p>
      ) : films.length === 0 ? (
        <p className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-cyber-muted">
          {lib.some((c) => c.status === "ready") ? t("finish.dub.noScriptFilms") : t("finish.noVideos")}
        </p>
      ) : (
        <div className="space-y-4">
          {info && !info.paid && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning">{t("finish.dub.paidOnly")}</p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="dub-film" className="mb-1 block text-xs text-cyber-muted">
                {t("finish.dub.pickFilm")}
              </label>
              <select
                id="dub-film"
                value={filmId}
                onChange={(e) => {
                  setPicked(e.target.value);
                  setLang("");
                }}
                className={field}
              >
                {films.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-cyber-muted">{t("finish.dub.pickFilmHint")}</p>
            </div>
            <div>
              <label htmlFor="dub-lang" className="mb-1 block text-xs text-cyber-muted">
                {t("finish.dub.pickLang")}
              </label>
              <select id="dub-lang" value={language} onChange={(e) => setLang(e.target.value)} className={field}>
                <option value="">{t("finish.dub.pickLangFirst")}</option>
                {choices.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {language && (!current || current.status === "failed") && (
            <div className="space-y-2">
              {current?.status === "failed" && (
                <p className="flex items-start gap-2 text-sm text-danger">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> {current.error || t("finish.dub.translateFailed")}
                </p>
              )}
              <button type="button" onClick={translate} disabled={starting || (info ? !info.paid : false)} className={primary}>
                {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
                {t("finish.dub.translate", { lang: langName(language) })}
              </button>
              <p className="text-xs text-cyber-muted">{t("finish.dub.translateHint")}</p>
            </div>
          )}

          {language && current && (current.status === "queued" || current.status === "running") && (
            <p className="flex items-center gap-2 rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm text-white" role="status">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-electric-blue" />
              {current.progress?.total
                ? t("finish.dub.translatingN", { done: current.progress.done ?? 0, total: current.progress.total, lang: langName(language) })
                : t("finish.dub.translating", { lang: langName(language) })}
            </p>
          )}

          {language && opening && (
            <p className="flex items-center gap-2 text-sm text-cyber-muted">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.dub.opening")}
            </p>
          )}
          {language && wantId && openFailed === wantId && (
            <p className="flex items-start gap-2 text-sm text-danger">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> {t("finish.dub.openFailed")}
            </p>
          )}

          {opened && current?.status === "done" && opened.id === current.id && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-white">{t("finish.dub.reviewTitle", { lang: langName(opened.language) })}</h4>
                  <p className="text-xs text-cyber-muted">{t("finish.dub.reviewHint")}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (changed === 0 || window.confirm(t("finish.dub.againLose"))) void translate();
                  }}
                  disabled={starting}
                  className={quiet}
                  title={t("finish.dub.againTitle")}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> {t("finish.dub.translateAgain")}
                </button>
              </div>

              <ol className="max-h-[28rem] space-y-2 overflow-y-auto rounded-lg border border-cyber-border bg-cyber-dark/40 p-2">
                {rows.map((r, n) => {
                  const value = edits[r.i] ?? r.text;
                  const isChanged = edits[r.i] !== undefined && edits[r.i] !== r.text;
                  const id = `dub-line-${r.i}`;
                  return (
                    <li key={r.i} className="grid gap-2 rounded-md bg-cyber-card p-2 sm:grid-cols-2">
                      <div className="text-sm">
                        <div className="mb-0.5 text-[11px] uppercase tracking-wide text-cyber-muted">
                          {n + 1}. {r.speaker || t("finish.dub.narration")}
                        </div>
                        <p className="text-white/80">{originalAt.get(r.i) ?? "—"}</p>
                      </div>
                      <div>
                        <label htmlFor={id} className="sr-only">
                          {t("finish.dub.lineLabel", { n: n + 1, lang: langName(opened.language) })}
                        </label>
                        <textarea
                          id={id}
                          dir="auto"
                          rows={Math.min(6, Math.max(2, Math.ceil(value.length / 48)))}
                          value={value}
                          maxLength={1500}
                          onChange={(e) => setLine(r.i, e.target.value.replace(/[\r\n]+/g, " "))}
                          className={`${field} resize-y ${isChanged ? "border-neon-purple" : ""} ${value.trim() === "" ? "border-danger" : ""}`}
                        />
                        {isChanged && (
                          <button type="button" onClick={() => setLine(r.i, undefined)} className={`mt-1 text-xs text-electric-blue underline ${ring}`}>
                            {t("finish.dub.undoLine")}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
              <p className="text-xs text-cyber-muted">
                {t("finish.dub.reviewCount", { lines: rows.length, changed })} {t("finish.dub.hiddenParts")}
              </p>

              <div className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm">
                <div className="mb-1 font-medium text-white">{t("finish.dub.beforeTitle")}</div>
                <ul className="list-disc space-y-1 pl-5 text-cyber-muted">
                  <li>{t("finish.dub.before.newFilm", { lang: langName(opened.language), title: dubTitle })}</li>
                  <li>{t(info?.film.animated ? "finish.dub.before.picturesAnimated" : "finish.dub.before.pictures")}</li>
                  {info?.film.animated && left !== null && (
                    <li className={left === 0 ? "text-warning" : undefined}>
                      {left === "unlimited"
                        ? t("finish.dub.before.allowanceUnlimited")
                        : left === 0
                          ? t("finish.dub.before.allowanceNone")
                          : t("finish.dub.before.allowance", { s: left })}
                    </li>
                  )}
                  <li>{t("finish.dub.before.time")}</li>
                  <li>{t("finish.dub.before.notOffered")}</li>
                </ul>
              </div>

              {emptied && <p className="text-sm text-danger">{t("finish.dub.emptyLine")}</p>}
              <button type="button" onClick={make} disabled={making || emptied || (info ? !info.paid : false)} className={primary}>
                {making ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
                {t("finish.dub.make", { lang: langName(opened.language) })}
              </button>
            </div>
          )}

          {dubs.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-sm font-semibold text-white">{t("finish.dub.dubsTitle")}</h4>
              <ul className="space-y-2">
                {dubs.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2 text-white">
                      {c.status === "ready" ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                      ) : c.status === "failed" ? (
                        <XCircle className="h-4 w-4 shrink-0 text-danger" />
                      ) : (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-electric-blue" />
                      )}
                      <span className="truncate">{c.title}</span>
                    </span>
                    <span className="flex items-center gap-3 text-xs text-cyber-muted">
                      {t(
                        c.status === "ready"
                          ? "finish.dub.dub.ready"
                          : c.status === "failed"
                            ? "finish.dub.dub.failed"
                            : c.status === "rendering"
                              ? "finish.dub.dub.rendering"
                              : "finish.dub.dub.queued"
                      )}
                      <a href="#Clips" className={`text-electric-blue underline ${ring}`}>
                        {t("finish.dub.openLibrary")}
                      </a>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
