import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type PropsWithChildren,
} from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";

// Sidebar disclosures can pause animation without pausing the data read by their children.
const AnimationPanelActive = createContext(true);

export function WebAnimationPanelActivity({
  active,
  children,
}: PropsWithChildren<{ active: boolean }>) {
  const parentActive = useContext(AnimationPanelActive);
  return createElement(AnimationPanelActive, { value: parentActive && active }, children);
}

const listeners = new Set<() => void>();
let subscribed = false;
let mediaQuery: MediaQueryList | null = null;
let cachedCanAnimate = readCanAnimate();

function readCanAnimate(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  return !document.hidden && !reduced;
}

function handleChange(): void {
  const next = readCanAnimate();
  if (next === cachedCanAnimate) {
    return;
  }
  cachedCanAnimate = next;
  for (const listener of listeners) {
    listener();
  }
}

function ensureSubscribed(): void {
  if (subscribed || typeof document === "undefined" || typeof window === "undefined") {
    return;
  }
  subscribed = true;
  cachedCanAnimate = readCanAnimate();
  document.addEventListener("visibilitychange", handleChange);
  mediaQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  mediaQuery?.addEventListener?.("change", handleChange);
}

function teardownIfUnused(): void {
  if (!subscribed || listeners.size > 0) {
    return;
  }
  subscribed = false;
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleChange);
  }
  mediaQuery?.removeEventListener?.("change", handleChange);
  mediaQuery = null;
}

function subscribe(listener: () => void): () => void {
  ensureSubscribed();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    teardownIfUnused();
  };
}

function getSnapshot(): boolean {
  return subscribed ? cachedCanAnimate : readCanAnimate();
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * True only when the enclosing retained panel is active, the tab is visible,
 * and the user has not requested reduced motion. Shared across all web
 * compositor animations so hidden tabs and inactive panels stop waking the GPU.
 */
export function useWebAnimationActive(): boolean {
  const panelActive = useRetainedPanelActive();
  const environmentActive = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const disclosureActive = useContext(AnimationPanelActive);
  return panelActive && disclosureActive && environmentActive;
}
