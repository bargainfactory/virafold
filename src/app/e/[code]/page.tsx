import type { Metadata } from "next";
import Link from "next/link";
import EventGuestView from "@/components/event-guest-view";
import { getEventByCode, isValidCode } from "@/lib/server/event-db";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }> };

/** Private guest gallery: never indexed, never followed, no referrer leaks. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const code = (await params).code.trim().toLowerCase();
  const ev = isValidCode(code) ? getEventByCode(code) : null;
  const title = ev && ev.live && !ev.hasPin ? `${ev.title} — event photos` : "Event photos";
  return {
    title,
    description: "Find the photos you're in with a quick selfie. Matching happens on your phone.",
    robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
    referrer: "no-referrer",
    openGraph: { title, description: "Take a selfie and see every photo you're in." },
  };
}

export default async function EventGuestPage({ params }: Props) {
  const code = (await params).code.trim().toLowerCase();
  return (
    <div className="min-h-screen bg-cyber-dark flex flex-col">
      <header className="px-4 py-4 border-b border-neon-purple/10">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <Link href="/event-gallery" className="text-sm font-semibold text-foreground">
            Virafold <span className="text-cyber-muted font-normal">Event Gallery</span>
          </Link>
          <Link href="/privacy" className="text-xs text-cyber-muted hover:text-foreground">Privacy</Link>
        </div>
      </header>
      <main className="flex-1 px-4 py-8">
        <div className="max-w-6xl mx-auto">
          {isValidCode(code) ? (
            <EventGuestView code={code} />
          ) : (
            <div className="max-w-md mx-auto text-center py-20">
              <h1 className="text-2xl font-bold text-foreground">Gallery not found</h1>
              <p className="mt-3 text-sm text-cyber-muted">Check the link with the organiser.</p>
            </div>
          )}
        </div>
      </main>
      <footer className="px-4 py-6 text-center text-xs text-cyber-muted">
        Hosting an event?{" "}
        <Link href="/event-gallery" className="text-neon-purple-light hover:underline">
          Make a gallery like this one
        </Link>
      </footer>
    </div>
  );
}
