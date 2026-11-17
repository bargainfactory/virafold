/**
 * Server-rendered pieces shared by /passport-photo and its country pages:
 * sibling links, FAQ rendering and JSON-LD helpers.
 */

import Link from "next/link";
import { PASSPORT_SPECS, printLabel, digitalLabel, specTitle, type PassportSpec } from "@/lib/photo/passport-specs";

export const SITE = "https://virafold.ai";
export const PRICE = "14.99";

export const SIBLINGS = [
  { href: "/restore", name: "Photo restoration", desc: "Repair torn, faded or stained photos, with a likeness check on every face." },
  { href: "/family-archive", name: "Family archive", desc: "Restore a whole album at once, with captions and a private link for relatives." },
  { href: "/photo-to-video", name: "Photo to video", desc: "Gentle motion for an old photo, or bring a new one to life." },
  { href: "/event-gallery", name: "Event gallery", desc: "Guests find their own photos with a selfie, matched on their phone." },
];

export interface QA {
  q: string;
  a: string;
}

export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

export function faqSchema(faq: QA[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}

export function serviceSchema(opts: { name: string; description: string; url: string; area?: string }) {
  return {
    "@context": "https://schema.org",
    "@type": "Service",
    name: opts.name,
    serviceType: "Passport and visa photo",
    description: opts.description,
    url: opts.url,
    provider: { "@type": "Organization", name: "Virafold", url: SITE },
    ...(opts.area ? { areaServed: opts.area } : {}),
    offers: {
      "@type": "Offer",
      price: PRICE,
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: opts.url,
      description: "One compliant digital photo file plus a printable 4 x 6 in sheet. Retakes are free until you buy.",
    },
  };
}

export function howToSchema(name: string, url: string, docName: string) {
  return {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name,
    url,
    totalTime: "PT5M",
    estimatedCost: { "@type": "MonetaryAmount", currency: "USD", value: PRICE },
    supply: [{ "@type": "HowToSupply", name: "A phone or computer with a camera, or an existing front-facing photo" }],
    step: [
      { "@type": "HowToStep", position: 1, name: "Choose the document", text: `Pick ${docName}. The size, head height, eye line and background colour are set for you.` },
      { "@type": "HowToStep", position: 2, name: "Take or upload a photo", text: "Stand facing a window against a plain light wall. Use the camera with live hints, or upload a front-facing photo." },
      { "@type": "HowToStep", position: 3, name: "Check, preview and download", text: "Fix anything the checklist flags, look at the free watermarked preview, then pay $14.99 to download the digital file and a 4 x 6 in print sheet." },
    ],
  };
}

export function breadcrumbSchema(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })),
  };
}

export function FaqList({ faq, title = "Questions people ask" }: { faq: QA[]; title?: string }) {
  return (
    <section className="px-4 pb-20" aria-labelledby="faq-h">
      <div className="max-w-3xl mx-auto">
        <h2 id="faq-h" className="text-2xl font-bold text-foreground text-center mb-8">{title}</h2>
        <div className="space-y-3">
          {faq.map((f) => (
            <details key={f.q} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5 group">
              <summary className="font-semibold text-foreground cursor-pointer list-none focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple rounded">
                {f.q}
              </summary>
              <p className="mt-2 text-sm text-cyber-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function SiblingLinks() {
  return (
    <section className="px-4 pb-16" aria-labelledby="more-h">
      <div className="max-w-4xl mx-auto">
        <h2 id="more-h" className="text-2xl font-bold text-foreground text-center mb-6">More for your photos</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          {SIBLINGS.map((m) => (
            <Link
              key={m.href}
              href={m.href}
              className="bg-cyber-card border border-neon-purple/30 hover:border-neon-purple/70 rounded-xl p-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
            >
              <h3 className="font-semibold text-foreground">{m.name}</h3>
              <p className="mt-1 text-sm text-cyber-muted">{m.desc}</p>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function badge(s: PassportSpec) {
  if (!s.sellable) return <span className="text-[10px] px-2 py-0.5 rounded-full border border-rose-400/30 text-rose-300 shrink-0">Studio only</span>;
  if (s.acceptance !== "accepted") return <span className="text-[10px] px-2 py-0.5 rounded-full border border-amber-400/30 text-amber-300 shrink-0">Read first</span>;
  return null;
}

/** Every document, grouped, linking to its own requirements page. */
export function CountryList({ exclude }: { exclude?: string }) {
  const sorted = [...PASSPORT_SPECS].filter((s) => s.key !== exclude).sort((a, b) => a.country.localeCompare(b.country));
  const groups: { title: string; items: PassportSpec[] }[] = [
    { title: "Passports", items: sorted.filter((s) => s.document === "passport") },
    { title: "Visas and e-visas", items: sorted.filter((s) => s.document !== "passport") },
  ];
  return (
    <div className="grid md:grid-cols-2 gap-6">
      {groups.map((g) => (
        <div key={g.title}>
          <h3 className="font-semibold text-foreground mb-3">{g.title}</h3>
          <ul className="space-y-1.5">
            {g.items.map((s) => (
              <li key={s.key}>
                <Link
                  href={`/passport-photo/${s.key}`}
                  className="flex items-center justify-between gap-3 bg-cyber-card border border-neon-purple/20 hover:border-neon-purple/60 rounded-lg px-3 py-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
                >
                  <span className="text-sm">
                    <span className="text-foreground">{specTitle(s)} photo</span>
                    <span className="block text-[11px] text-cyber-muted">{printLabel(s) ?? digitalLabel(s)}</span>
                  </span>
                  {badge(s)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
