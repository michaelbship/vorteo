import { describe, expect, it } from "vitest";

import {
  archiveConfirmMessage,
  performDirectoryAction,
  type DirectoryFeedback,
} from "./perform-action";
import { DIRECTORY_WORDS as words } from "./words";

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

describe("archiveConfirmMessage", () => {
  it("S1 names the terminals that close, says nothing for none, and warns when the count is unknown", () => {
    const closeTerminals = (count: number) => `This will close ${count} terminal(s).`;
    expect(archiveConfirmMessage({ terminals: { kind: "known", count: 2 }, closeTerminals })).toBe(
      `${words.archiveMessage} This will close 2 terminal(s).`,
    );
    expect(archiveConfirmMessage({ terminals: { kind: "known", count: 0 }, closeTerminals })).toBe(
      words.archiveMessage,
    );
    expect(archiveConfirmMessage({ terminals: { kind: "unknown" }, closeTerminals })).toBe(
      `${words.archiveMessage} ${words.archiveTerminalsClose}`,
    );
  });
});
