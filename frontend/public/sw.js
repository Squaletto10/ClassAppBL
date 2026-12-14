// ClassApp service worker: receives push notifications even when the app is closed.
// Served from the site root (/sw.js) so it covers the whole app.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data && event.data.text() }; }
  const title = data.title || "ClassApp";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.tag || undefined,        // same tag replaces the previous one (e.g. chat)
      renotify: !!data.tag,
      data: { url: data.url || "/" },
    })
  );
});

// Tapping the notification opens the app on the right page (or focuses it if already open).
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (new URL(c.url).origin === self.location.origin) {
        try { await c.focus(); } catch (e) {}
        try { return await c.navigate(target); } catch (e) { return; }
      }
    }
    return self.clients.openWindow(target);
  })());
});
