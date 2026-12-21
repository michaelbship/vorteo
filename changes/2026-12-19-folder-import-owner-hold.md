### Features

- The owner can bring in Claude Code chats from a folder inside the daemon user's home, such as a copy of another computer's `projects` folder. Vorteo lists the chats, shows a dry run, and brings in the chosen ones to the projects and accounts the owner picks.
- Each chat is rebuilt from an allow-list of user and assistant messages, tool calls and tool results, so what the model reads is exactly what the owner sees.
- Every thread brought in this way starts held in its asking mode. Only the owner's own app can prompt, steer, answer, schedule, rewind, copy or move it to another account; agents and tools cannot reach it, and its files are never rewound. The owner lifts the hold per thread, with an explicit acknowledgement; the hold stays active until the lift is saved, and the lift reaches a live Claude session at once, through the provider wrapper too. Reading a held thread stays open.

### Fixes

- Check names the account for the reviewed request, and Bring in sends only the threads approved on that screen. Changing a choice returns to the setup before another check. If the import stops or leaves threads out, the sheet shows what happened and lets the owner look again after a refusal or interruption.
- The folder import sheet and held notice are translated. Check uses readable labels for the content left out of the copies.

## Maintenance review

New requests and the snapshot's `importHold` field are optional, owner-only and gated on `agentImportHold` and `hostConversationSources`; the protocol guide documents both, with the date this lands. The snapshot schema and the three folder-import payloads are typed by named interfaces, each with its reason, to stay under TypeScript's declaration size limit; their schemas are typed constants, with no cast. The exported outbound message options stay as they are, for his validator generator. The inventory gains the trust hold, the folder reader and copier (for the Host's own folder), and the folder import entries. The update, resume and run schedule tools reject existing-thread targets at the target check. The agent tool test verifies that none of those actions run for a schedule targeting a held thread. Where every chat runs as the daemon's own user, a chat that reads the saved owner password counts as the owner's app; the hold contains stored instructions and accidents, not a chat that sets out to break it. README overview and onboarding are unchanged.

Saved-profile updates preserve the asking mode of a held thread in both preview and apply. Tests cover live and stored threads. The turn-refusal test also checks that no skills refresh runs.

The config projection keeps the import hold and lift record alongside other persisted thread settings.
