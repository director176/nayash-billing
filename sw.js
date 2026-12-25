// NAYO: keeps the app opening with no signal. V is built from the app's version (APP_VER).
const V = "nis-2.261225.3", SHELL = ["./", "index.html", "supabase.js", "nis-sync.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
// the app opens from the phone's own copy at once; a new release is fetched whole in the background and takes over when it is complete
self.addEventListener("install", (e) => { e.waitUntil(caches.open(V).then((c) => Promise.all(SHELL.map((u) => fetch(new Request(u, { cache: "reload" })).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return c.put(u, r); })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("nis-") && k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // live data is never cached
  const page = e.request.mode === "navigate", name = u.pathname.split("/").pop(), shell = page ? /^(index\.html)?$/.test(name) : SHELL.includes(name);
  const net = () => fetch(e.request, { cache: "no-cache" }).then((r) => { if (r.ok && !u.search) { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); } return r; });
  e.respondWith(caches.open(V).then((c) => shell ? c.match(page ? "index.html" : name).then((h) => h || net()) : net().catch(() => c.match(e.request, { ignoreSearch: true }).then((h) => h || (page ? c.match("index.html") : Response.error())))));
});
// phone alerts sent by nis-notify every morning
self.addEventListener("push", (e) => { let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: "NAYO", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "NAYO", { body: d.body || "", tag: d.tag || "nis", icon: "icon-192.png", badge: "icon-192.png", data: { url: d.url || (/^[0-9a-f-]{36}$/.test(d.id || "") ? "./#e=" + d.id : "./") } })); });
self.addEventListener("notificationclick", (e) => { e.notification.close(); const url = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => { const c = cs.find((x) => x.url.startsWith(self.registration.scope)); if (c) { c.focus(); return c.navigate ? c.navigate(url) : null; } return self.clients.openWindow(url); })); });
