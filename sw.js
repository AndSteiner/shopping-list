// Caches the app shell so it opens instantly (and installs as an app).
// The list itself always comes live (PocketBase, via Home Assistant).
importScripts("version.js"); // sets self.APP_VERSION
const CACHE = `shopping-list-${self.APP_VERSION}`;
const SHELL = ["./", "index.html", "version.js", "style.css", "app.js", "manifest.webmanifest", "icon.svg", "icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first, fall back to cache. Only same-origin + the HA websocket library.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const cacheable = e.request.method === "GET" &&
    (url.origin === self.location.origin || url.hostname === "cdn.jsdelivr.net");
  if (!cacheable) return;
  e.respondWith(
    // no-cache: always ask the server whether a file changed, so the page and its
    // script never come from two different versions.
    fetch(e.request, url.origin === self.location.origin ? { cache: "no-cache" } : undefined)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
