// Nayash Invoice Studio: keeps the app opening with no signal. Set the version in version.js on every release.
importScripts("version.js"); // the one place the version is set
const V = "nis-" + self.NIS_VER, SHELL = ["./", "index.html", "version.js", "supabase.js", "nis-sync.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
// always ask the server first and skip the browser's HTTP cache, so a new release shows on the next open
self.addEventListener("install", (e) => { e.waitUntil(caches.open(V).then((c) => Promise.all(SHELL.map((u) => fetch(new Request(u, { cache: "reload" })).then((r) => r.ok && c.put(u, r))))).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("nis-") && k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // live data is never cached
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((h) => h || caches.match("index.html"))));
});
// phone alerts sent by nis-notify every morning
self.addEventListener("push", (e) => { let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: "Nayash Invoice Studio", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Nayash Invoice Studio", { body: d.body || "", tag: d.tag || "nis", icon: "icon-192.png", badge: "icon-192.png", data: { url: d.url || "./" } })); });
self.addEventListener("notificationclick", (e) => { e.notification.close(); const url = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => { const c = cs.find((x) => x.url.startsWith(self.registration.scope)); if (c) { c.focus(); return c.navigate ? c.navigate(url) : null; } return self.clients.openWindow(url); })); });
