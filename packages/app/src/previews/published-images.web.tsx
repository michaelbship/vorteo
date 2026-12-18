import { useMemo } from "react";
import { ImageGallery } from "@/components/markdown/image-gallery.web";
import { thumbnailUrl } from "./model";
import type { PublishedImagesProps } from "./published-images";

export function PublishedImages({ versions, base, expand, openOriginal }: PublishedImagesProps) {
  const images = useMemo(
    () =>
      versions.map((version, start) => ({
        start,
        source: thumbnailUrl(base, version.id),
        caption: version.title,
        fileName: version.entry?.split("/").pop() || version.title,
      })),
    [base, versions],
  );
  const context = useMemo(() => ({ expand, openOriginal }), [expand, openOriginal]);
  return <ImageGallery images={images} context={context} />;
}
