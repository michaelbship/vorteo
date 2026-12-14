### Features

- A published artifact appears as a tile in the conversation where the agent published it. Open shows the page in your browser in one click; Enlarge shows it in place.
- Agents link artifacts in their replies. The link opens the artifact from the message on any device, because the app works out the address when you click.
- Agents are now asked to publish anything they make for you to look at, instead of naming a file path.

## Maintenance review

Adds the conversation tile for `publish_artifact` calls, the `vorteo-artifact:` link that publishing returns and the app resolves against the thread's gallery, and the matching built-in agent instruction. The previews gallery guide gains a section on opening artifacts from the conversation, and a new inventory entry, Open artifacts from the conversation, describes the tile and link. Tests cover the link publishing returns, reading the published version from Claude's and Codex's tool output, and keeping the tile visible when a finished turn folds. The README's Power Tools entry for reviewing what agents build mentions the tile and links; onboarding is unchanged.
