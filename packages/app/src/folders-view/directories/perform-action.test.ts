import { describe, expect, it } from "vitest";

import { performDirectoryAction, type DirectoryFeedback } from "./perform-action";

describe("performDirectoryAction", () => {
  it("shows nothing before the owner confirms, and a cancel keeps the earlier message", async () => {
    const events: string[] = [];
    const feedback: DirectoryFeedback[] = [];
    await performDirectoryAction({
      confirm: async () => {
        events.push("confirm");
        return false;
      },
      run: async () => {
        events.push("run");
        return "done";
      },
      setFeedback: (next) => feedback.push(next),
    });
    expect(events).toEqual(["confirm"]);
    expect(feedback).toEqual([]);

    await performDirectoryAction({
      confirm: async () => {
        events.push("confirm");
        expect(feedback).toEqual([]);
        return true;
      },
      run: async () => "Moved 2 threads.",
      setFeedback: (next) => feedback.push(next),
    });
    expect(feedback.map(({ pending }) => pending)).toEqual([true, false]);
    expect(feedback.at(-1)?.message).toBe("Moved 2 threads.");
  });
});
