// Vorteo push worker. It shows notifications the Host pushes and routes taps into the app.
// It has no fetch handler and caches nothing, so it never changes how the app loads.
// Its file name carries the first 16 hex characters of the SHA-256 of these bytes, because a
// published interface never changes the bytes behind a URL. After any edit, rename the file and
// update WEB_PUSH_WORKER_URL in packages/app/src/web-push/browser.ts; a test checks they agree.

const FALLBACK = { title: "Vorteo", body: "A thread has a question for you.", data: {} };

function readMessage(event) {
  try {
    const message = event.data ? event.data.json() : null;
    return message && typeof message.title === "string" ? message : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Browsers require a visible notification for every push, so a malformed one still shows.
self.addEventListener("push", (event) => {
  const message = readMessage(event);
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: typeof message.body === "string" ? message.body : "",
      tag: typeof message.tag === "string" ? message.tag : undefined,
      data: message.data && typeof message.data === "object" ? message.data : {},
      icon: "/pwa-icon-192.png",
      badge: "/pwa-icon-192.png",
      // An urgent notice, such as a signed-out account, stays up until the owner acts on it.
      requireInteraction: message.requireInteraction === true,
    }),
  );
});

async function openApp(data) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const appWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
  if (appWindow) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no target origin
    appWindow.postMessage({ type: "vorteo:notification-click", data });
    // Focus can be refused; the message above still reaches the open app.
    await appWindow.focus().catch(() => undefined);
    return;
  }
  await self.clients.openWindow(`/?notification=${encodeURIComponent(JSON.stringify(data))}`);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data || {}));
});
