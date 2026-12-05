import { describe, expect, it } from "vitest";
import { reviewInstructionLines } from "./instruction-diff";

const diffInstructionLines = (current: string, proposed: string) =>
  reviewInstructionLines(current, proposed).filter((line) => line.kind !== "same");

describe("reviewInstructionLines", () => {
  it("keeps unchanged lines in place around each change", () => {
    expect(reviewInstructionLines("a\nb\nc", "a\nx\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
    ]);
  });

  it("has no current lines when no instructions are set", () => {
    expect(reviewInstructionLines("", "a\n\nb")).toEqual([
      { kind: "added", text: "a" },
      { kind: "added", text: "" },
      { kind: "added", text: "b" },
    ]);
  });

  it("reports only removed and added lines in order", () => {
    expect(diffInstructionLines("a\nb\nc\nd", "a\nc\nd\ne")).toEqual([
      { kind: "removed", text: "b" },
      { kind: "added", text: "e" },
    ]);
  });

  it("shows a deleted line in a long prompt", () => {
    const lines = Array.from({ length: 300 }, (_, index) => `rule ${index}`);
    const proposed = lines.filter((line) => line !== "rule 150").join("\n");
    expect(diffInstructionLines(lines.join("\n"), proposed)).toEqual([
      { kind: "removed", text: "rule 150" },
    ]);
  });

  it("treats a changed line as a removal and an addition", () => {
    expect(diffInstructionLines("Be kind.", "Be candid.")).toEqual([
      { kind: "removed", text: "Be kind." },
      { kind: "added", text: "Be candid." },
    ]);
  });

  it("returns nothing for identical text", () => {
    expect(diffInstructionLines("same\ntext", "same\ntext")).toEqual([]);
  });

  it("keeps a local edit readable in a prompt too long to align whole", () => {
    const lines = Array.from({ length: 5000 }, (_, index) => `rule ${index}`);
    const proposed = [...lines];
    proposed[2500] = "rule 2500 changed";
    expect(diffInstructionLines(lines.join("\n"), proposed.join("\n"))).toEqual([
      { kind: "removed", text: "rule 2500" },
      { kind: "added", text: "rule 2500 changed" },
    ]);
  });
});
