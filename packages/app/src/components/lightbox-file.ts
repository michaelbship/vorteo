import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { openExternalUrl } from "@/utils/open-external-url";

export async function downloadImage(uri: string, fileName: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing is unavailable");
  if (uri.startsWith("file:")) return Sharing.shareAsync(uri);
  const name = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const target = new File(Paths.cache, `${Date.now()}-${name}`);
  try {
    await File.downloadFileAsync(uri, target);
    await Sharing.shareAsync(target.uri);
  } finally {
    if (target.exists) target.delete();
  }
}

export async function openImage(uri: string, _fileName: string) {
  await openExternalUrl(uri);
}
