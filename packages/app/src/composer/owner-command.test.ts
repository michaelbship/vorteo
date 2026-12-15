import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import {
  decideOwnerCommand,
  findRunningOwnerCommandId,
  ownerCommandSubmission,
  pendingOwnerCommand,
  readReplyFences,
  type ReplyFenceRule,
  REPLY_COMMAND_MAX_CHARACTERS,
  replyCommandNotes,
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
    expect(type(["l", "!"], typed).typed).toBe(false);
    expect(type(["!", "!l"], { text: "!ls", typed: false }).typed).toBe(false);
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
      "\t",
      "\u{1BCA0}",
      "⟨",
      "⟩",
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
      if (hidden !== "⟨" && hidden !== "⟩") expect(shown).not.toContain(hidden);
      expect(shown).toContain(
        `U+${hidden.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
      );
    }
    // Ordinary text, line breaks and other alphabets are shown as they are.
    for (const plain of ["echo ok", "printf 'a b'\necho two", "echo héllo 你好 🙂"]) {
      expect(showHiddenCharacters(plain)).toBe(plain);
    }
  });

  it("classifies the live draft and requires an exact match for typed commands", () => {
    const text = "! git status";
    const typedAsCommand = (candidate: string) => candidate === text;
    const classify = (rawText?: string, gesture: "send" | "queue" = "send") => {
      const submission = ownerCommandSubmission({ text, rawText }, typedAsCommand);
      return decide(submission.text, { typed: submission.typed, gesture });
    };

    // The editor can change without publishing a new draft before Send or Queue.
    expect(classify(" ! git status")).toEqual(message);
    expect(classify(" ! git status", "queue")).toEqual(message);
    expect(classify(text)).toEqual({ action: "run", command: "git status" });
    const confirmation = { action: "confirm", command: "git status" };
    expect(classify("! git status ")).toEqual(confirmation);
    expect(classify()).toEqual(confirmation);
  });

  it("offers to stop only the thread's own command while it runs", () => {
    expect(findRunningOwnerCommandId([ownerCommandItem("a", "running")])).toBe("a");
    expect(
      findRunningOwnerCommandId([
        ownerCommandItem("a", "running"),
        ownerCommandItem("a", "completed"),
      ]),
    ).toBeNull();
    const recovered = ownerCommandItem("a", "completed");
    if (recovered.kind === "tool_call" && recovered.payload.source === "agent") {
      recovered.payload.data.status = "failed";
      recovered.payload.data.metadata = { ownerCommand: true, ownerCommandOutcome: "interrupted" };
    }
    expect(findRunningOwnerCommandId([ownerCommandItem("a", "running")], [recovered])).toBeNull();
    expect(
      findRunningOwnerCommandId(
        [ownerCommandItem("a", "running"), ownerCommandItem("b", "running")],
        [recovered],
      ),
    ).toBe("b");
    // An agent's own tool call cannot take the owner command's place, whatever it is named.
    const agentCall = ownerCommandItem("b", "running");
    if (agentCall.kind === "tool_call" && agentCall.payload.source === "agent")
      agentCall.payload.data.callId = "toolu_1";
    expect(findRunningOwnerCommandId([agentCall])).toBeNull();
  });
});

interface Md4cNode {
  type: string;
  content?: string;
  attributes?: { fenceChar?: string; language?: string };
  children?: Md4cNode[];
}
interface Md4cModule {
  cwrap(name: string, returns: string, args: string[]): (...args: unknown[]) => string;
}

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
      ...readReplyFences(fenced(code)),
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
    // A reply cut short ends inside its last block: that block says so, and nothing runs.
    expect(run("bash", "rm -rf ~/", readReplyFences("Clean up:\n\n```bash\nrm -rf ~/"))).toEqual(
      refused("cut-off"),
    );
    // A block in a quote gets Copy only, and so does every block in that reply.
    expect(run("bash", "ls", readReplyFences("> ```bash\n> ls\n> ```"))).toBeNull();
    // While one of the owner's commands runs, the button stays but cannot be used.
    expect(run("bash", "npm test", { running: true })).toEqual(ran("npm test", true));
  });

  it("offers Run only in a reply whose every fence md4c draws closed, and never by matching text", () => {
    const cases: [name: string, markdown: string, runnable: boolean][] = [
      // Each of these once gave Run to a block md4c draws unclosed.
      [
        "closed then unclosed, same text",
        "```bash\necho ready\n```\n\n```bash\necho ready\n",
        false,
      ],
      [
        "unclosed fence four deep in a list",
        "```bash\necho ready\n```\n\n- item\n\n    ```bash\n    echo ready\n",
        false,
      ],
      [
        "fence on the list marker line",
        "```bash\necho ready\n```\n\n- ```bash\n  echo ready\n",
        false,
      ],
      [
        "list ends before the fence closes",
        "```bash\necho ready\n```\n\n- run:\n  ```bash\n  echo ready\n\nAfter the list.\n\n```\nmore\n",
        false,
      ],
      [
        "HTML comment hides a fence marker",
        "```bash\necho ready\n```\n<!--\n~~~\n-->\n```bash\necho ready\n",
        false,
      ],
      [
        "NUL ends the parser's input",
        "```bash\necho ready\n```\n\n```bash\necho ready\u0000\n```\n",
        false,
      ],
      [
        "processing instruction hides a fence",
        "```bash\necho ready\n```\n<?\n```\n?>\n```bash\necho ready\n",
        false,
      ],
      [
        "table row swallows a fence",
        "```bash\necho ready\n```\n\n| a | b |\n| - | - |\n```\n\n```bash\necho ready\n",
        false,
      ],
      [
        "tab expansion borrows a closed block's text",
        "```bash\ncd /tmp\n    ls\n```\n\n```bash\ncd /tmp\n\tls\n",
        false,
      ],
      ["line separator in the info string", "```bash\u2028x\necho ready\n", false],
      ["paragraph separator in the info string", "```bash\u2029x\necho ready\n", false],
      [
        "lone surrogate drops the closing fence",
        "\ud800\u4e00\n\n```bash\necho ready\n```\n",
        false,
      ],
      [
        "lone low surrogates drop the closing fence",
        "\udc00\u00e9 \udc00\u00e9\n\n```bash\necho ready\n```\n",
        false,
      ],
      ["no-break space in the tag", "```bash\u00a0x\necho ready\n```\n", false],
      // Reach kept: blocks at the margin.
      ["margin block after prose", "Run this:\n\n```bash\ngit status --short\n```\n", true],
      [
        "margin block straight after a prose line",
        "Run this:\n```bash\ngit status --short\n```\n",
        true,
      ],
      [
        "steps, then a margin block",
        "1. Check the tree.\n2. Then run:\n\n```bash\ngit status\n```\n\n- note\n",
        true,
      ],
      [
        "table, blank line, block",
        "| f | s |\n| --- | --- |\n| a | b |\n\n```sh\ngit diff a.ts\n```\n",
        true,
      ],
      // Reach given up, for the whole reply.
      [
        "block inside a numbered step",
        "1. Install:\n   ```bash\n   npm install\n   ```\n2. Build.\n",
        false,
      ],
      ["block in a quote", "> ```bash\n> echo hi\n> ```\n", false],
      ["indented block at the top level", "  ```bash\n  echo hi\n  ```\n", false],
      ["table line then block, no blank", "| a | b |\n| - | - |\n```bash\necho hi\n```\n", false],
      ["a tab anywhere", "```bash\nprintf 'a\tb'\n```\n", false],
      ["carriage returns", "```bash\r\nls\r\n```\r\n", false],
      ["non-ASCII on a fence line", "```bash \u00e9\nls\n```\n", false],
      // Reach kept: non-ASCII text outside fence lines.
      ["non-ASCII prose and code", "Pr\u00fcfe:\n\n```bash\necho gr\u00fc\u00df\n```\n", true],
    ];
    for (const [name, markdown, runnable] of cases) {
      expect({ name, runnable: readReplyFences(markdown).runnable }).toEqual({ name, runnable });
    }
    // A stopped reply names its last block for the note; the closed block before it gets nothing.
    const stopped = readReplyFences("```bash\ngit status\n```\n\n```bash\ngit log --one\n");
    expect(stopped).toEqual({ runnable: false, openBlock: "git log --one" });
    expect(run("bash", "git status", stopped)).toBeNull();
    expect(run("bash", "git log --one", stopped)).toEqual(refused("cut-off"));
    // Two closed blocks of different languages with the same text: the shell one offers Run.
    expect(run("bash", "ls", readReplyFences("```text\nls\n```\n\n```bash\nls\n```"))).toEqual(
      ran("ls"),
    );
  });

  it("agrees with the renderer's parser on random replies, and needs every rule it applies", async () => {
    // The installed md4c WebAssembly the web renderer uses, through the same glue and flags.
    const md4cPath = fileURLToPath(
      new URL(
        "../../node_modules/react-native-enriched-markdown/lib/module/web/wasm/md4c.js",
        import.meta.url,
      ),
    );
    const sandbox: Record<string, unknown> = {
      module: { exports: {} },
      fetch,
      URL,
      atob,
      WebAssembly,
      TextDecoder,
      TextEncoder,
      setTimeout,
      Promise,
    };
    sandbox.exports = (sandbox.module as { exports: unknown }).exports;
    runInNewContext(readFileSync(md4cPath, "utf8"), sandbox);
    const md4c = await (sandbox.module as { exports: () => Promise<Md4cModule> }).exports();
    const parse = md4c.cwrap("parseMarkdown", "string", [
      "string",
      ...Array.from({ length: 8 }, () => "number"),
    ]);
    const tree = (markdown: string): Md4cNode =>
      JSON.parse(parse(markdown, 0, 0, 0, 0, 0, 1, 0, 1));
    const textOf = (node: Md4cNode): string =>
      node.content ?? (node.children ?? []).map(textOf).join("");
    const fencedBlocks = (
      node: Md4cNode,
      path: string[],
      out: { path: string; lang: string }[],
    ): { path: string; lang: string }[] => {
      if (node.type === "CodeBlock" && node.attributes?.fenceChar) {
        out.push({ path: path.join(">"), lang: node.attributes.language ?? "" });
      }
      for (const child of node.children ?? []) fencedBlocks(child, [...path, node.type], out);
      return out;
    };
    const codeHolds = (node: Md4cNode, text: string): boolean =>
      (node.type === "CodeBlock" && textOf(node).includes(text)) ||
      (node.children ?? []).some((child) => codeHolds(child, text));

    // Replies built from structure, every control and separator character, lone surrogates and
    // the sequences md4c or its glue treat specially (DEBUG-2's generator, in the same order).
    const range = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, k) => String.fromCharCode(from + k));
    const STRUCTURE = [
      "```",
      "````",
      "~~~",
      "~~~~",
      "bash",
      "sh",
      " ",
      "  ",
      "   ",
      "    ",
      "- ",
      "* ",
      "+ ",
      "> ",
      ">",
      "1. ",
      "2) ",
      "|",
      "| - |",
      "<",
      "<?",
      "?>",
      "<![CDATA[",
      "]]>",
      "<!X",
      "<div>",
      "-->",
      "#",
      "---",
      "===",
      "x",
      "echo ready",
      "`",
      "~",
      "a`b",
      "",
    ];
    const SPECIAL = [
      ...range(0x00, 0x1f),
      "\u007f",
      ...range(0x80, 0x9f),
      "\r\n",
      "\n\r",
      " ",
      " ",
      ...range(0x2000, 0x200f),
      " ",
      " ",
      ...range(0x202a, 0x202f),
      " ",
      "⁠",
      ...range(0x2066, 0x2069),
      "　",
      "﻿",
      "�",
      "￾",
      "￿",
      "\ud800",
      "\udbff",
      "\udc00",
      "\udfff",
      "😀",
      "é",
      "中",
      "😀",
    ];
    const RISKY = [
      "\r",
      "\r\n",
      "\n\r",
      "\t",
      "\v",
      "\f",
      "\u0000",
      "\u0085",
      " ",
      " ",
      "﻿",
      " ",
      "　",
      "\ud800",
      "\udc00",
      "\ud800é",
      "\udc00中",
      "\ud800\ud800",
      "\udbff😀",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
      " ",
    ];
    const RUNS = ["```", "````", "~~~", "~~~~", "``````"];
    const INFO = ["bash", "sh", "x", "a`b", " bash", "bash x", ""];
    const PREFIXES = [
      "- ",
      "* ",
      "+ ",
      "> ",
      ">",
      "1. ",
      "2) ",
      " ",
      "  ",
      "   ",
      "    ",
      "-\t",
      "\t",
      "> - ",
    ];
    const JOINERS = ["\r\n", "\r", " ", " ", "\u0085", "\n\r", "\v", "\f"];
    const replies = (seed: number) => {
      let state = seed >>> 0;
      const random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
      const special = () => (random() < 0.5 ? pick(RISKY) : pick(SPECIAL));
      const info = () => pick(INFO) + (random() < 0.5 ? special() + "x" : "");
      const insert = (text: string) => {
        const at = Math.floor(random() * (text.length + 1));
        return text.slice(0, at) + special() + text.slice(at);
      };
      const line = (): string => {
        const r = random();
        let text: string;
        if (r < 0.12) {
          text = pick(["", "x\n\n"]) + pick(["a | b", "| a | b |"]) + "\n";
          text += pick(["|---|", "| - | - |", "--- | ---"]);
          text += pick(["", "\nc | d", "\nrow", "\n```", "\n~~~"]);
        } else if (r < 0.24) {
          text = pick(RUNS) + info();
        } else if (r < 0.4) {
          text = " ".repeat(Math.floor(random() * 4)) + pick(RUNS) + pick(["", " ", "  "]);
        } else if (r < 0.5) {
          text = pick(PREFIXES) + pick(RUNS) + info();
        } else if (r < 0.58) {
          text = pick(["| a | b |", "| - | - |", "a | b", "|---|"]);
        } else if (r < 0.64) {
          text = pick(["<?", "?>", "<![CDATA[", "]]>", "<!X", "<div>", "-->", "<!--"]);
        } else if (r < 0.74) {
          text = pick(["", "", " ", "  "]);
        } else if (r < 0.88) {
          text = pick([
            "echo ready",
            "x",
            "  echo ready",
            "text",
            "# h",
            "---",
            "===",
            "- item",
            "> quote",
            "1. step",
          ]);
        } else {
          const parts = 1 + Math.floor(random() * 3);
          text = Array.from({ length: parts }, () =>
            random() < 0.3 ? special() : pick(STRUCTURE),
          ).join("");
        }
        return random() < 0.18 ? insert(text) : text;
      };
      return () => {
        const count = 1 + Math.floor(random() * 10);
        const lines = Array.from({ length: count }, line);
        const joined = lines
          .map((text, k) => (k === 0 ? text : (random() < 0.1 ? pick(JOINERS) : "\n") + text))
          .join("");
        return joined + (random() < 0.5 ? "\n" : "");
      };
    };
    // For an accepted reply: every fenced block is a child of the document, a line appended
    // after it lands in no code block, md4c saw its whole text, and each fenced block's
    // language reads the same in JavaScript as md4c wrote it.
    const disagrees = (markdown: string) => {
      const blocks = fencedBlocks(tree(markdown), [], []);
      return (
        blocks.some((block) => block.path !== "Document") ||
        codeHolds(tree(`${markdown}\nZZSENTINELZZ\n`), "ZZSENTINELZZ") ||
        !JSON.stringify(tree(`${markdown}\n\nZZEND\n`)).includes("ZZEND") ||
        blocks.some((block) => (block.lang.trim().split(/\s+/)[0] ?? "") !== block.lang)
      );
    };
    const compare = (off: ReadonlySet<ReplyFenceRule>, stopAtFirst: boolean) => {
      const next = replies(1);
      let accepted = 0;
      const failures: string[] = [];
      for (let i = 0; i < 20_000; i += 1) {
        const markdown = next();
        if (!readReplyFences(markdown, off).runnable) continue;
        accepted += 1;
        if (!disagrees(markdown)) continue;
        failures.push(JSON.stringify(markdown));
        if (stopAtFirst) break;
      }
      return { accepted, failures };
    };
    const full = compare(new Set(), false);
    expect(full.failures).toEqual([]);
    expect(full.accepted).toBeGreaterThan(1_000);
    // With any one rule the proof needs switched off, the same replies show a disagreement.
    const needed: ReplyFenceRule[] = [
      "nul",
      "cr",
      "tab",
      "surrogate",
      "prefix",
      "fence-line-ascii",
      "html",
      "table",
      "end",
    ];
    for (const rule of needed) {
      const caught = compare(new Set([rule]), true).failures.length > 0;
      expect({ rule, caught }).toEqual({ rule, caught: true });
    }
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
    // The advice quotes a placeholder written out the same way, so it cannot reorder the
    // warning around it; a tab counts as outside plain ASCII, as the command shows it.
    expect(replyCommandNotes("deploy {{to\u202Eprod}}")).toMatchObject({
      placeholder: "{{to\u27E8U+202E\u27E9prod}}",
    });
    expect(replyCommandNotes("printf 'a\tb'")).toMatchObject({
      outsideAscii: "\u27E8U+0009\u27E9",
    });
  });
});
