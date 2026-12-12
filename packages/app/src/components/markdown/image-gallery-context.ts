import { createContext } from "react";
import type { MarkdownImageContext } from "./images";
import type { GalleryImage } from "./image-galleries";

export const MarkdownGalleryContext = createContext<
  | (MarkdownImageContext & {
      galleries: ReadonlyMap<string, GalleryImage[]>;
      openOriginal: (source: string) => void;
      expand: (uri: string) => void;
    })
  | null
>(null);
