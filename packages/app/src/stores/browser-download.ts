/** Save through the current document. Cross-origin anchor downloads can be routed
 * to the system browser by installed PWAs and desktop wrappers. */
export async function triggerBrowserDownload(
  url: string,
  fileName: string,
  authorization?: string | null,
) {
  const source = new URL(url, document.baseURI);
  let objectUrl: string | undefined;
  if (source.protocol !== "blob:" && (source.origin !== location.origin || authorization)) {
    const response = await fetch(source, {
      headers: authorization ? { Authorization: authorization } : undefined,
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("Download failed (HTTP " + response.status + ").");
    objectUrl = URL.createObjectURL(await response.blob());
  }
  try {
    const link = document.createElement("a");
    link.href = objectUrl ?? source.href;
    link.download = fileName;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    if (objectUrl) {
      const temporaryUrl = objectUrl;
      setTimeout(() => URL.revokeObjectURL(temporaryUrl), 60_000);
    }
  }
}
