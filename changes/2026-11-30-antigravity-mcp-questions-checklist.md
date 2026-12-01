### Fixes

- Flattened the `update_questions` and `update_checklist` MCP input schemas so Antigravity and other providers with strict function-declaration schemas load both tools cleanly while preserving strict Zod validation inside both handlers.
- Added concise phase-transition progress narration guidance to daemon-owned launch instructions and documented live MCP verification requirements for provider integrations in `docs/providers.md`.

## Maintenance review

Verified with focused MCP schema, checklist, batched error classification, cross-variant field stripping (with `Object.hasOwn` guards), and authority unit tests, `agent-questions.e2e.test.ts`, `scripts/agent-instructions.test.mjs`, and a live real-`agy` ACP test that creates a checklist item and opens a typed `confirm` question end-to-end. Updated the Open questions entry in `docs/vorteo-customizations.md` (covering both `update_questions` and `update_checklist`) and `docs/providers.md`; `AGENTS.md`, README overview, onboarding, and protocol wire schemas are unchanged.
