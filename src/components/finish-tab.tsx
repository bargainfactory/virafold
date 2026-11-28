"use client";

import { useState } from "react";
import { Captions, Languages, Music, ScanSearch, Smartphone, Sparkles, type LucideIcon } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import SharpenTool from "@/components/finish/sharpen";
import DubTool from "@/components/finish/dub";
import ShortsTool from "@/components/finish/shorts";
import ThumbnailTool from "@/components/finish/thumbnail";
import MelodiesTool from "@/components/finish/melodies";
import QualityTool from "@/components/finish/quality";

type Key = "shorts" | "dub" | "sharpen" | "thumbnail" | "melodies" | "quality";
const TOOLS: { key: Key; icon: LucideIcon; Comp: () => React.ReactNode }[] = [
  { key: "shorts", icon: Smartphone, Comp: ShortsTool },
  { key: "dub", icon: Languages, Comp: DubTool },
  { key: "sharpen", icon: Sparkles, Comp: SharpenTool },
  { key: "thumbnail", icon: Captions, Comp: ThumbnailTool },
  { key: "melodies", icon: Music, Comp: MelodiesTool },
  { key: "quality", icon: ScanSearch, Comp: QualityTool },
];

/** Finishing tools: six things to do with a video that is already made. */
export default function FinishTab() {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Key>("shorts");
  const Active = TOOLS.find((x) => x.key === open)!.Comp;
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-white">{t("finish.title")}</h2>
        <p className="text-sm text-cyber-muted">{t("finish.subtitle")}</p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {TOOLS.map(({ key, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setOpen(key)}
            aria-pressed={open === key}
            className={`rounded-xl border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric-blue ${
              open === key ? "border-neon-purple bg-cyber-card" : "border-cyber-border bg-cyber-dark hover:bg-cyber-card"
            }`}
          >
            <Icon className="mb-1 h-4 w-4 text-electric-blue" />
            <div className="text-sm font-medium text-white">{t(`finish.${key}.name`)}</div>
            <div className="text-xs text-cyber-muted">{t(`finish.${key}.blurb`)}</div>
          </button>
        ))}
      </div>
      <div className="rounded-xl border border-cyber-border bg-cyber-card p-4">
        <Active />
      </div>
    </div>
  );
}
