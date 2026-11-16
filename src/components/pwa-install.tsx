"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Download, X, Share, SquarePlus, MonitorDown, CheckCircle2, Loader2 } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import {
  INSTALLABLE_EVENT,
  INSTALLED_EVENT,
  type InstallPromptEvent,
  type InstallStore,
} from "@/lib/pwa-early";

/* One install surface for every platform:
 * - Chromium (Android/Windows/macOS/Linux): the browser's install offer is
 *   caught at the top of the document (see lib/pwa-early.ts) and the click
 *   fires the native install dialog.
 * - iOS/iPadOS: no install API exists, so the click opens a two-step
 *   "Share → Add to Home Screen" guide.
 * - Other browsers, or Chromium when it makes no offer (the app is already
 *   installed, a private window): a short guide that says which it is.
 * - Inside the installed app (standalone display-mode): the button hides.
 */

/** The parked install offer. The inline script normally creates it; this is
 *  the same object either way, so nothing is lost if the script did not run. */
function store(): InstallStore {
  if (!window.__vfInstall) window.__vfInstall = { event: null, installed: false };
  return window.__vfInstall;
}

// Belt and braces: if the inline script is ever missing, still catch an offer
// that arrives after this module has loaded.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    const s = store();
    if (s.event === e) return; // the inline script already parked this one
    e.preventDefault();
    s.event = e as InstallPromptEvent;
    window.dispatchEvent(new Event(INSTALLABLE_EVENT));
  });
}

const isStandalone = () =>
  typeof window !== "undefined" &&
  (window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true);

const isIos = () =>
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    // iPadOS 13+ masquerades as macOS but is touch-first.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** Browsers that install through `beforeinstallprompt` (Chrome, Edge, Brave, Samsung…). */
const canOfferInstall = () => typeof window !== "undefined" && "onbeforeinstallprompt" in window;

const isMacSafari = () =>
  typeof navigator !== "undefined" &&
  /Safari\//.test(navigator.userAgent) &&
  !/Chrome\/|Chromium\/|Edg\/|OPR\/|CriOS|FxiOS/.test(navigator.userAgent) &&
  /Macintosh/.test(navigator.userAgent);

/** Ask the browser whether this site is already installed as an app here.
 *  Only some browsers can say (it needs the manifest's related_applications);
 *  "don't know" counts as no. */
async function alreadyInstalledHere(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      getInstalledRelatedApps?: () => Promise<{ platform: string }[]>;
    };
    if (!nav.getInstalledRelatedApps) return false;
    return (await nav.getInstalledRelatedApps()).some((a) => a.platform === "webapp");
  } catch {
    return false;
  }
}

/** How long after a click an install dialog may still be opened by it. Chrome
 *  honours a user gesture for about five seconds; stay well inside that. */
const GESTURE_MS = 3000;
/** Past this point in a page's life the browser is not going to make an offer
 *  it has not made yet (a first visit takes up to ~10s: it waits to see the
 *  service worker). */
const OFFER_EXPECTED_MS = 12000;

/* What the button needs to know about the browser, read straight from the
 * page rather than copied into component state: as one number, so React can
 * tell two readings apart. On the server it is 0 - nothing renders. */
const IN_BROWSER = 1;
const OFFER_PARKED = 2;
const INSTALLED_NOW = 4;
const INSIDE_APP = 8;
const readBrowser = () => {
  const s = store();
  return IN_BROWSER | (s.event ? OFFER_PARKED : 0) | (s.installed ? INSTALLED_NOW : 0) | (isStandalone() ? INSIDE_APP : 0);
};
const readServer = () => 0;
const CHANGES = [INSTALLABLE_EVENT, INSTALLED_EVENT, "appinstalled"];
const watchBrowser = (onChange: () => void) => {
  for (const n of CHANGES) window.addEventListener(n, onChange);
  return () => {
    for (const n of CHANGES) window.removeEventListener(n, onChange);
  };
};
/** The parked offer was taken or the app got installed: every button re-reads. */
const announce = () => window.dispatchEvent(new Event(INSTALLABLE_EVENT));

/** Resolves true as soon as an offer is parked, false after `ms`. */
function waitForOffer(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (store().event) return resolve(true);
    const done = (ok: boolean) => {
      window.removeEventListener(INSTALLABLE_EVENT, onOffer);
      clearTimeout(timer);
      resolve(ok);
    };
    // the same event also says "the offer was taken": only a parked offer counts
    const onOffer = () => {
      if (store().event) done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    window.addEventListener(INSTALLABLE_EVENT, onOffer);
  });
}

/** Invisible: registers the service worker once per page load. Mounted in the
 *  root layout so the dashboard gets it too. (The inline script at the top of
 *  the document registers it first; this is the same registration.) */
export function PwaRegister() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return null;
}

/** The visible top-left "Get the app" icon button. `compact` renders just the
 *  icon (for tight headers); otherwise icon + label on sm+ screens. */
export default function PwaInstallButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [guideOpen, setGuideOpen] = useState(false);
  /** A click is waiting for an offer that is about to arrive. */
  const [busy, setBusy] = useState(false);
  /** The browser says the app is already installed on this device. */
  const [already, setAlready] = useState(false);
  const browser = useSyncExternalStore(watchBrowser, readBrowser, readServer);
  /** The browser has made an offer: a click opens its install dialog. */
  const ready = (browser & OFFER_PARKED) !== 0;
  const installed = (browser & INSTALLED_NOW) !== 0;
  // Render only in the browser, and never inside the installed app itself.
  const show = (browser & IN_BROWSER) !== 0 && (browser & INSIDE_APP) === 0;

  useEffect(() => {
    let alive = true;
    alreadyInstalledHere().then((yes) => {
      if (alive && yes) setAlready(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  /** Open the browser's own install dialog with the parked offer. */
  const prompt = useCallback(async (): Promise<boolean> => {
    const s = store();
    const offer = s.event;
    if (!offer) return false;
    // An offer can be used once. If the dialog is dismissed the browser makes
    // a new one, which is parked like the first.
    s.event = null;
    announce();
    try {
      await offer.prompt();
      const { outcome } = await offer.userChoice;
      if (outcome === "accepted") {
        s.installed = true;
        announce();
        setGuideOpen(false);
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  const click = useCallback(async () => {
    if (await prompt()) return;
    // No offer yet. Early in a page's life one may be a moment away: hold the
    // click for it rather than send someone who is about to be able to install
    // to written instructions. Not when the app is known to be installed, and
    // not later on, when no offer is coming.
    if (canOfferInstall() && !already && performance.now() < OFFER_EXPECTED_MS) {
      setBusy(true);
      const arrived = await waitForOffer(GESTURE_MS);
      setBusy(false);
      if (arrived && (await prompt())) return;
    }
    setGuideOpen(true);
  }, [prompt, already]);

  if (!show || installed) return null;

  const state = busy ? "waiting" : ready ? "ready" : already ? "installed" : "guide";

  return (
    <>
      {/* App-store-style badge: the real app icon sells the install. */}
      <button
        onClick={click}
        disabled={busy}
        data-install-state={state}
        title={t("pwa.getApp")}
        aria-label={t("pwa.getApp")}
        className={`group flex items-center rounded-xl border border-cyber-border bg-cyber-card/70 hover:border-electric-blue/70 hover:shadow-[0_0_18px_rgba(59,130,246,0.25)] transition-all disabled:opacity-70 ${
          compact ? "p-1" : "gap-2 pl-1.5 pr-3 py-1.5"
        }`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/icons/icon-512-maskable.png"
          alt=""
          width={28}
          height={28}
          className="w-7 h-7 rounded-[7px] shadow-sm group-hover:scale-105 transition-transform"
        />
        {!compact && (
          <span className="hidden sm:flex flex-col items-start leading-tight text-left">
            <span className="text-[9px] uppercase tracking-wider text-cyber-muted">Virafold</span>
            <span className="text-xs font-semibold text-foreground flex items-center gap-1">
              {t("pwa.getApp")}
              {busy ? (
                <Loader2 className="w-3 h-3 text-electric-blue animate-spin" />
              ) : (
                <Download className="w-3 h-3 text-electric-blue" />
              )}
            </span>
          </span>
        )}
      </button>

      {guideOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={() => setGuideOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t("pwa.installTitle")}
              data-install-guide={ready ? "ready" : already ? "installed" : "steps"}
              className="w-full max-w-sm rounded-2xl border border-cyber-border bg-background p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/icons/icon-512-maskable.png"
                    alt=""
                    width={36}
                    height={36}
                    className="w-9 h-9 rounded-[9px] shadow"
                  />
                  <h3 className="text-base font-bold">{t("pwa.installTitle")}</h3>
                </div>
                <button
                  onClick={() => setGuideOpen(false)}
                  aria-label={t("pwa.close")}
                  className="p-1 text-cyber-muted hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {ready ? (
                // The offer arrived while this guide was open: one click installs.
                <button
                  onClick={prompt}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-electric-blue px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 transition-opacity"
                >
                  <Download className="w-4 h-4" />
                  {t("pwa.installNow")}
                </button>
              ) : isIos() ? (
                <ol className="space-y-3 text-sm text-cyber-muted">
                  <li className="flex items-start gap-2">
                    <Share className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.iosStep1")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <SquarePlus className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.iosStep2")}</span>
                  </li>
                </ol>
              ) : already ? (
                <p className="flex items-start gap-2 text-sm text-cyber-muted">
                  <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                  <span>{t("pwa.alreadyInstalled")}</span>
                </p>
              ) : canOfferInstall() ? (
                <ol className="space-y-3 text-sm text-cyber-muted">
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.maybeInstalled")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <MonitorDown className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.menuStep")}</span>
                  </li>
                </ol>
              ) : isMacSafari() ? (
                <p className="flex items-start gap-2 text-sm text-cyber-muted">
                  <MonitorDown className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                  <span>{t("pwa.safariMac")}</span>
                </p>
              ) : (
                <ol className="space-y-3 text-sm text-cyber-muted">
                  <li className="flex items-start gap-2">
                    <MonitorDown className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.desktopStep1")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Download className="w-4 h-4 mt-0.5 shrink-0 text-electric-blue" />
                    <span>{t("pwa.desktopStep2")}</span>
                  </li>
                </ol>
              )}
              <p className="mt-4 text-xs text-cyber-muted/80">{t("pwa.worksEverywhere")}</p>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
