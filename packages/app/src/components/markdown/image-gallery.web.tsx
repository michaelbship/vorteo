import {
  useCallback,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
  type ContextType,
} from "react";
import { getFileNameFromPath } from "@/attachments/utils";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";
import { triggerBrowserDownload } from "@/stores/browser-download";
import { resolveMarkdownPreviewImageSource } from "./image-source";
import type { MarkdownGalleryContext } from "./image-gallery-context";
import { isImageFileLink, type GalleryImage } from "./image-galleries";
import { MediaPreviewHeader } from "../media-preview-header.web";
import { addStyleSheet } from "@/utils/add-style-sheet";
import { CLIP_PLAYER_CSS, CLIP_PLAYER_STYLE_ID } from "../clip-player-styles";
import { IMAGE_GALLERY_CSS } from "./image-gallery-styles";

// The gallery's rules refine the clip frame's, so they follow them in the page.
addStyleSheet(CLIP_PLAYER_STYLE_ID, CLIP_PLAYER_CSS);
addStyleSheet("vorteo-image-gallery-styles", IMAGE_GALLERY_CSS);

type Context = Omit<NonNullable<ContextType<typeof MarkdownGalleryContext>>, "galleries">;
interface ImageAsset {
  uri?: string;
  fileName: string;
  error?: boolean;
}

function sourceName(source: string) {
  const path = source.replace(/[?#].*$/, "");
  const fileName = getFileNameFromPath(path) || "image";
  try {
    return decodeURIComponent(fileName);
  } catch {
    return fileName;
  }
}

async function loadImage(
  source: string,
  context: Pick<Context, "client" | "filePath" | "workspaceRoot">,
): Promise<ImageAsset> {
  const fileName = sourceName(source);
  const resolved = resolveMarkdownPreviewImageSource({
    source,
    markdownPath: context.filePath ?? "",
    workspaceRoot: context.workspaceRoot,
  });
  const target =
    resolved &&
    resolveAssistantImageSource({ source: resolved, workspaceRoot: context.workspaceRoot });
  if (!target) throw new Error("Image unavailable");
  if (target.kind === "direct") return { uri: target.uri, fileName };
  if (!context.client) throw new Error("Connect to the workspace");
  const file = await context.client.readFile(target.cwd, target.path);
  if (file.kind !== "image" || !file.bytes.byteLength || file.bytes.byteLength !== file.size)
    throw new Error("Image unavailable");
  const uri = URL.createObjectURL(new Blob([new Uint8Array(file.bytes)], { type: file.mime }));
  return { uri, fileName: getFileNameFromPath(file.path) || fileName };
}

function useImageAssets(images: GalleryImage[], context: Context) {
  const root = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [assets, setAssets] = useState<Record<string, ImageAsset>>({});
  const { client, filePath, workspaceRoot } = context;
  const sources = JSON.stringify([...new Set(images.map((image) => image.source))]);
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const objectUrls: string[] = [];
    setAssets({});
    async function acquire(source: string) {
      let asset: ImageAsset;
      try {
        asset = await loadImage(source, { client, filePath, workspaceRoot });
      } catch {
        asset = { fileName: sourceName(source), error: true };
      }
      if (asset.uri?.startsWith("blob:")) {
        if (active) objectUrls.push(asset.uri);
        else URL.revokeObjectURL(asset.uri);
      }
      if (active) setAssets((previous) => ({ ...previous, [source]: asset }));
    }
    const paths: string[] = JSON.parse(sources);
    // Read the selected first image before loading the remaining thumbnails.
    void (async () => {
      for (const source of paths) {
        if (!active) break;
        await acquire(source);
      }
    })();
    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [sources, visible, client, filePath, workspaceRoot]);
  return { root, assets };
}

function imageFilename(image: GalleryImage, asset?: ImageAsset) {
  if (image.fileName) return image.fileName;
  const actual = asset?.fileName || sourceName(image.source);
  if (
    /^https?:\/\//i.test(image.source) &&
    !isImageFileLink(actual) &&
    isImageFileLink(image.caption)
  )
    return sourceName(image.caption);
  return actual;
}

function OriginalLink({ source, context }: { source: string; context: Context }) {
  const open = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      context.openOriginal(source);
    },
    [context, source],
  );
  return (
    <a href={source} onClick={open}>
      Open original link
    </a>
  );
}

function GalleryStage({
  uri,
  fileName,
  caption,
  ready,
  unavailable,
  expand,
  failImage,
}: {
  uri?: string;
  fileName: string;
  caption: string;
  ready: boolean;
  unavailable: boolean;
  expand: () => void;
  failImage: () => void;
}) {
  return (
    <span className="v-image-stage">
      <button
        type="button"
        className="v-image-expand"
        aria-label={"Expand " + fileName}
        disabled={!ready}
        onClick={expand}
      >
        {ready ? (
          <img src={uri} alt={caption} onError={failImage} />
        ) : (
          <span>{unavailable ? "Image unavailable" : "Loading image…"}</span>
        )}
        {ready && (
          <span className="v-image-zoom" aria-hidden="true">
            ⛶
          </span>
        )}
      </button>
    </span>
  );
}

export function ImageGallery({ images, context }: { images: GalleryImage[]; context: Context }) {
  const { root, assets } = useImageAssets(images, context);
  const [index, setIndex] = useState(0);
  const current = Math.min(index, images.length - 1);
  const image = images[current]!;
  const asset = assets[image.source];
  const fileName = imageFilename(image, asset);
  const caption =
    image.caption && !/^image$/i.test(image.caption.trim())
      ? image.caption
      : image.title || fileName;
  const [saving, setSaving] = useState(false);
  const [failedSave, setFailedSave] = useState("");
  const [broken, setBroken] = useState<string>();
  const uri = asset?.uri;
  const unavailable = Boolean(asset?.error || (uri && broken === uri));
  const ready = !!uri && !unavailable;
  const previous = useCallback(
    () => setIndex((i) => (i - 1 + images.length) % images.length),
    [images.length],
  );
  const next = useCallback(() => setIndex((i) => (i + 1) % images.length), [images.length]);
  const select = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => setIndex(Number(event.currentTarget.value)),
    [],
  );
  const keyDown = useCallback(
    (event: KeyboardEvent) => {
      if (images.length < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        if (event.key === "ArrowRight") next();
        else previous();
      }
    },
    [images.length, next, previous],
  );
  const expand = useCallback(() => {
    if (!uri) return;
    const gallery = images.flatMap((entry) => {
      const resolved = assets[entry.source];
      return resolved?.uri ? [{ uri: resolved.uri, fileName: imageFilename(entry, resolved) }] : [];
    });
    context.expand(uri, gallery);
  }, [context, uri, images, assets]);
  const failImage = useCallback(() => setBroken(uri), [uri]);
  const save = useCallback(async () => {
    if (!uri) return;
    setSaving(true);
    setFailedSave("");
    try {
      await triggerBrowserDownload(uri, fileName);
    } catch {
      setFailedSave(image.source);
    } finally {
      setSaving(false);
    }
  }, [uri, fileName, image.source]);
  return (
    <span
      className="v-clip v-image-gallery"
      ref={root}
      role="group"
      aria-label={images.length > 1 ? "Image gallery" : "Image preview"}
      onKeyDown={keyDown}
    >
      <MediaPreviewHeader
        title={caption}
        fileName={caption !== fileName ? fileName : undefined}
        downloadName={fileName}
        disabled={!ready}
        saving={saving}
        onDownload={save}
      />
      <GalleryStage
        uri={uri}
        fileName={fileName}
        caption={caption}
        ready={ready}
        unavailable={unavailable}
        expand={expand}
        failImage={failImage}
      />
      {unavailable && <OriginalLink source={image.source} context={context} />}
      {image.title && image.title !== caption && (
        <span className="v-image-caption">{image.title}</span>
      )}
      {images.length > 1 && (
        <span className="v-image-nav">
          <button type="button" aria-label="Previous image" onClick={previous}>
            ‹
          </button>
          <span className="v-image-thumbs" role="group" aria-label="Choose an image">
            {images.map((item, i) => (
              <button
                type="button"
                key={item.start}
                aria-pressed={i === current}
                aria-label={
                  "Show image " + (i + 1) + ": " + (item.caption || sourceName(item.source))
                }
                value={i}
                onClick={select}
              >
                {assets[item.source]?.uri ? <img src={assets[item.source]?.uri} alt="" /> : i + 1}
              </button>
            ))}
          </span>
          <span className="v-image-count">
            {current + 1} / {images.length}
          </span>
          <button type="button" aria-label="Next image" onClick={next}>
            ›
          </button>
        </span>
      )}
      {failedSave === image.source && (
        <span role="status">
          Download failed. <OriginalLink source={image.source} context={context} />
        </span>
      )}
    </span>
  );
}
