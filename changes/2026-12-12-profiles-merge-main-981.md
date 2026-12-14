### Maintenance

- Bring the shared profile list up to date with `main` after the provider continuity merge (#981). No behaviour change; Git merged every shared file without a conflict.

## Maintenance review

Merge of `main` into the shared profile list piece. Files both sides change: `docs/protocol-compatibility.md`, `docs/vorteo-customizations.md`, `provider-detail-page.tsx`, `protocol/src/messages.ts`, `execution-installation/server.ts` and its end-to-end test, `websocket-server.ts`; all merged cleanly and keep both sides. Tests: the profile list, unreadable-list and service suites, the profile cases of the installation end-to-end test, and typecheck, lint and format on the merged tree. README overview and onboarding are unchanged.
