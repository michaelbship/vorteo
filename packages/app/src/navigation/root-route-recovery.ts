/** The current document may still reference chunk URLs from a previous deployment. */
export function needsDocumentReload(error: unknown, generation: number): boolean {
  if (generation > 0) return true;
  if (!(error instanceof Error)) return false;

  // Expo gives failed web script requests a name and failed dev fetches a message.
  return (
    error.name === "AsyncRequireError" ||
    error.message.startsWith("Failed to load split bundle from URL:")
  );
}
