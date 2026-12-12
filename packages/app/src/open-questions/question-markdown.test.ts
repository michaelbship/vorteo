import { describe, expect, it } from "vitest";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { Nodes } from "mdast";
import { prepareMarkdownSource } from "@/components/markdown/source";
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

  it("reads single * and _ as text, not emphasis", () => {
    expect(hasMarkdownStructure("Matches *.txt and *.md files.")).toBe(false);
    expect(hasMarkdownStructure("Set _paused_ in the config.")).toBe(false);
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

/** The source the card hands the Markdown engine, as the card prepares it. */
function cardSource(why: string): string {
  return prepareMarkdownSource(questionMarkdown(why), undefined, { noImages: true }).render();
}

/** Image nodes, and HTML that still holds an <img>, in a parse of `markdown`. */
function imagesIn(markdown: string): string[] {
  const found: string[] = [];
  const walk = (node: Nodes) => {
    if (node.type === "image" || node.type === "imageReference") found.push(node.type);
    if (node.type === "html" && /<(img|video|iframe|audio|source)\b/i.test(node.value))
      found.push("html media");
    if ("children" in node) node.children.forEach(walk);
  };
  walk(
    fromMarkdown(markdown, { extensions: [gfmTable()], mdastExtensions: [gfmTableFromMarkdown()] }),
  );
  return found;
}

// Agent text must not load a remote image on the owner's device, in any form Markdown accepts.
describe("no image loads from a question's why", () => {
  const PROBE = "https://qm-probe.test/p.png";
  const FORMS: [string, string][] = [
    ["inline", `![x](${PROBE})`],
    ["HTML <img>", `<img src="${PROBE}" alt="x">`],
    ["reference-style", `![x][1]\n\n[1]: ${PROBE}`],
    ["single-quoted title", `![x](${PROBE} 'a')`],
    ["parenthesised title", `![x](${PROBE} (a))`],
    ["destination on the next line", `![x](\n${PROBE})`],
    ["after an escaped backtick", `\\\`![x](${PROBE})\``],
    ["after mixed fences", `\`\`\`\n~~~\n\`\`\`\n<img src="${PROBE}">\n![y](${PROBE})`],
  ];
  for (const [name, why] of FORMS) {
    it(`${name}: shown as a link, never as an image`, () => {
      const source = cardSource(why);
      expect(imagesIn(source)).toEqual([]);
      expect(source).toContain("qm-probe.test/p.png");
    });
  }
});

// Other remote media in raw HTML: never handed to the engine, which could load it.
describe("no video or frame loads from a question's why", () => {
  const PROBE = "https://qm-probe.test/v.mp4";
  for (const [name, why] of [
    ["HTML <video>", `Look:\n\n<video src="${PROBE}"></video>`],
    ["HTML <iframe>", `Look:\n\n<iframe src="${PROBE}"></iframe>`],
  ] as const) {
    it(`${name}: dropped`, () => {
      const source = cardSource(why);
      expect(imagesIn(source)).toEqual([]);
      expect(source).not.toContain("qm-probe.test");
    });
  }
});

// The web renderer groups image links into an inline gallery before the image pass; a question's
// why must not get one, or the gallery would load what the image pass turns into links.
describe("no image gallery forms from a question's why", () => {
  const PROBE = "https://qm-probe.test/g.png";
  for (const [name, why] of [
    ["one image link", `See [shot](${PROBE}).`],
    ["neighbouring image links", `[a](${PROBE})\n![b](${PROBE})`],
  ] as const) {
    it(`${name}: no gallery, no image`, () => {
      const prepared = prepareMarkdownSource(questionMarkdown(why), undefined, {
        noImages: true,
        inlineImageGalleries: true,
      });
      expect(prepared.galleries.size).toBe(0);
      const source = prepared.render();
      expect(source).not.toContain("vorteo-image-gallery:");
      expect(imagesIn(source)).toEqual([]);
      expect(source).toContain("qm-probe.test/g.png");
    });
  }
});
