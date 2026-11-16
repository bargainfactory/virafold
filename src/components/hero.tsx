"use client";

import { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { BadgeCheck, Fingerprint, Play, ShieldCheck, Sparkles } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import DemoModal from "@/components/demo-modal";
import ServicesGlance from "@/components/services-glance";
import TransformationVisual from "@/components/transformation-visual";
import { track } from "@/lib/track";

/**
 * One-screen hero: promise → CTAs → honest trust chips → the recording-to-
 * assets transformation as immediate proof. The headline block is static
 * (no framer entrance) so the LCP element paints before hydration; the two
 * lead-gen teasers moved to their own section further down the page.
 */
export default function Hero() {
  const { t } = useTranslation();
  const [showDemo, setShowDemo] = useState(false);

  const chips = [
    { icon: BadgeCheck, label: t("hero.chip1") },
    { icon: ShieldCheck, label: t("hero.chip2") },
    { icon: Fingerprint, label: t("hero.chip3") },
  ];

  return (
    <section className="relative pt-28 pb-12 lg:pt-32 overflow-hidden">
      <div className="absolute inset-0">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-neon-purple/10 rounded-full blur-[128px]" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-electric-blue/10 rounded-full blur-[128px]" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_0%,var(--color-background)_70%)]" />
      </div>

      <div className="relative max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        {/* Static block: this is the LCP — it must not wait for JS. */}
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-neon-purple/10 border border-neon-purple/20 text-neon-purple text-sm mb-6">
            <Sparkles className="w-3.5 h-3.5" />
            {t("hero.badge")}
          </div>

          <h1 className="text-5xl sm:text-6xl lg:text-7xl font-extrabold tracking-tight leading-[1.05] mb-5 max-w-4xl mx-auto [text-wrap:balance]">
            {t("hero.title1")}{" "}
            <span className="gradient-text">{t("hero.title2")}</span>
            <br />
            {t("hero.title3")}
          </h1>
          <p className="text-lg text-cyber-muted max-w-2xl mx-auto mb-7">
            {t("hero.description")}
          </p>

          <div className="flex flex-wrap gap-4 justify-center">
            <Link
              href="/signup"
              onClick={() => track("cta_start_forging")}
              className="px-8 py-3.5 rounded-full bg-gradient-to-r from-neon-purple to-electric-blue text-white font-medium hover:opacity-90 transition-opacity"
            >
              {t("hero.cta1")}
            </Link>
            <button
              type="button"
              onClick={() => {
                track("cta_see_how");
                setShowDemo(true);
              }}
              className="px-8 py-3.5 rounded-full border border-cyber-border text-foreground hover:border-neon-purple/50 transition-colors flex items-center gap-2 cursor-pointer"
            >
              <Play className="w-4 h-4" />
              {t("hero.cta2")}
            </button>
          </div>

          {/* Honest trust chips — capabilities, not sample metrics */}
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 mt-5">
            {chips.map((c) => (
              <span
                key={c.label}
                className="flex items-center gap-1.5 text-xs text-cyber-muted"
              >
                <c.icon className="w-3.5 h-3.5 text-neon-purple" /> {c.label}
              </span>
            ))}
          </div>

          {/* Every offering at first glance, each as a miniature of the
              deliverable itself — the primary CTA above keeps hierarchy. */}
          <ServicesGlance />
        </div>

        {/* Show, don't tell: one recording → the month of content */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          className="mt-12"
        >
          <TransformationVisual />
        </motion.div>
      </div>

      <DemoModal open={showDemo} onClose={() => setShowDemo(false)} />
    </section>
  );
}
