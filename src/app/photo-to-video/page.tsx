import type { Metadata } from "next";
import Link from "next/link";
import {
  BadgeCheck,
  Clapperboard,
  FileCheck2,
  Film,
  HeartHandshake,
  ImageUp,
  ScanFace,
  ShieldCheck,
  Undo2,
  VolumeX,
} from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import PhotoVideoTool from "@/components/photo-video-tool";
import { MOTION_PRESETS } from "@/lib/photo-video-presets";

const SITE = "https://virafold.ai";
const PATH = "/photo-to-video";
const TITLE = "Old Photo to Video — Animate Old & New Photos Gently | Virafold";
const DESCRIPTION =
  "Turn one photo into a short, silent video: an old family photo that softly breathes, or a new photo with leaves, water and light in motion. Every video is checked frame by frame so everyone stays the same person. $9 per video, or from $4.90 in packs.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: {
    title: "Watch an old photo breathe again — or bring a new one to life",
    description: DESCRIPTION,
    url: `${SITE}${PATH}`,
    siteName: "Virafold",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Old photo to video, with a likeness check",
    description: DESCRIPTION,
  },
};

const EXAMPLES = {
  old: [
    {
      title: "A 1950s wedding portrait",
      text: "With Gentle life, the bride blinks once, her veil lifts a little in the air, and the old film light flickers softly. Her smile stays exactly the smile in the photo.",
    },
    {
      title: "Grandad in uniform, who has since passed",
      text: "With Slow memory, the camera eases toward him and the background falls slightly away. He doesn't move at all, so his face stays the face your family knows.",
    },
    {
      title: "A sepia picnic from 1932",
      text: "With Colour bloom, the brown tones slowly warm into soft greens, blues and skin tones while the camera moves in. Nobody in the photo moves.",
    },
  ],
  new: [
    {
      title: "Your kids at the beach",
      text: "With Bring it to life, the waves roll in, their hair moves in the wind, and the light shimmers on the water. Their faces stay theirs.",
    },
    {
      title: "A portrait from last weekend",
      text: "With Cinematic push-in, the camera slowly moves closer, with a soft background. It works well as a phone wallpaper or the start of a slideshow.",
    },
    {
      title: "A mountain view from a trip",
      text: "With Parallax 3D, the near trees slide past the far peaks, so the flat photo feels deep, the way it felt when you stood there.",
    },
  ],
};

const STEPS = [
  {
    name: "Choose Old photo or New photo",
    text: "Old photo is for scans and phone pictures of prints. New photo is for pictures you took yourself.",
  },
  {
    name: "Add one photo",
    text: "Upload a JPG, PNG, WebP or TIFF up to 15 MB. For old photos you can ask us to gently repair scratches and fading first.",
  },
  {
    name: "Pick a motion style and a length",
    text: "Choose one of three gentle styles and a 6 or 10 second video. Tick the box to confirm you have the right to use the photo.",
  },
  {
    name: "We make it and check it",
    text: "We make the video, then compare its first, middle and last frames with your photo. Everyone must still be the same person, and nothing may be added.",
  },
  {
    name: "Download your video",
    text: "Get an MP4 at your photo's shape, a small GIF for messages, your original, and a signed record. If the check fails, your credit comes back.",
  },
];

const PROMISES = [
  {
    icon: ScanFace,
    name: "Same people, every frame",
    desc: "We check the start, middle and end of every video against your photo. Each person has to score at least 85 out of 100 for likeness, or we don't send it.",
  },
  {
    icon: VolumeX,
    name: "No talking, ever",
    desc: "We never make anyone speak or mouth words. No lip-sync, no new voices, no made-up expressions.",
  },
  {
    icon: ShieldCheck,
    name: "Nothing added",
    desc: "No new people, animals, objects or writing. No changed clothes or faces. If anything appears that wasn't in your photo, the video is rejected.",
  },
  {
    icon: Undo2,
    name: "Not certified? Credit back",
    desc: "We try once more with the problem pointed out. If it still doesn't pass, you aren't charged — the credit goes straight back to your account.",
  },
];

const FAQ = [
  {
    q: "How do I turn an old photo into a video?",
    a: "Choose Old photo, upload a scan or a clear phone picture of the print, pick Gentle life, Slow memory or Colour bloom, and choose 6 or 10 seconds. A few minutes later you can download an MP4 and a GIF. The video is only delivered if everyone in it still looks like the same person as in your photo.",
  },
  {
    q: "Can I animate a new photo too?",
    a: "Yes. Choose New photo and pick Bring it to life (natural motion like leaves, water, hair and light), Cinematic push-in, or Parallax 3D. It works for portraits, family pictures, travel photos and landscapes.",
  },
  {
    q: "Will the people in the photo talk or change expression?",
    a: "No. We never add speech or lip movement, and we don't invent new expressions. Gentle life allows a natural blink and a slight breath; a smile can soften only if the person was already smiling. Slow memory and Colour bloom keep faces completely still.",
  },
  {
    q: "Is it respectful to animate a photo of someone who has died?",
    a: "That is a personal choice, and we try to make it a gentle one. For photos of people who have passed we suggest Slow memory: only the camera moves, and their face stays exactly as it is in the photo. You must also confirm that you have the right to use the photo and that the family would be comfortable seeing it move.",
  },
  {
    q: "What is the likeness check?",
    a: "After the video is made, we take frames from its start, middle and end and compare each one with your photo. Every person must score at least 85 out of 100 for likeness, nothing may be added, and nobody may appear to talk. If a video fails, we try once more with the problem pointed out; if it fails again we don't deliver it and your credit is returned.",
  },
  {
    q: "How much does it cost?",
    a: "One credit makes one video of 6 or 10 seconds. A single credit is $9; packs are $49 for 10, $149 for 50 and $249 for 100. Credits are shared with photo restoration and headshots. New accounts include one free credit.",
  },
  {
    q: "What do I get?",
    a: "A silent MP4 video (H.264, plays everywhere) in the same shape as your photo, a GIF preview up to 480 pixels for messages and social posts, your original photo, and a signed record with fingerprints of the original and the video.",
  },
  {
    q: "What happens to my photo?",
    a: "Your photo and video are private to your account. Your photo is shared with our AI providers only to make and check your video. We keep the files for 90 days so you can download them again, then delete them.",
  },
  {
    q: "Can Colour bloom be used on a colour photo?",
    a: "No — Colour bloom is only for black-and-white or sepia photos. The colourised version is checked for likeness before the video is made, and then it slowly fades in over your original while the camera eases forward.",
  },
];

const ld = [
  {
    "@context": "https://schema.org",
    "@type": "Service",
    "@id": `${SITE}${PATH}#service`,
    name: "Old photo to video and new photo to video",
    serviceType: "Photo animation",
    description: DESCRIPTION,
    url: `${SITE}${PATH}`,
    provider: { "@type": "Organization", name: "Virafold", url: SITE },
    areaServed: "Worldwide",
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Motion styles",
      itemListElement: MOTION_PRESETS.map((p) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: p.label, description: p.blurb },
      })),
    },
    offers: [
      { "@type": "Offer", name: "One video", price: "9.00", priceCurrency: "USD", url: `${SITE}${PATH}`, availability: "https://schema.org/InStock" },
      { "@type": "Offer", name: "10 videos", price: "49.00", priceCurrency: "USD", url: `${SITE}${PATH}`, availability: "https://schema.org/InStock" },
      { "@type": "Offer", name: "50 videos", price: "149.00", priceCurrency: "USD", url: `${SITE}${PATH}`, availability: "https://schema.org/InStock" },
      { "@type": "Offer", name: "100 videos", price: "249.00", priceCurrency: "USD", url: `${SITE}${PATH}`, availability: "https://schema.org/InStock" },
    ],
  },
  {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: "How to turn a photo into a short video",
    description: "Animate an old family photo or a new photo into a gentle, silent 6 or 10 second video.",
    totalTime: "PT5M",
    estimatedCost: { "@type": "MonetaryAmount", currency: "USD", value: "9.00" },
    step: STEPS.map((s, i) => ({ "@type": "HowToStep", position: i + 1, name: s.name, text: s.text })),
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  },
];

const SIBLINGS = [
  { href: "/restore", name: "Photo restoration", desc: "Repair tears, scratches and fading — same face guaranteed." },
  { href: "/family-archive", name: "Family archive batches", desc: "Restore and organise a whole box of family photos at once." },
  { href: "/passport-photo", name: "Passport & visa photos", desc: "A correctly sized, evenly lit photo for your country." },
  { href: "/event-gallery", name: "Event gallery", desc: "One private gallery where every guest can add photos." },
];

export default function PhotoToVideoPage() {
  const oldPresets = MOTION_PRESETS.filter((p) => p.kind === "old");
  const newPresets = MOTION_PRESETS.filter((p) => p.kind === "new");
  return (
    <div className="min-h-screen bg-cyber-dark">
      {ld.map((d, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(d) }} />
      ))}
      <Navbar />

      <main>
      <section className="pt-28 pb-10 px-4">
        <div className="max-w-4xl mx-auto text-center">
          <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-5">
            <Film className="w-3.5 h-3.5" aria-hidden /> Photo to video, with a likeness check
          </p>
          <h1 className="text-4xl sm:text-5xl font-bold text-foreground leading-tight">
            Watch an old photo breathe again
            <span className="block bg-gradient-to-r from-amber-400 via-fuchsia-400 to-electric-blue bg-clip-text text-transparent">
              — or bring a new one to life
            </span>
          </h1>
          <p className="mt-5 text-lg text-cyber-muted max-w-2xl mx-auto">
            Upload one photo and get a short, silent video of it: a soft blink and a breath in an old family
            portrait, or wind and light moving through a picture you took last week. Before you see it, we
            check every video against your photo, so the people in it are still the people you love.
          </p>
          <nav aria-label="Choose your photo" className="mt-7 flex flex-col sm:flex-row gap-3 justify-center">
            <a
              href="#old"
              className="px-5 py-2.5 rounded-xl border-2 border-amber-400/70 text-amber-300 text-sm font-semibold hover:bg-amber-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            >
              I have an old photo
            </a>
            <a
              href="#new"
              className="px-5 py-2.5 rounded-xl border-2 border-neon-purple/70 text-foreground text-sm font-semibold hover:bg-neon-purple/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
            >
              I have a new photo
            </a>
          </nav>
        </div>
      </section>

      <section className="px-4 pb-16" aria-label="Make a video">
        <div className="max-w-4xl mx-auto relative">
          <span id="old" className="absolute -top-24" aria-hidden />
          <span id="new" className="absolute -top-24" aria-hidden />
          <PhotoVideoTool />
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">Old photos and new photos move differently</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            An old portrait needs the lightest touch. A new photo can carry a little more life. Here is what
            each style does, with examples described in words.
          </p>
          <div className="grid md:grid-cols-2 gap-6">
            {([
              ["Old photos", "old", oldPresets, EXAMPLES.old],
              ["New photos", "new", newPresets, EXAMPLES.new],
            ] as const).map(([title, key, presets, examples]) => (
              <div key={key} className="bg-cyber-card border border-neon-purple/20 rounded-2xl p-6">
                <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                  {key === "old" ? <ImageUp className="w-5 h-5 text-amber-400" aria-hidden /> : <Clapperboard className="w-5 h-5 text-electric-blue" aria-hidden />}
                  {title}
                </h3>
                <ul className="mt-4 space-y-3">
                  {presets.map((p) => (
                    <li key={p.key}>
                      <p className="text-sm font-semibold text-foreground">{p.label}</p>
                      <p className="text-sm text-cyber-muted">{p.blurb}</p>
                    </li>
                  ))}
                </ul>
                <h4 className="mt-6 text-xs uppercase tracking-wide text-amber-300">Examples</h4>
                <ul className="mt-2 space-y-3">
                  {examples.map((e) => (
                    <li key={e.title} className="border-l-2 border-neon-purple/40 pl-3">
                      <p className="text-sm text-foreground">{e.title}</p>
                      <p className="text-sm text-cyber-muted">{e.text}</p>
                    </li>
                  ))}
                </ul>
                <a href={`#${key}`} className="mt-5 inline-block text-sm text-amber-300 hover:underline">
                  Make a video from {key === "old" ? "an old" : "a new"} photo →
                </a>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-8">How it works</h2>
          <ol className="space-y-3">
            {STEPS.map((s, i) => (
              <li key={s.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5 flex gap-4">
                <span className="shrink-0 w-8 h-8 rounded-full bg-amber-500/15 text-amber-300 flex items-center justify-center text-sm font-bold">
                  {i + 1}
                </span>
                <div>
                  <h3 className="font-semibold text-foreground">{s.name}</h3>
                  <p className="mt-1 text-sm text-cyber-muted">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">The likeness check and our dignity promise</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            Video models are good at motion and bad at keeping faces the same. So we never send a video
            without checking it first.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            {PROMISES.map((c) => (
              <div key={c.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <c.icon className="w-5 h-5 text-amber-400 mb-2" aria-hidden />
                <h3 className="font-semibold text-foreground">{c.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{c.desc}</p>
              </div>
            ))}
          </div>
          <div className="mt-6 bg-cyber-card border-2 border-amber-400/60 shadow-[0_0_24px_rgba(245,158,11,0.15)] rounded-xl p-5 flex gap-3">
            <HeartHandshake className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden />
            <div className="text-sm text-cyber-muted space-y-2">
              <p>
                <span className="text-foreground font-semibold">Gentle motion only.</span> A blink, a breath, hair in
                the air, the camera moving closer. Nobody talks, nobody gets a new expression, nobody is
                made to do something they never did.
              </p>
              <p>
                <span className="text-foreground font-semibold">For someone who has passed,</span> we suggest Slow
                memory. Only the camera moves; their face stays exactly as it is in the photo. If our AI camera
                move can&apos;t be certified, we make a plain, slow push-in on your photo instead, so the promise
                still holds.
              </p>
              <p>
                <span className="text-foreground font-semibold">Your consent matters.</span> Before every video you
                confirm you have the right to use the photo and that the people in it, or their family, would be
                comfortable seeing it move.
              </p>
            </div>
          </div>
          <div className="mt-4 bg-cyber-card border border-emerald-400/20 rounded-xl p-5 flex gap-3">
            <FileCheck2 className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" aria-hidden />
            <p className="text-sm text-cyber-muted">
              <span className="text-foreground font-semibold">A signed record with every video.</span> It holds a
              fingerprint (SHA-256) of your original photo and of the video, what was done and when — useful
              if you keep a family archive.
            </p>
          </div>
        </div>
      </section>

      <section className="px-4 pb-16" id="pricing">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">Pricing</h2>
          <p className="text-sm text-cyber-muted text-center mb-8">
            One credit makes one video, 6 or 10 seconds. New accounts include one free credit.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            {[
              ["$9", "1 video"],
              ["$49", "10 videos · $4.90 each"],
              ["$149", "50 videos · $2.98 each"],
              ["$249", "100 videos · $2.49 each"],
            ].map(([price, what]) => (
              <div key={price} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-4">
                <p className="text-2xl font-bold text-foreground">{price}</p>
                <p className="text-xs text-cyber-muted mt-1">{what}</p>
              </div>
            ))}
          </div>
          <ul className="mt-6 grid sm:grid-cols-3 gap-3 text-sm text-cyber-muted">
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" aria-hidden /> Not certified → credit back</li>
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" aria-hidden /> MP4 + GIF + original included</li>
            <li className="flex gap-2"><BadgeCheck className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" aria-hidden /> Credits also work for restoration</li>
          </ul>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-6">More for your photos</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            {SIBLINGS.map((s) => (
              <Link
                key={s.href}
                href={s.href}
                className="bg-cyber-card border border-neon-purple/20 hover:border-neon-purple/60 rounded-xl p-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
              >
                <h3 className="font-semibold text-foreground">{s.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{s.desc}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-20">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-8">Questions people ask</h2>
          <div className="space-y-3">
            {FAQ.map((f) => (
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
      </main>

      <Footer />
    </div>
  );
}
