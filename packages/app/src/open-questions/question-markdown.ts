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

const FENCE = /^\s*(```|~~~)/;
const CODE_SPAN = /(`+)[^`]*?\1/g;
// A `<` that starts raw HTML. URL autolinks such as <https://example.com> stay links.
const RAW_HTML_OPEN = /<(?!(?:https?|mailto):[^\s<>]*>)/g;
const IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const ROUND_BULLET = /^(\s*)•\s+/;

/** One line outside code: no raw HTML, no images (media belong on options), "•" as a list. */
function safeLine(line: string): string {
  const bullet = line.replace(ROUND_BULLET, "$1- ");
  let result = "";
  let last = 0;
  for (const span of bullet.matchAll(CODE_SPAN)) {
    result += safeProse(bullet.slice(last, span.index));
    result += span[0];
    last = span.index + span[0].length;
  }
  return result + safeProse(bullet.slice(last));
}

function safeProse(text: string): string {
  return text.replace(IMAGE, "[$1]($2)").replace(RAW_HTML_OPEN, "&lt;");
}

/**
 * The Markdown the card renders for a question's `why`. Agent text is not trusted: raw HTML is
 * shown as text and an image becomes a link to it. Code (spans and fenced blocks) is left as is.
 */
export function questionMarkdown(why: string): string {
  let inFence = false;
  return why
    .trim()
    .split("\n")
    .map((line) => {
      if (FENCE.test(line)) {
        inFence = !inFence;
        return line;
      }
      return inFence ? line : safeLine(line);
    })
    .join("\n");
}
