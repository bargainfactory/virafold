"use client";

import { useEffect, useRef } from "react";

/**
 * The home page's moving background: one short film per product the studio
 * makes, scrubbed by the scroll bar. The page's whole scroll is divided into
 * thirteen equal stretches; inside a stretch, each step of scrolling moves
 * that product's film forward a frame, and the films cross-fade where two
 * stretches meet.
 *
 * It is decoration and behaves like it: it loads only after the page is idle,
 * only the film in view and its neighbours are fetched, and it does not run
 * at all on small screens, on a data-saving connection, or for visitors who
 * ask for reduced motion. A dark veil keeps the text above it readable.
 */

const FILMS = [
  "viral-clips",
  "script-to-video",
  "carousels",
  "newsletters",
  "threads",
  "channel-audit",
  "website-audit",
  "photo-restoration",
  "headshots",
  "passport-photos",
  "family-archive",
  "photo-to-video",
  "event-gallery",
];

export default function ScrollFilm() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (
      window.innerWidth < 1024 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      conn?.saveData
    )
      return;

    const vids = FILMS.map(() => {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.setAttribute("aria-hidden", "true");
      v.tabIndex = -1;
      v.className = "absolute inset-0 w-full h-full object-cover opacity-0 transition-opacity duration-500";
      el.appendChild(v);
      return v;
    });
    const load = (i: number) => {
      const v = vids[i];
      if (v && !v.src) v.src = `/media/products/${FILMS[i]}.mp4`;
    };

    let want = 0; // where the scroll bar says we are, 0..FILMS.length
    let at = 0; // where the picture is, easing toward `want`
    let raf = 0;
    let alive = true;

    const read = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      want = p * FILMS.length * 0.9999;
    };
    const frame = () => {
      if (!alive) return;
      at += (want - at) * 0.16;
      if (Math.abs(want - at) < 0.0005) at = want;
      const i = Math.min(FILMS.length - 1, Math.floor(at));
      load(i);
      load(i + 1);
      load(i - 1);
      vids.forEach((v, k) => v.classList.toggle("opacity-100", k === i));
      const v = vids[i];
      if (v.readyState >= 1 && v.duration) {
        const t = (at - i) * (v.duration - 0.06);
        if (Math.abs(v.currentTime - t) > 0.02) v.currentTime = t;
      }
      raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (!alive) return;
      el.classList.remove("opacity-0");
      read();
      at = want;
      window.addEventListener("scroll", read, { passive: true });
      window.addEventListener("resize", read);
      raf = requestAnimationFrame(frame);
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    const timer = typeof ric === "function" ? 0 : window.setTimeout(start, 1200);
    if (typeof ric === "function") ric(start, { timeout: 2500 });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
      vids.forEach((v) => {
        v.removeAttribute("src");
        v.load();
        v.remove();
      });
    };
  }, []);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div ref={host} className="absolute inset-0 opacity-0 transition-opacity duration-1000" />
      {/* The veil: the films are a mood behind the page, never competition for its words. */}
      <div className="absolute inset-0 bg-background/80" />
      <div className="absolute inset-0 bg-gradient-to-b from-background/60 via-transparent to-background/70" />
    </div>
  );
}
