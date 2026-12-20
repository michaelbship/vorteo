### Changes

- On threads with Paseo tools attached, the providers' own ask tools (Claude `AskUserQuestion`, Codex `request_user_input`, ACP and Antigravity `ask_question`) point the agent to `update_questions`, so its questions reach Open questions.
- Plugins can deny an ACP permission request through a new optional `AcpTransformer.permission` hook.

## Maintenance review

Questions asked through a provider's own ask tool appeared as prompts outside Open questions and were easy to miss. Kept as a separate commit so it can be taken or left: dropping it keeps each provider's own ask prompt, and agents may still ask outside Open questions. `hasInternalPaseoMcpServer` decides whether the redirect applies. Tests: one per provider (Claude, Codex, Antigravity) in their existing suites. Inventory updated; README unchanged.
