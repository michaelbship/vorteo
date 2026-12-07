/**
 * A link an agent writes in its reply to point the owner at a published artifact. It names the
 * version, never an address: the app resolves it against the thread's own gallery when the
 * owner clicks, so the same message works on any device and after the daemon moves. Apps
 * without support treat it as an external link they cannot open and ignore the click.
 */
export const ARTIFACT_LINK_PREFIX = "vorteo-artifact:";

const VERSION_ID = /^[A-Za-z0-9_-]{16,64}$/;

export function buildArtifactLink(versionId: string): string {
  if (!VERSION_ID.test(versionId)) throw new Error("Artifact links need a version id.");
  return `${ARTIFACT_LINK_PREFIX}${versionId}`;
}

/** The version id an artifact link names, or null for anything else. */
export function parseArtifactLink(input: string): string | null {
  const value = input.trim();
  if (value.slice(0, ARTIFACT_LINK_PREFIX.length).toLowerCase() !== ARTIFACT_LINK_PREFIX)
    return null;
  const versionId = value.slice(ARTIFACT_LINK_PREFIX.length);
  return VERSION_ID.test(versionId) ? versionId : null;
}

/**
 * A Markdown link to the artifact, with its title escaped as link text: one line, and no
 * character that could end the text, open a code span or tag, or start an entity or emphasis.
 */
export function artifactMarkdownLink(title: string, versionId: string): string {
  const text = title.replace(/\s+/g, " ").replace(/[\\[\]`<>&*_]/g, (char) => `\\${char}`);
  return `[${text}](${buildArtifactLink(versionId)})`;
}
