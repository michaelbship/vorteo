import { WEB_NOTIFICATION_CLICK_EVENT } from "./model";
import type { NotificationOpenSource, NotificationTap } from "./source";
import { isWeb } from "@/constants/platform";

/** Posted by the push worker when a notification is tapped while the app is open. */
const WORKER_CLICK_MESSAGE = "vorteo:notification-click";
/** Set by the push worker on the URL it opens when the app was closed. */
const LAUNCH_PARAM = "notification";

function asData(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

// Read at load, before startup routing replaces the URL.
const launchSearch = isWeb ? window.location.search : "";

function readLaunchTap(): NotificationTap | null {
  const raw = new URLSearchParams(launchSearch).get(LAUNCH_PARAM);
  if (!raw) return null;
  const url = new URL(window.location.href);
  if (url.searchParams.has(LAUNCH_PARAM)) {
    url.searchParams.delete(LAUNCH_PARAM);
    window.history.replaceState(window.history.state, "", url);
  }
  try {
    return { id: "web:launch", data: asData(JSON.parse(raw)) };
  } catch {
    return null;
  }
}

export function createNotificationOpenSource(): NotificationOpenSource {
  let nextId = 0;
  return {
    subscribe(onTap) {
      if (!isWeb) return () => {};
      function receive(event: Event) {
        if (!(event instanceof CustomEvent)) return;
        event.preventDefault();
        onTap({ id: `web:${++nextId}`, data: event.detail?.data });
      }
      function receiveFromWorker(event: MessageEvent) {
        if (asData(event.data)?.type !== WORKER_CLICK_MESSAGE) return;
        onTap({ id: `web:${++nextId}`, data: asData(event.data.data) });
      }
      window.addEventListener(WEB_NOTIFICATION_CLICK_EVENT, receive);
      // Absent outside secure contexts.
      const workers = "serviceWorker" in navigator ? navigator.serviceWorker : null;
      workers?.addEventListener("message", receiveFromWorker);
      return () => {
        window.removeEventListener(WEB_NOTIFICATION_CLICK_EVENT, receive);
        workers?.removeEventListener("message", receiveFromWorker);
      };
    },
    async takeLaunchTap() {
      return isWeb ? readLaunchTap() : null;
    },
    acknowledge() {},
  };
}
