import { describe, expect, test } from "vitest";
import { restoreComposerTextIfEmpty } from "./composer-restore";
import { rewindConfirmation, shouldRestoreComposerForRewindMode } from "./rewind-mode";

describe("restoreComposerTextIfEmpty", () => {
  test("restores the rewound message when the composer is empty", () => {
    expect(
      restoreComposerTextIfEmpty({
        currentText: "",
        rewoundText: "message before rewind",
      }),
    ).toBe("message before rewind");
  });

  test("preserves an existing composer draft", () => {
    expect(
      restoreComposerTextIfEmpty({
        currentText: "keep this draft",
        rewoundText: "message before rewind",
      }),
    ).toBe("keep this draft");
  });
});

describe("shouldRestoreComposerForRewindMode", () => {
  test("restores only conversation-mutating rewind modes", () => {
    expect(shouldRestoreComposerForRewindMode("conversation")).toBe(true);
    expect(shouldRestoreComposerForRewindMode("files")).toBe(false);
    expect(shouldRestoreComposerForRewindMode("both")).toBe(true);
  });
});

describe("rewindConfirmation", () => {
  const items = [
    { kind: "user_message", messageId: "first" },
    { kind: "user_message", messageId: "latest" },
    { kind: "assistant_message" },
  ];
  test.each([
    ["latest", "conversation", false, null],
    ["latest", "both", false, { mode: "both", later: 1 }],
    ["first", "conversation", false, { mode: "conversation", later: 2 }],
    ["latest", "conversation", true, { mode: "conversation", later: null }],
  ] as const)("checks %s %s with detached=%s", (id, mode, detached, expected) => {
    expect(rewindConfirmation(items, detached, mode, id)).toEqual(expected);
  });
});
