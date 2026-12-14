import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import type { Nodes } from "mdast";

/**
 * A question's `why` is Markdown when it has any structure: a line break, a list line, a
 * heading, emphasis, inline code or a link. A single unstructured paragraph (most older
 * questions) keeps the card's earlier layout, which splits a long paragraph at sentence breaks.
 */
const STRUCTURE = [
  /\n/,
  /^\s*([-*+•]|\d+[.)])\s+\S/m,
  /^#{1,6}\s+\S/m,
  /(\*\*|__)\S[\s\S]*?\S\1/,
  /(^|[\s(])[*_][^*_\s][^*_]*[*_](?=[\s).,;:!?]|$)/,
  /`[^`\n]+`/,
  /\[[^\]\n]+\]\([^)\s]+\)/,
];

export function hasMarkdownStructure(why: string): boolean {
  const text = why.trim();
  return STRUCTURE.some((pattern) => pattern.test(text));
}

// A `<` that starts raw HTML. URL autolinks such as <https://example.com> stay links.
const RAW_HTML_OPEN = /<(?!(?:https?|mailto):[^\s<>]*>)/g;
// Unescaped `!` immediately before `[` starts any CommonMark image (inline, titled, angle-bracket,
// or reference-style). Dropping unescaped bangs turns every form into a plain link.
const IMAGE_BANGS = /(\\*)!+(?=\[)/g;

const MAX_PASSES = 8;

interface TextRange {
  start: number;
  end: number;
}

function extractCodeRanges(tree: Nodes): TextRange[] {
  const ranges: TextRange[] = [];
  function visit(node: Nodes): void {
    if (node.type === "code" || node.type === "inlineCode") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        ranges.push({ start, end });
      }
      return;
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  }
  visit(tree);
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

function intersectRanges(left: readonly TextRange[], right: readonly TextRange[]): TextRange[] {
  const result: TextRange[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const a = left[leftIndex]!;
    const b = right[rightIndex]!;
    const start = Math.max(a.start, b.start);
    const end = Math.min(a.end, b.end);
    if (start < end) result.push({ start, end });
    if (a.end <= b.end) leftIndex += 1;
    else rightIndex += 1;
  }
  return result;
}

/**
 * Only treat text as protected code when both plain CommonMark (used by `normalizeMarkdownHtml()`)
 * and GFM-table CommonMark (used by `prepareMarkdownSource()`) agree it is code.
 */
function collectCodeRanges(source: string): TextRange[] {
  const plain = extractCodeRanges(
    fromMarkdown(source, {
      extensions: [{ disable: { null: ["htmlFlow", "htmlText"] } }],
    }),
  );
  const withTables = extractCodeRanges(
    fromMarkdown(source, {
      extensions: [gfmTable(), { disable: { null: ["htmlFlow", "htmlText"] } }],
      mdastExtensions: [gfmTableFromMarkdown()],
    }),
  );
  return intersectRanges(plain, withTables);
}

function safeProse(text: string): string {
  return text
    .replace(IMAGE_BANGS, (_match, slashes: string) =>
      slashes.length % 2 === 1 ? `${slashes}!` : slashes,
    )
    .replace(RAW_HTML_OPEN, "&lt;");
}

function safeSegment(segment: string, atLineStart: boolean): string {
  const withBullets = atLineStart
    ? segment.replace(/^([ \t]*)•[ \t]+/gm, "$1- ")
    : segment.replace(/\n([ \t]*)•[ \t]+/g, "\n$1- ");
  return safeProse(withBullets);
}

function sanitizeOnce(source: string): string {
  const codeRanges = collectCodeRanges(source);
  let result = "";
  let cursor = 0;
  for (const range of codeRanges) {
    if (range.start < cursor) continue;
    if (range.start > cursor) {
      const atLineStart = cursor === 0 || source[cursor - 1] === "\n";
      result += safeSegment(source.slice(cursor, range.start), atLineStart);
    }
    result += source.slice(range.start, range.end);
    cursor = range.end;
  }
  if (cursor < source.length) {
    const atLineStart = cursor === 0 || source[cursor - 1] === "\n";
    result += safeSegment(source.slice(cursor), atLineStart);
  }
  return result;
}

/**
 * The Markdown the card renders for a question's `why`. Agent text is not trusted: raw HTML is
 * shown as text and an image becomes a link to it. Code (spans and fenced/indented blocks) is
 * left as is.
 */
export function questionMarkdown(why: string): string {
  let current = why.trim().replace(/\r\n?/g, "\n");
  if (!current) return "";
  // Re-parse until a fixed point so prose rewrites (e.g., bullet conversion or escaping a
  // non-http autolink) cannot shift previously-protected code into live prose.
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = sanitizeOnce(current);
    if (next === current) return current;
    current = next;
  }
  // Fail closed if an adversarial chain of parser shifts exceeds the pass budget.
  return safeSegment(current, true);
}
