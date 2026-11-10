import type { MetadataRoute } from "next";

// The PWA manifest: lets every platform install Virafold as an app —
// Android/Chrome (native install prompt), iOS/iPadOS (Add to Home Screen),
// Windows/macOS/Linux via Chrome or Edge (Install app). One codebase,
// standalone window, home-screen icon everywhere.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Virafold — AI Content Repurposing",
    short_name: "Virafold",
    description:
      "Turn one recording into Shorts, carousels, newsletters and threads — the AI content engine for faceless creators.",
    id: "/",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0a0a0f",
    theme_color: "#141143",
    categories: ["productivity", "video", "social"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-512-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
