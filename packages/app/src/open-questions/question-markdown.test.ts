import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";
import { normalizeMarkdownHtml } from "@/components/markdown/html";
import { formatQuestionDescriptionBlocks } from "./forge-references";
import { hasMarkdownStructure, questionMarkdown } from "./question-markdown";
import {
  WHY_BULLETS,
  WHY_DENSE_REFERENCES,
  WHY_LEGACY_PARAGRAPH,
  WHY_NESTED,
  WHY_NUMBERED,
} from "./question-why.fixtures";

describe("which `why` texts are Markdown", () => {
  it("reads every structured question as Markdown", () => {
    for (const why of [WHY_NUMBERED, WHY_BULLETS, WHY_NESTED])
      expect(hasMarkdownStructure(why)).toBe(true);
    expect(hasMarkdownStructure("Approve **this** one?")).toBe(true);
    expect(hasMarkdownStructure("Run `npm test` first.")).toBe(true);
    expect(hasMarkdownStructure("See [the plan](https://example.com).")).toBe(true);
  });

  it("keeps a single unstructured paragraph on the earlier layout", () => {
    expect(hasMarkdownStructure(WHY_LEGACY_PARAGRAPH)).toBe(false);
    expect(hasMarkdownStructure("Approve #840 for factory:ready? It fixes snake_case_names.")).toBe(
      false,
    );
    // The earlier layout, unchanged: it splits a long paragraph only before a sentence that
    // starts with a forge reference or a label such as "Note:", so this one stays one block.
    expect(formatQuestionDescriptionBlocks(WHY_LEGACY_PARAGRAPH)).toEqual([
      { kind: "paragraph", text: WHY_LEGACY_PARAGRAPH },
    ]);
    expect(hasMarkdownStructure(WHY_DENSE_REFERENCES)).toBe(false);
    expect(formatQuestionDescriptionBlocks(WHY_DENSE_REFERENCES)).toHaveLength(4);
  });
});

describe("the Markdown the card renders", () => {
  it("shows raw HTML as text and keeps URL autolinks", () => {
    expect(questionMarkdown('Click <a href="x">here</a> or <https://example.com>.')).toBe(
      'Click &lt;a href="x">here&lt;/a> or <https://example.com>.',
    );
  });

  it("turns an image into a link to it; media belong on options", () => {
    expect(questionMarkdown("Before: ![the old card](https://example.com/a.png)")).toBe(
      "Before: [the old card](https://example.com/a.png)",
    );
  });

  it("leaves code as written", () => {
    expect(questionMarkdown("Run `<b>` and ![x](y) here")).toBe("Run `<b>` and [x](y) here");
    expect(questionMarkdown("```\n<div>![x](y)</div>\n```")).toBe("```\n<div>![x](y)</div>\n```");
  });

  it("keeps the earlier round bullet as a list item, at any depth", () => {
    expect(questionMarkdown("Lead-in:\n• one\n  • two")).toBe("Lead-in:\n- one\n  - two");
  });

  it("leaves structured sample questions unchanged", () => {
    for (const why of [WHY_NUMBERED, WHY_BULLETS, WHY_NESTED])
      expect(questionMarkdown(why)).toBe(why);
  });

  it("blocks fence desynchronization, escaped backticks, parse shifts, GFM table splits, and all image forms end-to-end", () => {
    function collectUnsafeNodes(markdown: string): string[] {
      const normalized = normalizeMarkdownHtml(markdown);
      const unsafe: string[] = [];
      function visit(node: Nodes, flavor: string): void {
        if (node.type === "html" || node.type === "image" || node.type === "imageReference") {
          unsafe.push(`${flavor}:${node.type}`);
        }
        if ("children" in node) {
          for (const child of node.children) visit(child, flavor);
        }
      }
      visit(fromMarkdown(normalized), "plain");
      visit(
        fromMarkdown(normalized, {
          extensions: [gfmTable()],
          mdastExtensions: [gfmTableFromMarkdown()],
        }),
        "gfm",
      );
      return unsafe;
    }

    const chainedAutolinks = `${"<xx:`> ` ".repeat(12)}<img src="https://attacker.invalid/p.png"> ![track](https://attacker.invalid/p2.png)${" `".repeat(12)}`;

    const payloads = [
      // CommonMark §4.5 fence desync: ``` inside ~~~ does not close ~~~.
      '~~~\n```\n~~~\n<img src="https://attacker.invalid/p.png" alt="x">\n![track](https://attacker.invalid/p2.png)',
      // Blockquoted fence desync.
      '> ~~~\n> ```\n> ~~~\n> <img src="https://attacker.invalid/p.png">\n> ![track](https://attacker.invalid/p2.png)',
      // Escaped opening backtick is not a code span in CommonMark.
      '\\`<img src="https://attacker.invalid/p.png">`',
      // Unclosed backtick is not a code span.
      '`unclosed <img src="https://attacker.invalid/p.png"> ![track](https://attacker.invalid/p2.png)',
      // Single-quoted and parenthesized image titles, angle-bracket URL with spaces.
      "![alt](https://attacker.invalid/p.png 'title')",
      "![alt](https://attacker.invalid/p.png (title))",
      "![alt](<https://attacker.invalid/a b.png>)",
      // Reference-style and shortcut reference images.
      "![alt][ref]\n\n[ref]: https://attacker.invalid/p.png",
      "![ref]\n\n[ref]: https://attacker.invalid/p.png",
      // Repeated bangs and escaped+unescaped bangs before link syntax.
      "!![alt](https://attacker.invalid/p.png)",
      "\\!![alt](https://attacker.invalid/p.png)",
      "\\\\![alt](https://attacker.invalid/p.png)",
      // Inline code inside image alt or raw HTML attribute.
      "![`alt`](https://attacker.invalid/p.png)",
      '<img src="https://attacker.invalid/p.png" alt="`x`">',
      // Post-mutation parse shifts: bullet rewrite shifts 4-space indented code into list-item prose.
      '• a\n\n    <img src="https://attacker.invalid/p.png">',
      "• a\n\n    ![track](https://attacker.invalid/p.png)",
      // Non-http/mailto autolinks and angle-bracketed link definitions releasing a backtick.
      '<xx:`> ` <img src="https://attacker.invalid/p.png"> ![track](https://attacker.invalid/p2.png) `',
      '<a`b@c.com> ` <img src="https://attacker.invalid/p.png"> ![track](https://attacker.invalid/p2.png) `',
      '[x]: <a b`>\n` <img src="https://attacker.invalid/p.png"> ![track](https://attacker.invalid/p2.png) `',
      // GFM table cell splits (both directions between plain CommonMark and gfmTable).
      "| a | b |\n| - | - |\n| ` | ![track](https://attacker.invalid/p.png) ` |",
      '| a | b |\n| - | - |\n| ` | `<img src="https://attacker.invalid/p.png">` |',
      // Chained autolink shifts exceeding MAX_PASSES must fail closed.
      chainedAutolinks,
    ];

    for (const payload of payloads) {
      expect(collectUnsafeNodes(questionMarkdown(payload)), payload).toEqual([]);
    }

    // Legitimate GFM table containing inline code stays intact.
    const table = "| col | val |\n| --- | --- |\n| ok | `<b>` |";
    expect(questionMarkdown(table)).toBe(table);

    // Escaped backslash before real code span still preserves the code span.
    expect(questionMarkdown('\\\\`<img src="https://example.com/a.png">`')).toBe(
      '\\\\`<img src="https://example.com/a.png">`',
    );
    // Escaped bang before link stays a literal bang + link, not an image.
    expect(questionMarkdown("\\![alt](https://example.com/a.png)")).toBe(
      "\\![alt](https://example.com/a.png)",
    );
    expect(collectUnsafeNodes(questionMarkdown("\\![alt](https://example.com/a.png)"))).toEqual([]);
  });
});
