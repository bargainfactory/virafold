"use client";

import Link from "next/link";
import { track } from "@/lib/track";
import { GROUPS } from "@/components/side-rail";

/**
 * The compact "Everything the studio makes" for screens without the side rail
 * (< 1760px): one chip per offering — a tiny vignette and the name. Phones get a
 * single swipeable row that bleeds to the screen edges; wider screens wrap and
 * centre. Same list and order as the rail.
 */
export default function ServicesStrip() {
  const cards = GROUPS.flatMap((g) => g.cards);
  return (
    <nav aria-label="Everything the studio makes" className="min-[1760px]:hidden mt-8">
      <p className="text-[11px] uppercase tracking-widest text-cyber-muted mb-2.5">Everything the studio makes</p>
      <ul className="flex flex-nowrap sm:flex-wrap sm:justify-center gap-2 overflow-x-auto sm:overflow-visible -mx-4 px-4 sm:mx-0 sm:px-0 pb-1 snap-x snap-mandatory sm:snap-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {cards.map((c) => (
          <li key={c.name} className="shrink-0 snap-start">
            <Link
              href={c.href}
              onClick={() => track("strip_card", { card: c.name })}
              className="flex items-center gap-2 h-9 pl-1 pr-3 rounded-full bg-cyber-card/60 border border-cyber-border text-xs font-medium text-foreground whitespace-nowrap transition-colors hover:border-neon-purple/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple/60"
            >
              <span aria-hidden className="w-7 h-7 rounded-full bg-cyber-dark/70 flex items-center justify-center overflow-hidden">
                <span className="flex items-center justify-center scale-[0.45]">{c.vignette}</span>
              </span>
              {c.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
