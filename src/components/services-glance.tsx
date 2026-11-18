"use client";

import Link from "next/link";
import { track } from "@/lib/track";

/**
 * Every offering visible in the first screen, each with a suggestive visual —
 * not icons, but miniature vignettes of the deliverable itself (a captioned
 * short, a score ring, a real restored photo). Pure CSS/SVG + two tiny real
 * images, so the rail costs almost nothing to paint.
 */

const ring = (score: number) => {
  const r = 15, c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 40 40" className="w-10 h-10">
      <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="4" />
      <circle
        cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeWidth="4"
        strokeDasharray={`${(score / 100) * c} ${c}`} strokeLinecap="round"
        transform="rotate(-90 20 20)"
      />
      <text x="20" y="24" textAnchor="middle" fontSize="11" fill="currentColor" fontWeight="700">{score}</text>
    </svg>
  );
};

export type GlanceCard = { name: string; desc: string; href: string; vignette: React.ReactNode };

export const CARDS: GlanceCard[] = [
  {
    name: "Viral clips",
    desc: "Captioned 9:16 shorts from one video",
    href: "/create/youtube-shorts",
    vignette: (
      <div className="relative w-8 h-14 rounded-md bg-cyber-dark border border-electric-blue/40 overflow-hidden">
        <div className="absolute inset-x-1 top-2 h-4 rounded-sm bg-electric-blue/25" />
        <div className="absolute inset-x-1.5 bottom-4 h-1 rounded bg-foreground/80" />
        <div className="absolute inset-x-2.5 bottom-2 h-1 rounded bg-foreground/50" />
        <div className="absolute left-1/2 top-[38%] -translate-x-1/2 w-0 h-0 border-l-[7px] border-l-white/90 border-y-[5px] border-y-transparent" />
      </div>
    ),
  },
  {
    name: "Carousels",
    desc: "Swipeable slide decks for socials",
    href: "/create/carousel",
    vignette: (
      <div className="relative w-14 h-12">
        <div className="absolute left-0 top-2 w-9 h-9 rounded-md bg-cyber-dark border border-neon-purple/30 rotate-[-8deg]" />
        <div className="absolute left-3 top-1 w-9 h-9 rounded-md bg-cyber-dark border border-neon-purple/50 rotate-[4deg]" />
        <div className="absolute left-6 top-0 w-9 h-9 rounded-md bg-neon-purple/20 border border-neon-purple/70 flex items-center justify-center text-[9px] font-bold text-foreground">1/9</div>
      </div>
    ),
  },
  {
    name: "Newsletters",
    desc: "A full edition from every upload",
    href: "/create/newsletter",
    vignette: (
      <div className="w-14 h-12 rounded-md bg-cyber-dark border border-cyber-border p-1.5 flex flex-col gap-1">
        <div className="h-1.5 w-9 rounded bg-amber-400/80" />
        <div className="h-1 w-full rounded bg-foreground/40" />
        <div className="h-1 w-full rounded bg-foreground/30" />
        <div className="h-1 w-7 rounded bg-foreground/30" />
      </div>
    ),
  },
  {
    name: "Threads",
    desc: "Hook-first X threads, 8–10 posts",
    href: "/create/thread",
    vignette: (
      <div className="w-14 h-12 flex flex-col gap-1 items-start">
        <div className="px-2 py-1 rounded-lg rounded-bl-sm bg-sky-400/25 text-[8px] text-foreground leading-none">Hook ↓</div>
        <div className="px-2 py-1 rounded-lg rounded-bl-sm bg-cyber-dark border border-cyber-border text-[8px] text-cyber-muted leading-none">1/9</div>
        <div className="px-2 py-1 rounded-lg rounded-bl-sm bg-cyber-dark border border-cyber-border text-[8px] text-cyber-muted leading-none">2/9</div>
      </div>
    ),
  },
  {
    name: "Script → video",
    desc: "Type a script, get a finished video",
    href: "/product",
    vignette: (
      <div className="w-14 h-12 rounded-md bg-cyber-dark border border-cyber-border flex items-center justify-center gap-[2px] px-2">
        {[4, 9, 6, 12, 7, 14, 5, 10, 6].map((h, i) => (
          <span key={i} className="w-[3px] rounded bg-electric-blue/80" style={{ height: `${h * 2}px` }} />
        ))}
      </div>
    ),
  },
  {
    name: "Channel audit",
    desc: "Free virality report in 20 seconds",
    href: "#audit",
    vignette: <span className="text-emerald-400">{ring(87)}</span>,
  },
  {
    name: "Website audit",
    desc: "Written fixes for your whole site",
    href: "/site-audit",
    vignette: (
      <div className="w-14 h-12 rounded-md bg-cyber-dark border border-cyber-border overflow-hidden">
        <div className="h-3 bg-cyber-card border-b border-cyber-border flex items-center gap-[2px] px-1">
          <span className="w-1 h-1 rounded-full bg-rose-400/80" />
          <span className="w-1 h-1 rounded-full bg-amber-400/80" />
          <span className="w-1 h-1 rounded-full bg-emerald-400/80" />
        </div>
        <div className="p-1.5 flex flex-col gap-1">
          <div className="flex items-center gap-1"><span className="text-emerald-400 text-[8px] leading-none">✓</span><span className="h-1 w-8 rounded bg-foreground/40" /></div>
          <div className="flex items-center gap-1"><span className="text-emerald-400 text-[8px] leading-none">✓</span><span className="h-1 w-6 rounded bg-foreground/30" /></div>
        </div>
      </div>
    ),
  },
  {
    name: "Photo restore + headshots",
    desc: "Likeness-guaranteed, first one free",
    href: "/restore",
    vignette: (
      <div className="relative w-14 h-12 rounded-md overflow-hidden border border-amber-400/50">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/showcase/restore-after.jpg" alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" />
        <div className="absolute inset-y-0 left-0 w-1/2 overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/showcase/restore-before.jpg" alt="" className="absolute inset-0 w-[200%] max-w-none h-full object-cover" loading="lazy" />
        </div>
        <div className="absolute inset-y-0 left-1/2 w-[1.5px] bg-amber-400" />
      </div>
    ),
  },
];

export default function ServicesGlance() {
  return (
    <div className="mt-10">
      <p className="text-[11px] uppercase tracking-widest text-cyber-muted mb-3">
        Everything the studio makes
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 max-w-4xl mx-auto">
        {CARDS.map((c) => (
          <Link
            key={c.name}
            href={c.href}
            onClick={() => track("glance_card", { card: c.name })}
            className="group flex items-center gap-3 rounded-xl bg-cyber-card/60 border border-cyber-border hover:border-neon-purple/60 transition-colors p-2.5 text-left"
          >
            <span className="shrink-0">{c.vignette}</span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-foreground leading-tight">{c.name}</span>
              <span className="block text-[11px] text-cyber-muted leading-tight mt-0.5">{c.desc}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
