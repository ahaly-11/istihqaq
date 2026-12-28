const CACHE_NAME = "istihqaq-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/pwa-icon.svg"];
// Applicant documents and other stored files: never intercepted, never cached.
const PRIVATE_FILE_PATH = /^\/files\//;

self.addEventListener("install", event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.url.includes("/api/")) return;
  const url = new URL(request.url);
  if (
    url.origin !== self.location.origin ||
    PRIVATE_FILE_PATH.test(url.pathname) ||
    url.pathname === "/healthz"
  )
    return;
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          // Only a successful HTML page shell may replace the offline copy; never an error page or a document.
          const contentType = response.headers.get("content-type") || "";
          if (response.ok && contentType.includes("text/html")) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put("/", copy));
          }
          return response;
        })
        .catch(() => caches.match("/"))
    );
  }
});
