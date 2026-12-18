import { triggerBrowserDownload } from "@/stores/browser-download";
import { openExternalUrl } from "@/utils/open-external-url";

export const downloadImage = triggerBrowserDownload;

export async function openImage(uri: string, fileName: string) {
  if (/^https?:/i.test(uri)) return openExternalUrl(uri);
  // A local blob can contain untrusted SVG. Render it as an image, never as
  // a top-level document with the application's origin.
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Allow pop-ups to open the image.");
  tab.opener = null;
  tab.document.title = fileName;
  const img = tab.document.createElement("img");
  img.alt = fileName;
  img.style.maxWidth = "100%";
  img.style.display = "block";
  img.style.margin = "auto";
  img.src = uri;
  tab.document.body.appendChild(img);
}
