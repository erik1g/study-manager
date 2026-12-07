// The service worker of Study Manager. It only shows push messages and opens
// the app where a tap on one leads. It caches nothing, so the app is always
// the one the server has.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = { title: "Study Manager", body: "", url: "/benachrichtigungen", tag: "study" };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // Not ours or empty: show the plain message.
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      icon: "/icon.svg",
      badge: "/icon.svg",
      data: { url: message.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin);
  // Only paths of this app.
  const target = url.origin === self.location.origin ? url.pathname + url.search : "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        // The app moves there itself, without loading anew.
        open.postMessage({ type: "open", url: target });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
