import { useLayoutEffect, useRef } from "react";

export function useCloseCommandCenterOnSettingsNavigation(pathname: string, close: () => void) {
  const previousPathnameRef = useRef(pathname);
  useLayoutEffect(() => {
    const navigated = pathname !== previousPathnameRef.current;
    previousPathnameRef.current = pathname;
    // First open can mount Command Center while the user is already in Settings.
    if (navigated && (pathname === "/settings" || pathname.startsWith("/settings/"))) close();
  }, [pathname, close]);
}
