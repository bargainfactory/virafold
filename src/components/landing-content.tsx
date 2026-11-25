import Navbar from "@/components/navbar";
import Hero from "@/components/hero";
import TryGenerator from "@/components/try-generator";
import HowItWorks from "@/components/how-it-works";
import ProofTools from "@/components/proof-tools";
import RestoreShowcase from "@/components/restore-showcase";
import Services from "@/components/services";
import SuccessStories from "@/components/success-stories";
import Pricing from "@/components/pricing";
import TrustPillars from "@/components/trust-pillars";
import FinalCta from "@/components/final-cta";
import BlogPreview from "@/components/blog-preview";
import Footer from "@/components/footer";
import MotionProvider from "@/components/motion-provider";
import ScrollFilm from "@/components/scroll-film";

/** Visible seam between major beats — the old 2% luminance alternation read
 *  as one continuous black scroll. */
const Seam = () => (
  <div aria-hidden className="h-px max-w-5xl mx-auto bg-gradient-to-r from-transparent via-neon-purple/20 to-transparent" />
);

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://virafold.ai/#org",
      name: "Virafold",
      url: "https://virafold.ai",
      slogan: "One idea, folded into everything.",
      email: "hello@virafold.ai",
    },
    {
      "@type": "WebSite",
      "@id": "https://virafold.ai/#website",
      url: "https://virafold.ai",
      name: "Virafold",
      publisher: { "@id": "https://virafold.ai/#org" },
    },
    {
      "@type": "SoftwareApplication",
      name: "Virafold",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      url: "https://virafold.ai",
      description:
        "AI content repurposing platform for faceless creators: turn one long-form input into short-form clips, carousels, newsletters, and threads — then schedule, grow an owned audience, and track revenue.",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
        description: "Free tier available; paid plans with monthly generation allowances.",
      },
      publisher: { "@id": "https://virafold.ai/#org" },
    },
  ],
};

/** The full landing page, shared by / (default locale) and /[lang] routes. */
export default function LandingContent() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
      />
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <ScrollFilm />
      <Navbar />
      {/* Narrative order: promise + proof visual → how → try it → wow moment →
          what's inside → why trust it → capabilities → price → read more →
          close. The close is the LAST thing before the footer. */}
      <MotionProvider>
        <main id="main">
          <Hero />
          <Seam />
          <HowItWorks />
          <ProofTools />
          <TryGenerator />
          <Seam />
          <RestoreShowcase />
          <Seam />
          <Services />
          <TrustPillars />
          <SuccessStories />
          <Seam />
          <Pricing />
          <BlogPreview />
          <FinalCta />
        </main>
      </MotionProvider>
      <Footer />
    </>
  );
}
