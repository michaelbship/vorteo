/**
 * Which interface a page is, compared without versions: a tab opened last week and the page the
 * installation serves today can report the same app version and still be different code.
 *
 * - A published interface is identified by its content-named entry scripts.
 * - A Live dev interface is identified by the live checkout's commit, which the coordinator
 *   stamps into the page it proxies and Fast Refresh keeps current in a connected tab.
 */
export type InterfaceIdentity =
  | { kind: "live"; head: string }
  | { kind: "static"; entries: readonly string[] };

const STATIC_ENTRY = /^\/_expo\/static\/js\/web\/[a-z0-9_.-]+\.js$/i;
const LIVE_REVISION_META = /<meta\s+name="vorteo-live-revision"\s+content="([0-9a-f]{7,64})"/i;

/** True for a script path that a published interface loads, its entry or a later chunk. */
export function isStaticInterfaceScript(pathname: string): boolean {
  return STATIC_ENTRY.test(pathname);
}

/** What the installation would serve now, read from the page a navigation would receive. */
export function servedInterfaceIdentity(html: string): InterfaceIdentity | null {
  const head = LIVE_REVISION_META.exec(html)?.[1];
  if (head) return { kind: "live", head };
  const entries: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const source = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(match[1])?.[2];
    if (source && STATIC_ENTRY.test(source)) entries.push(source);
  }
  return entries.length > 0 ? { kind: "static", entries } : null;
}

/**
 * Whether this tab runs a different interface from the one now served. Anything that cannot be
 * compared stays quiet: a sign-in page, a coordinator that stamps no revision, or a tab that
 * loaded one kind of interface while the installation now serves the other.
 *
 * A published tab also loads chunks on demand, so it is current when it holds every entry
 * script the served page names, not when the two lists are equal.
 */
export function isInterfaceBehind(
  loaded: InterfaceIdentity | null,
  served: InterfaceIdentity | null,
): boolean {
  if (!loaded || !served) return false;
  if (loaded.kind === "live") return served.kind === "live" && served.head !== loaded.head;
  if (served.kind !== "static") return false;
  const held = new Set(loaded.entries);
  return served.entries.some((entry) => !held.has(entry));
}

/** Stable name for a served interface, so a dismissal lasts until the next change. */
export function interfaceIdentityKey(identity: InterfaceIdentity): string {
  return identity.kind === "live"
    ? `live:${identity.head}`
    : `static:${[...identity.entries].sort().join(",")}`;
}

/** A served interface that differs from this tab, and when the tab first saw it. */
export interface InterfaceSuspicion {
  key: string;
  since: number;
}

/**
 * Records that the served interface differs and says how long until that counts: `waitMs` is
 * zero once the same interface has differed for the whole delay.
 *
 * Elapsed time decides, never the number of checks. A tab shown again checks at once, and that
 * early look must not stand in for the wait that lets Fast Refresh bring a healthy tab current.
 */
export function suspectInterface(
  previous: InterfaceSuspicion | null,
  key: string,
  now: number,
  confirmAfterMs: number,
): { suspicion: InterfaceSuspicion; waitMs: number } {
  // A different interface, or a clock set backwards, starts the wait again.
  const suspicion =
    previous && previous.key === key && now >= previous.since ? previous : { key, since: now };
  return { suspicion, waitMs: Math.max(0, suspicion.since + confirmAfterMs - now) };
}
