import { describe, expect, it } from "vitest";
import { rowsThatChangedBand } from "./band-change";

describe("rowsThatChangedBand", () => {
  it("names rows that moved to another group, never rows that just arrived", () => {
    const before = new Map([
      ["moved", "running"],
      ["stayed", "running"],
      ["gone", "done"],
    ]);
    const after = new Map([
      ["moved", "failed"],
      ["stayed", "running"],
      ["arrived", "needs_input"],
    ]);
    expect(rowsThatChangedBand(before, after)).toEqual(["moved"]);
  });
});
