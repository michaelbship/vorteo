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
});
