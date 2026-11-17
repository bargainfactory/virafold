import type { Metadata } from "next";
import Link from "next/link";
import {
  CalendarHeart,
  Camera,
  Download,
  EyeOff,
  GraduationCap,
  Heart,
  Medal,
  Mic,
  PartyPopper,
  QrCode,
  ScanFace,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  UserX,
} from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import EventGalleryTool from "@/components/event-gallery-tool";

const PAGE_URL = "https://virafold.ai/event-gallery";
const TITLE = "Event Photo Gallery with Selfie Search — Guests Find Their Photos | Virafold";
const DESCRIPTION =
  "Upload your event photos once and share one link or QR code. Each guest takes a selfie and sees every photo they're in, in seconds. Face matching runs on the guest's own phone. $29 per event: up to 1,000 photos, unlimited guests, 90 days.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/event-gallery" },
  openGraph: {
    title: "Every guest finds their own photos in seconds",
    description: DESCRIPTION,
    url: PAGE_URL,
    type: "website",
    siteName: "Virafold",
  },
  twitter: {
    card: "summary_large_image",
    title: "Every guest finds their own photos in seconds",
    description: DESCRIPTION,
  },
};

const OCCASIONS = [
  { icon: Heart, name: "Weddings", desc: "Guests find themselves on the dance floor without scrolling through 800 photos." },
  { icon: PartyPopper, name: "Parties & reunions", desc: "Birthdays, anniversaries, family reunions. Everyone leaves with their own set." },
  { icon: Mic, name: "Conferences", desc: "Speakers and attendees pull their own shots for LinkedIn the same afternoon." },
  { icon: GraduationCap, name: "School events", desc: "Parents find their child at the play or graduation, behind a PIN." },
  { icon: Medal, name: "Races & sports", desc: "Runners find their finish-line photos with a selfie instead of a bib number." },
  { icon: CalendarHeart, name: "Church & community", desc: "Retreats, galas and fundraisers, shared with the people who were there." },
];

const ORGANISER_STEPS = [
  { icon: CalendarHeart, name: "Create the event", text: "Give it a name and date. Add a 4-digit PIN if you want, and choose whether guests can search by face." },
  { icon: Upload, name: "Drop in your photos", text: "Drag a whole folder, up to 1,000 photos. Your browser resizes each one and reads the faces before anything uploads." },
  { icon: QrCode, name: "Share one link", text: "Copy the guest link, download the QR code, or print the ready-made table card." },
  { icon: EyeOff, name: "Stay in control", text: "Hide or delete any photo, review removal requests, or switch face search off at any time." },
];

const GUEST_STEPS = [
  { icon: Smartphone, name: "Open the link", text: "Scan the QR code or tap the link. No app and no account." },
  { icon: Camera, name: "Take a selfie", text: "A short notice explains that the selfie stays on the phone. When the guest continues, the gallery's face signatures load onto their phone and the front camera opens." },
  { icon: ScanFace, name: "See your photos", text: "Photos you're in appear first, closest matches at the top. Tap “Show more like me” to widen the search." },
  { icon: Download, name: "Save them", text: "Download one photo at full size, or all of yours at once as a ZIP file." },
];

const PRIVACY = [
  {
    icon: Smartphone,
    name: "The selfie never leaves the phone",
    desc: "A guest's selfie is turned into a short list of numbers inside their own browser and compared with the gallery there. It is never uploaded, stored or sent to us. The gallery's face signatures are sent to a phone only after that guest chooses to search.",
  },
  {
    icon: ScanFace,
    name: "Faces are read on your computer",
    desc: "When you upload, your browser finds the faces in each photo and saves them as numbers, not pictures. Photos are re-saved without GPS location or camera details.",
  },
  {
    icon: UserX,
    name: "Anyone can take their photos down",
    desc: "Every guest has a “Remove photos of me” button. Matched photos are hidden from the gallery at once (up to 30 per request; any more are flagged for you), and you decide whether to delete them.",
  },
  {
    icon: Trash2,
    name: "Deleted when the event ends",
    desc: "After 90 days the photos and all face data are deleted. Turning face search off, or deleting the event, deletes the face data straight away.",
  },
];

const FAQ = [
  {
    q: "How do guests find their photos?",
    a: "They open your link or scan the QR code, take a selfie (or pick a photo of themselves), and the gallery shows every photo they're in, closest matches first. It usually takes a few seconds. Guests don't need an app or an account.",
  },
  {
    q: "Is the selfie uploaded anywhere?",
    a: "No. The selfie is analysed inside the guest's own browser and compared with the gallery's face signatures on their phone. It is never sent to Virafold or stored. When they close the page, it's gone. The face signatures (compact numbers, not pictures) are sent to the phone only after the guest reads the notice and chooses to search; guests who just browse never receive them.",
  },
  {
    q: "What does it cost?",
    a: "$29 per event, paid once. That covers up to 1,000 photos, unlimited guests and unlimited downloads, and the gallery stays online for 90 days. You can set it up, upload 25 photos and try the guest page for free before you pay.",
  },
  {
    q: "Do I need to tell guests that photos can be searched by face?",
    a: "Yes, and we ask you to confirm it before face search is switched on. A line on the invitation, a sign at the venue, or a message to guests is enough. Guests also see a short notice before their camera opens, and anyone can ask for photos of them to be hidden.",
  },
  {
    q: "What if someone doesn't want to be in the gallery?",
    a: "They tap “Remove photos of me”. Up to 30 of the photos matched to them are hidden from everyone immediately (any more are flagged for you), and you get a removal request to review: delete the photos, or put them back if they were matched by mistake.",
  },
  {
    q: "Can I make the gallery private?",
    a: "Yes. The link uses an 8-character code that can't be guessed, gallery pages are never listed on search engines, and you can add a 4-digit PIN that guests enter once. You can also turn face search off so guests simply browse.",
  },
  {
    q: "How accurate is the face matching?",
    a: "It finds most photos where a face is clear and reasonably large, including group shots. Faces turned away, heavily shadowed or very small in the frame can be missed, so the full gallery is always there to browse too. “Show more like me” widens the search if a guest thinks something is missing.",
  },
  {
    q: "What photo formats and sizes can I upload?",
    a: "JPEG, PNG, WebP and, in browsers that can open them, HEIC. Photos are resized to 2,560 pixels on the long side before upload, which keeps them sharp for phones, screens and prints up to about 8×10 inches.",
  },
  {
    q: "What happens after 90 days?",
    a: "The guest link closes and the photos, thumbnails and face data are deleted from our servers. Download anything you want to keep before then. Unpublished drafts are deleted after 30 days.",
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

const serviceSchema = {
  "@context": "https://schema.org",
  "@type": "Service",
  name: "Virafold Event Gallery",
  serviceType: "Event photo sharing with selfie face search",
  description: DESCRIPTION,
  url: PAGE_URL,
  provider: { "@type": "Organization", name: "Virafold", url: "https://virafold.ai" },
  areaServed: "Worldwide",
  audience: { "@type": "Audience", audienceType: "Event photographers, hosts and organisers" },
  offers: {
    "@type": "Offer",
    name: "One event gallery",
    price: "29.00",
    priceCurrency: "USD",
    url: PAGE_URL,
    availability: "https://schema.org/InStock",
    description: "Up to 1,000 photos, unlimited guests, selfie search, 90 days online.",
  },
};

const howToSchema = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "How to let every guest find their own event photos",
  description: "Share an event's photos so each guest can find the ones they're in with a selfie.",
  totalTime: "PT10M",
  estimatedCost: { "@type": "MonetaryAmount", currency: "USD", value: "29" },
  step: [...ORGANISER_STEPS, ...GUEST_STEPS.slice(1)].map((s, i) => ({
    "@type": "HowToStep",
    position: i + 1,
    name: s.name,
    text: s.text,
  })),
};

const SIBLINGS = [
  { href: "/passport-photo", name: "Passport & visa photos", desc: "A correctly sized, evenly lit photo for your country, from a selfie." },
  { href: "/family-archive", name: "Family archive batches", desc: "Scan, restore and organise a whole box of family photos." },
  { href: "/photo-to-video", name: "Photo to video", desc: "Turn old or new photos into a short moving clip." },
  { href: "/restore", name: "Photo restoration", desc: "Repair damaged photos without changing the person." },
];

export default function EventGalleryPage() {
  return (
    <div className="min-h-screen bg-cyber-dark">
      {[faqSchema, serviceSchema, howToSchema].map((s, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(s) }} />
      ))}
      <Navbar />

      <section className="pt-28 pb-10 px-4">
        <div className="max-w-4xl mx-auto text-center">
          <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-5">
            <ShieldCheck className="w-3.5 h-3.5" /> Selfie search that stays on the guest&apos;s phone
          </p>
          <h1 className="text-4xl sm:text-5xl font-bold text-foreground leading-tight">
            Every guest finds their own photos
            <span className="block bg-gradient-to-r from-amber-400 via-fuchsia-400 to-electric-blue bg-clip-text text-transparent">
              in seconds.
            </span>
          </h1>
          <p className="mt-5 text-lg text-cyber-muted max-w-2xl mx-auto">
            Upload the photos from your wedding, party, conference or race once. Share one link or QR
            code. Each guest takes a selfie and sees every photo they&apos;re in, without scrolling
            through hundreds of pictures of other people.
          </p>
          <p className="mt-4 text-sm text-cyber-muted">
            <span className="text-foreground font-semibold">$29 per event</span> · up to 1,000 photos ·
            unlimited guests · 90 days online
          </p>
          <a
            href="#event-tool"
            className="mt-6 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm shadow-lg shadow-neon-purple/30 hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <Upload className="w-4 h-4" /> Set up your event free
          </a>
        </div>
      </section>

      <section id="event-tool" className="px-4 pb-16 scroll-mt-24" aria-label="Your event galleries">
        <div className="max-w-4xl mx-auto">
          <EventGalleryTool />
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">Made for events with lots of people</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            The bigger the event, the harder it is to find yourself in the photos. That&apos;s the problem
            this solves.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {OCCASIONS.map((o) => (
              <div key={o.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <o.icon className="w-5 h-5 text-amber-400 mb-2" aria-hidden />
                <h3 className="font-semibold text-foreground">{o.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{o.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-8">How it works</h2>
          <div className="grid md:grid-cols-2 gap-6">
            {[
              { title: "For the photographer or host", steps: ORGANISER_STEPS },
              { title: "For your guests", steps: GUEST_STEPS },
            ].map((col) => (
              <div key={col.title} className="bg-cyber-card border border-neon-purple/20 rounded-2xl p-6">
                <h3 className="font-semibold text-foreground mb-4">{col.title}</h3>
                <ol className="space-y-4">
                  {col.steps.map((s, i) => (
                    <li key={s.name} className="flex gap-3">
                      <span className="shrink-0 w-8 h-8 rounded-full bg-neon-purple/15 border border-neon-purple/40 flex items-center justify-center text-xs font-semibold text-foreground">
                        {i + 1}
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                          <s.icon className="w-4 h-4 text-amber-400" aria-hidden /> {s.name}
                        </p>
                        <p className="text-sm text-cyber-muted mt-0.5">{s.text}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-2">Private by design</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            Face search is useful, and it should also be fair to the people in the photos. Here is
            exactly what happens to faces.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            {PRIVACY.map((p) => (
              <div key={p.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <p.icon className="w-5 h-5 text-emerald-300 mb-2" aria-hidden />
                <h3 className="font-semibold text-foreground">{p.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{p.desc}</p>
              </div>
            ))}
          </div>
          <div className="mt-6 bg-cyber-card border border-amber-400/20 rounded-xl p-5 text-sm text-cyber-muted">
            <span className="text-foreground font-semibold">You tell guests first.</span> Before face search
            is switched on, we ask you to confirm that guests have been told the photos can be searched by
            face. Guests see a short notice before their camera opens. Prefer no face search at all? Switch
            it off and the gallery becomes a simple, private photo album.
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-3xl mx-auto">
          <div className="rounded-2xl border-2 border-dashed border-neon-purple/80 bg-neon-purple/[0.04] shadow-[0_0_24px_rgba(168,85,247,0.2)] p-6 sm:p-8 text-center">
            <h2 className="text-2xl font-bold text-foreground">One price per event: $29</h2>
            <ul className="mt-4 grid sm:grid-cols-2 gap-2 text-sm text-cyber-muted text-left max-w-lg mx-auto">
              <li>✓ Up to 1,000 photos</li>
              <li>✓ Unlimited guests and downloads</li>
              <li>✓ Selfie search on every phone</li>
              <li>✓ Online for 90 days</li>
              <li>✓ QR code and printable table card</li>
              <li>✓ Optional 4-digit guest PIN</li>
            </ul>
            <p className="mt-4 text-xs text-cyber-muted">
              Set up and preview with 25 photos for free. Pay only when you publish.
            </p>
            <a
              href="#event-tool"
              className="mt-5 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 via-neon-purple to-electric-blue text-white font-semibold text-sm hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            >
              Start your event gallery
            </a>
          </div>
        </div>
      </section>

      <section className="px-4 pb-16">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl font-bold text-foreground text-center mb-8">Questions organisers ask</h2>
          <div className="space-y-3">
            {FAQ.map((f) => (
              <details key={f.q} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5 group">
                <summary className="font-semibold text-foreground cursor-pointer list-none focus:outline-none focus-visible:underline">{f.q}</summary>
                <p className="mt-2 text-sm text-cyber-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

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

      <Footer />
    </div>
  );
}
