### Improvements

- Write workspace title suggestions on a Claude account without tools, project instructions or Claude Code's own system prompt. A suggestion call drops from about 25,700 to about 850 input tokens, measured with Haiku.

## Maintenance review

Structured generation gains an opt-in `lean` option. A lean internal call on a Claude account launches without tools, MCP servers, setting sources or the claude_code preset, with a one-line system prompt; a provider whose command adds arguments takes the standard launch instead and logs once that it did. Workspace title suggestions opt in; branch names, commit messages and pull request text keep the standard launch. Added under Projects, devices and interface. README overview and onboarding are unchanged.
