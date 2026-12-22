import { describe, expect, it } from "vitest";
import { splitLinkedText, type LinkedTextSegment } from "./linked-text-segments";

function stripStarts(segments: LinkedTextSegment[]) {
  return segments.map((segment) =>
    segment.kind === "link"
      ? { kind: "link", label: segment.label, href: segment.href }
      : { kind: "text", text: segment.text },
  );
}

describe("splitLinkedText", () => {
  it("returns plain text untouched when there are no URLs", () => {
    expect(stripStarts(splitLinkedText("Just a regular description."))).toEqual([
      { kind: "text", text: "Just a regular description." },
    ]);
    expect(splitLinkedText("")).toEqual([]);
  });

  it("extracts bare HTTPS URLs and leaves trailing sentence punctuation outside the link", () => {
    const input =
      "All 5 designs are live at https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights. Pick one.";
    expect(stripStarts(splitLinkedText(input))).toEqual([
      { kind: "text", text: "All 5 designs are live at " },
      {
        kind: "link",
        label: "https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights",
        href: "https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights",
      },
      { kind: "text", text: ". Pick one." },
    ]);
  });

  it("handles parenthesized URLs and balanced parentheses inside URLs", () => {
    expect(stripStarts(splitLinkedText("Check (https://example.com/a?x=1&y=2)."))).toEqual([
      { kind: "text", text: "Check (" },
      {
        kind: "link",
        label: "https://example.com/a?x=1&y=2",
        href: "https://example.com/a?x=1&y=2",
      },
      { kind: "text", text: ")." },
    ]);
    expect(
      stripStarts(splitLinkedText("See https://en.wikipedia.org/wiki/Jet_(aircraft) now.")),
    ).toEqual([
      { kind: "text", text: "See " },
      {
        kind: "link",
        label: "https://en.wikipedia.org/wiki/Jet_(aircraft)",
        href: "https://en.wikipedia.org/wiki/Jet_(aircraft)",
      },
      { kind: "text", text: " now." },
    ]);
  });

  it("supports inline Markdown links with http/https hrefs", () => {
    expect(
      stripStarts(
        splitLinkedText(
          "Open [Vehicle Lab](https://previews.example.test:32799/lab.html) to compare.",
        ),
      ),
    ).toEqual([
      { kind: "text", text: "Open " },
      {
        kind: "link",
        label: "Vehicle Lab",
        href: "https://previews.example.test:32799/lab.html",
      },
      { kind: "text", text: " to compare." },
    ]);
  });

  it("ignores non-http schemes and malformed URLs", () => {
    expect(
      stripStarts(splitLinkedText("Do not click javascript:alert(1) or [x](javascript:alert(1)).")),
    ).toEqual([
      { kind: "text", text: "Do not click javascript:alert(1) or [x](javascript:alert(1))." },
    ]);
    expect(stripStarts(splitLinkedText("Bare scheme https:// alone stays plain."))).toEqual([
      { kind: "text", text: "Bare scheme https:// alone stays plain." },
    ]);
  });

  it("links multiple URLs in one description", () => {
    expect(
      stripStarts(
        splitLinkedText("Compare http://localhost:3000/a and https://example.com/b?tab=2!"),
      ),
    ).toEqual([
      { kind: "text", text: "Compare " },
      { kind: "link", label: "http://localhost:3000/a", href: "http://localhost:3000/a" },
      { kind: "text", text: " and " },
      { kind: "link", label: "https://example.com/b?tab=2", href: "https://example.com/b?tab=2" },
      { kind: "text", text: "!" },
    ]);
  });

  it("links shorthand forge references alongside URLs without double-linking URLs", () => {
    const shorthand = {
      pattern: String.raw`(?<![A-Za-z0-9_./@#!&-])(?:PR\s+)?#[1-9][0-9]{0,8}(?![A-Za-z0-9_])`,
      resolve: (token: string) => {
        const pr = /^PR\s+#(\d+)$/i.exec(token);
        if (pr) return `https://github.com/example-org/vorteo/pull/${pr[1]}`;
        const issue = /^#(\d+)$/.exec(token);
        if (issue) return `https://github.com/example-org/vorteo/issues/${issue[1]}`;
        return null;
      },
    };
    expect(
      stripStarts(
        splitLinkedText("Fix #840 (tied to PR #815) and https://example.com/page#99.", {
          shorthand,
        }),
      ),
    ).toEqual([
      { kind: "text", text: "Fix " },
      { kind: "link", label: "#840", href: "https://github.com/example-org/vorteo/issues/840" },
      { kind: "text", text: " (tied to " },
      { kind: "link", label: "PR #815", href: "https://github.com/example-org/vorteo/pull/815" },
      { kind: "text", text: ") and " },
      { kind: "link", label: "https://example.com/page#99", href: "https://example.com/page#99" },
      { kind: "text", text: "." },
    ]);
  });

  it("supports Markdown and bare vorteo-artifact links while ignoring invalid version ids", () => {
    const id = "abcd1234efgh5678";
    expect(
      stripStarts(
        splitLinkedText(
          `Review [Report \\[v2\\]](vorteo-artifact:${id}) or vorteo-artifact:${id}.`,
        ),
      ),
    ).toEqual([
      { kind: "text", text: "Review " },
      { kind: "link", label: "Report [v2]", href: `vorteo-artifact:${id}` },
      { kind: "text", text: " or " },
      { kind: "link", label: `vorteo-artifact:${id}`, href: `vorteo-artifact:${id}` },
      { kind: "text", text: "." },
    ]);

    expect(
      stripStarts(
        splitLinkedText("Ignore [Bad](vorteo-artifact:short) and bare vorteo-artifact:short."),
      ),
    ).toEqual([
      {
        kind: "text",
        text: "Ignore [Bad](vorteo-artifact:short) and bare vorteo-artifact:short.",
      },
    ]);
  });

  it("ends a bare artifact link at the version id, before any punctuation", () => {
    const id = "abcd1234efgh5678";
    expect(stripStarts(splitLinkedText(`見てください vorteo-artifact:${id}。`))).toEqual([
      { kind: "text", text: "見てください " },
      { kind: "link", label: `vorteo-artifact:${id}`, href: `vorteo-artifact:${id}` },
      { kind: "text", text: "。" },
    ]);
  });
});
