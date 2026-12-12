/**
 * A question's `why` is Markdown when it has any structure: a line break, a list line, a
 * heading, bold, inline code or a link. A single unstructured paragraph (most older questions)
 * keeps the card's earlier layout. Single `*` and `_` do not count: in ordinary prose they are
 * wildcards and names ("Matches *.txt and *.md files."), not emphasis.
 *
 * KNOWN-LIMITATION(question-structure-misreadings): the test is a heuristic; any line break, or a
 * line that starts like a list item ("1. ", "- "), makes the whole text Markdown, so an older
 * multi-line question loses the earlier sentence split and a stray `**`, backtick pair or
 * `[x](y)` in prose is read as formatting; accepted because agents are now told to write `why`
 * as Markdown and the earlier questions read the same or better; to close: ask agents for an
 * explicit format field on the question, or parse once and keep the earlier layout when the
 * tree has only one plain paragraph.
 */
const STRUCTURE = [
  /\n/,
  /^\s*([-*+•]|\d+[.)])\s+\S/m,
  /^#{1,6}\s+\S/m,
  /(\*\*|__)\S[\s\S]*?\S\1/,
  /`[^`\n]+`/,
  /\[[^\]\n]+\]\([^)\s]+\)/,
];

export function hasMarkdownStructure(why: string): boolean {
  const text = why.trim();
  return STRUCTURE.some((pattern) => pattern.test(text));
}

const ROUND_BULLET = /^(\s*)•\s+/gm;

/**
 * The Markdown the card renders for a question's `why`: the earlier round bullet ("•") is read
 * as a list item. Safety is not done here but by the renderer on its own parse tree: the card
 * renders with `noImages`, so no image of any form loads (see prepareMarkdownSource).
 *
 * KNOWN-LIMITATION(question-why-no-images-raw-html): an image in `why` shows as a link to it, and
 * raw HTML follows the chat renderer (simple tags such as <b> and <a> become Markdown, others are
 * dropped); accepted because agents write `why` from pages nobody checked, and options carry
 * pictures; to close: an owner setting to show images from trusted hosts, if ever wanted.
 */
export function questionMarkdown(why: string): string {
  return why.trim().replace(ROUND_BULLET, "$1- ");
}
