import type { Nodes, Root } from "mdast";

export interface GalleryImage {
  start: number;
  source: string;
  caption: string;
  fileName?: string;
  title?: string | null;
}

export function isImageFileLink(url: string) {
  return /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(url.split(/[?#]/, 1)[0] ?? "");
}

function label(node: Nodes): string {
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(label).join("") : "";
}

type MediaNode = Extract<Nodes, { type: "image" | "imageReference" | "link" | "linkReference" }>;
type Definitions = ReadonlyMap<string, { url: string; title?: string | null }>;
interface Group {
  start: number;
  end: number;
  scope: Nodes;
  images: GalleryImage[];
  nodes: Nodes[];
}

function describe(
  node: MediaNode,
  definitions: Definitions,
  start: number,
): GalleryImage | undefined {
  const target = "url" in node ? node : definitions.get(node.identifier);
  if (!target || target.url.trim() !== target.url || /[\r\n\t]/.test(target.url)) return;
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(target.url) &&
    !/^(?:https?:\/\/|file:\/\/|[a-z]:[\\/])/i.test(target.url)
  )
    return;
  const embed = node.type === "image" || node.type === "imageReference";
  const caption = embed ? (node.alt ?? "") : label(node);
  const labeledImage = /^https?:\/\//i.test(target.url) && isImageFileLink(caption.trim());
  if (
    !embed &&
    ((!isImageFileLink(target.url) && !labeledImage) ||
      node.children.some((child) => child.type === "image" || child.type === "imageReference"))
  )
    return;
  return {
    start,
    source: target.url,
    caption,
    title: target.title,
  };
}

/** Group neighboring images without moving prose or crossing list items. */
export function collectImageGalleries(tree: Root, source: string, definitions: Definitions) {
  const groups: Group[] = [];
  function visit(node: Nodes, scope: Nodes) {
    if (
      node.type === "image" ||
      node.type === "imageReference" ||
      node.type === "link" ||
      node.type === "linkReference"
    ) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const image = describe(node, definitions, start);
      if (!image) return;
      const previous = groups.at(-1);
      if (previous && previous.scope === scope && /^\s*$/.test(source.slice(previous.end, start))) {
        previous.images.push(image);
        previous.nodes.push(node);
        previous.end = end;
      } else groups.push({ start, end, scope, images: [image], nodes: [node] });
      return;
    }
    if ("children" in node)
      node.children.forEach((child) => visit(child, node.type === "paragraph" ? scope : node));
  }
  visit(tree, tree);
  return groups;
}
