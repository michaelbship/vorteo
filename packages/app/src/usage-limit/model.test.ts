import type { UsageLimitHold } from "@getpaseo/protocol/usage-limit";
import { expect, it } from "vitest";
import { formatUsageLimitReset, usageLimitNotice } from "./model";

const clock = {
  now: new Date("2026-10-22T18:00:00.000Z"),
  timeZone: "America/Los_Angeles",
  locale: "en-US",
};

function hold(overrides: Partial<UsageLimitHold> = {}): UsageLimitHold {
  return { stoppedAt: "2026-10-22T17:00:00.000Z", attempts: 0, ...overrides };
}

it("names the reset time for a waiting thread", () => {
  expect(usageLimitNotice(hold({ resetsAt: "2026-10-22T23:10:00.000Z" }), clock)?.message).toBe(
    "This account has reached its usage limit. This thread resumes after the limit resets at 4:10 PM.",
  );
});

it("adds the weekday and date when the reset is not today", () => {
  expect(
    usageLimitNotice(hold({ resetsAt: "2026-10-24T16:00:00.000Z" }), clock)?.message,
  ).toContain("resets at Sat, Oct 24, 9:00 AM.");
});

it("waits for room when the reset is unknown or already passed", () => {
  const waiting =
    "This account has reached its usage limit. This thread resumes when the account has room again.";
  expect(usageLimitNotice(hold(), clock)?.message).toBe(waiting);
  expect(usageLimitNotice(hold({ resetsAt: "2026-10-22T17:30:00.000Z" }), clock)?.message).toBe(
    waiting,
  );
  expect(formatUsageLimitReset("not a date", clock)).toBeNull();
});

it("explains an opted-out thread", () => {
  expect(usageLimitNotice(hold({ optOut: true }), clock)?.message).toBe(
    "This account has reached its usage limit. Automatic resume is off for this thread.",
  );
});

it("hands the thread back after repeated limits", () => {
  expect(usageLimitNotice(hold({ gaveUp: true, attempts: 3 }), clock)?.message).toBe(
    "This account reached its usage limit again after 3 automatic resumes. Continue when you're ready.",
  );
  expect(usageLimitNotice(hold({ gaveUp: true, attempts: 1 }), clock)?.message).toContain(
    "after 1 automatic resume.",
  );
});

it("shows nothing once the thread has continued or was never held", () => {
  expect(usageLimitNotice(hold({ releasedAt: "2026-10-22T23:11:00.000Z" }), clock)).toBeNull();
  expect(usageLimitNotice(undefined, clock)).toBeNull();
});

it("notes held queued messages while waiting, opted out, or handed back", () => {
  expect(usageLimitNotice(hold(), clock, { queuedCount: 1 })?.message).toMatch(
    / 1 queued message is held until then\.$/,
  );
  expect(
    usageLimitNotice(hold({ resetsAt: "2026-10-22T23:10:00.000Z" }), clock, {
      queuedCount: 3,
    })?.message,
  ).toMatch(/resets at 4:10 PM\. 3 queued messages are held until then\.$/);
  expect(usageLimitNotice(hold({ optOut: true }), clock, { queuedCount: 2 })?.message).toMatch(
    / 2 queued messages are held\.$/,
  );
  expect(
    usageLimitNotice(hold({ gaveUp: true, attempts: 2 }), clock, {
      queuedCount: 1,
    })?.message,
  ).toMatch(/ 1 queued message is held\.$/);
});

const allActions = (connected: boolean) => [
  { kind: "switch_account", enabled: true },
  { kind: "dont_resume", enabled: connected },
  { kind: "resume_now", enabled: connected },
];

it.each<[string, UsageLimitHold, string[]]>([
  [
    "waits for a known reset",
    hold({ resetsAt: "2026-10-22T23:10:00.000Z" }),
    ["switch_account", "dont_resume", "resume_now"],
  ],
  ["waits without a reset time", hold(), ["switch_account", "dont_resume", "resume_now"]],
  ["has automatic resume off", hold({ optOut: true }), ["switch_account", "resume_now"]],
  [
    "gave up after repeated limits",
    hold({ gaveUp: true, attempts: 3 }),
    ["switch_account", "resume_now"],
  ],
])("names the account that ran out while the thread %s", (_, held, actions) => {
  const card = usageLimitNotice(held, clock, {
    account: "Work account",
    canSwitch: true,
    connected: true,
  });
  expect(card?.message).toContain("Work account");
  expect(card?.actions.map((action) => action.kind)).toEqual(actions);
});

it("leaves Switch account off the card on hosts that cannot switch accounts", () => {
  const card = usageLimitNotice(hold(), clock, {
    canSwitch: false,
    connected: true,
  });
  expect(card?.actions.map((action) => action.kind)).toEqual(["dont_resume", "resume_now"]);
});

it("dims the actions that need the host while offline, but not Switch account", () => {
  expect(usageLimitNotice(hold(), clock, { canSwitch: true, connected: false })?.actions).toEqual(
    allActions(false),
  );
  expect(usageLimitNotice(hold(), clock, { canSwitch: true, connected: true })?.actions).toEqual(
    allActions(true),
  );
});

it.each<[string, UsageLimitHold]>([
  [
    "waits for a known reset",
    hold({ resetsAt: "2026-10-22T23:10:00.000Z", claudeModelFamily: "fable" }),
  ],
  ["waits without a reset time", hold({ claudeModelFamily: "fable" })],
  ["has automatic resume off", hold({ optOut: true, claudeModelFamily: "fable" })],
  [
    "gave up after repeated limits",
    hold({ gaveUp: true, attempts: 3, claudeModelFamily: "fable" }),
  ],
])(
  "names the model whose own limit ran out, and the account's other models, while the thread %s",
  (_, held) => {
    const card = usageLimitNotice(held, clock, {
      account: "Work account",
      canSwitch: true,
      connected: true,
      familyLimits: true,
    });
    expect(card?.message).toContain("Fable");
    expect(card?.message).toContain("other models");
    // Another model on the same account is a way out, so the switch offers both.
    expect(card?.actions[0]?.kind).toBe("switch_model_or_account");
  },
);

it("keeps the whole-account wording on a host that does not hold limits per model", () => {
  const card = usageLimitNotice(hold({ claudeModelFamily: "fable" }), clock, {
    account: "Work account",
    canSwitch: true,
    familyLimits: false,
  });
  expect(card?.message).not.toContain("other models");
  expect(card?.actions[0]?.kind).toBe("switch_account");
});
