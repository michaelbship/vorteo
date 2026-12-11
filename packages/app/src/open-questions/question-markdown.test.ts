import { describe, expect, it } from "vitest";
import { formatQuestionDescriptionBlocks } from "./forge-references";
import { hasMarkdownStructure, questionMarkdown } from "./question-markdown";
import {
  WHY_BULLETS_7E2C9A41,
  WHY_BULLETS_8B2E5C71,
  WHY_DENSE_REFERENCES,
  WHY_LEGACY_PARAGRAPH,
  WHY_NESTED,
  WHY_NUMBERED_1D6F3A8C,
} from "./question-why.fixtures";

describe("which `why` texts are Markdown", () => {
  it("reads every structured question as Markdown", () => {
    for (const why of [
      WHY_NUMBERED_1D6F3A8C,
      WHY_BULLETS_7E2C9A41,
      WHY_BULLETS_8B2E5C71,
      WHY_NESTED,
    ])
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

  it("leaves the real questions unchanged", () => {
    for (const why of [
      WHY_NUMBERED_1D6F3A8C,
      WHY_BULLETS_7E2C9A41,
      WHY_BULLETS_8B2E5C71,
      WHY_NESTED,
    ])
      expect(questionMarkdown(why)).toBe(why);
  });
});
