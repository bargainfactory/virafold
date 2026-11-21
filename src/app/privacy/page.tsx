"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";

const sections: { title: string; content: ReactNode }[] = [
  {
    title: "Information We Collect",
    content: "We collect information you provide directly, including your name, email address, payment information, and content you upload to our platform. We also collect usage data such as pages visited, features used, and interaction patterns to improve our services.",
  },
  {
    title: "How We Use Your Information",
    content: "Your information is used to provide and improve our AI content repurposing services, process payments, communicate with you about your account, and send relevant updates about new features and service improvements.",
  },
  {
    title: "Content & Data Processing",
    content: "Content you upload is processed by our AI pipeline to generate repurposed assets. Your original content and generated assets are stored securely and are only accessible by you and authorized team members. We do not use your content to train our AI models without explicit consent.",
  },
  {
    title: "Photos, Faces & Retention",
    content: "Photo tools process the images you choose to upload. Restorations and headshots stay in your account with your untouched originals until you ask us to delete them. Passport and visa photo orders are deleted 7 days after creation if unpaid and 30 days after purchase. Photo-to-video files are deleted after 90 days. Event galleries, including every photo and the face data used for guest search, are deleted when the event expires (90 days after it goes live) or when the organiser deletes it. Face matching for event galleries runs on the device: the organiser's browser computes a numeric face signature for each event photo, and a guest's selfie is compared on the guest's own phone and is never uploaded to us. Organisers must tell their guests that photos are searchable by face, guests can hide photos of themselves from the gallery, and face search can be switched off for any event. We never use your photos or face data to train AI models, and we never sell or share them for advertising.",
  },
  {
    title: "Google & YouTube Data",
    content: (
      <>
        Virafold uses YouTube API Services. When you choose to connect a YouTube channel under
        Settings → Connected accounts, you sign in with Google and grant Virafold permission to:
        upload the videos you choose to publish to your channel; set their thumbnails, captions and
        privacy status (for example, switching a scheduled video to public); and read your channel&apos;s
        name, ID and picture, and the view, like and comment counts of the videos Virafold uploaded,
        so we can show you how they perform. We store the access tokens Google gives us, your
        channel ID and name, and the IDs of the videos we uploaded for you. We use this data only to
        provide these features to you. We never sell it, never use it for advertising, never use it
        to train AI models, and never share it with anyone except as needed to deliver the features
        you ask for or when required by law. Our use and transfer of information received from
        Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer" className="text-neon-purple hover:underline">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements. Disconnecting YouTube in Virafold deletes the
        tokens we hold; you can also revoke Virafold&apos;s access at any time from your{" "}
        <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer" className="text-neon-purple hover:underline">
          Google Account&apos;s third-party connections
        </a>{" "}
        page. To have all stored YouTube data deleted, disconnect the channel or email
        justin@virafold.ai, and we will delete it within 30 days. By connecting YouTube you agree to
        the{" "}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer" className="text-neon-purple hover:underline">
          YouTube Terms of Service
        </a>
        , and Google&apos;s handling of your data is described in the{" "}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="text-neon-purple hover:underline">
          Google Privacy Policy
        </a>
        .
      </>
    ),
  },
  {
    title: "Data Sharing",
    content: "We do not sell your personal information. We may share data with trusted service providers (payment processors, cloud hosting, analytics) who are bound by data protection agreements. We may also share data when required by law.",
  },
  {
    title: "Data Security",
    content: "We implement industry-standard security measures including encryption in transit and at rest, regular security audits, access controls, and secure data centers. We use SOC 2 compliant infrastructure for all data storage.",
  },
  {
    title: "Your Rights",
    content: "You have the right to access, correct, or delete your personal data at any time. You can export your content and assets, and request complete account deletion. Contact justin@virafold.ai for any data requests.",
  },
  {
    title: "Cookies",
    content: "We use essential cookies for authentication and session management, and optional analytics cookies to understand how our platform is used. You can manage cookie preferences in your browser settings.",
  },
  {
    title: "Changes to This Policy",
    content: "We may update this privacy policy from time to time. We will notify you of significant changes via email or through an in-app notification. Continued use of our services after changes constitutes acceptance.",
  },
];

export default function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <>
      <Navbar />
      <main className="pt-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-sm text-cyber-muted hover:text-foreground transition-colors mb-8"
          >
            <ArrowLeft className="w-4 h-4" />
            {t("nav.backHome")}
          </Link>

          <h1 className="text-3xl font-bold text-foreground mb-2">{t("privacy.title")}</h1>
          <p className="text-sm text-cyber-muted mb-10">Last updated: November 20, 2026</p>

          <div className="space-y-8">
            {sections.map((section, i) => (
              <div key={section.title}>
                <h2 className="text-lg font-semibold text-foreground mb-2">
                  {i + 1}. {section.title}
                </h2>
                <p className="text-foreground/70 leading-relaxed">{section.content}</p>
              </div>
            ))}
          </div>

          <div className="mt-12 pt-8 border-t border-cyber-border">
            <p className="text-sm text-cyber-muted">
              Questions about this policy? Contact us at{" "}
              <a href="mailto:justin@virafold.ai" className="text-neon-purple hover:underline">
                justin@virafold.ai
              </a>
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
