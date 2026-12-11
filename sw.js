const CACHE = "weld-journal-26118-v0.5.0";
const ROOT = new URL("./", self.location);
const files = ["./", "index.html", "style.css", "app.js", "weld-map.js", "journal.js", "xlsx.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(files.map(file => new Request(new URL(file, ROOT), {cache: "reload"})))
  ).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith("weld-journal-26118-") && key !== CACHE)
      .map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if ([
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/build/pdf.min.mjs",
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/build/pdf.worker.min.mjs"
  ].includes(url.href)) {
    event.respondWith(caches.open("weld-map-pdfjs-5.6.205").then(async cache =>
      await cache.match(url.href) || fetch(event.request)
    ));
    return;
  }
  if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;
  const path = event.request.mode === "navigate" && [ROOT.pathname, new URL("index.html", ROOT).pathname].includes(url.pathname)
    ? ROOT : url;
  if (!files.some(file => new URL(file, ROOT).href === path.href)) return;
  event.respondWith(caches.open(CACHE).then(cache =>
    cache.match(path.href).then(response => response || fetch(event.request))
  ));
});
