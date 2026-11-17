import type { Metadata } from "next";
import Link from "next/link";
import {
  Archive,
  BadgeCheck,
  BookOpenText,
  Camera,
  FileArchive,
  FolderUp,
  Images,
  Link2,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Undo2,
} from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import FamilyArchiveTool from "@/components/family-archive-tool";

const PAGE_URL = "https://virafold.ai/family-archive";
const TITLE = "Family Photo Archive — Restore a Whole Album at Once | Virafold";
const DESCRIPTION =
  "Restore the whole shoebox, not one photo at a time. Drop in up to 200 old family photos, get each one repaired with a likeness check, add captions, download the album as a ZIP and share a private link with relatives. About $2.49 a photo.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/family-archive" },
  openGraph: {
    type: "website",
    url: PAGE_URL,
    siteName: "Virafold",
    title: "Restore the whole family album at once | Virafold",
    description:
      "Bulk old-photo restoration with a likeness check on every face, captions for every photo, a ZIP archive and a private family link.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Restore the whole family album at once",
    description: "Up to 200 photos per album, every face checked against the original, captions and a ZIP you keep.",
  },
};

const STEPS = [
  {
    icon: Images,
    name: "Create an album",
    text: "Give it a name — “Grandma Rose's shoebox”, “Dad's Navy years” — and, if you know it, the decade. Make as many albums as you have boxes.",
  },
  {
    icon: FolderUp,
    name: "Drop in every scan",
    text: "Drag a whole folder or pick up to 200 photos at once. Each scan uploads exactly as it is and joins the queue on its own.",
  },
  {
    icon: BookOpenText,
    name: "Get a restored, captioned archive",
    text: "Each photo is repaired and checked against your original. Add who, when, where and the story, put them in order, then download the ZIP or send the family a private link.",
  },
];

const GETS = [
  { icon: Sparkles, name: "Every photo restored", desc: "Tears, creases, scratches, stains, fading and spots repaired. Optional color for the whole album, in muted, period-true tones." },
  { icon: Archive, name: "Untouched originals kept", desc: "Your scan is stored exactly as you uploaded it (very large scans over 15 MB as a high-quality 3000 px copy) and goes into the ZIP next to the restored version." },
  { icon: BookOpenText, name: "Captions that travel", desc: "Who, when, where and the story for each photo — saved in a captions.csv and a simple index page that opens offline on any computer." },
  { icon: FileArchive, name: "One ZIP for the whole album", desc: "Restored photos, originals, captions and the index page, numbered in your order and ready to copy to a drive or hand to a cousin." },
  { icon: Link2, name: "A private family link", desc: "Relatives can view and download the restored photos and their original scans, with your captions, without an account. It's unlisted, read-only, and you can switch it off at any time." },
  { icon: BadgeCheck, name: "A signed fidelity record", desc: "Each certified photo carries a signed record of its original, its restored file and what was done — the same as single restorations." },
];

const TIPS = [
  { title: "Scan at 300–600 dpi", text: "300 dpi is plenty for regular prints. Use 600 dpi for small prints (wallet size, 2×3\") or anything you'd like to print larger later." },
  { title: "Flatbed if you can", text: "A flatbed scanner gives the sharpest, flattest result. A phone works too: lay the print flat by a bright window, avoid the flash, and hold the phone directly above it so the edges stay square." },
  { title: "One photo per scan", text: "Scan each print on its own so every photo gets its own restoration, caption and place in the album. Several prints in one scan get treated as one picture." },
  { title: "Leave the damage alone", text: "Don't touch up before uploading. Wipe dust off the glass and the print with a soft dry cloth, but leave tears and stains — that's our job." },
  { title: "Save as JPG or TIFF", text: "Either works, and any scan up to 15 MB is stored exactly as you saved it. Very large scans over 15 MB are stored as a high-quality 3,000-pixel copy, which still keeps every detail the restoration can use." },
  { title: "Name files in order", text: "Files are added in name order (photo-001, photo-002…), so a scanner's numbering becomes the album's starting order. You can rearrange later or sort by year." },
];

const FAQ = [
  {
    q: "How many photos can I restore at once?",
    a: "Up to 200 photos per album, and you can make as many albums as you need. Drop a whole folder in and the photos upload one after another; you'll see each one move from queued to restoring to certified. Big albums take a while to finish — you can close the page and come back.",
  },
  {
    q: "How much does it cost to restore a family album?",
    a: "One credit restores one photo. Packs are 10 photos for $49, 50 for $149, or 100 for $249 — about $2.49 a photo at the largest size. Your first photo is free when you create an account. Credits never expire and work on single restorations too.",
  },
  {
    q: "Will the restored photos still look like my family?",
    a: "That's what the likeness check is for. Every restored photo is compared with your original, face by face, and only delivered if it scores 90 out of 100 or better with nothing added or removed. If a photo can't be certified, it isn't delivered and the credit goes back to you automatically. It's the same guarantee as our single-photo restoration.",
  },
  {
    q: "What's in the ZIP download?",
    a: "A folder of restored photos, a folder of your untouched original scans (you can leave these out to make it smaller), a captions.csv you can open in any spreadsheet, and an index.html page that shows every photo with its caption — it opens offline in any browser, so the album still works in twenty years.",
  },
  {
    q: "How does sharing with family work?",
    a: "Turn on “Share with family” and you get a private link. Anyone you send it to can look through the certified restored photos and their original scans, with your captions, and download them — no account needed. The link isn't listed anywhere or shown to search engines, and turning sharing off cancels it immediately.",
  },
  {
    q: "Can it colorize a black-and-white album?",
    a: "Yes. Switch on “Colorize all” for the album and every photo you add after that is colorized in soft, period-appropriate tones. Colorized photos pass the same likeness check, so color never changes who someone is.",
  },
  {
    q: "What should I scan old photos at?",
    a: "300 dpi for standard prints, 600 dpi for small prints or ones you might enlarge. A flatbed scanner is best; a phone photo in even daylight, taken straight on without flash, also works. Scan one print at a time.",
  },
  {
    q: "What happens to my photos? Who can see them?",
    a: "Only you, unless you turn on the family link. Originals up to 15 MB are stored exactly as uploaded. When you delete an album you choose: delete just the album (its captions and order), and each photo stays in your account; or also delete the photos, which permanently removes every restored photo, original scan and record in it. Removing a single photo from an album only takes it out of the album — it stays in your Restore history.",
  },
];

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Service",
      "@id": `${PAGE_URL}#service`,
      name: "Family photo archive — bulk old photo restoration",
      serviceType: "Photo restoration",
      url: PAGE_URL,
      description: DESCRIPTION,
      provider: { "@type": "Organization", name: "Virafold", url: "https://virafold.ai" },
      areaServed: "Worldwide",
      audience: { "@type": "Audience", audienceType: "Families, genealogists and family historians" },
      offers: {
        "@type": "AggregateOffer",
        priceCurrency: "USD",
        lowPrice: "49.00",
        highPrice: "249.00",
        offerCount: 3,
        offers: [
          { "@type": "Offer", name: "10 photo restorations", price: "49.00", priceCurrency: "USD", url: `${PAGE_URL}#archive-packs` },
          { "@type": "Offer", name: "50 photo restorations", price: "149.00", priceCurrency: "USD", url: `${PAGE_URL}#archive-packs` },
          { "@type": "Offer", name: "100 photo restorations", price: "249.00", priceCurrency: "USD", url: `${PAGE_URL}#archive-packs` },
        ],
      },
    },
    {
      "@type": "HowTo",
      "@id": `${PAGE_URL}#howto`,
      name: "How to restore a whole family photo album at once",
      description: "Scan your prints, drop them into one album, and get back restored, captioned photos with the originals kept.",
      totalTime: "PT15M",
      estimatedCost: { "@type": "MonetaryAmount", currency: "USD", value: "2.49" },
      tool: [{ "@type": "HowToTool", name: "Flatbed scanner or phone camera" }],
      step: STEPS.map((s, i) => ({
        "@type": "HowToStep",
        position: i + 1,
        name: s.name,
        text: s.text,
        url: `${PAGE_URL}#how-it-works`,
      })),
    },
    {
      "@type": "FAQPage",
      "@id": `${PAGE_URL}#faq`,
      mainEntity: FAQ.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://virafold.ai" },
        { "@type": "ListItem", position: 2, name: "Family archive", item: PAGE_URL },
      ],
    },
  ],
};

const PRICES = [
  { photos: 10, price: "$49", per: "$4.90 a photo", fit: "A small envelope of favorites" },
  { photos: 50, price: "$149", per: "$2.98 a photo", fit: "One shoebox or album", best: true },
  { photos: 100, price: "$249", per: "$2.49 a photo", fit: "A whole family's collection" },
];

const SIBLINGS = [
  { href: "/restore", name: "Restore one photo", desc: "A single restoration or a set of professional headshots, with the same likeness check." },
  { href: "/photo-to-video", name: "Photo to short video", desc: "Turn an old or new photo into a short, gentle moving clip." },
  { href: "/event-gallery", name: "Event gallery", desc: "One shared gallery where every guest's photos land in one place." },
  { href: "/passport-photo", name: "Passport & visa photos", desc: "A selfie cropped and lit to the official size for your country." },
];

export default function FamilyArchivePage() {
  return (
    <div className="min-h-screen bg-cyber-dark">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <Navbar />

      <main>
        {/* Hero */}
        <section className="pt-28 pb-14 px-4">
          <div className="max-w-4xl mx-auto text-center">
            <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-5">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden /> Every face checked against the original
            </p>
            <h1 className="text-4xl sm:text-5xl font-bold text-foreground leading-tight">
              Restore the whole shoebox,
              <span className="block bg-gradient-to-r from-amber-400 via-fuchsia-400 to-electric-blue bg-clip-text text-transparent">
                not one photo at a time.
              </span>
            </h1>
            <p className="mt-5 text-lg text-cyber-muted max-w-2xl mx-auto">
              Scan the box, drop every photo into one album, and get back a restored, captioned family
              archive — with the untouched originals kept beside each one. Up to 200 photos per album,
              about $2.49 a photo, and your first one is free.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
              <a
                href="#archive-app"
                className="px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                Start an album
              </a>
              <a
                href="#pricing"
                className="px-6 py-3 rounded-xl border border-neon-purple/50 text-foreground font-semibold text-sm hover:border-neon-purple hover:bg-neon-purple/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-purple"
              >
                See album pricing
              </a>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="px-4 pb-16 scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-2xl font-bold text-foreground text-center mb-2">Three steps, one afternoon</h2>
            <p className="text-sm text-cyber-muted text-center mb-8 max-w-xl mx-auto">
              You do the scanning. We do the repair, one careful photo at a time, while you write down the stories.
            </p>
            <ol className="grid md:grid-cols-3 gap-4">
              {STEPS.map((s, i) => (
                <li key={s.name} className="relative bg-cyber-card border border-neon-purple/20 rounded-2xl p-6">
                  <span className="absolute -top-3 left-6 text-xs font-bold px-2.5 py-1 rounded-full bg-gradient-to-r from-amber-500 to-neon-purple text-white">
                    Step {i + 1}
                  </span>
                  <s.icon className="w-6 h-6 text-amber-400 mb-3 mt-1" aria-hidden />
                  <h3 className="font-semibold text-foreground">{s.name}</h3>
                  <p className="mt-1.5 text-sm text-cyber-muted">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* What you get */}
        <section className="px-4 pb-16">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-2xl font-bold text-foreground text-center mb-8">What you get back</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {GETS.map((g) => (
                <div key={g.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                  <g.icon className="w-5 h-5 text-amber-400 mb-2" aria-hidden />
                  <h3 className="font-semibold text-foreground">{g.name}</h3>
                  <p className="mt-1 text-sm text-cyber-muted">{g.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* The app */}
        <section id="archive-app" className="px-4 pb-20 scroll-mt-20">
          <div className="max-w-6xl mx-auto">
            <h2 className="text-2xl font-bold text-foreground text-center mb-2">Your family albums</h2>
            <p className="text-sm text-cyber-muted text-center mb-8">
              Create an album, drop in your scans, and fill in the captions as the photos come back.
            </p>
            <FamilyArchiveTool />
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="px-4 pb-16 scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-2xl font-bold text-foreground text-center mb-2">Album pricing</h2>
            <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
              One credit restores one photo. The bigger the box, the less each photo costs. Your first
              photo is free with an account, and credits never expire.
            </p>
            <div className="grid sm:grid-cols-3 gap-4">
              {PRICES.map((p) => (
                <div
                  key={p.photos}
                  className={`bg-cyber-card rounded-2xl p-6 ${p.best ? "border-2 border-amber-400/70 shadow-[0_0_30px_rgba(245,158,11,0.18)]" : "border border-neon-purple/30"}`}
                >
                  {p.best && <p className="text-[11px] text-amber-300 mb-1">Most families pick this</p>}
                  <p className="text-3xl font-bold text-foreground">{p.price}</p>
                  <p className="text-sm text-cyber-muted">{p.photos} photos · {p.per}</p>
                  <p className="mt-3 text-sm text-foreground">{p.fit}</p>
                  <ul className="mt-3 space-y-1 text-xs text-cyber-muted">
                    <li>Likeness check on every photo</li>
                    <li>Not certified → credit back</li>
                    <li>Captions, ZIP and family link included</li>
                  </ul>
                  <a
                    href="#archive-packs"
                    className="mt-5 block text-center w-full px-4 py-2 rounded-lg bg-gradient-to-r from-amber-500 to-neon-purple text-white text-sm font-semibold hover:brightness-110 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    Choose {p.photos} photos
                  </a>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-cyber-muted text-center">
              For comparison, hand restoration by a retoucher usually costs $25–$200 per photo and takes weeks.
            </p>
          </div>
        </section>

        {/* Likeness guarantee */}
        <section className="px-4 pb-16">
          <div className="max-w-4xl mx-auto rounded-2xl border-2 border-amber-400/60 bg-amber-500/[0.04] shadow-[0_0_30px_rgba(245,158,11,0.12)] p-6 sm:p-8">
            <div className="flex flex-col sm:flex-row gap-5">
              <Undo2 className="w-8 h-8 text-amber-400 shrink-0" aria-hidden />
              <div>
                <h2 className="text-xl font-bold text-foreground">The same likeness guarantee, on every photo in the box</h2>
                <p className="mt-2 text-sm text-cyber-muted">
                  AI tools often hand back a slightly different person. We check each restored photo against
                  your original before you ever see it: every face has to score 90 out of 100 or better, with
                  nothing invented and no one removed. If a photo can&apos;t pass, we don&apos;t deliver it and
                  the credit returns to your balance on its own. In an album of 200, that matters 200 times.
                </p>
                <Link href="/restore" className="mt-3 inline-block text-sm font-semibold text-amber-300 underline underline-offset-4 hover:text-amber-200">
                  How the likeness check works
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* Scanning tips */}
        <section id="scanning-tips" className="px-4 pb-16 scroll-mt-24">
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-8">
              <ScanLine className="w-6 h-6 text-amber-400 mx-auto mb-2" aria-hidden />
              <h2 className="text-2xl font-bold text-foreground">How to scan old family photos</h2>
              <p className="mt-2 text-sm text-cyber-muted max-w-xl mx-auto">
                A good scan is the biggest thing you can do for a good restoration. None of this needs special gear.
              </p>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {TIPS.map((t) => (
                <div key={t.title} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                  <h3 className="font-semibold text-foreground">{t.title}</h3>
                  <p className="mt-1 text-sm text-cyber-muted">{t.text}</p>
                </div>
              ))}
            </div>
            <div className="mt-6 bg-cyber-card border border-neon-purple/20 rounded-xl p-5 flex gap-3">
              <Camera className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden />
              <p className="text-sm text-cyber-muted">
                <span className="text-foreground font-semibold">Photos stuck in a sticky album?</span> Don&apos;t pull
                them out. Scan or photograph the page as it is, then crop each picture into its own file before
                uploading — prints glued to old “magnetic” pages tear easily.
              </p>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="px-4 pb-16 scroll-mt-24">
          <div className="max-w-3xl mx-auto">
            <h2 className="text-2xl font-bold text-foreground text-center mb-8">Questions families ask</h2>
            <div className="space-y-3">
              {FAQ.map((f) => (
                <details key={f.q} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5 group">
                  <summary className="font-semibold text-foreground cursor-pointer list-none flex justify-between gap-3">
                    {f.q}
                    <span className="text-amber-400 group-open:rotate-45 transition-transform" aria-hidden>+</span>
                  </summary>
                  <p className="mt-2 text-sm text-cyber-muted">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Siblings */}
        <section className="px-4 pb-20">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-xl font-bold text-foreground text-center mb-6">More ways to look after your photos</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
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
      </main>

      <Footer />
    </div>
  );
}
