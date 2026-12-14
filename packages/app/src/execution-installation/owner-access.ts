import { createContext, useContext } from "react";
import { useInstallationOwnerAccess } from "./panel";

export interface OwnerAccess {
  status: "none" | "checking" | "locked" | "unlocked";
  busy: boolean;
  error: string | null;
  passwordFile?: string | null;
  unlock(password: string): Promise<void>;
  lock(): Promise<void>;
  /**
   * Mark the shared session expired after a request outside the panel got the server's 401: a
   * local, immediate lock that ignores the network and any busy action. Optional for sources
   * without it; callers fall back to `lock()`.
   */
  expire?(): void;
}

/** A hook source keeps subscription ownership with the installation panel. */
export type OwnerAccessSource = () => OwnerAccess;
export const OwnerAccessSourceContext = createContext<OwnerAccessSource>(
  useInstallationOwnerAccess,
);

export function useOwnerAccess(): OwnerAccess {
  const useSource = useContext(OwnerAccessSourceContext);
  return useSource();
}
