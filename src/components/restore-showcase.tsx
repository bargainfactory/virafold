"use client";

import { useState } from "react";
import Link from "next/link";
import { BadgeCheck, ShieldCheck } from "lucide-react";
import { track } from "@/lib/track";

/**
 * The landing page's one hands-on moment: a real before/after from the live
 * restoration pipeline (certified at likeness 92/100 by the fidelity gate —
 * a pipeline validation image, labeled as such, not a customer photo).
 */
export default function RestoreShowcase() {
  const [slider, setSlider] = useState(50);

  return (
    <section className="py-20 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl mx-auto grid lg:grid-cols-2 gap-10 items-center">
        <div className="max-w-md mx-auto lg:mx-0 w-full">
          <div className="relative rounded-2xl overflow-hidden border border-amber-400/30 select-none">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/showcase/restore-after.jpg" alt="Restored photo" className="w-full block" draggable={false} />
            <div className="absolute inset-0 overflow-hidden" style={{ width: `${slider}%` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/showcase/restore-before.jpg"
                alt="Damaged original"
                className="max-w-none block"
                draggable={false}
                style={{ width: `${10000 / slider}%` }}
              />
            </div>
            <div className="absolute top-0 bottom-0 w-[2px] bg-amber-400" style={{ left: `${slider}%` }} />
            <span className="absolute top-2 left-2 text-[11px] px-2 py-0.5 rounded bg-black/60 text-white">BEFORE</span>
            <span className="absolute top-2 right-2 text-[11px] px-2 py-0.5 rounded bg-black/60 text-white">AFTER</span>
          </div>
          <input
            type="range"
            min={5}
            max={95}
            value={slider}
            onChange={(e) => setSlider(Number(e.target.value))}
            className="w-full mt-3 accent-amber-400"
            aria-label="Drag to compare the damaged photo with its restoration"
          />
          <p className="mt-1 text-xs text-cyber-muted text-center">
            Pipeline validation image, restored by the live engine · certified likeness 92/100
          </p>
        </div>

        <div className="text-center lg:text-left">
          <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-4">
            <ShieldCheck className="w-3.5 h-3.5" /> New: faithful photo restoration
          </p>
          <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight mb-4 [text-wrap:balance]">
            Repair the photo. <span className="text-amber-300">Keep the person.</span>
          </h2>
          <p className="text-cyber-muted mb-5 max-w-lg mx-auto lg:mx-0">
            Every restoration — and every professional headshot — is independently compared
            against your original and scored for likeness before you ever see it. Below
            90/100, it isn&apos;t delivered and you aren&apos;t charged.
          </p>
          <ul className="text-sm text-cyber-muted space-y-1.5 mb-6 max-w-md mx-auto lg:mx-0 text-left">
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" /> Likeness score printed on every delivery</li>
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" /> Untouched original + signed fidelity record included</li>
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" /> First one free with your account</li>
          </ul>
          <Link
            href="/restore"
            onClick={() => track("landing_restore_cta")}
            className="inline-block px-7 py-3 rounded-full bg-gradient-to-r from-amber-500 to-neon-purple text-white font-medium hover:brightness-110 transition-all"
          >
            Restore a photo free
          </Link>
        </div>
      </div>
    </section>
  );
}
