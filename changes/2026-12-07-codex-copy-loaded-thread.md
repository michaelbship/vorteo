### Fixes

- **Continue in a copy** now works on a thread Vorteo still has open whose Codex process lost the conversation to another program: the idle thread is closed and copied, and only a running turn is waited for. The button appears only where the copy would be accepted, Vorteo's own Codex server is never named as the ChatGPT app, the copy records the conversation it came from, and a send or a background write that read the thread before the copy can no longer point it back at the original.

## Maintenance review

The inventory entry "A Codex thread another program holds" is unchanged; this makes its copy action work for threads Vorteo has open. Known limits, unchanged here: on Linux the holder is named from the process name rather than its path, so extension and managed-daemon holders read as "another program"; the daemon's copy refusals are English only; and a copy whose saved session cannot be written is left in the Codex home unused. From the second independent review.
