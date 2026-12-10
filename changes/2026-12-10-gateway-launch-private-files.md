### Fixes

- Model gateway accounts launch Claude Code with live/main's private launch files. The MCP configuration and settings go to private files rather than the command line, as for every Claude launch. The gateway's key and address still reach the process only through its scrubbed environment.

### Test notes

- `claude/gateway-launch-argv.test.ts` drives the real SDK spawn with a stand-in Claude Code that records its command line, environment and launch files. It covers:
  - a gateway launch: the key only in the environment, never on the command line or in a launch file; the address only in the environment and the private settings file, where it is pinned;
  - an ordinary launch: no gateway variable;
  - removal of the private files after a run, a failed spawn and a gateway launch refused for a missing key.
- Two direct tests of the merged spawn block call `spawnClaudeCodeProcess` as the SDK does:
  - a credential-prefixed variable the SDK passes, which no overlay lists, is blanked for a gateway launch, and the config files stay off the command line;
  - a spawn that throws removes the private files at once.
- A resolution that took live/main's spawn without the gateway environment fails the first direct test. The end-to-end tests alone did not catch that, because `agent.ts` already scrubs the SDK environment for gateway accounts.

## Maintenance review

Merge of live/main 5297097f8 into the gateway branch. The one conflict, in `claude/query.ts`, joins live/main's private launch files with the gateway's scrubbed launch environment. README overview and onboarding are unchanged.
