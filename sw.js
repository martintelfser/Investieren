// Service Worker des Kassabuchs: App-Dateien offline bereithalten (Netz zuerst, sonst Cache)
const CACHE = "investieren-v93";
const FILES = ["./", "index.html", "config.js", "manifest.webmanifest", "icon2-192.png", "icon2-180.png", "icon2-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("investieren-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  const own = url.origin === location.origin;
  const lib = ["www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname);
  if (!own && !lib) return; // Firebase-Datenverkehr nicht anfassen
  const key = own && (url.pathname.endsWith("prices.json") || url.pathname.endsWith("countries.json") || url.pathname.endsWith("dividends.json") || url.pathname.endsWith("buys.json") || url.pathname.includes("/charts/")) ? new Request(url.origin + url.pathname) : e.request;
  e.respondWith(
    fetch(own ? new Request(e.request, { cache: "no-cache" }) : e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
      return r;
    }).catch(() => caches.match(key))
  );
});

// Benachrichtigung anzeigen (Versand: cloudflare/worker.js)
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.titel || "Investieren", {
    body: d.text || "", icon: "icon2-192.png", badge: "badge.png", tag: d.id || undefined, lang: "de", data: { go: d.go || "" }
  }));
});

// Antippen öffnet die passende Stelle in der App
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const go = (e.notification.data || {}).go || "";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(l => {
    const f = l.find(c => c.url.startsWith(self.registration.scope));
    if (f) { f.postMessage({ go }); return f.focus(); }
    return self.clients.openWindow("./" + (go ? "?go=" + go : ""));
  }));
});
