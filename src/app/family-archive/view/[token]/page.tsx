import type { Metadata } from "next";
import Link from "next/link";
import { Images, ShieldCheck } from "lucide-react";
import Navbar from "@/components/navbar";
import Footer from "@/components/footer";
import FamilyArchiveViewer from "@/components/family-archive-viewer";
import { getArchiveByToken, listArchiveItems } from "@/lib/server/archive-db";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };

/** Private family link: never indexed, never followed, never cached publicly. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const album = getArchiveByToken(token);
  return {
    title: album ? `${album.title} — family album | Virafold` : "Family album | Virafold",
    description: "A private family photo album shared from Virafold.",
    robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
    referrer: "no-referrer",
  };
}

export default async function SharedAlbumPage({ params }: Props) {
  const { token } = await params;
  const album = getArchiveByToken(token);
  const items = album
    ? listArchiveItems(album.id)
        .filter((i) => i.status === "ready")
        .map((i) => ({ id: i.restorationId, who: i.who, when: i.when, where: i.where, story: i.story, likeness: i.likeness }))
    : [];

  return (
    <div className="min-h-screen bg-cyber-dark">
      <Navbar />
      <main className="pt-28 pb-20 px-4">
        {!album ? (
          <div className="max-w-lg mx-auto text-center bg-cyber-card border border-neon-purple/30 rounded-2xl p-8">
            <Images className="w-8 h-8 text-amber-400 mx-auto mb-3" aria-hidden />
            <h1 className="text-2xl font-bold text-foreground">This album link isn&apos;t active</h1>
            <p className="mt-2 text-sm text-cyber-muted">
              Whoever shared it may have turned sharing off. Ask them to send a fresh link.
            </p>
            <Link href="/family-archive" className="mt-5 inline-block text-sm font-semibold text-amber-300 underline underline-offset-4">
              Make a family album of your own
            </Link>
          </div>
        ) : (
          <div className="max-w-6xl mx-auto">
            <header className="text-center mb-10">
              <p className="inline-flex items-center gap-2 text-xs text-amber-300 border border-amber-400/30 rounded-full px-3 py-1 mb-4">
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden /> Shared privately with family
              </p>
              <h1 className="text-3xl sm:text-4xl font-bold text-foreground">{album.title}</h1>
              <p className="mt-2 text-sm text-cyber-muted">
                {album.decade ? `${album.decade} · ` : ""}
                {items.length} restored photograph{items.length === 1 ? "" : "s"}
              </p>
            </header>
            <FamilyArchiveViewer token={token} title={album.title} decade={album.decade} items={items} />
            <p className="mt-12 text-center text-xs text-cyber-muted">
              Every photo here was checked against its original scan to make sure it&apos;s still the same
              person. <Link href="/family-archive" className="text-amber-300 underline underline-offset-4">Restore your own family album</Link>
            </p>
          </div>
        )}
      </main>
      <Footer />
    </div>
  );
}
