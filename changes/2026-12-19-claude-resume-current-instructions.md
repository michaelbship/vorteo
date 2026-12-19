### Fixes

- Resumed Claude and Claude-backed gateway threads run on the instructions the daemon passes at that launch. Claude Code 2.1.330+ records a thread's system prompt and tool descriptions on its first turn and replays the record on every later launch, so a resumed, forked, imported or moved thread kept the instructions, tool descriptions and memory folder of the day it was created.

## Maintenance review

Claude provider only. `prompt-snapshot.ts` holds the launch argument (`--system-prompt-snapshot off`) and a once-per-executable help check that accepts only the exact option; `buildOptions` applies it last, after the tool-less and Factory restrictions. An executable without the argument launches as before and is named once in the daemon log. No protocol, storage or transcript change. Docs: "Claude instructions across resumes" in `docs/providers.md` (cost and opt-out); inventory: "Current instructions for resumed Claude threads". README unchanged.

Each Claude client keeps its own help answers (`PromptSnapshotArgProbe`), with an injected clock for the retry after unreadable help. Test comments name the behaviour they cover. Test fixtures use neutral account names. Only the silent-executable case uses a short help timeout, so a busy machine does not fail the others.
