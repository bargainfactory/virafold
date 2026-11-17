import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, CheckCircle2, ExternalLink, Info } from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import PassportPhotoTool from "@/components/passport-photo-tool";
import {
  PASSPORT_SPECS,
  digitalLabel,
  fileLimitLabel,
  getSpec,
  headLabel,
  printLabel,
  sheetLayout,
  specTitle,
  type PassportSpec,
} from "@/lib/photo/passport-specs";
import {
  CountryList,
  FaqList,
  JsonLd,
  SITE,
  SiblingLinks,
  breadcrumbSchema,
  faqSchema,
  howToSchema,
  serviceSchema,
  type QA,
} from "../shared";

export const dynamicParams = false;

export function generateStaticParams() {
  return PASSPORT_SPECS.map((s) => ({ country: s.key }));
}

function eyeLabel(s: PassportSpec): string | null {
  const parts: string[] = [];
  if (s.eyeLineFromBottomMm) parts.push(`${s.eyeLineFromBottomMm[0]}-${s.eyeLineFromBottomMm[1]} mm`);
  if (s.eyeLineFromBottomPct) parts.push(`${s.eyeLineFromBottomPct[0]}-${s.eyeLineFromBottomPct[1]}% of the height`);
  return parts.length ? `${parts.join(", ")} from the bottom of the photo` : null;
}

function describe(s: PassportSpec): string {
  const size = printLabel(s);
  const dig = s.digital ? `${s.digital.widthPx} x ${s.digital.heightPx} px` : null;
  const bits = [size ? `${size} print` : null, dig ? `${dig} digital file` : null].filter(Boolean).join(", ");
  return `${specTitle(s)} photo size and requirements: ${bits}; head ${headLabel(s).split(",")[0]}; ${s.background.split(/[;,(]/)[0].toLowerCase().trim()} background. Make one at home with a selfie or upload: free preview, $14.99 download.`;
}

export async function generateMetadata({ params }: { params: Promise<{ country: string }> }): Promise<Metadata> {
  const { country } = await params;
  const s = getSpec(country);
  if (!s) return {};
  const title = `${specTitle(s)} photo size & requirements${printLabel(s) ? ` (${printLabel(s)!.split(" (")[0]})` : ""} | Virafold`;
  const description = describe(s).slice(0, 300);
  return {
    title,
    description,
    alternates: { canonical: `/passport-photo/${s.key}` },
    openGraph: { title: `${specTitle(s)} photo size & requirements`, description, url: `${SITE}/passport-photo/${s.key}`, type: "article", siteName: "Virafold" },
  };
}

const KEEP_LINE =
  "If your document's rules forbid any background change, use a plain white wall and choose 'Keep my background' — we then only crop and size.";

function faqFor(s: PassportSpec): QA[] {
  const t = specTitle(s);
  const size = printLabel(s);
  const out: QA[] = [];
  out.push({
    q: `What size is a ${t} photo?`,
    a: [
      size ? `The printed photo is ${size}.` : `This document is digital only; no print is needed.`,
      s.digital ? `The digital file is ${s.digital.widthPx} x ${s.digital.heightPx} pixels${fileLimitLabel(s) ? `, ${fileLimitLabel(s)}` : ""}.` : "",
      `Head height: ${headLabel(s)}.`,
      eyeLabel(s) ? `Eye line: ${eyeLabel(s)}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  });
  out.push({ q: `What background does a ${t} photo need?`, a: `${s.background}.` });
  out.push({ q: `Can I wear glasses in a ${t} photo?`, a: `${s.glasses}.` });
  out.push({ q: `Can I smile in a ${t} photo?`, a: `${s.expression}.` });
  out.push({ q: `Can I take a ${t} photo at home?`, a: s.acceptanceNote });
  out.push({ q: "How recent does the photo need to be?", a: `${s.maxAge}.` });
  if (s.sellable) {
    out.push({
      q: `Do you edit my ${t} photo?`,
      a: s.preferKeepBackground
        ? `This document's rules say the photo must not be digitally altered, so "Keep my background" is already selected: we then only crop and size your photo, with no background change and no brightness change. If you switch to a plain background, we replace the background with ${s.backgroundHex.toUpperCase() === "#FFFFFF" ? "plain white" : "a plain light colour"} and only gently fix the brightness if your face is clearly too dark or too bright. Your face is never retouched or generated. ${KEEP_LINE}`
        : `We crop and resize your photo, replace the background with ${s.backgroundHex.toUpperCase() === "#FFFFFF" ? "plain white" : "a plain light colour"} if you choose it, and only gently fix the brightness if your face is clearly too dark or too bright. Your face is never retouched or generated. ${KEEP_LINE}`,
    });
    out.push({
      q: "What do I get for $14.99?",
      a: `The digital file ready to upload${sheetLayout(s) ? ` and a 4 x 6 in print sheet with ${(() => { const l = sheetLayout(s)!; return l.cols * l.rows; })()} copies and cut lines` : ""}. The preview is free, and retakes are free until you buy.`,
    });
  }
  return out;
}

export default async function CountryPassportPhotoPage({ params }: { params: Promise<{ country: string }> }) {
  const { country } = await params;
  const s = getSpec(country);
  if (!s) notFound();
  const t = specTitle(s);
  const url = `${SITE}/passport-photo/${s.key}`;
  const faq = faqFor(s);
  const layout = sheetLayout(s);

  const rows: [string, string][] = [
    ["Printed photo", printLabel(s) ?? "Not needed (digital only)"],
    ["Digital file", s.digital ? `${s.digital.widthPx} x ${s.digital.heightPx} px${s.digital.official ? "" : " (our safe choice; no official size)"}` : `${digitalLabel(s)} (600 dpi of the print; no official size)`],
  ];
  const lim = fileLimitLabel(s);
  if (lim) rows.push(["File size", lim]);
  rows.push(["Head height", headLabel(s)]);
  const eye = eyeLabel(s);
  if (eye) rows.push(["Eye line", eye]);
  if (s.topMarginMm) rows.push(["Space above head", `${s.topMarginMm[0]}-${s.topMarginMm[1]} mm`]);
  rows.push(["Background", s.background]);
  rows.push(["Expression", s.expression]);
  rows.push(["Glasses", s.glasses]);
  rows.push(["Head covering", s.headCovering]);
  rows.push(["Photo age", s.maxAge]);
  if (s.digitalRule) rows.push(["Digital rules", s.digitalRule]);
  rows.push(["Other rules", s.otherRules]);
  if (layout) rows.push(["Our print sheet", `${layout.cols * layout.rows} copies on 4 x 6 in at 300 dpi, with cut lines`]);

  const checklist = [
    `Size: ${printLabel(s) ?? digitalLabel(s)}`,
    `Head ${headLabel(s).split(",")[0]}`,
    `${s.background.split(/[;(]/)[0].trim()}`,
    s.smileOk ? "Neutral face or a natural closed-mouth smile" : "Neutral face, mouth closed",
    s.glassesAllowed ? "Glasses only with no tint or glare" : "No glasses",
    s.maxAge.toLowerCase().startsWith("recent") ? "A recent photo that looks like you today" : `Taken within the last ${s.maxAge}`,
  ];

  return (
    <div className="min-h-screen bg-cyber-dark">
      {s.sellable && <JsonLd data={serviceSchema({ name: `${t} photo`, description: describe(s), url, area: s.country })} />}
      {s.sellable && <JsonLd data={howToSchema(`How to make a ${t} photo at home`, url, `${t}`)} />}
      <JsonLd data={faqSchema(faq)} />
      <JsonLd
        data={breadcrumbSchema([
          { name: "Virafold", url: SITE },
          { name: "Passport & visa photos", url: `${SITE}/passport-photo` },
          { name: `${t} photo`, url },
        ])}
      />
      <Navbar />

      <section className="pt-28 pb-8 px-4">
        <div className="max-w-4xl mx-auto">
          <nav aria-label="Breadcrumb" className="text-xs text-cyber-muted mb-4">
            <Link href="/passport-photo" className="hover:text-foreground">Passport &amp; visa photos</Link>
            <span aria-hidden> / </span>
            <span className="text-foreground">{t}</span>
          </nav>
          <h1 className="text-3xl sm:text-4xl font-bold text-foreground leading-tight">
            {t} photo size &amp; requirements
          </h1>
          <p className="mt-4 text-cyber-muted max-w-2xl">
            {printLabel(s) ? `The printed photo is ${printLabel(s)}` : "This document takes a digital photo only"}
            {s.digital ? `, and the digital file is ${s.digital.widthPx} x ${s.digital.heightPx} px` : ""}. Head height {headLabel(s).split(",")[0]},
            on a {s.background.split(/[;,(]/)[0].toLowerCase().trim()} background. Here are all the rules, with the official source, and a
            tool that makes the photo for you.
          </p>
          {s.acceptance !== "accepted" && (
            <p className={`mt-5 text-sm rounded-xl p-4 flex gap-3 ${s.sellable ? "bg-amber-500/[0.07] border border-amber-400/30 text-amber-100" : "bg-rose-500/[0.07] border border-rose-400/30 text-rose-100"}`}>
              {s.sellable ? <Info className="w-5 h-5 shrink-0" aria-hidden /> : <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden />}
              <span>{s.acceptanceNote}</span>
            </p>
          )}
        </div>
      </section>

      <section className="px-4 pb-12" aria-labelledby="req-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="req-h" className="text-xl font-bold text-foreground mb-4">The exact numbers</h2>
          <div className="overflow-x-auto rounded-xl border border-neon-purple/20">
            <table className="w-full text-sm">
              <caption className="sr-only">{t} photo requirements</caption>
              <tbody>
                {rows.map(([k, v]) => (
                  <tr key={k} className="border-b border-neon-purple/10 last:border-0 align-top">
                    <th scope="row" className="text-left font-semibold text-foreground bg-cyber-card px-4 py-3 w-40 sm:w-48">{k}</th>
                    <td className="px-4 py-3 text-cyber-muted">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 text-xs text-cyber-muted space-y-1">
            <p>
              Official source:{" "}
              <a href={s.officialUrl} target="_blank" rel="noopener noreferrer" className="text-amber-300 hover:text-amber-200 inline-flex items-center gap-1 break-all">
                {s.officialUrl.replace(/^https?:\/\//, "").slice(0, 80)} <ExternalLink className="w-3 h-3 shrink-0" aria-hidden />
              </a>
            </p>
            <p>How sure we are: {s.confidenceNote} Rules last checked November 2026.</p>
            {s.sources.length > 1 && (
              <details>
                <summary className="cursor-pointer hover:text-foreground">All sources ({s.sources.length})</summary>
                <ul className="mt-1 space-y-0.5 list-disc pl-5">
                  {s.sources.map((u) => (
                    <li key={u} className="break-all">
                      <a href={u} target="_blank" rel="noopener noreferrer" className="hover:text-foreground">{u}</a>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      </section>

      <section className="px-4 pb-12" aria-labelledby="check-h">
        <div className="max-w-4xl mx-auto bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
          <h2 id="check-h" className="font-semibold text-foreground mb-3">Quick checklist</h2>
          <ul className="grid sm:grid-cols-2 gap-2 text-sm text-cyber-muted">
            {checklist.map((c) => (
              <li key={c} className="flex gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden /> {c}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="tool-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="tool-h" className="text-2xl font-bold text-foreground mb-2">
            {s.sellable ? `Make your ${t} photo` : "Check another document"}
          </h2>
          <p className="text-sm text-cyber-muted mb-6">
            {s.sellable
              ? "The tool below is already set to this document. The preview is free and retakes are free; $14.99 when you download."
              : "We don't make photos for this document, but you can pick another one below."}
          </p>
          {s.sellable && (
            <p className="text-sm text-cyber-muted mb-6 -mt-3">
              What we change: we crop, resize, replace the background with a plain colour if you choose it, and only
              gently fix the brightness. Your face is never retouched or generated. If your document&apos;s rules forbid
              any background change, use a plain white wall and choose &lsquo;Keep my background&rsquo; — we then only crop
              and size.{s.preferKeepBackground ? " For this document that option is already selected, and it also leaves the brightness alone." : ""}
            </p>
          )}
          <PassportPhotoTool initialSpec={s.key} />
        </div>
      </section>

      <FaqList faq={faq} title={`${t} photo questions`} />

      <section className="px-4 pb-16" aria-labelledby="other-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="other-h" className="text-2xl font-bold text-foreground text-center mb-6">Other countries and documents</h2>
          <CountryList exclude={s.key} />
        </div>
      </section>

      <SiblingLinks />
      <Footer />
    </div>
  );
}
