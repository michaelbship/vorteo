### Fixes

- Workspace Rename suggestions never use a held thread's text: the workspace's naming source skips threads brought in from a folder that are still held.

## Maintenance review

`getFirstWorkspacePrompt` skips held threads, live or stored, so the thread-level rule that held text is never sent for naming also covers workspace naming. A manager test whose earliest thread is held failed before the change. No wire or storage changes. README overview and onboarding are unchanged.
