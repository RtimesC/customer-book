const CACHE = "customer-book-shell-v6-" + self.registration.scope;
const ASSETS = [
  "./", "./index.html", "./app.css", "./app.mjs", "./data.mjs", "./backup.mjs",
  "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"
];
const urls = new Set(ASSETS.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) =>
      name.startsWith("customer-book-shell-") && name.endsWith(self.registration.scope) && name !== CACHE
    ).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  if (event.request.mode === "navigate" && event.request.url.startsWith(self.registration.scope)) {
    event.respondWith(caches.open(CACHE).then((cache) => cache.match("./index.html"))
      .then((response) => response || fetch(event.request)));
  } else if (urls.has(event.request.url)) {
    event.respondWith(caches.open(CACHE).then((cache) => cache.match(event.request))
      .then((response) => response || fetch(event.request)));
  }
});
