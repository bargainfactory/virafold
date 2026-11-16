/* Virafold service worker — minimal on purpose.
 * Exists so the site qualifies as an installable PWA on every platform and
 * can open to a friendly shell offline. Network-first for everything; only
 * the landing shell and icons are kept as an offline fallback. /api is never
 * touched — live data stays live. */
const CACHE = "virafold-shell-v1";
// Kept small on purpose: the worker is registered as the page starts to load
// (the browser's install offer waits for it), so this precache downloads
// alongside the page itself. The 512px icon (229 KB) is not in it - no page
// shows that file, and the browser fetches it by itself when it installs.
const SHELL = ["/", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only same-origin GET navigations/assets; APIs and uploads pass straight through.
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // Refresh the shell copy opportunistically.
        if (SHELL.includes(url.pathname) && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(e.request);
        if (hit) return hit;
        // Offline navigation falls back to the cached landing shell.
        if (e.request.mode === "navigate") {
          const shell = await caches.match("/");
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});
