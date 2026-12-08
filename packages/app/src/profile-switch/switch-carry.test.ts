import { expect, test } from "vitest";
import { switchCarry } from "./switch-carry";

const providers = {
  "claude-personal": { extends: "claude" },
  "claude-work": { extends: "claude" },
  "codex-work": { extends: "codex" },
  "opencode-work": { extends: "opencode" },
};

// The confirmation lists the whole session only where the daemon can carry one.
test.each([
  { from: "claude-personal", to: "claude-work", keeps: "session" },
  { from: "codex", to: "codex-work", keeps: "session" },
  { from: "claude-personal", to: "codex-work", keeps: "record" },
  { from: "opencode", to: "opencode-work", keeps: "record" },
  { from: null, to: "claude-work", keeps: "record" },
])("a move from $from to $to is expected to keep the $keeps", ({ from, to, keeps }) => {
  expect(switchCarry(from, to, providers)).toBe(keeps);
});
