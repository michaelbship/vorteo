// Native clients do not load the coordinator's web document.
export interface LabPageStatusProps {
  ready: boolean;
  locked?: boolean;
  serverState?: "stopped" | "starting" | "ready" | "failed" | null;
  serverDetail?: string | null;
  httpsOrigin?: string | null;
  onUnlock?: () => void;
}

export function labPageDescription(): string | undefined {
  return undefined;
}

export function LabPageStatus(_props: LabPageStatusProps) {
  return null;
}
