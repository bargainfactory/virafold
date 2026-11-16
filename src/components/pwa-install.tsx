"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, X, Share, SquarePlus, MonitorDown } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

/* One install surface for every platform:
 * - Chromium (Android/Windows/macOS/Linux): captures `beforeinstallprompt`
 *   and fires the native install dialog on click.
 * - iOS/iPadOS Safari: no install API exists, so the click opens a two-step
 *   "Share → Add to Home Screen" guide.
 * - Other browsers (Firefox, desktop Safari): a short per-platform guide.
 * - Already installed (standalone display-mode): the button hides itself.
 */

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

// Captured at module level so the one-shot event survives route changes.
let deferredPrompt: BeforeInstallPromptEvent | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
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

/** Invisible: registers the service worker once per page load. Mounted in the
 *  root layout so the dashboard gets it too. */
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
  const [show, setShow] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    // Render only in the browser, and never inside the installed app itself.
    setShow(!isStandalone());
    const onInstalled = () => setInstalled(true);
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, []);

  const click = useCallback(async () => {
    if (deferredPrompt) {
      const p = deferredPrompt;
      deferredPrompt = null;
      await p.prompt();
      const { outcome } = await p.userChoice;
      if (outcome !== "accepted") deferredPrompt = p; // keep it for a retry
      return;
    }
    setGuideOpen(true);
  }, []);

  if (!show || installed) return null;

  return (
    <>
      {/* App-store-style badge: the real app icon sells the install. */}
      <button
        onClick={click}
        title={t("pwa.getApp")}
        aria-label={t("pwa.getApp")}
        className={`group flex items-center rounded-xl border border-cyber-border bg-cyber-card/70 hover:border-electric-blue/70 hover:shadow-[0_0_18px_rgba(59,130,246,0.25)] transition-all ${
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
              <Download className="w-3 h-3 text-electric-blue" />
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
              {isIos() ? (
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
