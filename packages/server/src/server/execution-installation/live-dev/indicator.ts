/**
 * The Live dev status indicator: a small circle at lower right on every owner page while the
 * installation is in Live dev mode, whether the page came from the live checkout or fell back to
 * the static (non-dev) interface. Pressing it opens a panel that explains why the tab is in Live
 * dev or non-dev fallback mode and exactly how to get Live dev back.
 *
 * It is plain HTML and CSS injected by the coordinator, outside the app bundle, so it still
 * works when live code fails to compile and on the static fallback. The panel is a `<details>`
 * styled like the app's tooltips, tail included, so it opens without script; a few lines of
 * inline script only close it on an outside click or Escape. Colors come from CSS variables the
 * app publishes for its floating panels. The fallbacks are Vorteo's dark palette rather than
 * system colors, because the static interface can lag the live checkout and not publish them.
 */

export type LiveDevIndicatorState =
  /** The page came from the live checkout. */
  | "live"
  /** The browser has no active owner session cookie, so Live dev fell back to static. */
  | "locked"
  /** The owner chose the static interface for this browser (`/?interface=safe`). */
  | "safe"
  /** The dev server is ready but did not answer in time, so this page fell back to static. */
  | "slow"
  /** The dev server or live checkout is still starting, so this page fell back to static. */
  | "starting"
  /** The dev server is stopped or failed, so this page fell back to static. */
  | "down"
  /** The tab opened a local loopback recovery address, which always serves static. */
  | "local";

export interface LiveDevIndicatorOptions {
  /** HTTPS address to offer when explaining how to leave a local loopback recovery page. */
  httpsOrigin?: string | null;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

const ICONS = {
  // Lightning bolt: serving live code.
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  // Warning triangle: serving a non-dev static fallback on a Lab installation.
  warning:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
} as const;

interface StateAction {
  label: string;
  href: string;
  unlock?: boolean;
}

interface StateCopy {
  icon: keyof typeof ICONS;
  tone: "success" | "warning" | "danger";
  title: string;
  body: string;
  recovery: string | null;
  actions: StateAction[];
}

const SETTINGS: StateAction = { label: "Installation settings", href: "/settings/maintenance" };
const RETRY: StateAction = { label: "Retry Live dev", href: "/?interface=live" };

const COPY: Record<LiveDevIndicatorState, StateCopy> = {
  live: {
    icon: "bolt",
    tone: "success",
    title: "Live dev",
    body: "This tab runs the Host's live checkout. Edits appear within seconds through Fast Refresh.",
    recovery: null,
    actions: [{ label: "Use the static interface", href: "/?interface=safe" }, SETTINGS],
  },
  locked: {
    icon: "warning",
    tone: "warning",
    title: "Non-dev fallback: Owner session locked",
    body: "This tab loaded the static release bundle instead of Live dev because this browser does not have an active owner session cookie.",
    recovery:
      "Unlock with your owner password to switch back to Live dev. Once unlocked, this browser stays signed in automatically.",
    actions: [{ label: "Unlock for Live dev", href: "/settings/general", unlock: true }, SETTINGS],
  },
  safe: {
    icon: "warning",
    tone: "warning",
    title: "Non-dev fallback: Safe mode active",
    body: "This browser is pinned to the static release bundle (/?interface=safe), so live edits are not shown here.",
    recovery: "Select Return to Live dev below (or open /?interface=live) to switch back.",
    actions: [{ label: "Return to Live dev", href: "/?interface=live" }, SETTINGS],
  },
  slow: {
    icon: "warning",
    tone: "warning",
    title: "Non-dev fallback: Live dev timed out",
    body: "The Live dev server did not answer in time — usually during a cold bundle compile — so this tab fell back to the static release bundle for 60 seconds.",
    recovery:
      "Wait a moment for bundling to finish, then select Retry Live dev below to clear the fallback cookie and reload.",
    actions: [RETRY, SETTINGS],
  },
  starting: {
    icon: "warning",
    tone: "warning",
    title: "Non-dev fallback: Live dev is starting",
    body: "The Live dev server or live checkout is still starting up, so this tab loaded the static release bundle.",
    recovery:
      "Wait a few seconds for startup to finish (this tab will also switch automatically once ready), or select Retry Live dev below.",
    actions: [RETRY, SETTINGS],
  },
  down: {
    icon: "warning",
    tone: "danger",
    title: "Non-dev fallback: Live dev is unavailable",
    body: "The Live dev server is stopped or failed to start, so this tab loaded the static release bundle.",
    recovery:
      "Open Installation settings to inspect the Live dev status or restart it, then select Retry Live dev once it is running.",
    actions: [RETRY, SETTINGS],
  },
  local: {
    icon: "warning",
    tone: "warning",
    title: "Non-dev fallback: Local recovery address",
    body: "Local loopback addresses (localhost / 127.0.0.1) always serve the static release bundle as a safe recovery path.",
    recovery: "Open this installation's HTTPS address in this browser to use Live dev.",
    actions: [SETTINGS],
  },
};

// Fallbacks sampled from the live Starship dark panel; they apply only without the app's values.
const BACKGROUND = "var(--vorteo-floating-background,#161110)";
const BORDER = "var(--vorteo-floating-border,#3b2a20)";
const FOREGROUND = "var(--vorteo-floating-foreground,#f2ece8)";
const MUTED = "var(--vorteo-floating-muted,#c9bbb2)";
const ACCENT = "var(--vorteo-floating-accent,#c96a3e)";

const TONES = {
  success: "var(--vorteo-status-success,#8fbf8a)",
  warning: "var(--vorteo-status-warning,#f59e0b)",
  danger: "var(--vorteo-status-danger,#ef4444)",
} as const;

const STYLE = `<style>
#vorteo-live-dev-marker{position:fixed;right:12px;bottom:12px;z-index:2147483647;font:400 13px/1.45 var(--paseo-ui-font,system-ui),system-ui,sans-serif;color:${FOREGROUND}}
#vorteo-live-dev-marker>summary{list-style:none;cursor:pointer;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${BACKGROUND};border:1px solid ${BORDER};box-shadow:0 4px 8px rgba(0,0,0,.2)}
#vorteo-live-dev-marker:not([data-state="live"])>summary{border-color:${TONES.warning};box-shadow:0 0 0 2px rgba(245,158,11,.22),0 4px 10px rgba(0,0,0,.28)}
#vorteo-live-dev-marker[data-state="down"]>summary{border-color:${TONES.danger};box-shadow:0 0 0 2px rgba(239,68,68,.24),0 4px 10px rgba(0,0,0,.28)}
#vorteo-live-dev-marker>summary::-webkit-details-marker{display:none}
#vorteo-live-dev-marker>summary:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
#vorteo-live-dev-marker svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#vorteo-live-dev-marker .vldm-panel{position:absolute;right:0;bottom:44px;width:300px;max-width:85vw;padding:14px 16px;border-radius:14px;background:${BACKGROUND};border:1px solid ${BORDER};box-shadow:0 4px 12px rgba(0,0,0,.28)}
#vorteo-live-dev-marker:not([data-state="live"]) .vldm-panel{border-color:${TONES.warning}}
#vorteo-live-dev-marker[data-state="down"] .vldm-panel{border-color:${TONES.danger}}
#vorteo-live-dev-marker .vldm-panel::after{content:"";position:absolute;right:11px;bottom:-6px;width:10px;height:10px;background:${BACKGROUND};border-right:1px solid ${BORDER};border-bottom:1px solid ${BORDER};transform:rotate(45deg)}
#vorteo-live-dev-marker:not([data-state="live"]) .vldm-panel::after{border-right-color:${TONES.warning};border-bottom-color:${TONES.warning}}
#vorteo-live-dev-marker[data-state="down"] .vldm-panel::after{border-right-color:${TONES.danger};border-bottom-color:${TONES.danger}}
#vorteo-live-dev-marker .vldm-title{font-weight:600;margin:0 0 6px}
#vorteo-live-dev-marker:not([data-state="live"]) .vldm-title{color:${TONES.warning}}
#vorteo-live-dev-marker[data-state="down"] .vldm-title{color:${TONES.danger}}
#vorteo-live-dev-marker .vldm-body,#vorteo-live-dev-marker .vldm-detail{margin:0 0 8px;color:${MUTED}}
#vorteo-live-dev-marker .vldm-recovery{margin:0 0 10px;color:${FOREGROUND}}
#vorteo-live-dev-marker .vldm-actions{display:flex;flex-wrap:wrap;gap:6px 12px}
#vorteo-live-dev-marker .vldm-actions a{color:${ACCENT};font-weight:500;text-decoration:none}
#vorteo-live-dev-marker .vldm-actions a:hover{text-decoration:underline}
</style>`;

/** Closes the panel on a press outside it or Escape, like the app's tooltips. */
const DISMISS = `<script>(()=>{const close=(e)=>{const m=document.getElementById("vorteo-live-dev-marker");if(m&&m.open&&(e.type==="keydown"?e.key==="Escape":!m.contains(e.target)))m.open=false};document.addEventListener("pointerdown",close,true);document.addEventListener("keydown",close,true)})()</script>`;

function isSafeHttpsOrigin(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** The indicator markup for `state`, with an optional server detail line. */
export function liveDevIndicatorHtml(
  state: LiveDevIndicatorState,
  detail?: string | null,
  options?: LiveDevIndicatorOptions,
): string {
  const copy = COPY[state];
  const actionList: StateAction[] =
    state === "local" && isSafeHttpsOrigin(options?.httpsOrigin)
      ? [{ label: "Open HTTPS address", href: options.httpsOrigin }, ...copy.actions]
      : copy.actions;
  const actions = actionList
    .map(
      (action) =>
        `<a href="${escapeHtml(action.href)}"${action.unlock ? ' data-live-dev-unlock="true"' : ""}>${escapeHtml(action.label)}</a>`,
    )
    .join("");
  const detailLine = detail ? `<p class="vldm-detail">${escapeHtml(detail)}</p>` : "";
  const recoveryLine = copy.recovery
    ? `<p class="vldm-recovery"><strong>How to get Live dev back:</strong> ${escapeHtml(copy.recovery)}</p>`
    : "";
  return (
    `${STYLE}<details id="vorteo-live-dev-marker" data-state="${state}">` +
    `<summary role="button" aria-label="${escapeHtml(copy.title)}. Show details." title="${escapeHtml(copy.title)}" style="color:${TONES[copy.tone]}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[copy.icon]}</svg></summary>` +
    `<div class="vldm-panel" role="status"><p class="vldm-title">${escapeHtml(copy.title)}</p>` +
    `<p class="vldm-body">${escapeHtml(copy.body)}</p>${detailLine}${recoveryLine}` +
    `<div class="vldm-actions">${actions}</div></div></details>${DISMISS}`
  );
}

/** Inserts `fragment` before `</body>`, or appends it when the page has none. */
export function injectBeforeBodyEnd(html: string, fragment: string): string {
  const index = html.lastIndexOf("</body>");
  return index === -1
    ? `${html}${fragment}`
    : `${html.slice(0, index)}${fragment}${html.slice(index)}`;
}
