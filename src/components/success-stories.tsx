"use client";

import { motion } from "framer-motion";
import { Globe, Layers, Scissors, Gauge } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

/**
 * The capability band. The old version carried four invented testimonials
 * with invented metrics — directly under a section selling tamper-proof
 * provenance. Fabricated proof costs more trust than no proof: now every
 * number here is true of the product today, set in one quiet borderless row.
 */
export default function SuccessStories() {
  const { t } = useTranslation();

  const stats = [
    { icon: Layers, value: "30+", label: t("stories.statAssets") },
    { icon: Globe, value: "19", label: t("stories.statLanguages") },
    { icon: Scissors, value: "60s", label: t("stories.statClips") },
    { icon: Gauge, value: "20s", label: t("stories.statAudit") },
  ];

  return (
    <section id="success-stories" className="py-20 relative">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          className="text-center mb-10"
        >
          <p className="text-xs uppercase tracking-widest text-neon-purple mb-3">
            {t("stories.bandTitle")}
          </p>
          <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight [text-wrap:balance]">
            {t("stories.bandDesc")}
          </h2>
        </motion.div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-8 [font-variant-numeric:tabular-nums]">
          {stats.map((stat) => (
            <div key={stat.label} className="text-center">
              <stat.icon className="w-5 h-5 text-neon-purple mx-auto mb-2" />
              <p className="text-3xl font-bold text-foreground">{stat.value}</p>
              <p className="text-xs text-cyber-muted mt-1">{stat.label}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
