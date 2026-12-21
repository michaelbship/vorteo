import { expect, test } from "vitest";
import { switchCarry } from "./switch-carry";

const providers = {
  "claude-personal": { extends: "claude" },
  "claude-work": { extends: "claude" },
  "codex-work": { extends: "codex" },
  "opencode-work": { extends: "opencode" },
};

// The confirmation claims the whole session or a record only on positive evidence: the host's
// carry flag, the account ancestry from a loaded config, and a family whose clients can carry.
test.each([
  { from: "claude-personal", to: "claude-work", host: true, loaded: true, keeps: "session" },
  { from: "codex", to: "codex-work", host: true, loaded: true, keeps: "session" },
  { from: "claude-personal", to: "claude-work", host: false, loaded: true, keeps: "unknown" },
  { from: "claude-personal", to: "claude-work", host: true, loaded: false, keeps: "unknown" },
  { from: "claude-personal", to: "codex-work", host: true, loaded: true, keeps: "record" },
  { from: "claude-personal", to: "codex-work", host: false, loaded: true, keeps: "record" },
  { from: "claude-personal", to: "codex-work", host: true, loaded: false, keeps: "unknown" },
  { from: "opencode", to: "opencode-work", host: true, loaded: true, keeps: "record" },
  { from: null, to: "claude-work", host: true, loaded: true, keeps: "unknown" },
])(
  "a move from $from to $to, host carries $host, config loaded $loaded, keeps the $keeps",
  ({ from, to, host, loaded, keeps }) => {
    expect(switchCarry(from, to, loaded ? providers : null, host)).toBe(keeps);
  },
);

test.each(["codex", "claude"])(
  "a disabled or unavailable %s source carries recorded context",
  (family) => {
    const source = `${family}-source`;
    const target = `${family}-target`;
    const enabled = {
      [source]: { extends: family, enabled: true },
      [target]: { extends: family, enabled: true },
    };
    const disabled = { ...enabled, [source]: { extends: family, enabled: false } };

    expect(switchCarry(source, target, enabled, true)).toBe("session");
    expect(switchCarry(source, target, disabled, true)).toBe("record");
    expect(switchCarry(source, target, enabled, true, true)).toBe("record");
  },
);
