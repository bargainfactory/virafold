import type { Metadata } from "next";
import {
  BadgeCheck,
  Camera,
  Crop,
  Download,
  Eye,
  Glasses,
  Lightbulb,
  Printer,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Smartphone,
  Sun,
} from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import PassportPhotoTool from "@/components/passport-photo-tool";
import { PASSPORT_SPECS } from "@/lib/photo/passport-specs";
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
} from "./shared";

const URL_ = `${SITE}/passport-photo`;
const COUNT = PASSPORT_SPECS.length;
const DESCRIPTION = `Take a selfie or upload a photo and get a passport or visa photo at the right size for your country: head height, eye line, background and file size checked. US, UK, Schengen, India, China and ${COUNT - 5}+ more. Free preview, $14.99 for the digital file and a printable 4x6 sheet.`;

export const metadata: Metadata = {
  title: "Passport & Visa Photo at Home: Correct Size for Your Country | Virafold",
  description: DESCRIPTION,
  alternates: { canonical: "/passport-photo" },
  openGraph: {
    title: "Passport & visa photos, made right at home",
    description: DESCRIPTION,
    url: URL_,
    type: "website",
    siteName: "Virafold",
  },
};

const STEPS = [
  { icon: ScanFace, name: "Pick your document", desc: "Choose the country and document. The size, head height, eye line, background colour and file limits are set from the official rules." },
  { icon: Camera, name: "Take or upload a photo", desc: "Use your camera with live hints, or upload a front-facing photo. The checks run on your own device." },
  { icon: Download, name: "Preview, then download", desc: "See a free watermarked preview and retake as often as you like. Pay $14.99 to download the digital file and a 4 x 6 in print sheet." },
];

const CHECKS = [
  { icon: ScanFace, name: "One face, facing the camera", desc: "Exactly one person, head level (within 5°), looking straight at the lens." },
  { icon: Crop, name: "Head size and eye line", desc: "Your head and eyes land inside the office's ranges, measured chin to crown, and centred." },
  { icon: Eye, name: "Eyes open, neutral expression", desc: "Eyes open, mouth closed, and no smile where the office asks for a neutral face." },
  { icon: Sun, name: "Even light", desc: "No strong shadow on one side of your face; not too dark or washed out." },
  { icon: Lightbulb, name: "Sharp and detailed enough", desc: "In focus, with enough resolution for the document's pixel size." },
  { icon: Glasses, name: "Glasses and head coverings", desc: "We tell you each office's rule, and you confirm before making the photo." },
];

const FAQ: QA[] = [
  {
    q: "Will my photo be accepted?",
    a: "We build every photo to the published rules for your document: the print size, the pixel size and file size for uploads, the head height, the eye line and the background colour, and we check your pose, expression and lighting before you pay. The issuing office makes the final decision on every photo, and some offices (Canada passports, Mexico) only accept photos taken by a studio or at the appointment. We say so on those pages and don't sell a photo for them.",
  },
  {
    q: "Do you change my face?",
    a: "No. Here is everything we do: we crop and resize the photo to your document's rules, replace the background with a plain colour if you choose it, and make only a gentle brightness correction if your face is clearly too dark or too bright. Your face is never retouched or generated: we never smooth skin, reshape features, remove blemishes or change skin tone. The US State Department says photos must not be digitally altered or edited with AI, and Canada forbids any alteration at all, which is why we don't make Canadian passport photos. If your document's rules forbid any background change, use a plain white wall and choose 'Keep my background' — we then only crop and size.",
  },
  {
    q: "What if my document doesn't allow any edits?",
    a: "Choose 'Keep my background'. Nothing behind you is changed and we only crop and size the photo to the rules. For the US, UK and Irish passports, whose rules say the photo must not be altered, that option is already selected. Take the photo against a plain white or light wall in even daylight so it needs nothing more. Where an office forbids even cropping or only accepts studio photos (Canada passports, Mexico), we don't sell a photo at all.",
  },
  {
    q: "What do I get for $14.99?",
    a: "The digital file at your document's exact pixel size and file-size limit, ready to upload, plus a 4 x 6 in print sheet with as many copies as fit (six US 2 x 2 in photos, or eight 35 x 45 mm photos) and cut lines. Your files stay available for 30 days.",
  },
  {
    q: "Is a retake free?",
    a: "Yes. Making the preview is free, and you can retake or adjust as many times as you like. You only pay when you download.",
  },
  {
    q: "How do I print the sheet?",
    a: "Order a standard 4 x 6 in (10 x 15 cm) photo print of the sheet at a pharmacy kiosk or photo lab, which usually costs well under a dollar, then cut along the grey lines. You can also print at home on photo paper at 100% scale, not \"fit to page\". Australia asks for lab prints, not inkjet.",
  },
  {
    q: "How much cheaper is this than a photo shop?",
    a: "US pharmacies and photo shops usually charge around $15 to $20 for two printed passport photos and nothing digital. Here, $14.99 gets you the upload file plus a sheet of six or more prints, and you can retake until you're happy.",
  },
  {
    q: "Can I use a selfie?",
    a: "Yes, but a photo taken from about 1 to 1.5 metres away looks more natural than an arm's-length selfie, which makes the nose look bigger. Prop your phone up and use the 3-second timer, or ask someone to take it. Stand facing a window, against a plain light wall.",
  },
  {
    q: "Is my photo private?",
    a: "The face checks run in your browser. Only the photo you choose to make is sent to us; we delete the uploaded original once your photo is made, delete unpaid previews after 7 days and paid files after 30 days. We never use your photo for anything else.",
  },
  {
    q: "Which countries do you support?",
    a: `${COUNT} documents, including US passports and visas, UK, Ireland, Schengen visas, Germany, Australia, New Zealand, India (passport and e-visa), China visa, Japan, South Korea, Singapore, the UAE, Saudi eVisa, Türkiye, Russia, Vietnam, Thailand, Pakistan, Nigeria, Kenya, Ghana, South Africa and more. Each has its own page with the exact numbers and the official source.`,
  },
];

export default function PassportPhotoPage() {
  return (
    <div className="min-h-screen bg-cyber-dark">
      <JsonLd data={serviceSchema({ name: "Passport and visa photo online", description: DESCRIPTION, url: URL_ })} />
      <JsonLd data={howToSchema("How to make a passport or visa photo at home", URL_, "your country and document")} />
      <JsonLd data={faqSchema(FAQ)} />
      <JsonLd data={breadcrumbSchema([{ name: "Virafold", url: SITE }, { name: "Passport & visa photos", url: URL_ }])} />
      <Navbar />

      <section className="pt-28 pb-10 px-4">
        <div className="max-w-4xl mx-auto text-center">
          <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-5">
            <BadgeCheck className="w-3.5 h-3.5" /> {COUNT} documents · official rules · $14.99
          </p>
          <h1 className="text-4xl sm:text-5xl font-bold text-foreground leading-tight">
            Passport &amp; visa photos,
            <span className="block bg-gradient-to-r from-amber-400 via-fuchsia-400 to-electric-blue bg-clip-text text-transparent">
              made right at home
            </span>
          </h1>
          <p className="mt-5 text-lg text-cyber-muted max-w-2xl mx-auto">
            Take a photo with your phone or upload one you have. We size it to your document&apos;s
            exact rules, check your pose and lighting, and give you the upload file and a printable
            sheet. No trip to the photo shop.
          </p>
        </div>
      </section>

      <section className="px-4 pb-16" aria-label="Passport photo tool">
        <div className="max-w-4xl mx-auto">
          <PassportPhotoTool />
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="how-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="how-h" className="text-2xl font-bold text-foreground text-center mb-8">How it works</h2>
          <ol className="grid sm:grid-cols-3 gap-4">
            {STEPS.map((s, i) => (
              <li key={s.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <div className="flex items-center gap-2 mb-2">
                  <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-300 text-xs flex items-center justify-center">{i + 1}</span>
                  <s.icon className="w-5 h-5 text-amber-400" aria-hidden />
                </div>
                <h3 className="font-semibold text-foreground">{s.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{s.desc}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="checks-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="checks-h" className="text-2xl font-bold text-foreground text-center mb-2">What we check before you pay</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            The same things a passport clerk looks at. Each check tells you in plain words how to fix it.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {CHECKS.map((c) => (
              <div key={c.name} className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
                <c.icon className="w-5 h-5 text-amber-400 mb-2" aria-hidden />
                <h3 className="font-semibold text-foreground">{c.name}</h3>
                <p className="mt-1 text-sm text-cyber-muted">{c.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="price-h">
        <div className="max-w-3xl mx-auto">
          <div className="rounded-2xl border-2 border-dashed border-neon-purple/80 shadow-[0_0_24px_rgba(168,85,247,0.22)] bg-cyber-card p-6 sm:p-8">
            <h2 id="price-h" className="text-2xl font-bold text-foreground">One price: $14.99</h2>
            <ul className="mt-4 grid sm:grid-cols-2 gap-3 text-sm text-cyber-muted">
              <li className="flex gap-2"><Smartphone className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden /> The digital file at your document&apos;s exact pixel and file-size rules, ready to upload</li>
              <li className="flex gap-2"><Printer className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden /> A 4 x 6 in print sheet with as many copies as fit, and cut lines</li>
              <li className="flex gap-2"><RefreshCw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden /> Free previews and retakes until you buy</li>
              <li className="flex gap-2"><ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden /> No retouching, ever: your face is never retouched or generated</li>
            </ul>
            <div className="mt-5 rounded-xl border border-neon-purple/30 bg-cyber-dark/60 p-4 text-sm text-cyber-muted">
              <h3 className="font-semibold text-foreground mb-1">Exactly what we change</h3>
              <p>
                We crop and resize your photo, replace the background with a plain colour if you choose it, and
                only gently fix the brightness when your face is clearly too dark or too bright. Your face is never
                retouched or generated. The US says passport photos must not be digitally altered or AI-edited, and
                Canada forbids any alteration. If your document&apos;s rules forbid any background change, use a plain
                white wall and choose &lsquo;Keep my background&rsquo; — we then only crop and size.
              </p>
            </div>
            <p className="mt-5 text-sm text-cyber-muted">
              For comparison, pharmacies and photo shops in the US usually charge about $15 to $20 for two
              printed photos and no digital file. A 4 x 6 in print of your sheet at a kiosk usually costs
              well under a dollar.
            </p>
          </div>
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="countries-h">
        <div className="max-w-4xl mx-auto">
          <h2 id="countries-h" className="text-2xl font-bold text-foreground text-center mb-2">Photo sizes and rules by country</h2>
          <p className="text-sm text-cyber-muted text-center mb-8 max-w-2xl mx-auto">
            Each page lists the exact numbers with a link to the official source. &quot;Read first&quot; means the
            rules vary between offices or there&apos;s a catch worth knowing about; &quot;Studio only&quot; means the office
            doesn&apos;t accept photos made at home.
          </p>
          <CountryList />
        </div>
      </section>

      <section className="px-4 pb-16" aria-labelledby="tips-h">
        <div className="max-w-4xl mx-auto grid md:grid-cols-2 gap-4">
          <div className="bg-cyber-card border border-neon-purple/20 rounded-xl p-5">
            <h2 id="tips-h" className="font-semibold text-foreground mb-2">Tips for a photo that passes</h2>
            <ul className="text-sm text-cyber-muted space-y-1.5 list-disc pl-5">
              <li>Face a window in daylight. Avoid overhead lights that shadow your eyes.</li>
              <li>Stand about half a metre in front of a plain white or light grey wall.</li>
              <li>Have someone take it from 1 to 1.5 m away, or prop the phone up and use the timer.</li>
              <li>Hold the camera at eye level. Keep your head straight and both ears level.</li>
              <li>Hair off your face, glasses off unless the office allows them, neutral face.</li>
              <li>Wear something that contrasts with the background, such as a darker top on white.</li>
            </ul>
          </div>
          <div className="bg-cyber-card border border-amber-400/20 rounded-xl p-5">
            <h2 className="font-semibold text-foreground mb-2">An honest note</h2>
            <p className="text-sm text-cyber-muted">
              We check what can be measured and follow the published rules closely, but the passport or visa
              office always has the final say. Some offices take your photo at the appointment, and a few refuse
              any photo not taken by a studio; their pages here say so plainly, and we don&apos;t sell a photo for
              those. If a rule on our page differs from your office&apos;s instructions, follow your office and tell
              us so we can update it.
            </p>
          </div>
        </div>
      </section>

      <SiblingLinks />
      <FaqList faq={FAQ} />
      <Footer />
    </div>
  );
}
