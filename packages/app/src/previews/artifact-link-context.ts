import { createContext, useContext } from "react";

/** Opens the artifact an artifact link names, within the thread whose conversation shows it. */
export type OpenArtifactLink = (versionId: string) => void;

export const ArtifactLinkContext = createContext<OpenArtifactLink | null>(null);

/** The thread's artifact-link opener, or null outside a thread's conversation. */
export function useArtifactLinkOpener(): OpenArtifactLink | null {
  return useContext(ArtifactLinkContext);
}

/** Returns false for ordinary links so their normal navigation stays intact. */
export const LiveLinkContext = createContext<((url: string) => boolean) | null>(null);
