import { createPortal } from "react-dom";
import { useEffect, useRef } from "react";
import { Shield, Zap } from "lucide-react-native";

const styles = {
  marker: {
    position: "fixed",
    right: 12,
    bottom: 12,
    zIndex: 2147483647,
    color: "var(--vorteo-floating-foreground,#f2ece8)",
    font: "13px/1.45 system-ui",
  },
  trigger: {
    listStyle: "none",
    cursor: "pointer",
    display: "grid",
    placeItems: "center",
    width: 44,
    height: 44,
    borderRadius: "50%",
    background: "var(--vorteo-floating-background,#161110)",
    border: "1px solid var(--vorteo-floating-border,#3b2a20)",
  },
  panel: {
    position: "absolute",
    right: 0,
    bottom: 52,
    width: "min(280px, 80vw)",
    padding: 14,
    borderRadius: 12,
    background: "var(--vorteo-floating-background,#161110)",
    border: "1px solid var(--vorteo-floating-border,#3b2a20)",
  },
  link: { color: "var(--vorteo-floating-accent,#c96a3e)" },
} as const;

function documentSource() {
  if (typeof document === "undefined") return undefined;
  const marker = document.getElementById("vorteo-live-dev-marker");
  if (marker) return marker.dataset.state === "live" ? "live" : "static";
  for (const script of Array.from(document.scripts)) {
    if (!script.src) continue;
    const url = new URL(script.src);
    if (url.origin !== window.location.origin) continue;
    if (url.pathname.endsWith(".bundle") && url.searchParams.get("dev") === "true") return "live";
    if (url.pathname.startsWith("/_expo/static/js/")) return "static";
  }
  return undefined;
}

export function labPageDescription() {
  switch (documentSource()) {
    case "live":
      return "This tab loaded the live checkout. Interface edits appear here through Fast Refresh.";
    case "static":
      return "This tab loaded the published interface. Live edits appear in the live interface.";
    default:
      return "This tab’s interface source could not be verified.";
  }
}

function isLocalRecovery() {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

// A document opened before owner unlock has no coordinator-injected control.
// Keep the coordinator's control when present, including its startup and recovery details.
export function LabPageStatus({ ready }: { ready: boolean }) {
  useEffect(() => {
    const marker = document.getElementById("vorteo-live-dev-marker")?.dataset.state;
    if (!ready || marker === "safe" || documentSource() === "live" || isLocalRecovery()) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    // Unlocking or restoring an owner session can leave the already-loaded document static.
    // Ask the normal route what it would serve before replacing the current document.
    async function check() {
      try {
        if (document.visibilityState === "visible") {
          const response = await fetch(location.href, {
            headers: { Accept: "text/html" },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          });
          if (response.ok && response.headers.get("content-type")?.includes("text/html")) {
            const html = await response.text();
            if (controller.signal.aborted) return;
            if (html.includes('<details id="vorteo-live-dev-marker" data-state="live">')) {
              location.reload();
              return;
            }
            if (html.includes('<details id="vorteo-live-dev-marker" data-state="safe">')) return;
          }
        }
      } catch {
        // A temporarily disconnected tab retries when the coordinator is reachable again.
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 15000);
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ready]);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      const panel = ref.current;
      if (!panel?.open) return;
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !panel.contains(event.target as Node)
      ) {
        panel.open = false;
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);
  if (typeof document === "undefined" || document.getElementById("vorteo-live-dev-marker"))
    return null;
  const source = documentSource();
  const title = {
    live: "Live dev",
    static: "Published interface",
    unknown: "Lab interface status",
  }[source ?? "unknown"];
  const Icon = source === "live" ? Zap : Shield;
  const local = isLocalRecovery();
  return createPortal(
    <details ref={ref} style={styles.marker}>
      <summary aria-label={title + ". Show details."} title={title} style={styles.trigger}>
        <Icon
          size={18}
          color={source === "live" ? "var(--vorteo-status-success,#8fbf8a)" : "currentColor"}
        />
      </summary>
      <div style={styles.panel}>
        <strong>{title}</strong>
        <p>{labPageDescription()}</p>
        {local ? (
          <p>
            The local recovery address serves the published interface. Open the installation’s HTTPS
            address for live development.
          </p>
        ) : (
          <a style={styles.link} href={source === "live" ? "/?interface=safe" : "/?interface=live"}>
            {source === "live" ? "Use the static interface" : "Open live interface"}
          </a>
        )}
      </div>
    </details>,
    document.body,
  );
}
