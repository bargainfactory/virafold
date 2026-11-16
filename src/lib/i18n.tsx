"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from "react";
import { en } from "./translations/en";

export { locales, type Locale, type LocaleInfo } from "./locales";
import { locales, type Locale } from "./locales";

type TranslationDict = Record<string, string>;
type AllTranslations = Partial<Record<string, TranslationDict>>;

// Per-locale lazy loading: the old combined bundle shipped ~1.5MB of all 19
// dictionaries to every visitor; now only the active locale's chunk downloads
// (English is already in the main bundle and never fetches anything).
const dictCache: AllTranslations = { en };

async function loadLocale(code: Locale): Promise<TranslationDict> {
  const cached = dictCache[code];
  if (cached) return cached;
  const mod = (await import(`./translations/${code}`)) as Record<string, TranslationDict>;
  // Each locale file exports its dict under its own name (zh-TW → zhTW).
  const dict = mod[code.replace("-", "")] ?? Object.values(mod)[0];
  dictCache[code] = dict;
  return dict;
}

interface I18nContextValue {
  locale: Locale;
  dir: "ltr" | "rtl";
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function useTranslation() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useTranslation must be used within I18nProvider");
  return ctx;
}

export function I18nProvider({
  children,
  initialLocale,
  initialDict,
}: {
  children: ReactNode;
  /** Locale forced by a locale-routed page (e.g. /es) — makes SSR emit that
   *  language so search engines index all 19 localized surfaces. */
  initialLocale?: Locale;
  /** That locale's dictionary, statically imported server-side. */
  initialDict?: TranslationDict;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale ?? "en");
  const [translations, setTranslations] = useState<AllTranslations>(() =>
    initialLocale && initialDict ? { en, [initialLocale]: initialDict } : { en }
  );

  useEffect(() => {
    const saved = localStorage.getItem("ef_locale") as Locale | null;
    if (!saved || saved === locale || !locales.some((l) => l.code === saved)) return;
    // Switch only after the dictionary arrives — no raw-key flash. Applied in
    // the async callback so React doesn't flag a cascading-render setState.
    loadLocale(saved)
      .then((dict) => {
        setTranslations((prev) => ({ ...prev, [saved]: dict }));
        setLocaleState(saved);
      })
      // A stale chunk URL after a redeploy must not kill the switcher —
      // switch anyway and let t() fall back to English until a reload.
      .catch(() => setLocaleState(saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // The root-layout provider (no initialLocale, still at "en") must not
    // clobber the lang/dir a nested locale-routed provider already applied —
    // child effects run first, so without this guard /ar ends up LTR.
    if (!initialLocale && locale === "en" && document.documentElement.lang !== "en") return;
    const info = locales.find((l) => l.code === locale);
    if (info) {
      document.documentElement.dir = info.dir;
      document.documentElement.lang = locale;
    }
  }, [locale, initialLocale]);

  const setLocale = useCallback((l: Locale) => {
    localStorage.setItem("ef_locale", l);
    loadLocale(l)
      .then((dict) => {
        setTranslations((prev) => ({ ...prev, [l]: dict }));
        setLocaleState(l);
      })
      .catch(() => setLocaleState(l));
  }, []);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>): string => {
      // English ships statically so server-side rendering (and the first client
      // paint) emits real copy instead of raw keys — crawlers and LLM bots that
      // never execute JS see the actual content. The other 18 locales still
      // lazy-load and take over once hydrated.
      let value =
        translations?.[locale]?.[key] ||
        translations?.en?.[key] ||
        en[key] ||
        key;
      if (params) {
        // split/join, not replace(): a title containing "$&" or "$1" is text,
        // not a replacement pattern, and a placeholder may occur twice.
        Object.entries(params).forEach(([k, v]) => {
          value = value.split(`{${k}}`).join(String(v));
        });
      }
      return value;
    },
    [locale, translations]
  );

  const info = locales.find((l) => l.code === locale);

  return (
    <I18nContext.Provider value={{ locale, dir: info?.dir || "ltr", setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}
