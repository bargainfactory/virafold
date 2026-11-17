import type { Metadata } from "next";
import {
  Archive,
  BadgeCheck,
  FileCheck2,
  HeartHandshake,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import RestoreTool from "@/components/restore-tool";

export const metadata: Metadata = {
  title: "Faithful Photo Restoration & Headshots — Keep the Person | Virafold",
  description:
    "AI photo restoration and professional headshots with a likeness guarantee: every result is checked against your original — same face, nothing invented — or you aren't charged. Signed fidelity record with every delivery. From $2.98.",
  alternates: { canonical: "/restore" },
  openGraph: {
    title: "Faithful Photo Restoration & Headshots — Keep the Person",
    description:
      "Every restored photo is checked against your original, face by face, and only delivered when it is certifiably the same person.",
    url: "/restore",
    type: "website",
  },
};

const MORE = [
  { href: "/family-archive", name: "Family archive", desc: "Restore a whole album at once — captions, ZIP download, a private link for relatives." },
  { href: "/photo-to-video", name: "Photo to video", desc: "Gentle, likeness-checked motion for an old photo, or bring a new one to life." },
  { href: "/passport-photo", name: "Passport & visa photos", desc: "A compliant photo for your country, cropped and lit at home. $14.99." },
  { href: "/event-gallery", name: "Event gallery", desc: "Guests find their own photos with a selfie — matched on their phone." },
];

const COVENANT = [
  {
    icon: Archive,
    name: "Your original is sacred",
    desc: "The file you upload is archived byte-for-byte and never overwritten. Every delivery includes it, untouched.",
  },
  {
    icon: BadgeCheck,
    name: "The likeness check",
    desc: "Before you ever see the result, an independent inspection compares every face against your original and scores it 0–100. Below 90, we don't deliver.",
  },
  {
    icon: Undo2,
    name: "Refused beats faked",
    desc: "If a restoration can't be certified — the face drifted, something got invented — we reject our own work and your credit comes straight back.",
  },
  {
    icon: FileCheck2,
    name: "A signed fidelity record",
    desc: "Every restored photo ships with a signed record: the original's fingerprint, the restored file's fingerprint, what was done and when. Provable, not promised.",
  },
];

const FAQ = [
  {
    q: "What makes this different from other AI photo restorers?",
    a: "The guarantee. AI restoration tools are notorious for returning a slightly different person — a stranger's face on your grandmother's photo. Every Virafold restoration is independently checked against your original and scored for likeness before delivery; a result that can't be certified at 90/100 or better is rejected and your credit refunded automatically. You also get a signed fidelity record and your untouched original with every photo.",
  },
  {
    q: "What kinds of damage can it repair?",
    a: "Tears, creases, scratches, stains, water spots, mold marks, missing corners, fading and loss of contrast. Optional colorization adds realistic, period-appropriate color without touching identity. Severely damaged faces (an eye or mouth physically torn away) may be rejected by the likeness check rather than guessed at — by design.",
  },
  {
    q: "Will it change how people in the photo look?",
    a: "That's exactly what the likeness check exists to prevent. The restoration is instructed to repair damage only — never beautify, never rejuvenate, never reinterpret — and the result is independently compared to your original, face by face. If a family member would notice something off, it doesn't ship.",
  },
  {
    q: "How long does it take and what does it cost?",
    a: "Minutes, not weeks. Your first restoration is free with an account; after that it's $9 for one photo, $49 for 10, or $149 for 50 — compared to $25–200 per photo for traditional manual restoration services.",
  },
  {
    q: "How do the professional headshots work?",
    a: "Upload one clear, front-facing photo and you get four studio styles — corporate, LinkedIn-natural, creative and warm — in minutes. Every single style must pass the same likeness check as a restoration: identical face, nothing beautified into someone else, or that style simply isn't delivered. If none can be certified, you aren't charged. Traditional AI headshot services take hours and are notorious for returning someone who isn't quite you; ours refuses to.",
  },
  {
    q: "What is the signed fidelity record?",
    a: "A small JSON document delivered with every restoration: a cryptographic fingerprint (SHA-256) of your original scan, the fingerprint of the restored file, the likeness score it was certified at, and a signed action trail of what was done. Anyone can recompute the fingerprints to verify the files; archives and family historians can keep it alongside the photo.",
  },
];

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((f) => ({
    "@type": "Question",
    name: f.q,
    acceptedAnswer: { "@type": "Answer", text: f.a },
  })),
};

export default function RestorePage() {
  return (
    <div className="min-h-screen bg-cyber-dark">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
      <Navbar />

      <section className="pt-28 pb-10 px-4">
        <div className="max-w-4xl mx-auto text-center">
          <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-5">
            <ShieldCheck className="w-3.5 h-3.5" /> Likeness-guaranteed restoration
          </p>
          <h1 className="text-4xl sm:text-5xl font-bold text-foreground leading-tight">
            Repair the photo.
            <span className="block bg-gradient-to-r from-amber-400 via-fuchsia-400 to-electric-blue bg-clip-text text-transparent">
              Keep the person.
            </span>
          </h1>
          <p className="mt-5 text-lg text-cyber-muted max-w-2xl mx-auto">
            AI restoration is fast and cheap — and famous for returning a stranger&apos;s
            face. Ours is different by construction: every photo is checked against your
            original, face by face, and only delivered when it&apos;s certifiably the same
            person. When it can&apos;t be, we refuse the job and hand your credit back.
          </p>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <RestoreTool />
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">The fidelity covenant</h2>
          <p className="text-sm text-cyber-muted text-center mb-8">
            Four promises, enforced by the pipeline — not by marketing.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            {COVENANT.map((c) => (
              <div key={c.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <c.icon className="w-5 h-5 text-amber-400 mb-2" />
                <h3 className="font-semibold text-foreground">{c.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{c.desc}</p>
              </div>
            ))}
          </div>
          <div className="mt-6 bg-cyber-card border border-amber-400/20 rounded-xl p-5 flex gap-3">
            <HeartHandshake className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-sm text-cyber-muted">
              <span className="text-foreground font-semibold">The dignity policy:</span> we restore
              photographs, we don&apos;t reinvent people. No beautifying, no de-aging, no
              &quot;improvements&quot; you didn&apos;t ask for. A repaired photo should look like
              the photo your family remembers — cleaned, not changed. Moving pictures are a
              separate tool you choose on purpose, with its own gentle-motion rules.
            </p>
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-6">More for your photos</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            {MORE.map((m) => (
              <a
                key={m.href}
                href={m.href}
                className="bg-cyber-card border border-neon-purple/30 hover:border-neon-purple/70 rounded-xl p-5 transition-colors"
              >
                <h3 className="font-semibold text-foreground">{m.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{m.desc}</p>
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-20">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-8">Questions families ask</h2>
          <div className="space-y-3">
            {FAQ.map((f) => (
              <details key={f.q} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5 group">
                <summary className="font-semibold text-foreground cursor-pointer list-none">{f.q}</summary>
                <p className="mt-2 text-sm text-cyber-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
