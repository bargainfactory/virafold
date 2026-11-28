"use client";

import { Monitor } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

/**
 * "For best results on your computer" — shown on every finishing tool so a
 * customer knows, before starting, what their side needs. `items` are
 * translation keys; `where` says where the work runs.
 */
export default function NeedsBox({ where, items }: { where: "server" | "yours" | "both"; items: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg border border-cyber-border bg-cyber-dark/60 p-3 text-xs text-cyber-muted">
      <div className="mb-1 flex flex-wrap items-center gap-2 font-medium text-white/90">
        <Monitor className="h-3.5 w-3.5" />
        {t("finish.needsTitle")}
        <span className="rounded bg-cyber-card px-1.5 py-0.5 text-[10px] font-normal text-cyber-muted">
          {t(`finish.where.${where}`)}
        </span>
      </div>
      <ul className="list-disc space-y-0.5 pl-5">
        {items.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
    </div>
  );
}
