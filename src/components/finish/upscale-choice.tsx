"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useApp } from "@/lib/context";
import { useTranslation } from "@/lib/i18n";

type Choice = "own_gpu" | "rent_gpu" | "hosted" | "keep720";
interface Option {
  id: Choice;
  available: boolean;
  provider?: string;
  estimate?: { usd: number; gpuHours: number; basis: string; filmSeconds: number };
}
interface Film {
  id: string;
  title: string;
  status: string;
  kind?: string;
}

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const field =
  "w-full rounded-lg border border-cyber-border bg-cyber-dark px-3 py-2 text-sm text-white focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue";
const quiet = `inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyber-border bg-cyber-dark px-3 py-1.5 text-xs text-white hover:bg-cyber-card disabled:opacity-50 ${ring}`;

/**
 * Build 47: what happens after each film is finished — the account's choice
 * (with a per-film override underneath). Plain words and the trade-offs:
 * speed, cost, and whether a graphics card is needed.
 */
export default function UpscaleChoice() {
  const { t } = useTranslation();
  const { addToast } = useApp();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/upscale")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setChoice(d.choice as Choice);
        setOptions((d.options ?? []) as Option[]);
      })
      .catch(() => {});
  }, []);

  async function save(next: Choice) {
    if (saving || next === choice) return;
    setSaving(true);
    try {
      const res = await fetch("/api/upscale", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: next }) });
      const d = (await res.json().catch(() => null)) as { choice?: Choice; error?: string } | null;
      if (!res.ok || !d?.choice) addToast(d?.error || t("finish.upscale.saveFailed"), "error");
      else {
        setChoice(d.choice);
        addToast(t("finish.upscale.saved"), "success");
      }
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    } finally {
      setSaving(false);
    }
  }

  // ── one film's own choice ──
  const [films, setFilms] = useState<Film[]>([]);
  const [filmId, setFilmId] = useState("");
  const [filmChoice, setFilmChoice] = useState<Choice | "">("");
  const [filmBusy, setFilmBusy] = useState(false);
  useEffect(() => {
    fetch("/api/clips")
      .then((r) => (r.ok ? r.json() : { clips: [] }))
      .then((d) => setFilms(((d.clips ?? []) as Film[]).filter((c) => c.kind === "script" && c.status !== "failed")))
      .catch(() => {});
  }, []);
  const picked = films.some((f) => f.id === filmId) ? filmId : (films[0]?.id ?? "");
  const loadFilm = useCallback((id: string) => {
    if (!id) return;
    fetch(`/api/clips/${id}/upscale`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setFilmChoice(((d?.film as Choice | null) ?? "") as Choice | ""))
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadFilm(picked);
  }, [picked, loadFilm]);

  async function saveFilm() {
    if (!picked || filmBusy) return;
    setFilmBusy(true);
    try {
      const res = await fetch(`/api/clips/${picked}/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice: filmChoice || null }),
      });
      const d = (await res.json().catch(() => null)) as { error?: string; sharpen?: { queued: boolean } } | null;
      if (!res.ok) addToast(d?.error || t("finish.upscale.saveFailed"), "error");
      else addToast(t(d?.sharpen?.queued ? "finish.upscale.film.queued" : "finish.upscale.saved"), "success");
    } catch {
      addToast(t("finish.sharpen.network"), "error");
    } finally {
      setFilmBusy(false);
    }
  }

  const priceLine = (o: Option) =>
    o.estimate
      ? t("finish.upscale.estimate", {
          usd: o.estimate.usd.toFixed(2),
          minutes: Math.round(o.estimate.filmSeconds / 60),
          hours: o.estimate.gpuHours,
          basis: o.estimate.basis,
        })
      : "";

  return (
    <section className="space-y-3 rounded-lg border border-cyber-border bg-cyber-dark/40 p-3" aria-labelledby="upscale-heading">
      <div>
        <h3 id="upscale-heading" className="text-base font-semibold text-white">
          {t("finish.upscale.heading")}
        </h3>
        <p className="text-sm text-cyber-muted">{t("finish.upscale.intro")}</p>
      </div>
      {choice === null ? (
        <p className="flex items-center gap-2 text-sm text-cyber-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("finish.sharpen.loading")}
        </p>
      ) : (
        <fieldset className="space-y-2" disabled={saving}>
          <legend className="sr-only">{t("finish.upscale.heading")}</legend>
          {options.map((o) => (
            <label
              key={o.id}
              className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${
                choice === o.id ? "border-neon-purple bg-cyber-card" : "border-cyber-border bg-cyber-dark"
              } ${o.available ? "cursor-pointer" : "opacity-60"}`}
            >
              <input
                type="radio"
                name="upscale-choice"
                value={o.id}
                checked={choice === o.id}
                disabled={!o.available}
                onChange={() => save(o.id)}
                className={`mt-1 accent-neon-purple ${ring}`}
              />
              <span className="space-y-1">
                <span className="block font-medium text-white">
                  {t(`finish.upscale.${o.id}.title`)}
                  {o.id === "keep720" && <span className="ml-2 text-xs font-normal text-cyber-muted">{t("finish.upscale.default")}</span>}
                </span>
                <span className="block text-cyber-muted">{t(`finish.upscale.${o.id}.what`)}</span>
                <span className="block text-xs text-cyber-muted">
                  <strong className="text-white/80">{t("finish.upscale.speed")}</strong> {t(`finish.upscale.${o.id}.speed`)}{" "}
                  <strong className="text-white/80">{t("finish.upscale.cost")}</strong> {t(`finish.upscale.${o.id}.cost`)} {priceLine(o)}{" "}
                  <strong className="text-white/80">{t("finish.upscale.card")}</strong> {t(`finish.upscale.${o.id}.card`)}
                </span>
                {!o.available && <span className="block text-xs text-warning">{t("finish.upscale.notSetUp")}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {films.length > 0 && (
        <div className="space-y-2 border-t border-cyber-border pt-3">
          <h4 className="text-sm font-semibold text-white">{t("finish.upscale.film.title")}</h4>
          <p className="text-xs text-cyber-muted">{t("finish.upscale.film.body")}</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <div>
              <label htmlFor="upscale-film" className="sr-only">
                {t("finish.pickVideo")}
              </label>
              <select id="upscale-film" value={picked} onChange={(e) => setFilmId(e.target.value)} className={field}>
                {films.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                    {f.status !== "ready" ? ` (${t("finish.upscale.film.notFinished")})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="upscale-film-choice" className="sr-only">
                {t("finish.upscale.heading")}
              </label>
              <select id="upscale-film-choice" value={filmChoice} onChange={(e) => setFilmChoice(e.target.value as Choice | "")} className={field}>
                <option value="">{t("finish.upscale.film.account")}</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id} disabled={!o.available}>
                    {t(`finish.upscale.${o.id}.title`)}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" onClick={saveFilm} disabled={filmBusy || !picked} className={quiet}>
              {filmBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("finish.upscale.film.save")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
