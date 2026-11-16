"use client";

import { useEffect, useState } from "react";
import { Gauge, Radar } from "lucide-react";
import AuditTeaser from "@/components/audit-teaser";
import WebsiteScoreTeaser from "@/components/website-score-teaser";

/**
 * The two instant-proof tools in ONE frame, tabbed — they used to stack inside
 * the hero as twin look-alike forms, splitting attention four ways before the
 * first scroll. One frame, one choice, further down the narrative.
 * (AuditTeaser owns id="audit", so /#audit deep links land here.)
 */
export default function ProofTools() {
  const [tab, setTab] = useState<"score" | "audit">("score");

  // /#audit deep links (advertised in llms.txt and campaigns) must both
  // scroll here AND reveal the audit tab — a hidden panel has no box to
  // scroll to, so the id lives on this always-visible section.
  useEffect(() => {
    const apply = () => {
      if (window.location.hash === "#audit") setTab("audit");
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, []);

  return (
    <section id="audit" className="py-16 px-4 sm:px-6 lg:px-8 scroll-mt-24">
      <div className="max-w-3xl mx-auto">
        <div className="flex justify-center mb-2">
          <div className="inline-flex rounded-full border border-cyber-border overflow-hidden">
            <button
              onClick={() => setTab("score")}
              aria-pressed={tab === "score"}
              className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium transition-colors ${
                tab === "score" ? "bg-neon-purple/15 text-foreground" : "text-cyber-muted hover:text-foreground"
              }`}
            >
              <Gauge className="w-4 h-4 text-neon-purple" /> Score my website
            </button>
            <button
              onClick={() => setTab("audit")}
              aria-pressed={tab === "audit"}
              className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium transition-colors ${
                tab === "audit" ? "bg-neon-purple/15 text-foreground" : "text-cyber-muted hover:text-foreground"
              }`}
            >
              <Radar className="w-4 h-4 text-neon-purple" /> Audit my channel
            </button>
          </div>
        </div>
        <div hidden={tab !== "score"}>
          <WebsiteScoreTeaser />
        </div>
        <div hidden={tab !== "audit"}>
          <AuditTeaser embedded />
        </div>
      </div>
    </section>
  );
}
