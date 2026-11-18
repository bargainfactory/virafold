"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { track } from "@/lib/track";
import { CARDS, type GlanceCard } from "@/components/services-glance";

/**
 * "Everything the studio makes" as a fixed rail in the empty left gutter of
 * wide screens (>= 1760px, where the gutter beside the 1280px content column
 * is wide enough). Same vignette cards as the hero grid, grouped, with the
 * photo studio broken out into its six products. Hidden on app pages.
 */

const HIDE_PREFIXES = ["/dashboard", "/admin", "/approve", "/login", "/signup", "/forgot", "/reset", "/a/", "/c/", "/e/", "/open", "/kit"];

const byName = (n: string) => CARDS.find((c) => c.name === n);

const PHOTO: GlanceCard[] = [
  {
    name: "Photo restoration",
    desc: "Old photos repaired, same face",
    href: "/restore",
    vignette: (
      <div className="relative w-12 h-10 rounded-md overflow-hidden border border-amber-400/50">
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
  {
    name: "Headshots",
    desc: "Four studio styles from one photo",
    href: "/restore",
    vignette: (
      <div className="w-12 h-10 grid grid-cols-2 gap-[2px]">
        {["bg-slate-500/40", "bg-sky-400/30", "bg-violet-400/30", "bg-amber-400/30"].map((bg) => (
          <div key={bg} className={`relative rounded-sm overflow-hidden ${bg}`}>
            <span className="absolute left-1/2 top-[18%] -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-foreground/70" />
            <span className="absolute left-1/2 bottom-0 -translate-x-1/2 w-3.5 h-1.5 rounded-t-full bg-foreground/50" />
          </div>
        ))}
      </div>
    ),
  },
  {
    name: "Passport & visa photos",
    desc: "The right size for your country",
    href: "/passport-photo",
    vignette: (
      <div className="relative w-9 h-11 rounded-sm bg-slate-100/90 border-2 border-cyber-border">
        <span className="absolute left-1/2 top-[18%] -translate-x-1/2 w-3.5 h-4.5 rounded-full bg-slate-500/70" />
        <span className="absolute left-1/2 bottom-0 -translate-x-1/2 w-6 h-2.5 rounded-t-full bg-slate-500/70" />
        <span className="absolute inset-x-1 top-[12%] h-px border-t border-dashed border-emerald-500/80" />
      </div>
    ),
  },
  {
    name: "Family archive",
    desc: "A whole album restored at once",
    href: "/family-archive",
    vignette: (
      <div className="relative w-12 h-10">
        <div className="absolute left-0 top-1.5 w-8 h-7 rounded-sm bg-amber-200/20 border border-amber-300/40 rotate-[-10deg]" />
        <div className="absolute left-2 top-1 w-8 h-7 rounded-sm bg-amber-200/25 border border-amber-300/50 rotate-[3deg]" />
        <div className="absolute left-4 top-0 w-8 h-7 rounded-sm bg-amber-100/30 border border-amber-300/70 rotate-[10deg]" />
      </div>
    ),
  },
  {
    name: "Photo → video",
    desc: "An old photo that softly moves",
    href: "/photo-to-video",
    vignette: (
      <div className="relative w-12 h-10 rounded-md overflow-hidden border border-cyber-border">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/showcase/restore-after.jpg" alt="" className="absolute inset-0 w-full h-full object-cover opacity-70" loading="lazy" />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-black/60 flex items-center justify-center">
          <span className="ml-0.5 w-0 h-0 border-l-[6px] border-l-white/90 border-y-[4px] border-y-transparent" />
        </div>
      </div>
    ),
  },
  {
    name: "Event gallery",
    desc: "Guests find their photos by selfie",
    href: "/event-gallery",
    vignette: (
      <div className="w-12 h-10 grid grid-cols-3 gap-[2px]">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={`rounded-[2px] ${i === 4 ? "bg-emerald-400/70 ring-1 ring-emerald-300" : "bg-foreground/15"}`} />
        ))}
      </div>
    ),
  },
];

export const GROUPS: { title: string; cards: GlanceCard[] }[] = [
  { title: "Video", cards: [byName("Viral clips"), byName("Script → video")].filter(Boolean) as GlanceCard[] },
  { title: "Posts", cards: [byName("Carousels"), byName("Newsletters"), byName("Threads")].filter(Boolean) as GlanceCard[] },
  { title: "Audits", cards: [byName("Channel audit"), byName("Website audit")].filter(Boolean) as GlanceCard[] },
  { title: "Photo studio", cards: PHOTO },
];

export default function SideRail() {
  const pathname = usePathname() ?? "/";
  if (HIDE_PREFIXES.some((p) => pathname === p.replace(/\/$/, "") || pathname.startsWith(p.endsWith("/") ? p : `${p}/`))) {
    return null;
  }
  // "#audit" lives on the home page; elsewhere it must point there.
  const fix = (href: string) => (href.startsWith("#") && pathname !== "/" ? `/${href}` : href);

  return (
    <aside
      aria-label="Everything the studio makes"
      className="hidden min-[1760px]:flex flex-col fixed left-4 top-20 bottom-3 w-[220px] min-[1920px]:w-[264px] z-40 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]"
    >
      <p className="text-[11px] uppercase tracking-widest text-cyber-muted mb-2 px-1">Everything the studio makes</p>
      <div className="flex flex-col gap-3">
        {GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <p className="text-[10px] uppercase tracking-wider text-cyber-muted/70 mb-1 px-1">{g.title}</p>
            <div className="flex flex-col gap-1">
              {g.cards.map((c) => (
                <Link
                  key={c.name}
                  href={fix(c.href)}
                  onClick={() => track("rail_card", { card: c.name })}
                  aria-current={pathname === c.href ? "page" : undefined}
                  className={`flex items-center gap-2.5 rounded-xl bg-cyber-card/60 border transition-colors px-2 py-1.5 text-left hover:border-neon-purple/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple/60 ${
                    pathname === c.href ? "border-neon-purple/60" : "border-cyber-border"
                  }`}
                >
                  <span className="shrink-0 w-14 flex justify-center scale-[0.8] origin-center -my-1">{c.vignette}</span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-foreground leading-tight">{c.name}</span>
                    <span className="block text-[11px] text-cyber-muted leading-tight mt-0.5">{c.desc}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </aside>
  );
}
