import { createContext } from "react";
import type { MarkdownImageContext } from "./images";
import type { GalleryImage } from "./image-galleries";

export const MarkdownGalleryContext = createContext<
  | (MarkdownImageContext & {
      galleries: ReadonlyMap<string, GalleryImage[]>;
      openOriginal: (source: string) => void;
      expand: (uri: string) => void;
      /** Set by `noImages`: links stay links, never an inline image gallery or media player. */
      noImages?: boolean;
    })
  | null
>(null);
